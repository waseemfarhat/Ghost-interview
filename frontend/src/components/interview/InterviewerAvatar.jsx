import { Component, useEffect, useRef } from 'react';

/**
 * Virtual interviewer: a semi-realistic portrait of a professional recruiter.
 * Everything is driven from one requestAnimationFrame loop that writes SVG
 * attributes directly through refs, so 60fps lip-sync and blinking never
 * cause React re-renders (and can never interfere with audio playback).
 *
 * `mode`: 'speaking' | 'listening' | 'thinking' | 'idle'
 * `getMouthLevel`: () => 0..1, sampled every frame while speaking.
 */
const SKIN_LIGHT = '#f1c9a9';
const SKIN = '#dba582';
const SKIN_SHADE = '#b87b5b';
const SKIN_DEEP = '#93583e';
const HAIR_DARK = '#1c1310';
const HAIR = '#2e1f18';
const HAIR_LIGHT = '#5a3f30';
const LIP = '#b0605d';
const LIP_DARK = '#8e4645';

function mouthPaths(open, smile) {
  const cornerY = 223 - smile * 2.6;
  const upperMid = 219.5 - open * 1.2;
  const lowerMid = 227 + open * 9 + smile * 1;
  const width = 15.5 + smile * 1.4 - open * 1.4;
  const left = 200 - width;
  const right = 200 + width;
  const gap = upperMid + 2.2 + open * 7.5;
  return {
    // Upper lip with a soft cupid's bow.
    upper: `M${left} ${cornerY} C${left + 5} ${upperMid - 1} ${196 - width * 0.1} ${upperMid - 3.6} 200 ${upperMid - 1.6} C${204 + width * 0.1} ${upperMid - 3.6} ${right - 5} ${upperMid - 1} ${right} ${cornerY} C${right - 6} ${upperMid + 2.2} 206 ${upperMid + 2.4} 200 ${upperMid + 2.2} C194 ${upperMid + 2.4} ${left + 6} ${upperMid + 2.2} ${left} ${cornerY} Z`,
    lower: `M${left} ${cornerY} C${left + 6} ${gap} ${right - 6} ${gap} ${right} ${cornerY} C${right - 4} ${lowerMid + 2} ${left + 4} ${lowerMid + 2} ${left} ${cornerY} Z`,
    inner: `M${left + 1.2} ${cornerY} C${left + 6} ${upperMid + 1.6} ${right - 6} ${upperMid + 1.6} ${right - 1.2} ${cornerY} C${right - 6} ${gap + 0.6} ${left + 6} ${gap + 0.6} ${left + 1.2} ${cornerY} Z`,
    teethY: upperMid + 1
  };
}

export function InterviewerAvatar({ mode = 'idle', getMouthLevel, className = '' }) {
  const headRef = useRef(null);
  const bodyRef = useRef(null);
  const upperLipRef = useRef(null);
  const lowerLipRef = useRef(null);
  const innerMouthRef = useRef(null);
  const mouthClipRef = useRef(null);
  const teethRef = useRef(null);
  const leftEyeRef = useRef(null);
  const rightEyeRef = useRef(null);
  const leftIrisRef = useRef(null);
  const rightIrisRef = useRef(null);
  const leftLidRef = useRef(null);
  const rightLidRef = useRef(null);
  const browsRef = useRef(null);
  const modeRef = useRef(mode);
  const getLevelRef = useRef(getMouthLevel);

  modeRef.current = mode;
  getLevelRef.current = getMouthLevel;

  useEffect(() => {
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let mouthOpen = 0;
    let smile = 0.35;
    let gazeX = 0;
    let gazeY = 0;
    let brow = 0;
    let nextBlinkAt = performance.now() + 2000;
    let blinkStartedAt = -1;
    let nextGlanceAt = performance.now() + 3000;
    let glanceTarget = { x: 0, y: 0 };
    let nodUntil = 0;
    let nextNodAt = performance.now() + 5000;

    const tick = (now) => {
      const currentMode = modeRef.current;
      const t = now / 1000;

      // Mouth: follow the voice level with a fast attack and slower release.
      const target = currentMode === 'speaking' ? Math.max(0, Math.min(1, getLevelRef.current?.() || 0)) : 0;
      mouthOpen += (target - mouthOpen) * (target > mouthOpen ? 0.55 : 0.25);
      const smileTarget = currentMode === 'listening' ? 0.7 : currentMode === 'thinking' ? 0.2 : 0.42;
      smile += (smileTarget - smile) * 0.05;
      const paths = mouthPaths(mouthOpen, smile);
      upperLipRef.current?.setAttribute('d', paths.upper);
      lowerLipRef.current?.setAttribute('d', paths.lower);
      innerMouthRef.current?.setAttribute('d', paths.inner);
      mouthClipRef.current?.setAttribute('d', paths.inner);
      teethRef.current?.setAttribute('y', String(paths.teethY));

      // Blinks every 2.5-6s, ~150ms long; occasionally a double blink.
      // The eyelid (skin) slides down over the eye instead of squashing it.
      let closed = 0;
      if (blinkStartedAt < 0 && now >= nextBlinkAt) blinkStartedAt = now;
      if (blinkStartedAt >= 0) {
        const p = (now - blinkStartedAt) / 150;
        if (p >= 1) {
          blinkStartedAt = -1;
          nextBlinkAt = now + (Math.random() < 0.15 ? 220 : 2500 + Math.random() * 3500);
        } else {
          closed = 1 - Math.abs(1 - p * 2);
        }
      }
      // Eyes narrow slightly with a smile, as real ones do.
      const lidDrop = Math.max(closed, smile * 0.12);
      const lidTransform = (cx) => `translate(${cx} 153) scale(1 ${0.02 + lidDrop * 0.98}) translate(${-cx} -153)`;
      leftLidRef.current?.setAttribute('transform', lidTransform(174));
      rightLidRef.current?.setAttribute('transform', lidTransform(226));
      const squash = (cx) => `translate(${cx} 160) scale(1 ${1 - closed * 0.35}) translate(${-cx} -160)`;
      leftEyeRef.current?.setAttribute('transform', squash(174));
      rightEyeRef.current?.setAttribute('transform', squash(226));

      // Gaze: steady eye contact, with brief natural glances; looks up/aside when thinking.
      if (now >= nextGlanceAt) {
        const glancing = currentMode === 'thinking' || Math.random() < 0.3;
        glanceTarget = glancing
          ? currentMode === 'thinking'
            ? { x: 2, y: -1.6 }
            : { x: (Math.random() - 0.5) * 2.6, y: (Math.random() - 0.5) * 1.2 }
          : { x: 0, y: 0 };
        nextGlanceAt = now + (glancing ? 700 + Math.random() * 600 : 2500 + Math.random() * 3000);
      }
      gazeX += (glanceTarget.x - gazeX) * 0.15;
      gazeY += (glanceTarget.y - gazeY) * 0.15;
      const irisTransform = `translate(${gazeX} ${gazeY})`;
      leftIrisRef.current?.setAttribute('transform', irisTransform);
      rightIrisRef.current?.setAttribute('transform', irisTransform);

      // Brows lift slightly with emphasis while speaking and when attentive.
      const browTarget = currentMode === 'speaking' ? mouthOpen * 2 : currentMode === 'listening' ? 0.9 : 0;
      brow += (browTarget - brow) * 0.12;
      browsRef.current?.setAttribute('transform', `translate(0 ${-brow})`);

      // Head: very small idle sway, a gentle tilt while listening, and
      // occasional acknowledging nods. Kept subtle so it never distracts.
      if (!reduceMotion) {
        if (currentMode === 'listening' && now >= nextNodAt) {
          nodUntil = now + 700;
          nextNodAt = now + 4500 + Math.random() * 4000;
        }
        const nod = now < nodUntil ? Math.sin(((nodUntil - now) / 700) * Math.PI) * 2 : 0;
        const tilt =
          (currentMode === 'listening' ? 1.8 : 0) +
          Math.sin(t * 0.6) * 0.7 +
          (currentMode === 'speaking' ? Math.sin(t * 1.7) * 0.7 : 0);
        const dx = Math.sin(t * 0.45) * 1;
        const dy = Math.sin(t * 0.9) * 0.5 + nod;
        headRef.current?.setAttribute('transform', `translate(${dx} ${dy}) rotate(${tilt} 200 268)`);
        bodyRef.current?.setAttribute('transform', `translate(0 ${Math.sin(t * 1.3) * 0.7})`);
      }

      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  const initialMouth = mouthPaths(0, 0.42);

  const eye = (cx, side, eyeRef, irisRef, lidRef) => (
    <g>
      {/* Socket shading */}
      <ellipse cx={cx} cy="157" rx="17" ry="10" fill={SKIN_SHADE} opacity="0.28" />
      <g ref={eyeRef}>
        <path
          d={`M${cx - 12} 160 C${cx - 7} 153.5 ${cx + 6} 152.5 ${cx + 12} 159.5 C${cx + 6} 165 ${cx - 6} 166 ${cx - 12} 160 Z`}
          fill="url(#gi-av-sclera)"
        />
        <clipPath id={`gi-av-eyeclip-${side}`}>
          <path d={`M${cx - 12} 160 C${cx - 7} 153.5 ${cx + 6} 152.5 ${cx + 12} 159.5 C${cx + 6} 165 ${cx - 6} 166 ${cx - 12} 160 Z`} />
        </clipPath>
        <g clipPath={`url(#gi-av-eyeclip-${side})`}>
          <g ref={irisRef}>
            <circle cx={cx} cy="159.4" r="5.6" fill="url(#gi-av-iris)" />
            <circle cx={cx} cy="159.4" r="5.6" fill="none" stroke="#24160f" strokeWidth="0.9" opacity="0.8" />
            <circle cx={cx} cy="159.4" r="2.4" fill="#0d0907" />
            <circle cx={cx + 1.8} cy="157.6" r="1.25" fill="#fff" opacity="0.95" />
            <circle cx={cx - 1.6} cy="161" r="0.6" fill="#fff" opacity="0.5" />
          </g>
          {/* Shadow cast by the upper lid */}
          <path d={`M${cx - 12} 160 C${cx - 7} 153.5 ${cx + 6} 152.5 ${cx + 12} 159.5 L${cx + 12} 156 L${cx - 12} 156 Z`} fill="#3b2418" opacity="0.18" />
        </g>
        {/* Upper lash line (thicker toward the outer corner) */}
        <path
          d={
            side === 'l'
              ? `M${cx - 12.5} 160.2 C${cx - 7} 152.8 ${cx + 6} 151.6 ${cx + 13} 158.4 L${cx + 14.5} 156.6 C${cx + 7} 150 ${cx - 7} 150.6 ${cx - 12.5} 160.2 Z`
              : `M${cx + 12.5} 160.2 C${cx + 7} 152.8 ${cx - 6} 151.6 ${cx - 13} 158.4 L${cx - 14.5} 156.6 C${cx - 7} 150 ${cx + 7} 150.6 ${cx + 12.5} 160.2 Z`
          }
          fill="#1a110d"
        />
        {/* Lower lid line */}
        <path d={`M${cx - 10} 162.5 C${cx - 4} 166.4 ${cx + 5} 166 ${cx + 11} 161.4`} stroke={SKIN_DEEP} strokeWidth="0.8" fill="none" opacity="0.45" />
      </g>
      {/* Upper eyelid crease */}
      <path d={`M${cx - 12} 155.5 C${cx - 6} 149 ${cx + 6} 148.4 ${cx + 12.5} 154.5`} stroke={SKIN_DEEP} strokeWidth="1" fill="none" opacity="0.4" />
      {/* Eyelid used for blinking: skin that slides down over the eye */}
      <path
        ref={lidRef}
        d={`M${cx - 13.5} 153 L${cx + 13.5} 153 L${cx + 13.5} 161 C${cx + 6} 166.5 ${cx - 6} 167 ${cx - 13.5} 161 Z`}
        fill="url(#gi-av-lid)"
        transform={`translate(${cx} 153) scale(1 0.02) translate(${-cx} -153)`}
      />
    </g>
  );

  return (
    <svg
      viewBox="40 30 320 370"
      preserveAspectRatio="xMidYMax meet"
      className={className}
      style={{ overflow: 'visible' }}
      role="img"
      aria-label="AI interviewer"
    >
      <defs>
        <radialGradient id="gi-av-skin" cx="46%" cy="40%" r="62%">
          <stop offset="0%" stopColor={SKIN_LIGHT} />
          <stop offset="55%" stopColor={SKIN} />
          <stop offset="88%" stopColor={SKIN_SHADE} />
          <stop offset="100%" stopColor={SKIN_DEEP} />
        </radialGradient>
        <linearGradient id="gi-av-neck" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={SKIN_DEEP} />
          <stop offset="40%" stopColor={SKIN_SHADE} />
          <stop offset="100%" stopColor={SKIN} />
        </linearGradient>
        <linearGradient id="gi-av-lid" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={SKIN_SHADE} />
          <stop offset="100%" stopColor={SKIN} />
        </linearGradient>
        <radialGradient id="gi-av-sclera" cx="50%" cy="45%" r="60%">
          <stop offset="0%" stopColor="#fbf8f4" />
          <stop offset="75%" stopColor="#ece3dc" />
          <stop offset="100%" stopColor="#cdb7ab" />
        </radialGradient>
        <radialGradient id="gi-av-iris" cx="50%" cy="55%" r="55%">
          <stop offset="0%" stopColor="#8a5a36" />
          <stop offset="55%" stopColor="#5b3820" />
          <stop offset="100%" stopColor="#2e1b10" />
        </radialGradient>
        <linearGradient id="gi-av-hair" x1="0" y1="0" x2="0.6" y2="1">
          <stop offset="0%" stopColor={HAIR_LIGHT} />
          <stop offset="35%" stopColor={HAIR} />
          <stop offset="100%" stopColor={HAIR_DARK} />
        </linearGradient>
        <linearGradient id="gi-av-hair-back" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={HAIR} />
          <stop offset="100%" stopColor="#120c0a" />
        </linearGradient>
        <linearGradient id="gi-av-blazer" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#33476b" />
          <stop offset="50%" stopColor="#243552" />
          <stop offset="100%" stopColor="#151f33" />
        </linearGradient>
        <linearGradient id="gi-av-lapel" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2b3e60" />
          <stop offset="100%" stopColor="#1a263e" />
        </linearGradient>
        <linearGradient id="gi-av-blouse" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f7f8fa" />
          <stop offset="100%" stopColor="#d9dee6" />
        </linearGradient>
        <linearGradient id="gi-av-lip" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={LIP} />
          <stop offset="100%" stopColor={LIP_DARK} />
        </linearGradient>
        <radialGradient id="gi-av-cheek" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#d9786f" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#d9786f" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="gi-av-highlight" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fff3e8" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#fff3e8" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="gi-av-side-shade" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={SKIN_DEEP} stopOpacity="0.55" />
          <stop offset="22%" stopColor={SKIN_DEEP} stopOpacity="0" />
          <stop offset="80%" stopColor={SKIN_DEEP} stopOpacity="0" />
          <stop offset="100%" stopColor={SKIN_DEEP} stopOpacity="0.45" />
        </linearGradient>
        <clipPath id="gi-av-mouthclip">
          <path ref={mouthClipRef} d={initialMouth.inner} />
        </clipPath>
        <clipPath id="gi-av-faceclip">
          <path d="M144 150 C144 104 170 82 200 82 C230 82 256 104 256 150 C256 178 253 198 246 216 C238 236 225 250 213 256 C207 259 203 260 200 260 C197 260 193 259 187 256 C175 250 162 236 154 216 C147 198 144 178 144 150 Z" />
        </clipPath>
      </defs>

      <g ref={bodyRef}>
        {/* Blazer */}
        <path d="M-6 402 C-2 356 22 330 80 316 C116 308 144 303 158 298 L242 298 C256 303 284 308 320 316 C378 330 402 356 406 402 Z" fill="url(#gi-av-blazer)" />
        {/* Shoulder seams and sleeve folds */}
        <path d="M64 322 C80 344 90 372 94 402" stroke="#0f1726" strokeWidth="2" fill="none" opacity="0.35" />
        <path d="M336 322 C320 344 310 372 306 402" stroke="#0f1726" strokeWidth="2" fill="none" opacity="0.35" />
        <path d="M30 336 C70 318 124 308 160 302" stroke="#4a6189" strokeWidth="1.5" fill="none" opacity="0.35" />
        <path d="M370 336 C330 318 276 308 240 302" stroke="#4a6189" strokeWidth="1.5" fill="none" opacity="0.35" />

        {/* Blouse */}
        <path d="M160 298 L200 380 L240 298 Z" fill="url(#gi-av-blouse)" />
        {/* Blouse collar */}
        <path d="M168 302 L200 336 L184 344 L160 308 Z" fill="#ffffff" />
        <path d="M232 302 L200 336 L216 344 L240 308 Z" fill="#eef1f5" />
        <path d="M200 336 L200 380" stroke="#c3cad6" strokeWidth="1" />
        <circle cx="200" cy="352" r="1.6" fill="#c3cad6" />
        <circle cx="200" cy="370" r="1.6" fill="#c3cad6" />

        {/* Notched lapels */}
        <path d="M156 300 L200 386 L184 402 L134 402 C140 370 146 330 156 300 Z" fill="url(#gi-av-lapel)" />
        <path d="M156 300 L166 336 L150 342 Z" fill="#1c2943" />
        <path d="M244 300 L200 386 L216 402 L266 402 C260 370 254 330 244 300 Z" fill="url(#gi-av-lapel)" />
        <path d="M244 300 L234 336 L250 342 Z" fill="#1c2943" />
        <path d="M156 300 L200 386" stroke="#46608c" strokeWidth="1.2" opacity="0.55" />
        <path d="M244 300 L200 386" stroke="#0e1524" strokeWidth="1.2" opacity="0.6" />
        {/* Small lapel pin */}
        <circle cx="236" cy="352" r="3" fill="#c9a861" />
        <circle cx="235.2" cy="351.2" r="1" fill="#f3e2b4" />

        {/* Neck */}
        <path d="M181 236 C182 260 180 284 177 300 Q200 318 223 300 C220 284 218 260 219 236 Z" fill="url(#gi-av-neck)" />
        <path d="M180 248 C188 268 212 268 220 248 L220 236 L180 236 Z" fill={SKIN_DEEP} opacity="0.4" />
        {/* Fine necklace */}
        <path d="M180 296 Q200 314 220 296" stroke="#d8c08a" strokeWidth="0.9" fill="none" />
        <circle cx="200" cy="306.5" r="1.8" fill="#e9d6a3" />
      </g>

      <g ref={headRef}>
        {/* Hair behind the head */}
        <path
          d="M124 176 C112 102 156 60 204 60 C256 62 292 102 280 180 C276 222 282 262 288 290 C290 302 288 312 280 320 C262 314 246 304 236 290 C232 284 230 280 229 276 C228 272 222 262 214 258 L186 258 C178 262 173 270 171 276 C164 296 154 306 138 314 C130 318 124 320 120 320 C112 312 110 302 112 290 C118 262 124 222 124 176 Z"
          fill="url(#gi-av-hair-back)"
        />

        {/* Ears */}
        <path d="M146 160 C136 154 132 166 134 178 C136 190 142 196 150 194 Z" fill={SKIN_SHADE} />
        <path d="M144 166 C140 168 140 178 144 186" stroke={SKIN_DEEP} strokeWidth="1.2" fill="none" opacity="0.6" />
        <path d="M254 160 C264 154 268 166 266 178 C264 190 258 196 250 194 Z" fill={SKIN_SHADE} />
        <path d="M256 166 C260 168 260 178 256 186" stroke={SKIN_DEEP} strokeWidth="1.2" fill="none" opacity="0.6" />
        {/* Pearl earrings */}
        <circle cx="140" cy="197" r="2.8" fill="#f4efe6" />
        <circle cx="139.2" cy="196.2" r="0.9" fill="#fff" />
        <circle cx="260" cy="197" r="2.8" fill="#f4efe6" />
        <circle cx="259.2" cy="196.2" r="0.9" fill="#fff" />

        {/* Face */}
        <path
          d="M144 150 C144 104 170 82 200 82 C230 82 256 104 256 150 C256 178 253 198 246 216 C238 236 225 250 213 256 C207 259 203 260 200 260 C197 260 193 259 187 256 C175 250 162 236 154 216 C147 198 144 178 144 150 Z"
          fill="url(#gi-av-skin)"
        />
        <g clipPath="url(#gi-av-faceclip)">
          {/* Side shading gives the face volume */}
          <rect x="144" y="82" width="112" height="190" fill="url(#gi-av-side-shade)" />
          {/* Jaw and chin shading */}
          <path d="M154 214 C164 238 184 254 200 256 C216 254 236 238 246 214 C244 242 226 262 200 263 C174 262 156 242 154 214 Z" fill={SKIN_DEEP} opacity="0.22" />
          {/* Hairline shadow on the forehead */}
          <path d="M144 132 C160 104 186 98 204 100 C230 102 250 118 256 136 L256 82 L144 82 Z" fill={SKIN_DEEP} opacity="0.3" />
          {/* Cheekbone highlights and blush */}
          <ellipse cx="167" cy="192" rx="15" ry="9" fill="url(#gi-av-cheek)" opacity="0.7" />
          <ellipse cx="233" cy="192" rx="15" ry="9" fill="url(#gi-av-cheek)" opacity="0.7" />
          <ellipse cx="172" cy="180" rx="11" ry="5" fill="url(#gi-av-highlight)" opacity="0.5" />
          <ellipse cx="228" cy="180" rx="11" ry="5" fill="url(#gi-av-highlight)" opacity="0.5" />
          <ellipse cx="204" cy="128" rx="20" ry="9" fill="url(#gi-av-highlight)" opacity="0.45" />
          <ellipse cx="200" cy="247" rx="8" ry="4" fill="url(#gi-av-highlight)" opacity="0.4" />
        </g>

        {/* Eyes */}
        {eye(174, 'l', leftEyeRef, leftIrisRef, leftLidRef)}
        {eye(226, 'r', rightEyeRef, rightIrisRef, rightLidRef)}

        {/* Brows: tapered, shaped */}
        <g ref={browsRef}>
          <path d="M157 146 C163 139 176 136.5 188 140.5 C189 141 189 143 187.5 143 C177 141 166 142.5 158.5 147.5 Z" fill={HAIR} />
          <path d="M243 146 C237 139 224 136.5 212 140.5 C211 141 211 143 212.5 143 C223 141 234 142.5 241.5 147.5 Z" fill={HAIR} />
        </g>

        {/* Nose: bridge shadow, highlight, tip and nostrils */}
        <path d="M194 160 C193 172 191 184 188 192 C192 190 195 182 196 170 C196.5 166 196 162 194 160 Z" fill={SKIN_DEEP} opacity="0.16" />
        <path d="M201.5 164 C202.5 174 202.5 183 201.5 190" stroke="#fbe1cc" strokeWidth="3" fill="none" opacity="0.22" strokeLinecap="round" />
        <ellipse cx="200.5" cy="196" rx="6" ry="4" fill="url(#gi-av-highlight)" />
        <path d="M189 196.5 C190.5 200.5 195 202 200 201.6 C205 202 209.5 200.5 211 196.5" stroke={SKIN_DEEP} strokeWidth="1.2" fill="none" opacity="0.38" strokeLinecap="round" />
        <ellipse cx="194.5" cy="199.5" rx="2.6" ry="1.4" fill="#5e3426" opacity="0.55" />
        <ellipse cx="205.5" cy="199.5" rx="2.6" ry="1.4" fill="#5e3426" opacity="0.55" />
        {/* Philtrum */}
        <path d="M198 205 C198.5 209 198.5 212 199 214.5 M202 205 C201.5 209 201.5 212 201 214.5" stroke={SKIN_DEEP} strokeWidth="0.8" fill="none" opacity="0.14" />

        {/* Mouth */}
        <path ref={innerMouthRef} d={initialMouth.inner} fill="#3d1417" />
        <g clipPath="url(#gi-av-mouthclip)">
          <rect ref={teethRef} x="186" y={initialMouth.teethY} width="28" height="5" rx="1.5" fill="#f1ece4" />
        </g>
        <path ref={upperLipRef} d={initialMouth.upper} fill="url(#gi-av-lip)" />
        <path ref={lowerLipRef} d={initialMouth.lower} fill={LIP} />
        <ellipse cx="200" cy="229.5" rx="6" ry="1.6" fill="#ffd9d0" opacity="0.35" />
        {/* Shadow under the lower lip */}
        <ellipse cx="200" cy="236" rx="9" ry="2.6" fill={SKIN_DEEP} opacity="0.22" />

        {/* Front hair: side part with a soft sweep framing the face */}
        <path
          d="M182 80 C150 84 136 112 138 150 C139 178 141 210 148 240 C152 258 160 272 170 282 C158 256 152 222 153 190 C154 160 158 132 170 112 C176 102 180 92 182 80 Z"
          fill="url(#gi-av-hair)"
        />
        <path
          d="M180 80 C220 70 270 92 266 160 C264 196 260 232 254 264 C248 274 240 280 232 284 C244 254 248 220 247 190 C246 160 240 136 226 120 C212 106 192 100 180 80 Z"
          fill="url(#gi-av-hair)"
        />
        {/* Fringe sweeping across the forehead */}
        <path
          d="M180 80 C196 96 220 104 238 118 C248 126 254 138 256 150 C262 112 244 82 206 78 C196 77 186 78 180 80 Z"
          fill={HAIR}
        />
        {/* Strand texture */}
        <g fill="none" strokeLinecap="round" opacity="0.5">
          <path d="M184 84 C206 96 232 108 248 132" stroke={HAIR_LIGHT} strokeWidth="1.2" />
          <path d="M190 82 C214 90 240 104 254 140" stroke={HAIR_LIGHT} strokeWidth="0.9" />
          <path d="M176 86 C160 104 150 130 148 170" stroke={HAIR_LIGHT} strokeWidth="1" />
          <path d="M170 90 C156 112 146 150 150 210" stroke={HAIR_LIGHT} strokeWidth="0.8" />
          <path d="M236 110 C252 136 256 180 250 240" stroke={HAIR_LIGHT} strokeWidth="0.9" />
          <path d="M226 96 C250 110 262 150 258 210" stroke={HAIR_LIGHT} strokeWidth="0.8" />
        </g>
        {/* Part line */}
        <path d="M181 79 C179 72 182 66 186 63" stroke={SKIN_SHADE} strokeWidth="1.2" fill="none" opacity="0.7" />
      </g>
    </svg>
  );
}

/**
 * Soft-focus office behind the interviewer (window light, shelves, a plant),
 * drawn low-contrast so it reads like a shallow depth-of-field video call.
 * It fills its container; it is static, so it costs nothing per frame.
 */
export function InterviewerBackdrop({ className = '' }) {
  return (
    <svg className={className} viewBox="0 0 800 500" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="gi-bd-wall" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#5d6673" />
          <stop offset="55%" stopColor="#434b57" />
          <stop offset="100%" stopColor="#2c323b" />
        </linearGradient>
        <linearGradient id="gi-bd-window" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#c9d8e6" />
          <stop offset="60%" stopColor="#a5b8cb" />
          <stop offset="100%" stopColor="#7f93a8" />
        </linearGradient>
        <radialGradient id="gi-bd-light" cx="78%" cy="25%" r="60%">
          <stop offset="0%" stopColor="#fff6e5" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#fff6e5" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="gi-bd-vignette" cx="50%" cy="45%" r="75%">
          <stop offset="55%" stopColor="#000" stopOpacity="0" />
          <stop offset="100%" stopColor="#000" stopOpacity="0.5" />
        </radialGradient>
        <filter id="gi-bd-blur" x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>
      <rect width="800" height="500" fill="url(#gi-bd-wall)" />
      <g filter="url(#gi-bd-blur)">
        {/* Window with city light */}
        <rect x="520" y="40" width="240" height="300" rx="6" fill="url(#gi-bd-window)" opacity="0.85" />
        <rect x="560" y="210" width="34" height="130" fill="#7b8ea3" opacity="0.6" />
        <rect x="604" y="170" width="44" height="170" fill="#6f8399" opacity="0.6" />
        <rect x="660" y="230" width="30" height="110" fill="#7b8ea3" opacity="0.55" />
        <rect x="700" y="190" width="40" height="150" fill="#687c92" opacity="0.6" />
        <rect x="636" y="40" width="8" height="300" fill="#3a414b" opacity="0.8" />
        <rect x="520" y="186" width="240" height="7" fill="#3a414b" opacity="0.8" />
        {/* Bookshelf */}
        <rect x="30" y="70" width="210" height="330" fill="#3a3027" opacity="0.9" />
        {[110, 190, 270].map((y) => (
          <rect key={y} x="30" y={y} width="210" height="8" fill="#55473a" />
        ))}
        {[
          [42, 78, 14, '#7a4a3a'], [58, 84, 12, '#3f5a72'], [72, 76, 16, '#8a7a52'], [92, 86, 10, '#5b6b4a'],
          [106, 80, 14, '#6c3f45'], [126, 88, 18, '#4c4f63'], [150, 82, 12, '#8b6b4a'],
          [44, 158, 18, '#4a5d6e'], [66, 152, 12, '#7c5a3c'], [82, 160, 14, '#5d4a63'], [100, 156, 16, '#6f6a4a'],
          [124, 150, 12, '#3f5a52'], [140, 158, 18, '#7a4a3a'],
          [44, 236, 14, '#6f5a3c'], [62, 230, 16, '#3f4f6b'], [84, 240, 12, '#7a5a5a'], [100, 234, 18, '#55604a']
        ].map(([x, y, w, c]) => (
          <rect key={`${x}-${y}`} x={x} y={y} width={w} height={(y < 110 ? 110 : y < 190 ? 190 : 270) - y} fill={c} opacity="0.85" />
        ))}
        <rect x="186" y="236" width="40" height="34" rx="4" fill="#9a8a72" opacity="0.6" />
        {/* Plant */}
        <ellipse cx="300" cy="330" rx="46" ry="70" fill="#2f4a36" opacity="0.8" />
        <ellipse cx="270" cy="300" rx="28" ry="50" fill="#3d5e44" opacity="0.7" />
        <ellipse cx="330" cy="296" rx="26" ry="44" fill="#365640" opacity="0.7" />
        <rect x="276" y="380" width="48" height="60" rx="6" fill="#6b5b4b" />
        {/* Desk edge */}
        <rect x="0" y="440" width="800" height="60" fill="#2a2520" />
      </g>
      <rect width="800" height="500" fill="url(#gi-bd-light)" />
      <rect width="800" height="500" fill="url(#gi-bd-vignette)" />
    </svg>
  );
}

/** Static fallback so a rendering failure never takes the interview screen down. */
export class AvatarBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="flex h-40 w-40 items-center justify-center rounded-full bg-gradient-to-br from-brand-400 to-brand-600 text-4xl font-bold text-white">
          AI
        </div>
      );
    }
    return this.props.children;
  }
}
