import { Report } from '../models/Report.js';
import { InterviewSession } from '../models/InterviewSession.js';
import { SpeechRecord } from '../models/SpeechRecord.js';
import { EmotionRecord } from '../models/EmotionRecord.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { computeReport } from '../services/report.service.js';

const SESSION_POPULATE = {
  path: 'session',
  select: 'jobRole startTime endTime status',
  populate: { path: 'jobRole', select: 'roleName category' }
};

/**
 * Builds the report for a finished interview that has answers but no stored
 * report (e.g. the report step failed or the interview ended in an older
 * version of the app), so a "View report" link never dead-ends.
 */
async function generateMissingReport(session) {
  const [speechRecords, emotionRecords] = await Promise.all([
    SpeechRecord.find({ session: session._id }).sort({ questionNumber: 1 }),
    EmotionRecord.find({ session: session._id })
  ]);
  if (!speechRecords.length) return null;

  const reportFields = computeReport({ session, speechRecords, emotionRecords });
  await Report.findOneAndUpdate(
    { session: session._id },
    {
      session: session._id,
      user: session.user,
      generatedAt: new Date(),
      ...reportFields,
      isPartial: session.status !== 'completed' || speechRecords.length < session.questions.length
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  return Report.findOne({ session: session._id }).populate(SESSION_POPULATE);
}

export const getReportBySession = asyncHandler(async (req, res) => {
  let report = await Report.findOne({ session: req.params.sessionId }).populate(SESSION_POPULATE);

  if (report) {
    if (report.user.toString() !== req.user.id && req.user.role !== 'admin') {
      throw ApiError.forbidden('This report does not belong to you');
    }
    return res.json({ success: true, data: { report } });
  }

  const session = await InterviewSession.findById(req.params.sessionId);
  if (!session) throw ApiError.notFound('This interview could not be found.');
  if (session.user.toString() !== req.user.id && req.user.role !== 'admin') {
    throw ApiError.forbidden('This report does not belong to you');
  }
  if (session.status === 'active') {
    throw ApiError.notFound('This interview is still in progress. Finish it to get your report.');
  }

  report = await generateMissingReport(session);
  if (!report) {
    throw ApiError.notFound(
      'No report is available because no answers were recorded in this interview. Start a new interview and submit at least one answer.'
    );
  }
  return res.json({ success: true, data: { report } });
});

export const listMyReports = asyncHandler(async (req, res) => {
  const { page, limit } = req.query;

  const [items, total] = await Promise.all([
    Report.find({ user: req.user.id })
      .populate({ path: 'session', select: 'jobRole', populate: { path: 'jobRole', select: 'roleName category' } })
      .sort({ generatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Report.countDocuments({ user: req.user.id })
  ]);

  res.json({
    success: true,
    data: {
      items,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
    }
  });
});
