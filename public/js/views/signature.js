// Unterschriftenfeld (Finger/Stift/Maus). Speichert Vektor-Striche statt Pixelbild.
const W = 600;
const H = 220;

export function signaturePad(canvas) {
  const ctx = canvas.getContext('2d');
  let strokes = [];
  let current = null;

  const resize = () => {
    const ratio = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.round(rect.width * ratio);
    canvas.height = Math.round(rect.width * (H / W) * ratio);
    canvas.style.height = `${Math.round(rect.width * (H / W))}px`;
    redraw();
  };

  const toPoint = (e) => {
    const r = canvas.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) / r.width) * W), Math.round(((e.clientY - r.top) / r.height) * H)];
  };

  function redraw() {
    const sx = canvas.width / W;
    const sy = canvas.height / H;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Linie für die Unterschrift
    ctx.strokeStyle = '#c7ced8';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(20 * sx, (H - 40) * sy);
    ctx.lineTo((W - 20) * sx, (H - 40) * sy);
    ctx.stroke();
    ctx.strokeStyle = '#1a2b6d';
    ctx.lineWidth = 2.6 * sx;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const line of strokes) {
      ctx.beginPath();
      line.forEach((p, i) => (i ? ctx.lineTo(p[0] * sx, p[1] * sy) : ctx.moveTo(p[0] * sx, p[1] * sy)));
      if (line.length === 1) ctx.lineTo(line[0][0] * sx + 0.5, line[0][1] * sy + 0.5);
      ctx.stroke();
    }
  }

  const down = (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    current = [toPoint(e)];
    strokes.push(current);
    redraw();
  };
  const move = (e) => {
    if (!current) return;
    e.preventDefault();
    const p = toPoint(e);
    const last = current[current.length - 1];
    if (Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) >= 2) {
      current.push(p);
      redraw();
    }
  };
  const up = () => { current = null; };

  canvas.style.touchAction = 'none';
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  window.addEventListener('resize', resize);
  resize();

  return {
    clear() { strokes = []; redraw(); },
    isEmpty() { return strokes.reduce((n, l) => n + l.length, 0) < 8; },
    value() { return { w: W, h: H, strokes }; },
    destroy() { window.removeEventListener('resize', resize); },
  };
}
