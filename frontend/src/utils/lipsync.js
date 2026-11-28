/**
 * Text-driven lip-sync ("visemes") for the AI interviewer.
 *
 * Browser text-to-speech audio cannot be analysed, so instead of guessing from
 * loudness we turn the words being spoken into a timed sequence of mouth
 * shapes - closed for m/b/p, lower lip to teeth for f/v, rounded for o/u/w,
 * spread for ee/s, open for a - and re-align that timeline to the voice every
 * time the browser reports the start of a word.
 *
 * A mouth shape:
 *   open   0..1  jaw/lip opening
 *   spread -1..1 lip width: negative = rounded/puckered, positive = spread
 *   upper  0..1  upper-lip lift (shows upper teeth)
 *   teeth  0..1  how much the upper teeth show inside the opening
 */
export const REST = { open: 0, spread: 0, upper: 0, teeth: 0 };

export const VISEMES = {
  PP: { open: 0, spread: -0.08, upper: 0, teeth: 0 }, // m b p: lips pressed
  FF: { open: 0.16, spread: 0.12, upper: 0.55, teeth: 1 }, // f v: lower lip to upper teeth
  TH: { open: 0.24, spread: 0.08, upper: 0.3, teeth: 0.9 },
  DD: { open: 0.28, spread: 0.12, upper: 0.25, teeth: 0.7 }, // t d l
  NN: { open: 0.2, spread: 0.1, upper: 0.15, teeth: 0.6 }, // n
  KK: { open: 0.36, spread: 0.05, upper: 0.2, teeth: 0.45 }, // k g
  CH: { open: 0.24, spread: -0.55, upper: 0.55, teeth: 0.75 }, // ch sh j
  SS: { open: 0.13, spread: 0.38, upper: 0.35, teeth: 1 }, // s z
  RR: { open: 0.24, spread: -0.45, upper: 0.25, teeth: 0.35 }, // r
  HH: { open: 0.32, spread: 0.05, upper: 0.2, teeth: 0.3 }, // h
  AA: { open: 0.95, spread: 0.15, upper: 0.55, teeth: 0.45 }, // a (father, cat)
  EH: { open: 0.55, spread: 0.38, upper: 0.5, teeth: 0.65 }, // e (bed)
  AH: { open: 0.5, spread: 0.05, upper: 0.35, teeth: 0.4 }, // u (but), schwa
  IY: { open: 0.26, spread: 0.62, upper: 0.45, teeth: 0.9 }, // ee, i
  OH: { open: 0.62, spread: -0.62, upper: 0.3, teeth: 0.2 }, // o
  UW: { open: 0.26, spread: -0.92, upper: 0.2, teeth: 0.1 } // oo, w
};

const VOWELS = new Set(['AA', 'EH', 'AH', 'IY', 'OH', 'UW']);

// Multi-letter spellings first (longest match wins).
const DIGRAPHS = [
  ['tion', ['CH', 'AH', 'NN']],
  ['sion', ['CH', 'AH', 'NN']],
  ['ough', ['OH']],
  ['igh', ['AA', 'IY']],
  ['tch', ['CH']],
  ['th', ['TH']],
  ['sh', ['CH']],
  ['ch', ['CH']],
  ['ph', ['FF']],
  ['wh', ['UW']],
  ['ck', ['KK']],
  ['ng', ['KK']],
  ['qu', ['KK', 'UW']],
  ['ee', ['IY']],
  ['ea', ['IY']],
  ['ie', ['IY']],
  ['ey', ['IY']],
  ['oo', ['UW']],
  ['ou', ['AA', 'UW']],
  ['ow', ['AA', 'UW']],
  ['oa', ['OH']],
  ['oi', ['OH', 'IY']],
  ['oy', ['OH', 'IY']],
  ['ai', ['EH', 'IY']],
  ['ay', ['EH', 'IY']],
  ['ei', ['EH', 'IY']],
  ['au', ['OH']],
  ['aw', ['OH']],
  ['ue', ['UW']],
  ['ew', ['UW']]
];

const LETTERS = {
  a: 'AA', e: 'EH', i: 'IY', o: 'OH', u: 'AH', y: 'IY',
  b: 'PP', m: 'PP', p: 'PP',
  f: 'FF', v: 'FF',
  t: 'DD', d: 'DD', l: 'DD',
  n: 'NN',
  k: 'KK', g: 'KK', q: 'KK', c: 'KK', x: 'KK',
  s: 'SS', z: 'SS',
  j: 'CH',
  r: 'RR',
  w: 'UW',
  h: 'HH'
};

/** Approximate viseme sequence for one word (English spelling rules). */
export function wordToVisemes(word) {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return [];
  if (w === 'i') return ['AA', 'IY'];
  // "Magic e" (five, make, role, cute): the vowel before it is long.
  const magic = /([aiou])([^aeiouwy])e$/.exec(w);
  const longVowel = { a: ['EH', 'IY'], i: ['AA', 'IY'], o: ['OH', 'UW'], u: ['IY', 'UW'] };
  const magicAt = magic && (magic.index === 0 || !'aeiou'.includes(w[magic.index - 1])) ? magic.index : -1;
  const out = [];
  let i = 0;
  while (i < w.length) {
    if (i === magicAt) {
      for (const v of longVowel[w[i]]) if (out[out.length - 1] !== v) out.push(v);
      i += 1;
      continue;
    }
    // Final "e": an "ee" sound when it is the word's only vowel (me, she, the),
    // otherwise silent after a consonant (make, role).
    if (i === w.length - 1 && w[i] === 'e' && w.length > 1 && !'aeiou'.includes(w[i - 1])) {
      if (!/[aeiouy]/.test(w.slice(0, i)) && out[out.length - 1] !== 'IY') out.push('IY');
      break;
    }
    const digraph = DIGRAPHS.find(([spelling]) => w.startsWith(spelling, i));
    let visemes;
    if (digraph) {
      visemes = digraph[1];
      i += digraph[0].length;
    } else {
      const ch = w[i];
      let v = LETTERS[ch];
      if (ch === 'c' && 'eiy'.includes(w[i + 1] || '')) v = 'SS'; // soft c
      if (ch === 'x') visemes = ['KK', 'SS'];
      else visemes = v ? [v] : [];
      i += 1;
      while (i < w.length && w[i] === ch) i += 1; // doubled letters
    }
    for (const v of visemes) {
      if (out[out.length - 1] !== v) out.push(v);
    }
  }
  return out;
}

const NUMBERS = /\d+/g;

/**
 * Builds a timed viseme timeline for a chunk of text spoken at `rate`.
 * Returns { segments: [{ t0, t1, shape }], words: [{ charIndex, t }], duration } in ms.
 */
export function buildTimeline(text, rate = 1, scale = 1) {
  const k = scale / Math.max(0.5, rate);
  const segments = [];
  const words = [];
  let t = 0;
  const re = /([A-Za-z'\d]+)|([,;:])|([.?!])/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[2]) {
      t += 190 * k;
      continue;
    }
    if (m[3]) {
      t += 360 * k;
      continue;
    }
    const raw = m[1].replace(NUMBERS, (n) => 'number'.repeat(Math.min(3, n.length)));
    const visemes = wordToVisemes(raw);
    words.push({ charIndex: m.index, t });
    for (const v of visemes) {
      const dur = (VOWELS.has(v) ? 105 : v === 'PP' ? 80 : 62) * k;
      segments.push({ t0: t, t1: t + dur, shape: VISEMES[v] });
      t += dur;
    }
    t += 35 * k; // tiny gap between words
  }
  return { segments, words, duration: t };
}

/** Mouth shape at time `t` (ms) into the timeline, blending across segment boundaries. */
export function sampleTimeline(timeline, t) {
  const { segments } = timeline;
  if (!segments.length || t < 0 || t > timeline.duration) return REST;
  // Binary search for the active segment.
  let lo = 0;
  let hi = segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segments[mid].t0 <= t) lo = mid;
    else hi = mid - 1;
  }
  const seg = segments[lo];
  if (t > seg.t1) return REST; // in a pause between words/phrases
  return seg.shape;
}

/** Move `current` toward `target` (critically damped feel); returns the same object. */
export function approachShape(current, target, speed = 0.42, closeSpeed = 0.6) {
  for (const key of ['open', 'spread', 'upper', 'teeth']) {
    const delta = target[key] - current[key];
    // Lips close fast (m/b/p must visibly shut between vowels).
    current[key] += delta * (key === 'open' && delta < 0 ? closeSpeed : speed);
  }
  return current;
}
