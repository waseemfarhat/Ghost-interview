import { useEffect, useRef } from 'react';

/**
 * Photorealistic AI interviewer: animates a single portrait photo in the
 * browser (no video, no server).
 *  - Lip-sync: the jaw region below the lip line is moved down with the voice
 *    level, revealing a shaded mouth interior with upper teeth.
 *  - Blinks: the real upper-eyelid skin is stretched down over each eye.
 *  - Head: subtle sway and breathing, gentle nods while listening.
 *
 * Coordinates below are in the source image's pixels, measured with a
 * 68-point face-landmark model on /avatar/interviewer.jpg. If that image is
 * replaced, re-measure them.
 *
 * `mode`: 'speaking' | 'listening' | 'thinking' | 'idle'
 * `getMouthLevel`: () => 0..1, sampled every frame while speaking.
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
  maxDrop: 7, // px the lower lip drops at full voice level
  eyes: [
    { x: 237.1, y: 154.8, w: 26.2, h: 8.8 },
    { x: 307.1, y: 153.2, w: 26.5, h: 8.9 }
  ],
  pivotX: 274, // head/shoulder rotation pivot (base of the neck)
  pivotY: 330
};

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

const smoothstep = (edge0, edge1, x) => {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

export function PhotoInterviewer({ mode = 'idle', getMouthLevel, className = '', onError }) {
  const canvasRef = useRef(null);
  const modeRef = useRef(mode);
  const getLevelRef = useRef(getMouthLevel);
  const onErrorRef = useRef(onError);
  modeRef.current = mode;
  getLevelRef.current = getMouthLevel;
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

    let mouthOpen = 0;
    let nextBlinkAt = performance.now() + 1800;
    let blinkStartedAt = -1;
    let nodUntil = 0;
    let nextNodAt = performance.now() + 4000;

    const drawMouth = (open) => {
      const { lipY, mouthX, mouthHalfWidth, maxDrop, warpBottom, jawHalfWidth } = FACE;
      const drop = open * maxDrop;
      if (drop < 0.35) return;
      // Stretch the lower face down, column by column: full drop under the
      // mouth, fading smoothly to zero at the jaw outline, and pinned at the
      // neck. No patch edges, so no visible seams.
      const height = warpBottom - lipY;
      const inner = mouthHalfWidth * 0.75;
      for (let x = mouthX - jawHalfWidth; x < mouthX + jawHalfWidth; x += 2) {
        const shift = drop * (1 - smoothstep(inner, jawHalfWidth, Math.abs(x + 1 - mouthX)));
        if (shift < 0.15) continue;
        // The thin band just above the lip line stretches into the gap (so the
        // crease between the lips moves rather than duplicating), and the
        // lower face compresses into the remaining space.
        wctx.drawImage(img, x, lipY - 4, 2, 4, x, lipY - 4, 2, 4 + shift);
        wctx.drawImage(img, x, lipY, 2, height, x, lipY + shift, 2, height - shift);
      }
      // Mouth interior fills the opened gap: a lens reaching the lip corners,
      // so the crease between the lips never shows twice.
      const half = mouthHalfWidth + 2;
      const rx = half * 0.8;
      const ry = drop * 0.5 + 0.6;
      const cy = lipY + drop * 0.5;
      wctx.save();
      wctx.beginPath();
      wctx.moveTo(mouthX - half, lipY - 0.4);
      wctx.bezierCurveTo(mouthX - half * 0.45, lipY - 1.6, mouthX + half * 0.45, lipY - 1.6, mouthX + half, lipY - 0.8);
      wctx.bezierCurveTo(mouthX + half * 0.5, lipY + drop * 1.25, mouthX - half * 0.5, lipY + drop * 1.25, mouthX - half, lipY - 0.4);
      wctx.closePath();
      const cavity = wctx.createRadialGradient(mouthX, cy + ry * 0.4, 0, mouthX, cy, rx);
      cavity.addColorStop(0, '#4a1a1e');
      cavity.addColorStop(0.7, '#2a0c0f');
      cavity.addColorStop(1, '#1a0709');
      wctx.fillStyle = cavity;
      wctx.fill();
      wctx.clip();
      // Upper teeth: a soft, shadowed hint just under the upper lip.
      if (drop > 2.2) {
        const teethH = Math.min((drop - 2.2) * 0.5, 2.6);
        wctx.beginPath();
        wctx.ellipse(mouthX, lipY - 1.2, rx * 0.52, teethH + 1.2, 0, 0, Math.PI);
        const teeth = wctx.createLinearGradient(0, lipY - 1, 0, lipY + teethH);
        teeth.addColorStop(0, 'rgba(214,204,194,0.8)');
        teeth.addColorStop(1, 'rgba(160,140,134,0.25)');
        wctx.fillStyle = teeth;
        wctx.fill();
      }
      // Hint of tongue at the bottom when wide open.
      if (open > 0.45) {
        wctx.beginPath();
        wctx.ellipse(mouthX, cy + ry * 0.95, rx * 0.5, ry * 0.55, 0, Math.PI, Math.PI * 2);
        wctx.fillStyle = `rgba(150,64,70,${(open - 0.45) * 0.9})`;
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
      const target = currentMode === 'speaking' ? Math.max(0, Math.min(1, getLevelRef.current?.() || 0)) : 0;
      mouthOpen += (target - mouthOpen) * (target > mouthOpen ? 0.5 : 0.22);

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

      wctx.clearRect(0, 0, work.width, work.height);
      wctx.drawImage(base, 0, 0);
      drawMouth(mouthOpen);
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
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(work, ox, oy, iw * scale, ih * scale);
    };

    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      if (disposed) return;
      img = image;
      work = makeCanvas(image.naturalWidth, image.naturalHeight);
      wctx = work.getContext('2d');
      lids = buildLids(image);
      // Base frame with softly faded left/right edges (blends into the backdrop).
      base = makeCanvas(image.naturalWidth, image.naturalHeight);
      const bctx = base.getContext('2d');
      bctx.drawImage(image, 0, 0);
      bctx.globalCompositeOperation = 'destination-in';
      const fade = bctx.createLinearGradient(0, 0, image.naturalWidth, 0);
      fade.addColorStop(0, 'rgba(0,0,0,0)');
      fade.addColorStop(0.09, 'rgba(0,0,0,1)');
      fade.addColorStop(0.91, 'rgba(0,0,0,1)');
      fade.addColorStop(1, 'rgba(0,0,0,0)');
      bctx.fillStyle = fade;
      bctx.fillRect(0, 0, image.naturalWidth, image.naturalHeight);
      backdrop = makeCanvas(16, 14);
      backdrop.getContext('2d').drawImage(image, 0, 0, 16, 14);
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
