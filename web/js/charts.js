// SVG charts for RAIO. Every chart has a crosshair that follows the mouse over the whole plot (no tiny targets),
// a tooltip listing the values at that moment, drag-to-zoom on time axes (double-click resets) and click-to-pick.
const NS = 'http://www.w3.org/2000/svg';

export function fmt(n) {
  if (n == null || Number.isNaN(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace(/\.?0+$/, '') + 'M';
  if (a >= 1e4) return (n / 1e3).toFixed(a >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'K';
  return Math.round(n).toLocaleString('en-US');
}

const DAY = 864e5;
export function fmtTime(ms, span) {
  const d = new Date(ms);
  if (span <= 2 * DAY) return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (span <= 120 * DAY) return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
}
export function fmtWhen(ms, stepMs) {
  const d = new Date(ms);
  const date = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  return stepMs && stepMs < DAY ? `${date}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : date;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

let tip;
function showTip(cx, cy, html) {
  if (!tip) { tip = document.createElement('div'); tip.className = 'chart-tip'; document.body.append(tip); }
  tip.innerHTML = html; tip.hidden = false;
  const x = cx + 16 + tip.offsetWidth > window.innerWidth ? cx - 16 - tip.offsetWidth : cx + 16;
  tip.style.left = `${Math.max(4, x)}px`; tip.style.top = `${Math.max(4, cy - tip.offsetHeight - 10)}px`;
}
export function hideTip() { if (tip) tip.hidden = true; }

function el(name, attrs = {}, text) {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
}

// A plot frame: axes, gridlines, crosshair, hover layer and drag-to-zoom.
function frame(host, { height, x0, x1, yMax, xTick, padL = 52, log = false }) {
  host.innerHTML = '';
  const W = Math.max(280, host.clientWidth || 600), H = height, padB = 24, padT = 10, padR = 10;
  const s = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart' });
  s.style.height = `${H}px`;
  // log scale: 0, 10, 100, 1K … so a 10M video and a 20K video both stay readable
  const ym = log ? Math.max(10, yMax) * 1.4 : niceMax(yMax);    // log: a little headroom above the biggest value
  const X = (x) => padL + ((x - x0) / (x1 - x0 || 1)) * (W - padL - padR);
  const L = (y) => Math.log10(1 + Math.max(0, y)) / Math.log10(1 + ym);
  const Y = log ? (y) => padT + (1 - L(y)) * (H - padT - padB) : (y) => padT + (1 - y / ym) * (H - padT - padB);
  const Xinv = (px) => x0 + ((px - padL) / (W - padL - padR)) * (x1 - x0);
  const decades = Math.floor(Math.log10(ym));
  const step = Math.max(1, Math.ceil(decades / 6));
  const ticks = log ? [0, ...Array.from({ length: decades }, (_, i) => 10 ** (i + 1)).filter((_, i) => (decades - 1 - i) % step === 0)]
    : [0, 1, 2, 3, 4].map((i) => (ym * i) / 4);
  for (const v of ticks) {
    const y = Y(v);
    s.append(el('line', { x1: padL, x2: W - padR, y1: y, y2: y, class: 'grid-line' }));
    s.append(el('text', { x: padL - 8, y: y + 4, 'text-anchor': 'end' }, fmt(v)));
  }
  const nT = Math.max(2, Math.min(8, Math.floor((W - padL) / 110)));
  for (let i = 0; i <= nT; i++) {
    const xv = x0 + ((x1 - x0) * i) / nT;
    s.append(el('text', { x: X(xv), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === nT ? 'end' : 'middle' }, xTick(xv)));
  }
  const data = el('g'); s.append(data);
  const cross = el('line', { y1: padT, y2: H - padB, class: 'crosshair' }); cross.style.display = 'none'; s.append(cross);
  const sel = el('rect', { y: padT, height: H - padT - padB, class: 'brush' }); sel.style.display = 'none'; s.append(sel);
  const hit = el('rect', { x: padL, y: padT, width: W - padL - padR, height: H - padT - padB, fill: 'transparent', class: 'hit' });
  s.append(hit);
  host.append(s);
  return { s, data, hit, cross, sel, X, Y, Xinv, W, H, padL, padR, padT, padB, ym };
}

function wireHover(f, { onMove, onLeave, onPick, onZoom }) {
  let drag = null;
  const px = (e) => { const r = f.s.getBoundingClientRect(); return (e.clientX - r.left) * (f.W / r.width); };
  f.hit.addEventListener('pointerdown', (e) => {
    if (!onZoom) return;
    drag = { a: px(e), moved: false }; f.hit.setPointerCapture(e.pointerId);
  });
  f.hit.addEventListener('pointermove', (e) => {
    const x = Math.max(f.padL, Math.min(f.W - f.padR, px(e)));
    if (drag) {
      if (Math.abs(x - drag.a) > 6) drag.moved = true;
      if (drag.moved) { f.sel.style.display = ''; f.sel.setAttribute('x', Math.min(drag.a, x)); f.sel.setAttribute('width', Math.abs(x - drag.a)); }
    }
    const snapped = onMove(f.Xinv(x), e);
    if (snapped != null) { f.cross.style.display = ''; f.cross.setAttribute('x1', snapped); f.cross.setAttribute('x2', snapped); }
  });
  f.hit.addEventListener('pointerup', (e) => {
    const x = Math.max(f.padL, Math.min(f.W - f.padR, px(e)));
    if (drag && drag.moved && onZoom) { const a = f.Xinv(Math.min(drag.a, x)), b = f.Xinv(Math.max(drag.a, x)); f.sel.style.display = 'none'; drag = null; onZoom(a, b); return; }
    drag = null; f.sel.style.display = 'none';
    if (onPick) onPick(f.Xinv(x), e);
  });
  f.hit.addEventListener('pointerleave', () => { f.cross.style.display = 'none'; hideTip(); if (onLeave) onLeave(); });
  f.hit.addEventListener('dblclick', () => { if (onZoom) onZoom(null, null); });
}

// Time bars: buckets [{t0, t1, value, est, coverage, tip}] — the whole column of a bucket is its hover target.
export function timeBars(host, buckets, { height = 240, unit = 'views', onZoom, onPick, stepMs } = {}) {
  if (!buckets.length) { host.innerHTML = '<p class="empty">No data in this range.</p>'; return; }
  const x0 = buckets[0].t0, x1 = buckets[buckets.length - 1].t1, span = x1 - x0;
  const f = frame(host, { height, x0, x1, yMax: Math.max(1, ...buckets.map((b) => b.value || 0)), xTick: (x) => fmtTime(x, span) });
  const rects = buckets.map((b) => {
    const xa = f.X(b.t0), xb = f.X(b.t1), w = Math.max(1, (xb - xa) * 0.78), xm = xa + (xb - xa - w) / 2;
    const v = Math.max(0, b.value || 0), est = Math.min(v, Math.max(0, b.est || 0));
    const g = el('g');
    const meas = v - est;
    if (meas > 0) g.append(el('rect', { x: xm, y: f.Y(meas), width: w, height: f.Y(0) - f.Y(meas), class: 'bar-rect hl', rx: 1.5 }));
    if (est > 0) g.append(el('rect', { x: xm, y: f.Y(v), width: w, height: f.Y(meas) - f.Y(v), class: 'bar-rect est', rx: 1.5 }));
    if (b.coverage === 0 && v === 0) g.append(el('rect', { x: xa, y: f.padT, width: xb - xa, height: f.Y(0) - f.padT, class: 'nodata' }));
    f.data.append(g);
    return { b, g, xa, xb };
  });
  const find = (x) => rects.find((r) => x >= r.b.t0 && x <= r.b.t1) || rects[rects.length - 1];
  wireHover(f, {
    onMove: (x, e) => {
      const r = find(x);
      rects.forEach((q) => q.g.classList.toggle('on', q === r));
      const b = r.b;
      showTip(e.clientX, e.clientY, b.tip || `<b>${fmtWhen(b.t0, stepMs)}</b><br>${fmt(b.value)} ${unit}${b.est ? `<br><span class="muted">${fmt(b.est)} estimated between syncs</span>` : ''}${b.coverage === 0 && !b.value ? '<br><span class="muted">no sync in this span yet</span>' : ''}`);
      return (r.xa + r.xb) / 2;
    },
    onLeave: () => rects.forEach((q) => q.g.classList.remove('on')),
    onPick: onPick && ((x) => onPick(find(x).b)),
    onZoom,
  });
}

// Category bars [{label, value, hl, tip, onClick}] with full-column hover.
export function bars(host, data, { height = 220, unit = 'views' } = {}) {
  if (!data.length) { host.innerHTML = '<p class="empty">No data.</p>'; return; }
  const n = data.length;
  const f = frame(host, { height, x0: 0, x1: n, yMax: Math.max(1, ...data.map((d) => d.value || 0)), xTick: () => '' });
  f.s.querySelectorAll('text').forEach((t) => { if (+t.getAttribute('y') > f.H - 10) t.remove(); });
  const cols = data.map((d, i) => {
    const xa = f.X(i), xb = f.X(i + 1), w = (xb - xa) * 0.72;
    const r = el('rect', { x: xa + (xb - xa - w) / 2, y: f.Y(Math.max(0, d.value || 0)), width: w, height: f.Y(0) - f.Y(Math.max(0, d.value || 0)), class: `bar-rect ${d.hl ? 'hl' : ''}`, rx: 1.5 });
    const g = el('g'); g.append(r); f.data.append(g);
    if (n <= 16 || i % Math.ceil(n / 12) === 0) f.data.append(el('text', { x: (xa + xb) / 2, y: f.H - 6, 'text-anchor': 'middle' }, d.label));
    return { d, g, xa, xb };
  });
  const find = (x) => cols[Math.max(0, Math.min(n - 1, Math.floor(x)))];
  wireHover(f, {
    onMove: (x, e) => { const c = find(x); cols.forEach((q) => q.g.classList.toggle('on', q === c)); showTip(e.clientX, e.clientY, c.d.tip || `${c.d.label}: <b>${fmt(c.d.value)}</b> ${unit}`); return (c.xa + c.xb) / 2; },
    onLeave: () => cols.forEach((q) => q.g.classList.remove('on')),
    onPick: (x) => { const c = find(x); if (c.d.onClick) c.d.onClick(); },
  });
  f.hit.style.cursor = data.some((d) => d.onClick) ? 'pointer' : 'crosshair';
}

function interp(points, x) {
  if (!points.length || x < points[0][0]) return null;
  for (let i = 1; i < points.length; i++) {
    const [a, va] = points[i - 1], [b, vb] = points[i];
    if (x <= b) return va + (vb - va) * ((x - a) / (b - a || 1));
  }
  return null;   // after the last real point: unknown
}

// Lines [{id, name, points: [[x, y]], hl, color}] on a numeric or time x axis. The crosshair reads every series at the
// cursor; a click picks the series closest to the cursor.
export function lines(host, seriesList, { height = 240, xLabel, time = false, x0, x1, onZoom, onPick, yUnit = 'views', log = false } = {}) {
  const all = seriesList.flatMap((s) => s.points);
  if (!all.length) { host.innerHTML = '<p class="empty">No data points in this range.</p>'; return; }
  const lo = x0 ?? Math.min(...all.map((p) => p[0])), hi = x1 ?? Math.max(...all.map((p) => p[0]));
  const span = hi - lo;
  const label = xLabel || (time ? (x) => fmtTime(x, span) : (x) => `${Math.round(x)}`);
  const visible = seriesList.map((s) => ({ ...s, points: s.points.filter((p) => p[0] >= lo - span * 0.02 && p[0] <= hi + span * 0.02) }));
  const f = frame(host, { height, x0: lo, x1: hi || lo + 1, yMax: Math.max(1, ...visible.flatMap((s) => s.points.map((p) => p[1]))), xTick: label, log });
  const ordered = [...visible].sort((a, b) => (a.hl ? 1 : 0) - (b.hl ? 1 : 0));
  const anyHl = visible.some((s) => s.hl);
  for (const s of ordered) {
    if (!s.points.length) continue;
    const strong = s.hl || !anyHl;
    const path = el('path', { d: s.points.map((p, i) => `${i ? 'L' : 'M'}${f.X(p[0]).toFixed(1)},${f.Y(p[1]).toFixed(1)}`).join(''), class: `line ${strong ? '' : 'dim'}` });
    if (s.color) path.style.stroke = s.color;
    f.data.append(path);
    if (strong && s.points.length < 80) for (const p of s.points) {
      const c = el('circle', { cx: f.X(p[0]), cy: f.Y(p[1]), r: 2.6, class: 'pt' });
      if (s.color) c.style.fill = s.color;
      f.data.append(c);
    }
  }
  const dots = el('g'); f.s.insertBefore(dots, f.hit);
  const at = (x) => visible.map((s) => ({ s, v: interp(s.points, x) })).filter((r) => r.v != null);
  wireHover(f, {
    onMove: (x, e) => {
      const rows = at(x).sort((a, b) => b.v - a.v);
      dots.innerHTML = '';
      rows.forEach((r) => { const c = el('circle', { cx: f.X(x), cy: f.Y(r.v), r: 3.5, class: 'pt' }); if (r.s.color) c.style.fill = r.s.color; dots.append(c); });
      const head = time ? fmtWhen(x, span < 3 * DAY ? 1 : DAY) : label(x);
      showTip(e.clientX, e.clientY, `<b>${head}</b>${rows.slice(0, 10).map((r) => `<div class="tip-row"><span class="swatch" style="background:${r.s.color || 'var(--accent)'}"></span><span class="ellipsis" style="max-width:240px">${r.s.name}</span><b>${fmt(r.v)}</b></div>`).join('') || '<br><span class="muted">no data at this point</span>'}`);
      return f.X(x);
    },
    onLeave: () => { dots.innerHTML = ''; },
    onPick: onPick && ((x, e) => {
      const r = f.s.getBoundingClientRect(); const py = (e.clientY - r.top) * (f.H / r.height);
      const best = at(x).sort((a, b) => Math.abs(f.Y(a.v) - py) - Math.abs(f.Y(b.v) - py))[0];
      if (best) onPick(best.s);
    }),
    onZoom,
  });
}

export const PALETTE = ['#4a8ad6', '#e2b257', '#5fc39c', '#f06b82', '#a98ce0', '#5bc4d6', '#d98b5a', '#c9c9cd'];
