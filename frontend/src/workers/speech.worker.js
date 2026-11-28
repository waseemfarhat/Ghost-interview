import { pipeline, env } from '@huggingface/transformers';

// Runs speech-to-text off the main thread so the page (and microphone capture)
// never freezes while a phone is busy transcribing.
//
// Model: Moonshine Tiny (English). Unlike Whisper, which always processes a
// padded 30-second window, Moonshine's cost scales with the actual audio
// length, so a short spoken phrase is transcribed ~7x faster than Whisper Tiny
// at similar accuracy (benchmarked: ~1.2s vs ~8.3s for a 5s phrase on WASM).
// Weights are fetched from the Hugging Face CDN once, then cached by the browser.
const MODEL_ID = 'onnx-community/moonshine-tiny-ONNX';

env.allowLocalModels = false;

let transcriberPromise = null;

function progress(data) {
  if (data && data.status === 'progress' && data.total) {
    self.postMessage({ type: 'progress', value: Math.min(99, Math.round((data.loaded / data.total) * 100)) });
  }
}

function ensureTranscriber() {
  if (!transcriberPromise) {
    transcriberPromise = pipeline('automatic-speech-recognition', MODEL_ID, {
      dtype: 'q8',
      progress_callback: progress
    }).catch((error) => {
      transcriberPromise = null;
      throw error;
    });
  }
  return transcriberPromise;
}

// Speech models can emit stock phrases or tags on silence/noise; drop them.
const NOISE_ONLY = /^(?:\s*(?:\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪+)\s*)*$/;
const STOCK_PHRASES = new Set(['you', 'thank you.', 'thanks for watching!', 'thank you for watching.', '.', 'bye.']);

function clean(text) {
  const trimmed = (text || '').trim();
  if (!trimmed || NOISE_ONLY.test(trimmed)) return '';
  if (STOCK_PHRASES.has(trimmed.toLowerCase())) return '';
  return trimmed
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

let queue = Promise.resolve();

async function transcribe(message) {
  try {
    const transcriber = await ensureTranscriber();
    const output = await transcriber(message.audio);
    self.postMessage({ type: 'result', id: message.id, text: clean(output?.text) });
  } catch (error) {
    self.postMessage({ type: 'error', id: message.id, message: error?.message || 'Transcription failed.' });
  }
}

self.onmessage = async (event) => {
  const message = event.data || {};
  if (message.type === 'load') {
    try {
      await ensureTranscriber();
      self.postMessage({ type: 'ready' });
    } catch (error) {
      self.postMessage({ type: 'load-error', message: error?.message || 'Model failed to load.' });
    }
    return;
  }
  if (message.type === 'transcribe') {
    // One inference at a time: the model session is not safe to run concurrently.
    queue = queue.then(() => transcribe(message));
  }
};
