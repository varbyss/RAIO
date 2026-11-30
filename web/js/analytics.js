// Analytics over time. Ranges 24 h / 7 d / 30 d / 90 d / All; drag on any time chart to zoom, double-click to reset.
// Source: the board's stat log (public counts at every resync). RAIO resyncs recent uploads hourly to give the
// 24 h view its resolution; spans between far-apart syncs are drawn lighter as estimates.
import { get, post, cached, esc, h, toast, ago } from './api.js';
import { timeBars, lines, bars, fmt, fmtWhen, PALETTE } from './charts.js';

const thumb = (id) => `/media/sb/thumb/${id}`;
const DAYS = [1, 2, 3, 7, 14, 30];
const RANGES = [['1d', '24 hours'], ['7d', '7 days'], ['30d', '30 days'], ['90d', '90 days'], ['all', 'All time']];
const STEP_WORD = { 3600000: 'hour', 21600000: '6 hours', 86400000: 'day', 604800000: 'week' };
let A = null;

export async function renderAnalytics(view, { nav, setCrumbs }) {
  nav('analytics'); setCrumbs([['Analytics']]);
  A = { range: localStorage.getItem('raio.an.range') || '7d', zoom: null, sel: null, hidden: new Set(), sort: 'gained', dir: -1, kind: 'short', tl: null, vids: null, sum: null };
  view.innerHTML = '';
  const el = h(`<div class="page">
    <div class="spread"><div><h1 class="title" id="an-title">Analytics</h1><p class="lede" id="an-lede"></p></div>
      <div class="range-bar"><div class="seg" role="group" aria-label="Range" id="an-range">${RANGES.map(([k, l]) => `<button data-r="${k}" aria-pressed="${k === A.range}">${l}</button>`).join('')}</div>
        <span class="small muted" id="an-sync"></span><button class="btn small" id="an-sync-now">Sync now</button></div></div>
    <div class="figures" id="an-figs"><div class="fig"><b class="muted">…</b><span>loading analytics</span></div></div>
    <div id="an-err" hidden></div>
    <div class="grid">
      <section class="panel span-12"><div class="panel-head"><h2 class="h2" id="an-g-title">Views gained</h2><span class="small muted">Drag across the chart to zoom · double-click to reset · <span class="swatch" style="background:var(--accent)"></span> measured <span class="swatch" style="background:#3a5a80"></span> estimated between syncs</span></div>
        <p class="zoom-note" id="an-zoom" hidden></p><div id="an-gained"><p class="empty">Loading…</p></div></section>
      <section class="panel span-8 md-12"><div class="panel-head"><h2 class="h2">Videos over time</h2><span class="small muted">top ${8} by views gained in the range · click a line to select it</span>
          <div class="seg" role="group" aria-label="Line values" id="an-lmode"><button data-m="total">Total views</button><button data-m="gained">Gained in range</button></div>
          <div class="seg" role="group" aria-label="Scale" id="an-lscale"><button data-s="log">Log scale</button><button data-s="lin">Linear</button></div></div>
        <div id="an-lines"><p class="empty">Loading…</p></div><div class="legend" id="an-legend"></div></section>
      <section class="panel span-4 md-12"><div class="panel-head"><h2 class="h2">Top in this range</h2><span class="small muted" id="an-top-n"></span></div>
        <div class="table-wrap" style="max-height:420px"><table class="list compact" id="an-top"><tbody><tr><td class="empty">Loading…</td></tr></tbody></table></div></section>
      <section class="panel span-6 md-12"><div class="panel-head"><h2 class="h2">Channel views over time</h2><span class="small muted">sum of every video's last known count</span></div><div id="an-total"><p class="empty">Loading…</p></div></section>
      <section class="panel span-6 md-12"><div class="panel-head"><h2 class="h2" id="an-age-title">Views by age</h2><span class="small muted">days since upload · recent uploads</span></div><div id="an-age"><p class="empty">Loading…</p></div></section>
      <section class="panel span-12"><div class="panel-head"><h2 class="h2" id="an-ret-title">Audience retention</h2><span class="small muted">from YouTube Studio (captured with the extension) · audience % by second</span></div><div id="an-ret"><p class="empty">Loading…</p></div></section>
      <section class="panel span-7 md-12"><div class="panel-head"><h2 class="h2">Same age</h2><span class="small muted">views at day N (from sync points within half a day)</span></div>
        <div class="table-wrap" style="max-height:420px"><table class="list compact" id="an-same"><tbody><tr><td class="empty">Loading…</td></tr></tbody></table></div></section>
      <section class="panel span-5 md-12"><div class="panel-head"><h2 class="h2">Uploads per week</h2><span class="small muted">plan: one a day from 29 Nov</span></div><div id="an-weeks"><p class="empty">Loading…</p></div></section>
      <section class="panel span-12"><div class="panel-head"><h2 class="h2">Every video</h2>
        <div class="row"><div class="seg" role="group" aria-label="Kind" id="an-kind">${[['short', 'Shorts'], ['long', 'Long'], ['all', 'All']].map(([k, l]) => `<button data-k="${k}" aria-pressed="${k === A.kind}">${l}</button>`).join('')}</div>
        <a class="btn small text" id="an-csv" download="raio-videos.csv">Export CSV</a></div></div>
        <div class="table-wrap" style="max-height:70vh"><table class="list" id="an-table"><tbody><tr><td class="empty">Loading…</td></tr></tbody></table></div></section>
    </div></div>`);
  view.append(el);
  A.el = el;
  el.querySelectorAll('#an-range button').forEach((b) => b.onclick = () => {
    A.range = b.dataset.r; A.zoom = null; localStorage.setItem('raio.an.range', A.range);
    el.querySelectorAll('#an-range button').forEach((x) => x.setAttribute('aria-pressed', x === b)); loadRange();
  });
  el.querySelectorAll('#an-kind button').forEach((b) => b.onclick = () => { A.kind = b.dataset.k; el.querySelectorAll('#an-kind button').forEach((x) => x.setAttribute('aria-pressed', x === b)); drawTable(); });
  el.querySelector('#an-sync-now').onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = 'Syncing…';
    try { await post('/api/analytics/sync'); toast('Resyncing recent uploads from YouTube. The charts update when it finishes.'); pollSync(); }
    catch (err) { toast(err.message, true); e.target.disabled = false; e.target.textContent = 'Sync now'; }
  };
  const mine = A;
  // new extension saves and syncs show up without reopening the page
  const live = setInterval(() => {
    if (A !== mine || !document.body.contains(el)) { clearInterval(live); return; }
    if (!document.hidden && !A.zoom) refreshAll(mine);
  }, 20000);
  const ro = new ResizeObserver(() => { if (A === mine && A.vids) { drawRange(); drawStatic(); } });
  ro.observe(el.querySelector('#an-gained'));
  boot(mine, 0);
}

// Load everything; on failure say why and try again (1, 2, 4, 8, 16 s), never leaving empty panels behind.
async function boot(mine, attempt) {
  try {
    const onFresh = () => { if (A === mine) refreshAll(mine); };
    const [sum, vids, tl] = await Promise.all([cached('/api/analytics/summary', onFresh), cached('/api/analytics/videos', onFresh),
      cached(`/api/analytics/timeline?range=${mine.range}`, onFresh)]);
    if (A !== mine) return;                              // the user left or reopened the page meanwhile
    Object.assign(A, { sum, vids, tl });
    showError(null);
    drawRange(); drawStatic();
  } catch (e) {
    if (A !== mine) return;
    const wait = Math.min(16, 2 ** attempt);
    showError(`Couldn't load the analytics data (${e.message}). Trying again in ${wait} s.`, () => boot(mine, 0));
    if (attempt < 6) setTimeout(() => { if (A === mine) boot(mine, attempt + 1); }, wait * 1000);
  }
}

async function refreshAll(mine) {
  try {
    const [sum, vids, tl] = await Promise.all([get('/api/analytics/summary'), get('/api/analytics/videos'), get(`/api/analytics/timeline?range=${mine.range}`)]);
    if (A !== mine) return;
    const changed = JSON.stringify([sum, vids, tl.buckets, tl.lines]) !== JSON.stringify([A.sum, A.vids, A.tl?.buckets, A.tl?.lines]);
    Object.assign(A, { sum, vids, tl });
    if (changed) { drawRange(); drawStatic(); }
  } catch { /* the next refresh or a retry will catch up */ }
}

function showError(msg, retry) {
  const box = A.el.querySelector('#an-err');
  box.hidden = !msg;
  if (!msg) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="panel" style="margin-top:var(--gap);display:flex;gap:14px;align-items:center"><span class="warn-ink">${esc(msg)}</span><button class="btn small" id="an-retry">Retry now</button></div>`;
  box.querySelector('#an-retry').onclick = retry;
}

async function pollSync() {
  const mine = A;
  for (let i = 0; i < 120 && A === mine; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const tl = await get(`/api/analytics/timeline?range=${A.range}`).catch(() => null);
    if (!tl || A !== mine) return;
    if (!tl.sync.running) {
      const btn = A.el.querySelector('#an-sync-now'); btn.disabled = false; btn.textContent = 'Sync now';
      A.tl = tl; [A.sum, A.vids] = await Promise.all([get('/api/analytics/summary'), get('/api/analytics/videos')]);
      drawRange(); drawStatic(); toast(`Synced ${tl.sync.count} videos`); return;
    }
  }
}

async function loadRange() {
  const mine = A, range = A.range;
  const host = A.el.querySelector('#an-gained');
  if (!A.sum || !A.vids) { boot(mine, 0); return; }        // the first load failed: load everything, not just the range
  try {
    const tl = await cached(`/api/analytics/timeline?range=${range}`, (fresh) => { if (A === mine && A.range === range) { A.tl = fresh; drawRange(); } });
    if (A !== mine || A.range !== range) return;         // another range was picked meanwhile
    A.tl = tl; showError(null); drawRange();
  } catch (e) {
    if (A !== mine) return;
    host.innerHTML = `<p class="empty warn-ink">Couldn't load this range (${esc(e.message)}).</p>`;
    showError(`Couldn't load the ${range} range (${e.message}).`, loadRange);
  }
}

function inZoom(t) { return !A.zoom || (t >= A.zoom[0] && t <= A.zoom[1]); }

function drawRange() {
  if (!A || !A.tl || !A.sum) return;
  const tl = A.tl, el = A.el;
  const label = RANGES.find(([k]) => k === tl.range)[1];
  const buckets = tl.buckets.filter((b) => inZoom(b.t0) || inZoom(b.t1));
  const gained = buckets.reduce((s, b) => s + b.gained, 0), est = buckets.reduce((s, b) => s + (b.estimated || 0), 0);
  const spanMs = (buckets.length ? buckets[buckets.length - 1].t1 - buckets[0].t0 : 1);
  const perDay = gained / Math.max(spanMs / 864e5, 1 / 24);
  const top = tl.leaders[0];
  const sync = tl.sync;
  el.querySelector('#an-title').textContent = `${fmt(gained)} views gained in ${A.zoom ? 'the zoomed span' : `the last ${label.toLowerCase().replace('all time', 'history')}`}`;
  el.querySelector('#an-lede').textContent = `Public views from YouTube, read at every resync. ${est ? `${Math.round((est / Math.max(1, gained)) * 100)}% of it falls between syncs far apart and is estimated.` : 'Every bar here sits between close syncs.'} ${A.sum.mission.days_left} days to the 25 Dec deadline.`;
  el.querySelector('#an-sync').innerHTML = `${sync.running ? '<span class="warn-ink">syncing now…</span>' : `last data ${tl.last_sync ? ago(new Date(tl.last_sync).toISOString()) : 'never'}`}${sync.enabled ? ` · auto every ${sync.every_min} min (uploads of the last ${sync.max_age_days} days)` : ' · auto sync off'}`;
  el.querySelector('#an-figs').innerHTML = `
    <div class="fig"><b>${fmt(gained)}</b><span>views gained</span></div>
    <div class="fig"><b>${fmt(perDay)}</b><span>per day on average</span></div>
    <div class="fig"><b>${tl.uploads}</b><span>uploads in the range</span></div>
    <div class="fig"><b>${top ? fmt(top.gained) : '—'}</b><span class="ellipsis">${top ? `best: ${esc(top.title)}` : 'no video gained views'}</span></div>
    <div class="fig"><b>${fmt(buckets.length ? buckets[buckets.length - 1].total_known : null)}</b><span>channel views (last known)</span></div>
    <div class="fig"><b>${A.sum.studio_channel?.subscribers ? fmt(A.sum.studio_channel.subscribers) : '—'}</b><span>${A.sum.studio_channel?.subscribers ? `subscribers (Studio, ${ago(A.sum.studio_channel._at_channel_overview)})` : 'subscribers: capture the channel page in Studio'}</span></div>
    <div class="fig"><b>${A.sum.mission.days_left}</b><span>days to the deadline</span></div>`;
  el.querySelector('#an-g-title').textContent = `Views gained per ${STEP_WORD[tl.step] || 'bucket'}`;
  const z = el.querySelector('#an-zoom');
  z.hidden = !A.zoom;
  if (A.zoom) z.innerHTML = `Zoomed to ${fmtWhen(A.zoom[0], tl.step)} – ${fmtWhen(A.zoom[1], tl.step)}. <button class="btn small text" id="an-unzoom">Reset zoom</button>`;
  const uz = el.querySelector('#an-unzoom'); if (uz) uz.onclick = () => { A.zoom = null; drawRange(); };
  const onZoom = (a, b) => { A.zoom = a == null ? null : [a, b]; drawRange(); };
  timeBars(el.querySelector('#an-gained'), buckets.map((b) => ({ t0: b.t0, t1: b.t1, value: b.gained, est: b.estimated, coverage: b.coverage,
    tip: `<b>${fmtWhen(b.t0, tl.step)}</b> – ${fmtWhen(b.t1, tl.step)}<br><b>${fmt(b.gained)}</b> views gained${b.estimated ? `<br><span class="muted">${fmt(b.estimated)} of it estimated between syncs</span>` : ''}<br><span class="muted">${b.videos} videos online${b.coverage === 0 && !b.gained ? ' · no sync in this span yet' : ''}</span>` })),
    { height: 260, onZoom, stepMs: tl.step });
  // lines per video (calendar time)
  const x0 = A.zoom ? A.zoom[0] : tl.start, x1 = A.zoom ? A.zoom[1] : tl.end;
  // Total views or views gained since the start of the range (every line starts at 0); log or linear scale
  const lmode = localStorage.getItem('raio.an.lmode') || 'total', lscale = localStorage.getItem('raio.an.lscale') || 'log';
  const startOf = (pts) => { const p = pts.find((q) => q[0] >= x0) || pts[pts.length - 1]; const b = [...pts].reverse().find((q) => q[0] <= x0); return b ? b[1] : p ? p[1] : 0; };
  const series = tl.lines.map((l, i) => { const base = lmode === 'gained' && l.points.length ? startOf(l.points) : 0;
    return { id: l.id, name: l.title, points: l.points.map(([t, v]) => [t, Math.max(0, v - base)]), color: PALETTE[i % PALETTE.length], hl: A.sel ? l.id === A.sel : false }; });
  el.querySelectorAll('#an-lmode button').forEach((b) => { b.setAttribute('aria-pressed', b.dataset.m === lmode); b.onclick = () => { localStorage.setItem('raio.an.lmode', b.dataset.m); drawRange(); }; });
  el.querySelectorAll('#an-lscale button').forEach((b) => { b.setAttribute('aria-pressed', b.dataset.s === lscale); b.onclick = () => { localStorage.setItem('raio.an.lscale', b.dataset.s); drawRange(); }; });
  lines(el.querySelector('#an-lines'), series.filter((s) => !A.hidden.has(s.id)), { height: 300, time: true, x0, x1, onZoom, log: lscale === 'log',
    onPick: (s) => { A.sel = A.sel === s.id ? null : s.id; drawRange(); drawStatic(); } });
  el.querySelector('#an-legend').innerHTML = series.map((s) => `<label class="${A.hidden.has(s.id) ? 'off' : ''}" title="${esc(s.name)}"><input type="checkbox" data-sid="${s.id}" ${A.hidden.has(s.id) ? '' : 'checked'} hidden><span class="swatch" style="background:${s.color}"></span><span class="ellipsis">${esc(s.name)}</span></label>`).join('');
  el.querySelectorAll('#an-legend input').forEach((cb) => cb.onchange = () => { cb.checked ? A.hidden.delete(cb.dataset.sid) : A.hidden.add(cb.dataset.sid); drawRange(); });
  // leaderboard
  el.querySelector('#an-top-n').textContent = `${tl.leaders.length} videos gained views`;
  el.querySelector('#an-top').innerHTML = `<thead><tr><th></th><th>Video</th><th class="r">Gained</th><th class="r">Share</th></tr></thead><tbody>${tl.leaders.slice(0, 30).map((v) => `<tr class="click ${v.id === A.sel ? 'sel' : ''}" data-id="${v.id}"><td class="thumb"><img src="${thumb(v.id)}" alt="" loading="lazy"></td>
    <td><div class="ellipsis" style="max-width:260px">${esc(v.title)}</div><div class="small muted">${v.upload} · ${fmt(v.views)} total</div></td><td class="r num"><b>${fmt(v.gained)}</b></td><td class="r num muted">${tl.gained ? Math.round((v.gained / tl.gained) * 100) : 0}%</td></tr>`).join('') || '<tr><td class="empty">No video gained views in this range.</td></tr>'}</tbody>`;
  el.querySelectorAll('#an-top tr[data-id]').forEach((tr) => tr.onclick = () => { location.hash = `#/stats/${tr.dataset.id}`; });
  // channel total
  lines(el.querySelector('#an-total'), [{ id: 'total', name: 'Channel views', points: buckets.filter((b) => b.total_known).map((b) => [b.t1, b.total_known]), color: PALETTE[0] }],
    { height: 220, time: true, x0, x1, onZoom });
}

function drawStatic() {
  if (!A || !A.vids || !A.sum) return;
  const el = A.el, vids = A.vids;
  // views by age
  const pool = vids.filter((v) => v.series.length > 1).slice(0, 12);
  const sel = vids.find((v) => v.id === A.sel);
  if (sel && !pool.includes(sel) && sel.series.length > 1) pool.push(sel);
  el.querySelector('#an-age-title').textContent = sel ? `Views by age: ${sel.title}` : 'Views by age';
  const xm = Math.min(30, Math.max(2, ...pool.map((v) => v.series[v.series.length - 1][0])));
  lines(el.querySelector('#an-age'), pool.map((v, i) => ({ id: v.id, name: v.title, points: v.series, hl: v.id === A.sel, color: v.id === A.sel ? PALETTE[0] : undefined })),
    { height: 240, x0: 0, x1: xm, xLabel: (x) => `day ${x < 3 ? x.toFixed(1) : Math.round(x)}`,
      onPick: (s) => { A.sel = A.sel === s.id ? null : s.id; drawRange(); drawStatic(); } });
  // retention (Studio)
  const withRet = vids.filter((v) => v.retention && v.retention.length);
  const rsel = withRet.find((v) => v.id === A.sel);
  const shown = rsel ? [rsel, ...withRet.filter((v) => v !== rsel).slice(0, 5)] : withRet.slice(0, 6);
  el.querySelector('#an-ret-title').textContent = shown.length ? `Audience retention${rsel ? ': ' + rsel.title : ''}` : 'Audience retention';
  if (shown.length) {
    lines(el.querySelector('#an-ret'), shown.map((v, i) => ({ id: v.id, name: `${v.title} (stayed ${v.studio?.stayed_to_watch_pct ?? '—'}%)`, points: v.retention, color: PALETTE[i % PALETTE.length], hl: rsel ? v === rsel : false })),
      { height: 230, xLabel: (x) => `${Math.floor(x / 60)}:${String(Math.round(x % 60)).padStart(2, '0')}`, yUnit: '% of audience',
        onPick: (s) => { A.sel = s.id; drawRange(); drawStatic(); } });
  } else el.querySelector('#an-ret').innerHTML = '<p class="empty">No retention captured yet. In YouTube Studio open the Engagement tab of a video and press Save in RAIO Capture.</p>';
  // same age
  el.querySelector('#an-same').innerHTML = `<thead><tr><th>Upload</th>${DAYS.map((d) => `<th class="r">Day ${d}</th>`).join('')}</tr></thead><tbody>${vids.filter((v) => v.isShorts).slice(0, 30).map((v) => `<tr class="click ${v.id === A.sel ? 'sel' : ''}" data-id="${v.id}"><td class="ellipsis" style="max-width:260px" title="${esc(v.title)}">${esc(v.project ? v.project + ' · ' : '')}${esc(v.title)}</td>${DAYS.map((d) => `<td class="r num">${v.sameAge[d] != null ? fmt(v.sameAge[d]) : '<span class="dash">—</span>'}</td>`).join('')}</tr>`).join('')}</tbody>`;
  el.querySelectorAll('#an-same tr[data-id]').forEach((tr) => tr.onclick = () => { location.hash = `#/stats/${tr.dataset.id}`; });
  // uploads per week
  const weeks = {};
  for (const [d, n] of Object.entries(A.sum.uploads_by_day)) {
    const dt = new Date(d + 'T00:00:00'); const mon = new Date(dt); mon.setDate(dt.getDate() - ((dt.getDay() + 6) % 7));
    const k = mon.toISOString().slice(0, 10); weeks[k] = (weeks[k] || 0) + n;
  }
  const keys = Object.keys(weeks).sort().slice(-16);
  bars(el.querySelector('#an-weeks'), keys.map((k) => ({ label: k.slice(5), value: weeks[k], hl: k >= '2026-11-24', tip: `week of ${k}: <b>${weeks[k]}</b> uploads` })), { height: 240, unit: 'uploads' });
  drawTable();
}

const COLS = [['thumb', ''], ['title', 'Title'], ['project', 'Project'], ['upload', 'Uploaded'], ['gained', 'Gained in range', 1], ['views', 'Views', 1], ['viewsPerDay', 'Views/day', 1],
  ['engaged', 'Engaged', 1], ['stayed', 'Stayed %', 1], ['avgpct', 'Avg viewed %', 1], ['likes', 'Likes', 1], ['likeRate', 'Like %', 1], ['comments', 'Comments', 1], ['day1', 'Day 1', 1], ['day3', 'Day 3', 1], ['day7', 'Day 7', 1], ['points', 'Sync points', 1], ['lastSync', 'Last sync']];

function drawTable() {
  const el = A.el;
  const gainedBy = Object.fromEntries((A.tl?.leaders || []).map((l) => [l.id, l.gained]));
  const val = (v, k) => (k === 'engaged' ? v.studio?.engaged_views : k === 'stayed' ? v.studio?.stayed_to_watch_pct : k === 'avgpct' ? v.studio?.avg_pct_viewed : k === 'gained' ? gainedBy[v.id] ?? 0 : k === 'day1' ? v.sameAge[1] : k === 'day3' ? v.sameAge[3] : k === 'day7' ? v.sameAge[7] : v[k]);
  const list = A.vids.filter((v) => A.kind === 'all' || (A.kind === 'short' ? v.isShorts : !v.isShorts))
    .sort((a, b) => { const x = val(a, A.sort) ?? -1, y = val(b, A.sort) ?? -1; return (x < y ? -1 : x > y ? 1 : 0) * A.dir; });
  const t = el.querySelector('#an-table');
  t.innerHTML = `<thead><tr>${COLS.map(([k, l, r]) => `<th class="${r ? 'r ' : ''}${k !== 'thumb' ? 'sort' : ''} ${A.sort === k ? 'sorted' : ''}" data-k="${k}">${l}${A.sort === k ? (A.dir < 0 ? ' ↓' : ' ↑') : ''}</th>`).join('')}</tr></thead>
    <tbody>${list.map((v) => `<tr class="click ${v.id === A.sel ? 'sel' : ''}" data-id="${v.id}"><td class="thumb"><img src="${thumb(v.id)}" alt="" loading="lazy"></td>
      <td><div class="ellipsis" style="max-width:420px">${esc(v.title)}</div></td><td>${v.project ? `<a class="link" href="#/p/${v.project}">${v.project}</a>` : '<span class="dash">—</span>'}</td><td class="muted num">${v.upload}</td>
      <td class="r num"><b>${fmt(gainedBy[v.id] || 0)}</b></td><td class="r num">${fmt(v.views)}</td><td class="r num">${fmt(v.viewsPerDay)}</td>
      <td class="r num">${v.studio?.engaged_views != null ? fmt(v.studio.engaged_views) : '<span class="dash">—</span>'}</td><td class="r num">${v.studio?.stayed_to_watch_pct != null ? v.studio.stayed_to_watch_pct.toFixed(1) : '<span class="dash">—</span>'}</td><td class="r num">${v.studio?.avg_pct_viewed != null ? Math.round(v.studio.avg_pct_viewed) : '<span class="dash">—</span>'}</td>
      <td class="r num">${fmt(v.likes)}</td><td class="r num">${v.likeRate != null ? (v.likeRate * 100).toFixed(2) : '—'}</td>
      <td class="r num">${fmt(v.comments)}</td>${[1, 3, 7].map((d) => `<td class="r num">${v.sameAge[d] != null ? fmt(v.sameAge[d]) : '<span class="dash">—</span>'}</td>`).join('')}
      <td class="r num muted">${v.points}</td><td class="muted small">${v.lastSync ? ago(v.lastSync) : '—'}</td></tr>`).join('')}</tbody>`;
  t.querySelectorAll('th.sort').forEach((th) => th.onclick = () => { if (A.sort === th.dataset.k) A.dir *= -1; else { A.sort = th.dataset.k; A.dir = -1; } drawTable(); });
  t.querySelectorAll('tr[data-id]').forEach((tr) => tr.onclick = (e) => { if (e.target.closest('a')) return; location.hash = `#/stats/${tr.dataset.id}`; });
  const csv = [['id', 'title', 'project', 'upload', `gained_${A.range}`, 'views', 'views_per_day', 'likes', 'like_rate', 'comments', ...DAYS.map((d) => `day_${d}`)].join(',')]
    .concat(list.map((v) => [v.id, `"${(v.title || '').replace(/"/g, '""')}"`, v.project || '', v.upload, gainedBy[v.id] || 0, v.views, v.viewsPerDay ?? '', v.likes ?? '', v.likeRate ?? '', v.comments ?? '', ...DAYS.map((d) => v.sameAge[d] ?? '')].join(',')));
  el.querySelector('#an-csv').href = URL.createObjectURL(new Blob([csv.join('\n')], { type: 'text/csv' }));
}
