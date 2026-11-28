import { useCallback, useEffect, useRef, useState } from 'react';

const TARGET_SAMPLE_RATE = 16000; // the model expects 16 kHz mono audio

// Pause-based segmentation: a phrase is sent for transcription as soon as the
// speaker pauses, so text appears right after each phrase instead of waiting
// for a fixed-length chunk. Silence is never transcribed (saves phone CPU and
// avoids the model inventing words on silence).
const END_SILENCE_MS = 500; // pause that ends a phrase
const MIN_SEGMENT_MS = 900; // don't cut very short phrases on a tiny pause
const MAX_SEGMENT_MS = 9000; // long monologue: cut so text keeps flowing
const MIN_VOICED_MS = 250; // ignore clicks/bumps
const PREROLL_MS = 300; // keep the start of the first word
const STOP_WAIT_MS = 25000; // max wait for the last phrase when submitting

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Downsample to 16 kHz by averaging (a cheap low-pass), then return mono Float32. */
function downsampleTo16k(samples, fromRate) {
  if (!fromRate || fromRate === TARGET_SAMPLE_RATE) return samples;
  const ratio = fromRate / TARGET_SAMPLE_RATE;
  const outLength = Math.max(0, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j];
    out[i] = sum / (end - start);
  }
  return out;
}

function concat(chunks) {
  let length = 0;
  for (const chunk of chunks) length += chunk.length;
  const out = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function rms(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (samples.length || 1));
}

// ---------- Shared speech worker (one per page, reused across questions) ----------

let worker = null;
let modelReady = false;
let loadPromise = null;
let loadHandlers = null;
let nextId = 1;
const pending = new Map();
const progressListeners = new Set();

function failAll(message) {
  for (const { reject } of pending.values()) reject(new Error(message));
  pending.clear();
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('../workers/speech.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (event) => {
    const message = event.data || {};
    if (message.type === 'progress') {
      progressListeners.forEach((listener) => listener(message.value));
    } else if (message.type === 'ready') {
      modelReady = true;
      progressListeners.forEach((listener) => listener(100));
      loadHandlers?.resolve();
      loadHandlers = null;
    } else if (message.type === 'load-error') {
      loadHandlers?.reject(new Error(message.message));
      loadHandlers = null;
    } else if (message.type === 'result' || message.type === 'error') {
      const handlers = pending.get(message.id);
      if (!handlers) return;
      pending.delete(message.id);
      if (message.type === 'result') handlers.resolve(message.text || '');
      else handlers.reject(new Error(message.message));
    }
  };
  worker.onerror = (event) => {
    const message = event?.message || 'The speech recognition worker crashed.';
    loadHandlers?.reject(new Error(message));
    loadHandlers = null;
    failAll(message);
    worker?.terminate();
    worker = null;
    modelReady = false;
    loadPromise = null;
  };
  return worker;
}

function loadModel() {
  if (modelReady) return Promise.resolve();
  if (!loadPromise) {
    loadPromise = new Promise((resolve, reject) => {
      loadHandlers = { resolve, reject };
      getWorker().postMessage({ type: 'load' });
    }).catch((error) => {
      loadPromise = null;
      throw error;
    });
  }
  return loadPromise;
}

function transcribeAudio(audio) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ type: 'transcribe', id, audio }, [audio.buffer]);
  });
}

/**
 * On-device live speech-to-text (Moonshine via transformers.js in a Web Worker).
 * Works in every modern browser - including those without built-in speech
 * recognition - with no API key, and the audio never leaves the device.
 *
 * `getStream` returns (or re-acquires) the microphone MediaStream.
 */
export function useLiveTranscription({ getStream, enabled }) {
  const [status, setStatus] = useState('idle'); // idle | loading | recording | ready | error
  const [loadProgress, setLoadProgress] = useState(modelReady ? 100 : 0);
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState(null);
  const [needsTap, setNeedsTap] = useState(false);
  const [isHearing, setIsHearing] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);

  const generationRef = useRef(0);
  const wantRef = useRef(false);
  const baseRef = useRef('');
  const queueRef = useRef(Promise.resolve());
  const queuedRef = useRef(0);

  const ctxRef = useRef(null);
  const sourceRef = useRef(null);
  const processorRef = useRef(null);
  const sinkRef = useRef(null);

  // Voice-activity segmentation state.
  const segRef = useRef({ inSpeech: false, chunks: [], ms: 0, voicedMs: 0, silenceMs: 0, preroll: [], prerollMs: 0 });
  const noiseFloorRef = useRef(0.004);

  useEffect(() => {
    const listener = (value) => setLoadProgress(value);
    progressListeners.add(listener);
    return () => progressListeners.delete(listener);
  }, []);

  const loadErrorMessage = (modelError) =>
    modelError?.message
      ? `Could not load on-device speech recognition: ${modelError.message}. Check your connection or type your answer.`
      : 'Could not load on-device speech recognition. Check your connection or type your answer.';

  /** Download the model ahead of time (e.g. while the question is being read). */
  const preload = useCallback(() => {
    if (modelReady) return;
    loadModel().catch(() => {
      /* reported when transcription is actually started */
    });
  }, []);

  const enqueue = useCallback((chunks, rate) => {
    const generation = generationRef.current;
    const audio = downsampleTo16k(concat(chunks), rate);
    if (!audio.length) return;
    queuedRef.current += 1;
    setIsTranscribing(true);
    queueRef.current = queueRef.current
      .then(() => loadModel())
      .then(() => transcribeAudio(audio))
      .then((text) => {
        if (generation !== generationRef.current || !text) return;
        baseRef.current = baseRef.current ? `${baseRef.current} ${text}` : text;
        setTranscript(baseRef.current);
      })
      .catch((transcriptionError) => {
        if (generation !== generationRef.current) return;
        if (!modelReady) {
          setStatus('error');
          setError(loadErrorMessage(transcriptionError));
        } else {
          setError('Part of your answer could not be transcribed. Keep speaking or type it in.');
        }
      })
      .finally(() => {
        queuedRef.current -= 1;
        if (queuedRef.current <= 0) {
          queuedRef.current = 0;
          setIsTranscribing(false);
        }
      });
  }, []);

  const flushSegment = useCallback(
    (rate) => {
      const seg = segRef.current;
      if (seg.inSpeech && seg.voicedMs >= MIN_VOICED_MS) enqueue(seg.chunks, rate);
      segRef.current = { inSpeech: false, chunks: [], ms: 0, voicedMs: 0, silenceMs: 0, preroll: [], prerollMs: 0 };
      setIsHearing(false);
    },
    [enqueue]
  );

  const handleAudio = useCallback(
    (data, rate) => {
      const ms = (data.length / rate) * 1000;
      const level = rms(data);
      const threshold = Math.max(0.006, noiseFloorRef.current * 2.5);
      const voiced = level > threshold;
      if (!voiced) noiseFloorRef.current = noiseFloorRef.current * 0.95 + level * 0.05;

      const seg = segRef.current;
      if (!seg.inSpeech) {
        seg.preroll.push(data);
        seg.prerollMs += ms;
        while (seg.prerollMs > PREROLL_MS && seg.preroll.length > 1) {
          const dropped = seg.preroll.shift();
          seg.prerollMs -= (dropped.length / rate) * 1000;
        }
        if (voiced) {
          seg.inSpeech = true;
          seg.chunks = seg.preroll;
          seg.ms = seg.prerollMs;
          seg.voicedMs = ms;
          seg.silenceMs = 0;
          seg.preroll = [];
          seg.prerollMs = 0;
          setIsHearing(true);
        }
        return;
      }

      seg.chunks.push(data);
      seg.ms += ms;
      if (voiced) {
        seg.voicedMs += ms;
        seg.silenceMs = 0;
      } else {
        seg.silenceMs += ms;
      }
      if ((seg.silenceMs >= END_SILENCE_MS && seg.ms >= MIN_SEGMENT_MS) || seg.ms >= MAX_SEGMENT_MS) {
        flushSegment(rate);
      }
    },
    [flushSegment]
  );

  const teardownGraph = useCallback(() => {
    try {
      if (processorRef.current) {
        processorRef.current.onaudioprocess = null;
        processorRef.current.disconnect();
      }
      sourceRef.current?.disconnect();
      sinkRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    processorRef.current = null;
    sourceRef.current = null;
    sinkRef.current = null;
  }, []);

  const start = useCallback(async () => {
    if (!enabled) return;
    const generation = ++generationRef.current;
    teardownGraph();
    baseRef.current = '';
    queueRef.current = Promise.resolve();
    queuedRef.current = 0;
    segRef.current = { inSpeech: false, chunks: [], ms: 0, voicedMs: 0, silenceMs: 0, preroll: [], prerollMs: 0 };
    setTranscript('');
    setError(null);
    setIsTranscribing(false);
    setIsHearing(false);

    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || typeof Worker === 'undefined') {
      setStatus('error');
      setError('This browser cannot capture microphone audio for on-device transcription. Please type your answer.');
      return;
    }

    // Create/resume the audio context FIRST, synchronously inside the tap when
    // there is one (iOS only lets audio start from a user gesture). It is kept
    // alive between questions so later questions don't need another tap.
    let ctx = ctxRef.current;
    if (!ctx || ctx.state === 'closed') {
      try {
        ctx = new Ctx();
      } catch (ctxError) {
        setStatus('error');
        setError(`Could not start microphone capture: ${ctxError?.message || 'audio unavailable'}.`);
        return;
      }
      ctxRef.current = ctx;
      ctx.onstatechange = () => {
        if (ctx.state === 'running') setNeedsTap(false);
      };
    }
    const resumed = ctx.state === 'running' ? Promise.resolve() : ctx.resume().catch(() => {});

    loadModel().catch(() => {});
    wantRef.current = true;
    setStatus(modelReady ? 'recording' : 'loading');

    let stream;
    try {
      stream = await getStream();
      if (!stream?.getAudioTracks().some((track) => track.readyState === 'live')) {
        throw new Error('the microphone audio track is unavailable');
      }
    } catch (streamError) {
      if (generation !== generationRef.current) return;
      wantRef.current = false;
      setStatus('error');
      setError(`Could not access the microphone: ${streamError?.message || 'permission denied'}.`);
      return;
    }
    if (generation !== generationRef.current) return;

    await Promise.race([resumed, wait(500)]);
    if (generation !== generationRef.current) return;
    if (ctx.state !== 'running') setNeedsTap(true);

    try {
      const rate = ctx.sampleRate || TARGET_SAMPLE_RATE;
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (event) => {
        if (!wantRef.current || generation !== generationRef.current) return;
        handleAudio(new Float32Array(event.inputBuffer.getChannelData(0)), rate);
      };
      // A zero-gain sink keeps the graph running without echoing the mic.
      const sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(processor);
      processor.connect(sink);
      sink.connect(ctx.destination);
      sourceRef.current = source;
      processorRef.current = processor;
      sinkRef.current = sink;
    } catch (captureError) {
      teardownGraph();
      wantRef.current = false;
      setStatus('error');
      setError(`Could not start microphone capture: ${captureError?.message || 'unknown error'}.`);
      return;
    }

    try {
      await loadModel();
    } catch (modelError) {
      if (generation !== generationRef.current) return;
      teardownGraph();
      wantRef.current = false;
      setStatus('error');
      setError(loadErrorMessage(modelError));
      return;
    }
    if (generation === generationRef.current && wantRef.current) setStatus('recording');
  }, [enabled, getStream, handleAudio, teardownGraph]);

  /** Call from a tap when `needsTap` is set (iOS blocked audio without a gesture). */
  const resumeAudio = useCallback(() => {
    const ctx = ctxRef.current;
    if (ctx && ctx.state !== 'running') {
      ctx
        .resume()
        .then(() => setNeedsTap(false))
        .catch(() => {});
    } else {
      setNeedsTap(false);
    }
  }, []);

  /**
   * Stops capturing and resolves with the full transcript. With waitForModel,
   * waits for the last phrase (and the model, if still downloading) to finish.
   */
  const stop = useCallback(
    async ({ waitForModel = true } = {}) => {
      const generation = generationRef.current;
      const rate = ctxRef.current?.sampleRate || TARGET_SAMPLE_RATE;
      const wasCapturing = wantRef.current;
      wantRef.current = false;
      if (wasCapturing) flushSegment(rate);
      teardownGraph();
      setNeedsTap(false);
      setIsHearing(false);

      if (waitForModel || modelReady) {
        await Promise.race([queueRef.current, wait(STOP_WAIT_MS)]);
      }
      if (generation !== generationRef.current) return baseRef.current;
      setStatus((s) => (s === 'error' ? s : modelReady ? 'ready' : 'idle'));
      return baseRef.current;
    },
    [flushSegment, teardownGraph]
  );

  const reset = useCallback(() => {
    generationRef.current += 1;
    wantRef.current = false;
    teardownGraph();
    baseRef.current = '';
    queueRef.current = Promise.resolve();
    queuedRef.current = 0;
    setTranscript('');
    setError(null);
    setNeedsTap(false);
    setIsHearing(false);
    setIsTranscribing(false);
    setStatus('idle');
  }, [teardownGraph]);

  useEffect(
    () => () => {
      generationRef.current += 1;
      wantRef.current = false;
      teardownGraph();
      ctxRef.current?.close().catch(() => {});
      ctxRef.current = null;
    },
    [teardownGraph]
  );

  return {
    status,
    loadProgress,
    isRecording: status === 'recording',
    isHearing,
    isTranscribing,
    needsTap,
    transcript,
    error,
    preload,
    start,
    resumeAudio,
    stop,
    reset
  };
}
