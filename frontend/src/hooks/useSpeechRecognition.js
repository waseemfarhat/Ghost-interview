import { useCallback, useEffect, useRef, useState } from 'react';

const SpeechRecognitionCtor =
  typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

const UA = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
const IS_ANDROID = /Android/i.test(UA);

// English locales the browser recognizers handle well. The interview is in
// English, so a phone set to e.g. Urdu ("ur-PK") or an unsupported English
// variant must NOT be passed through - the recognizer would then expect a
// different language and return nothing for English speech.
const SUPPORTED_ENGLISH = ['en-US', 'en-GB', 'en-IN', 'en-AU', 'en-CA', 'en-NZ', 'en-IE', 'en-ZA'];

export function pickRecognitionLang() {
  const candidates = typeof navigator !== 'undefined' ? [...(navigator.languages || []), navigator.language] : [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const match = SUPPORTED_ENGLISH.find((lang) => lang.toLowerCase() === candidate.toLowerCase());
    if (match) return match;
  }
  return 'en-US';
}

// Errors after which this engine cannot work in this browser/session, so the
// caller should switch to another transcription method.
const FATAL_ERRORS = new Set([
  'not-allowed',
  'service-not-allowed',
  'audio-capture',
  'network',
  'language-not-supported',
  'bad-grammar',
  'no-audio' // our own: the recognizer keeps ending instantly without hearing anything
]);

const join = (a, b) => [a, b].map((s) => (s || '').trim()).filter(Boolean).join(' ');

/**
 * Combines the results of one recognition session into a single string.
 * Some mobile browsers report each result as the cumulative text so far
 * ("hello", "hello how", "hello how are you") instead of separate phrases;
 * appending those naively repeats words, so cumulative results replace the
 * text and exact repeats are dropped.
 */
export function mergeResults(parts) {
  let text = '';
  for (const raw of parts) {
    const part = (raw || '').trim();
    if (!part) continue;
    const lowerText = text.toLowerCase();
    const lowerPart = part.toLowerCase();
    if (lowerText && lowerPart.startsWith(lowerText)) text = part;
    else if (lowerText.endsWith(lowerPart)) continue;
    else text = text ? `${text} ${part}` : part;
  }
  return text;
}

/**
 * The browser's built-in streaming speech recognition (Web Speech API). This
 * is the fastest option: words appear while the candidate is still speaking.
 *
 * Mobile-hardened:
 * - A fresh recognizer per session (Android/iOS often refuse to reuse one).
 * - Android uses short single-utterance sessions that restart automatically,
 *   because its continuous mode duplicates words.
 * - Unfinalized (interim) words are kept when a session ends instead of lost.
 * - Restarts that fail are retried; if the recognizer keeps ending instantly
 *   without hearing anything, a 'no-audio' error is raised so the page can
 *   fall back to on-device transcription instead of silently showing nothing.
 * - If the browser refuses to start without a tap, `needsTap` is set so the
 *   page can show a "Tap to speak" button (a user gesture).
 */
export function useSpeechRecognition() {
  const [isSupported] = useState(!!SpeechRecognitionCtor);
  const [isListening, setIsListening] = useState(false);
  const [isHearing, setIsHearing] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState(null);

  const recognitionRef = useRef(null);
  const wantRef = useRef(false);
  const userInitiatedRef = useRef(false);
  const baseRef = useRef(''); // text from finished sessions
  const sessionRef = useRef(''); // text (final + interim) of the running session
  const quickEndsRef = useRef(0);
  const startFailuresRef = useRef(0);
  const restartTimerRef = useRef(null);
  const startWatchdogRef = useRef(null);
  const stopResolveRef = useRef(null);
  const stopTimeoutRef = useRef(null);

  const fullText = () => join(baseRef.current, sessionRef.current);
  const publish = () => setTranscript(fullText());

  const detach = (recognition) => {
    if (!recognition) return;
    recognition.onstart = null;
    recognition.onaudiostart = null;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
  };

  const finishStop = () => {
    clearTimeout(stopTimeoutRef.current);
    stopTimeoutRef.current = null;
    const resolve = stopResolveRef.current;
    stopResolveRef.current = null;
    if (resolve) resolve(fullText());
  };

  const fail = (code) => {
    wantRef.current = false;
    clearTimeout(restartTimerRef.current);
    clearTimeout(startWatchdogRef.current);
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      detach(recognition);
      try {
        recognition.abort();
      } catch {
        /* ignore */
      }
    }
    baseRef.current = fullText();
    sessionRef.current = '';
    publish();
    setIsListening(false);
    setIsHearing(false);
    setError(code);
    finishStop();
  };

  // Stop quietly and show "Tap to speak" (the browser wants a user gesture).
  const askForTap = () => {
    wantRef.current = false;
    clearTimeout(restartTimerRef.current);
    clearTimeout(startWatchdogRef.current);
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      detach(recognition);
      try {
        recognition.abort();
      } catch {
        /* ignore */
      }
    }
    baseRef.current = fullText();
    sessionRef.current = '';
    publish();
    setIsListening(false);
    setIsHearing(false);
    setNeedsTap(true);
    finishStop();
  };

  const startSession = () => {
    if (!wantRef.current || !SpeechRecognitionCtor) return;
    clearTimeout(restartTimerRef.current);

    const recognition = new SpeechRecognitionCtor();
    recognition.lang = pickRecognitionLang();
    recognition.continuous = !IS_ANDROID;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    const startedAt = performance.now();
    let heardSomething = false;

    recognition.onstart = () => {
      clearTimeout(startWatchdogRef.current);
      startFailuresRef.current = 0;
      setNeedsTap(false);
      setIsListening(true);
      setIsHearing(true);
    };
    recognition.onaudiostart = () => setIsHearing(true);
    recognition.onresult = (event) => {
      const parts = [];
      for (let i = 0; i < event.results.length; i++) parts.push(event.results[i][0].transcript);
      sessionRef.current = mergeResults(parts);
      heardSomething = true;
      quickEndsRef.current = 0;
      publish();
    };
    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      // A quiet moment or our own restart: keep going.
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      if (event.error === 'not-allowed' && !userInitiatedRef.current) {
        // Started automatically (no tap): many mobile browsers refuse that.
        // Ask for a tap instead of giving up on this engine.
        askForTap();
        return;
      }
      if (FATAL_ERRORS.has(event.error)) fail(event.error);
    };
    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      clearTimeout(startWatchdogRef.current);
      // Keep whatever was recognized, including words that never got finalized.
      baseRef.current = fullText();
      sessionRef.current = '';
      publish();

      if (!wantRef.current) {
        setIsListening(false);
        setIsHearing(false);
        finishStop();
        return;
      }

      if (!heardSomething && performance.now() - startedAt < 1500) {
        quickEndsRef.current += 1;
        if (quickEndsRef.current >= 5) {
          fail('no-audio');
          return;
        }
      }
      // Restart straight away so the candidate can keep talking.
      restartTimerRef.current = setTimeout(startSession, quickEndsRef.current ? 300 : 0);
    };

    recognitionRef.current = recognition;
    // If the browser never confirms the start: after an automatic start, ask
    // for a tap (iOS may be showing its speech permission prompt); after a
    // tap, the recognizer genuinely can't listen, so let the page fall back.
    clearTimeout(startWatchdogRef.current);
    startWatchdogRef.current = setTimeout(() => {
      if (recognitionRef.current !== recognition || !wantRef.current) return;
      if (userInitiatedRef.current) fail('no-audio');
      else askForTap();
    }, 8000);

    try {
      recognition.start();
    } catch (startError) {
      recognitionRef.current = null;
      clearTimeout(startWatchdogRef.current);
      detach(recognition);
      startFailuresRef.current += 1;
      if (startFailuresRef.current <= 4) {
        restartTimerRef.current = setTimeout(startSession, 250 * startFailuresRef.current);
        return;
      }
      startFailuresRef.current = 0;
      if (userInitiatedRef.current) fail(startError?.name === 'NotAllowedError' ? 'not-allowed' : 'no-audio');
      else askForTap();
    }
  };

  /**
   * Starts listening with an empty transcript.
   * `userInitiated` should be true when called from a tap/click handler;
   * `delayMs` waits briefly before opening the microphone.
   */
  const start = useCallback(({ userInitiated = false, delayMs = 0 } = {}) => {
    if (!SpeechRecognitionCtor) return;
    const previous = recognitionRef.current;
    recognitionRef.current = null;
    if (previous) {
      detach(previous);
      try {
        previous.abort();
      } catch {
        /* ignore */
      }
    }
    clearTimeout(restartTimerRef.current);
    baseRef.current = '';
    sessionRef.current = '';
    quickEndsRef.current = 0;
    startFailuresRef.current = 0;
    userInitiatedRef.current = userInitiated;
    wantRef.current = true;
    setTranscript('');
    setError(null);
    setNeedsTap(false);
    setIsListening(true);
    if (delayMs > 0) restartTimerRef.current = setTimeout(startSession, delayMs);
    else startSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Resumes listening (after a tap) without clearing what was heard. */
  const resume = useCallback(() => {
    if (!SpeechRecognitionCtor || recognitionRef.current) return;
    quickEndsRef.current = 0;
    startFailuresRef.current = 0;
    userInitiatedRef.current = true;
    wantRef.current = true;
    setError(null);
    setNeedsTap(false);
    setIsListening(true);
    startSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Stops listening. Resolves with everything heard, including unfinalized words. */
  const stop = useCallback(
    () =>
      new Promise((resolve) => {
        wantRef.current = false;
        clearTimeout(restartTimerRef.current);
        clearTimeout(startWatchdogRef.current);
        setNeedsTap(false);
        const recognition = recognitionRef.current;
        if (!recognition) {
          setIsListening(false);
          setIsHearing(false);
          resolve(fullText());
          return;
        }
        if (stopResolveRef.current) stopResolveRef.current(fullText());
        stopResolveRef.current = resolve;
        // Give the recognizer a moment to deliver its last words, but never hang.
        stopTimeoutRef.current = setTimeout(() => {
          if (recognitionRef.current === recognition) {
            recognitionRef.current = null;
            detach(recognition);
            try {
              recognition.abort();
            } catch {
              /* ignore */
            }
            baseRef.current = fullText();
            sessionRef.current = '';
            publish();
            setIsListening(false);
            setIsHearing(false);
          }
          finishStop();
        }, 1200);
        try {
          recognition.stop();
        } catch {
          recognitionRef.current = null;
          detach(recognition);
          setIsListening(false);
          setIsHearing(false);
          finishStop();
        }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const resetTranscript = useCallback(() => {
    baseRef.current = '';
    sessionRef.current = '';
    setTranscript('');
  }, []);

  useEffect(
    () => () => {
      wantRef.current = false;
      clearTimeout(restartTimerRef.current);
      clearTimeout(startWatchdogRef.current);
      clearTimeout(stopTimeoutRef.current);
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      if (recognition) {
        detach(recognition);
        try {
          recognition.abort();
        } catch {
          /* ignore */
        }
      }
      if (stopResolveRef.current) {
        stopResolveRef.current(join(baseRef.current, sessionRef.current));
        stopResolveRef.current = null;
      }
    },
    []
  );

  return {
    isSupported,
    isListening,
    isHearing,
    needsTap,
    transcript,
    error,
    start,
    resume,
    stop,
    resetTranscript
  };
}
