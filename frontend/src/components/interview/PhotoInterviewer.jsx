import { useEffect, useRef } from 'react';
import { REST, approachShape } from '../../utils/lipsync';

/**
 * Photorealistic AI interviewer: animates a single portrait photo in the
 * browser (no video, no server).
 *  - Lip-sync: real mouth shapes (visemes) - the jaw opens, the lips round
 *    or spread, the upper lip lifts to show teeth, lips press shut for m/b/p -
 *    by warping the photo around the mouth (no seams) and drawing the mouth
 *    interior with teeth.
 *  - Blinks: the real upper-eyelid skin is stretched down over each eye.
 *  - Head: subtle sway and breathing, gentle nods while listening.
 *
 * Coordinates below are in the source image's pixels, measured with a
 * 68-point face-landmark model on /avatar/interviewer.jpg. If that image is
 * replaced, re-measure them.
 *
 * `mode`: 'speaking' | 'listening' | 'thinking' | 'idle'
 * `getMouthShape`: () => { open, spread, upper, teeth } (utils/lipsync.js),
 *   sampled every frame while speaking.
 */
export const INTERVIEWER_PHOTO = '/avatar/interviewer.jpg';

const FACE = {
  focusX: 274, // face centre, kept in view when the stage is cropped
  focusY: 190,
  lipY: 228.6, // line between the closed lips
  mouthX: 274,
  mouthHalfWidth: 27,
  warpBottom: 330, // below the chin: the lower face stretches down to here
  jawHalfWidth: 62, // the jaw outline stays fixed at this distance
  maxDrop: 8, // px the lower lip drops for a fully open vowel
  eyes: [
    { x: 237.1, y: 154.8, w: 26.2, h: 8.8 },
    { x: 307.1, y: 153.2, w: 26.5, h: 8.9 }
  ],
  pivotX: 274, // head/shoulder rotation pivot (base of the neck)
  pivotY: 330
};

// Regions repainted every frame (everything else in the frame never changes).
const MOUTH_RECT = (() => {
  const x = Math.floor(FACE.mouthX - FACE.jawHalfWidth - 4);
  const y = Math.floor(FACE.lipY - 16);
  return { x, y, w: Math.ceil(FACE.jawHalfWidth * 2 + 8), h: Math.ceil(FACE.warpBottom - y + 2) };
})();
const EYE_RECTS = FACE.eyes.map((eye) => {
  const x = Math.floor(eye.x - eye.w / 2 - 8);
  const y = Math.floor(eye.y - eye.h / 2 - 10);
  return { x, y, w: Math.ceil(eye.w + 16), h: Math.ceil(eye.h + 16) };
});

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.ceil(w);
  c.height = Math.ceil(h);
  return c;
}

/** Upper-eyelid skin strips used for blinking (cut once when the photo loads). */
function buildLids(img) {
  return FACE.eyes.map((eye) => {
    const w = eye.w + 10;
    const stripTop = eye.y - eye.h / 2 - 8;
    const stripH = 6;
    const c = makeCanvas(w, stripH);
    c.getContext('2d').drawImage(img, eye.x - w / 2, stripTop, w, stripH, 0, 0, w, stripH);
    return { canvas: c, w, stripTop, stripH, eye };
  });
}

/** Horizontal lip scale: rounding pulls the lips in far more than spreading widens them. */
const lipScale = (spread) => 1 + (spread >= 0 ? spread * 0.09 : spread * 0.21);

const smoothstep = (edge0, edge1, x) => {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

export function PhotoInterviewer({ mode = 'idle', getMouthShape, className = '', onError }) {
  const canvasRef = useRef(null);
  const modeRef = useRef(mode);
  const getShapeRef = useRef(getMouthShape);
  const onErrorRef = useRef(onError);
  modeRef.current = mode;
  getShapeRef.current = getMouthShape;
  onErrorRef.current = onError;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let disposed = false;
    let work = null;
    let wctx = null;
    let lids = null;
    let base = null;
    let backdrop = null;
    let img = null;

    // Keep the canvas backing store matched to its on-screen size.
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const { width, height } = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(width * dpr));
      const h = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    observer?.observe(canvas);
    resize();

    const mouth = { ...REST };
    let stage = null;
    let sctx = null;
    let nextBlinkAt = performance.now() + 1800;
    let blinkStartedAt = -1;
    let nodUntil = 0;
    let nextNodAt = performance.now() + 4000;

    // Lip width: each pixel row of the lip area is scaled around the mouth
    // centre (rounded = narrower, spread = wider), fading out above/below the
    // lips and beyond the corners so there are no edges.
    const warpLipWidth = (spread) => {
      const { lipY, mouthX } = FACE;
      const sx = lipScale(spread);
      const top = Math.floor(lipY - 12);
      const bottom = Math.ceil(lipY + 14);
      const corner = 31;
      const outer = 54;
      for (let y = top; y <= bottom; y += 1) {
        const wy =
          y < lipY - 6 ? smoothstep(top, lipY - 6, y) : y > lipY + 8 ? 1 - smoothstep(lipY + 8, bottom, y) : 1;
        const k = 1 + (sx - 1) * wy;
        if (Math.abs(k - 1) < 0.002) continue;
        sctx.drawImage(base, mouthX - corner, y, corner * 2, 1, mouthX - corner * k, y, corner * 2 * k, 1);
        sctx.drawImage(base, mouthX - outer, y, outer - corner, 1, mouthX - outer, y, outer - corner * k, 1);
        sctx.drawImage(base, mouthX + corner, y, outer - corner, 1, mouthX + corner * k, y, outer - corner * k, 1);
      }
    };

    const drawFace = (shape) => {
      const { lipY, mouthX, mouthHalfWidth, maxDrop, warpBottom, jawHalfWidth } = FACE;
      const open = Math.max(0, shape.open);
      const drop = open * maxDrop;
      const lift = Math.max(0, shape.upper) * 1.7 * Math.min(1, open * 3 + 0.25);
      const sx = lipScale(shape.spread);
      const round = Math.max(0, -shape.spread);
      // Rounded lips open only in the middle (a small oval); spread lips open wide.
      const halfOpen = (mouthHalfWidth + 2) * sx * (1 - round * 0.42);

      // 1) Lip width (into `stage`), then 2) the opening (into `work`).
      let src = base;
      if (Math.abs(shape.spread) > 0.03) {
        sctx.drawImage(base, MOUTH_RECT.x, MOUTH_RECT.y, MOUTH_RECT.w, MOUTH_RECT.h, MOUTH_RECT.x, MOUTH_RECT.y, MOUTH_RECT.w, MOUTH_RECT.h);
        warpLipWidth(shape.spread);
        src = stage;
      }
      // Only the mouth area changes: repaint just that region of the frame.
      wctx.drawImage(src, MOUTH_RECT.x, MOUTH_RECT.y, MOUTH_RECT.w, MOUTH_RECT.h, MOUTH_RECT.x, MOUTH_RECT.y, MOUTH_RECT.w, MOUTH_RECT.h);
      if (drop < 0.2 && lift < 0.2) return;

      // Open the mouth column by column: full movement under the lips, fading
      // to nothing at the jaw outline, pinned at the neck - no seams. The upper
      // lip lifts, the band at the lip line stretches into the opening (so the
      // crease moves rather than doubling) and the lower face compresses.
      const height = warpBottom - lipY;
      const inner = halfOpen * 0.7;
      for (let x = mouthX - jawHalfWidth; x < mouthX + jawHalfWidth; x += 2) {
        const w = 1 - smoothstep(inner, jawHalfWidth, Math.abs(x + 1 - mouthX));
        const s = drop * w;
        const u = lift * w;
        if (s < 0.12 && u < 0.12) continue;
        if (u >= 0.12) wctx.drawImage(src, x, lipY - 10, 2, 6, x, lipY - 10, 2, 6 - u);
        wctx.drawImage(src, x, lipY - 4, 2, 4, x, lipY - 4 - u, 2, 4 + u + s);
        wctx.drawImage(src, x, lipY, 2, height, x, lipY + s, 2, height - s);
      }

      // Mouth opening: a lens between the lips, rounder when the lips round.
      const half = halfOpen;
      const gap = drop + lift;
      if (gap < 0.5) return;
      const topY = lipY - lift;
      const bottomY = lipY + drop;
      const cx1 = half * (0.45 + round * 0.3);
      wctx.save();
      wctx.beginPath();
      wctx.moveTo(mouthX - half, lipY - 0.4);
      wctx.bezierCurveTo(mouthX - cx1, topY - 1.2, mouthX + cx1, topY - 1.2, mouthX + half, lipY - 0.8);
      wctx.bezierCurveTo(
        mouthX + cx1,
        bottomY + drop * 0.25 + 0.8,
        mouthX - cx1,
        bottomY + drop * 0.25 + 0.8,
        mouthX - half,
        lipY - 0.4
      );
      wctx.closePath();
      const cy = (topY + bottomY) / 2;
      const cavity = wctx.createRadialGradient(mouthX, cy + gap * 0.2, 0, mouthX, cy, half);
      cavity.addColorStop(0, '#4a1a1e');
      cavity.addColorStop(0.7, '#2a0c0f');
      cavity.addColorStop(1, '#1a0709');
      wctx.fillStyle = cavity;
      wctx.fill();
      wctx.clip();
      // Upper teeth just under the upper lip; more visible for s/f/ee shapes.
      const teethH = Math.min(gap * (0.35 + shape.teeth * 0.3), 3.4);
      if (shape.teeth > 0.05 && teethH > 0.4) {
        wctx.beginPath();
        wctx.ellipse(mouthX, topY - 1.4, half * 0.56, teethH + 1.4, 0, 0, Math.PI);
        const teeth = wctx.createLinearGradient(0, topY - 1.4, 0, topY + teethH);
        teeth.addColorStop(0, `rgba(150,120,112,${0.5 + shape.teeth * 0.3})`); // shadow under the lip
        teeth.addColorStop(0.3, `rgba(236,229,220,${0.62 + shape.teeth * 0.24})`);
        teeth.addColorStop(1, `rgba(214,204,194,${0.45 + shape.teeth * 0.3})`);
        wctx.fillStyle = teeth;
        wctx.fill();
      }
      // Tongue at the bottom when wide open.
      if (open > 0.45) {
        wctx.beginPath();
        wctx.ellipse(mouthX, bottomY + 0.5, half * 0.45, drop * 0.3, 0, Math.PI, Math.PI * 2);
        wctx.fillStyle = `rgba(150,64,70,${Math.min(0.5, (open - 0.45) * 0.9)})`;
        wctx.fill();
      }
      wctx.restore();
    };

    const drawBlink = (closed) => {
      if (closed < 0.02) return;
      for (const lid of lids) {
        const { eye } = lid;
        const xL = eye.x - eye.w / 2 - 2.5;
        const xR = eye.x + eye.w / 2 + 2.5;
        const top = lid.stripTop; // above the lid crease: unchanged skin
        // The lid's lower edge travels from the open upper-lid line down to
        // the lower lid, keeping a natural curve.
        const edge = eye.y - eye.h / 2 - 0.5 + closed * (eye.h + 3.8);
        const curve = (y) => 2 * y - eye.y; // quadratic control for a mid-point y
        wctx.save();
        wctx.beginPath();
        wctx.moveTo(xL, eye.y);
        wctx.quadraticCurveTo(eye.x, curve(top), xR, eye.y);
        wctx.quadraticCurveTo(eye.x, curve(edge), xL, eye.y);
        wctx.closePath();
        wctx.clip();
        // Real eyelid skin, stretched down to the lid edge.
        wctx.drawImage(lid.canvas, eye.x - lid.w / 2, top, lid.w, edge - top + 1.5);
        // Soft shading toward the lid margin.
        const shade = wctx.createLinearGradient(0, top, 0, edge + 1);
        shade.addColorStop(0, 'rgba(70,35,22,0)');
        shade.addColorStop(1, 'rgba(70,35,22,0.22)');
        wctx.fillStyle = shade;
        wctx.fillRect(xL, top, xR - xL, edge - top + 2);
        wctx.restore();
        if (closed > 0.6) {
          // Lashes along the lid margin.
          wctx.save();
          wctx.globalAlpha = Math.min(1, (closed - 0.6) * 2.5) * 0.8;
          wctx.strokeStyle = '#1b110c';
          wctx.lineWidth = 1.3;
          wctx.lineCap = 'round';
          wctx.beginPath();
          wctx.moveTo(xL + 1.5, eye.y + 0.3);
          wctx.quadraticCurveTo(eye.x, curve(edge) - 0.6, xR - 1.5, eye.y - 0.2);
          wctx.stroke();
          wctx.restore();
        }
      }
    };

    const tick = () => {
      const now = performance.now();
      if (disposed) return;
      frame = requestAnimationFrame(tick);
      if (!img || !work || !base) return;
      const currentMode = modeRef.current;
      const t = now / 1000;

      // Mouth follows the voice: fast attack, slower release.
      const target = currentMode === 'speaking' ? getShapeRef.current?.() || REST : REST;
      approachShape(mouth, target);

      // Blink every 2.5-6s (~160ms), occasionally twice.
      let closed = 0;
      if (blinkStartedAt < 0 && now >= nextBlinkAt) blinkStartedAt = now;
      if (blinkStartedAt >= 0) {
        const p = (now - blinkStartedAt) / 160;
        if (p >= 1) {
          blinkStartedAt = -1;
          nextBlinkAt = now + (Math.random() < 0.15 ? 240 : 2500 + Math.random() * 3500);
        } else {
          closed = 1 - Math.abs(1 - p * 2);
        }
      }

      drawFace(mouth);
      for (const r of EYE_RECTS) wctx.drawImage(base, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
      drawBlink(closed);

      // Present like a video call: on narrow (phone) stages the photo covers
      // the frame; on wide stages it is framed by height (head and shoulders)
      // instead of zooming in, with its edges fading into a soft backdrop.
      const cw = canvas.width;
      const ch = canvas.height;
      const iw = img.naturalWidth;
      const ih = img.naturalHeight;
      const scale = Math.min(Math.max(cw / iw, ch / ih) * 1.05, (ch / ih) * 1.12);
      const drawnW = iw * scale;
      let ox = cw / 2 - FACE.focusX * scale;
      if (drawnW >= cw) ox = Math.min(0, Math.max(cw - drawnW, ox));
      let oy = ch * 0.42 - FACE.focusY * scale;
      oy = Math.min(0, Math.max(ch - ih * scale, oy));

      let angle = 0;
      let dy = 0;
      let breathe = 1;
      if (!reduceMotion) {
        if (currentMode === 'listening' && now >= nextNodAt) {
          nodUntil = now + 800;
          nextNodAt = now + 4500 + Math.random() * 4000;
        }
        const nod = now < nodUntil ? Math.sin(((nodUntil - now) / 800) * Math.PI) : 0;
        angle =
          (Math.sin(t * 0.55) * 0.45 +
            (currentMode === 'listening' ? 0.5 : 0) +
            (currentMode === 'speaking' ? Math.sin(t * 1.6) * 0.35 : 0)) *
          (Math.PI / 180);
        dy = (Math.sin(t * 0.8) * 0.6 + nod * 2.2) * scale;
        breathe = 1 + Math.sin(t * 1.25) * 0.0035;
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = true;
      if (drawnW < cw) {
        // Upscaling a tiny copy of the photo gives a smooth, blurred studio
        // backdrop on every browser (no canvas filter support needed).
        const bs = Math.max(cw / backdrop.width, ch / backdrop.height);
        ctx.drawImage(backdrop, (cw - backdrop.width * bs) / 2, (ch - backdrop.height * bs) / 2, backdrop.width * bs, backdrop.height * bs);
      } else {
        ctx.fillStyle = '#26324a';
        ctx.fillRect(0, 0, cw, ch);
      }
      const px = ox + FACE.pivotX * scale;
      const py = oy + FACE.pivotY * scale;
      ctx.translate(px, py + dy);
      ctx.rotate(angle);
      ctx.scale(breathe, breathe);
      ctx.translate(-px, -py);
      ctx.imageSmoothingQuality = 'medium';
      ctx.drawImage(work, ox, oy, iw * scale, ih * scale);
    };

    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      if (disposed) return;
      const iw = image.naturalWidth;
      const ih = image.naturalHeight;
      // Base frame with softly faded left/right edges (blends into the backdrop).
      const nextBase = makeCanvas(iw, ih);
      const bctx = nextBase.getContext('2d');
      bctx.drawImage(image, 0, 0);
      bctx.globalCompositeOperation = 'destination-in';
      const fade = bctx.createLinearGradient(0, 0, iw, 0);
      fade.addColorStop(0, 'rgba(0,0,0,0)');
      fade.addColorStop(0.09, 'rgba(0,0,0,1)');
      fade.addColorStop(0.91, 'rgba(0,0,0,1)');
      fade.addColorStop(1, 'rgba(0,0,0,0)');
      bctx.fillStyle = fade;
      bctx.fillRect(0, 0, iw, ih);
      backdrop = makeCanvas(16, 14);
      backdrop.getContext('2d').drawImage(image, 0, 0, 16, 14);
      lids = buildLids(image);
      // The frame persists between renders; each frame repaints only the
      // mouth and eye regions (much cheaper on phones than full copies).
      work = makeCanvas(iw, ih);
      wctx = work.getContext('2d');
      wctx.drawImage(nextBase, 0, 0);
      stage = makeCanvas(iw, ih);
      sctx = stage.getContext('2d');
      sctx.drawImage(nextBase, 0, 0);
      base = nextBase;
      img = image; // set last: the render loop starts once everything exists
    };
    image.onerror = () => {
      if (!disposed) onErrorRef.current?.();
    };
    image.src = INTERVIEWER_PHOTO;
    frame = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} className={className} role="img" aria-label="AI interviewer" />;
}
