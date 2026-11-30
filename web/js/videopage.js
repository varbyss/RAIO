// One video's full stats page (#/stats/<id>): every number and curve the extension captured from YouTube Studio,
// the public counts from the board's syncs, and where the video stands against the channel's other uploads.
import { get, post, esc, h, toast, ago } from './api.js';
import { timeBars, lines, fmt, PALETTE } from './charts.js';

const thumb = (id) => `/media/sb/thumb/${id}`;
const DAYS = [1, 2, 3, 7, 14, 30];

// Studio metric keys → labels, in the order they show. Keys not listed here still show, under their own name.
const LABELS = [
  ['views', 'Views'], ['engaged_views', 'Engaged views'], ['views_48h', 'Views, last 48 h'], ['unique_viewers', 'Unique viewers'],
  ['watch_time_h', 'Watch time (hours)'], ['avg_view_duration_s', 'Average view duration'], ['avg_pct_viewed', 'Average % viewed'],
  ['stayed_to_watch_pct', 'Stayed to watch'], ['swiped_away_pct', 'Swiped away'],
  ['likes', 'Likes'], ['comments', 'Comments'], ['shares', 'Shares'], ['subs_gained', 'Subscribers gained'],
  ['impressions', 'Impressions'], ['ctr_pct', 'Click-through rate'], ['revenue_usd', 'Estimated revenue'],
];
const DICT_LABELS = {
  traffic_sources_48h: 'How viewers found it (48 h)', traffic_sources: 'How viewers found it', viewer_types: 'Watch behavior',
  geographies: 'Top geographies', ages: 'Age', genders: 'Gender', devices: 'Devices', subtitles: 'Subtitles',
  playback_locations: 'Playback locations', external_sources: 'External sources', search_terms: 'Search terms',
  suggested_from: 'Suggested from', shorts_feed: 'Shorts feed', key_moments: 'Key moments',
};
const PCT_DICTS = new Set(['viewer_types', 'geographies', 'ages', 'genders']);
const SERIES_LABELS = {
  views_over_time: ['Views over time (Studio)', 'views'], engaged_views_over_time: ['Engaged views over time', 'engaged views'],
  views_48h_hourly: ['Views per hour, last 48 h', 'views'], retention: ['Audience retention', '%'],
  unique_viewers_over_time: ['Unique viewers over time', 'viewers'], subs_over_time: ['Subscribers over time', 'subscribers'],
  watch_time_over_time: ['Watch time over time', 'hours'], likes_over_time: ['Likes over time', 'likes'], shares_over_time: ['Shares over time', 'shares'],
  average_view_duration_over_time: ['Average view duration over time (s)', 's'], subscribers_over_time: ['Subscribers gained over time', 'subscribers'], impressions_over_time: ['Impressions over time', 'impressions'],
};
const PAGE_NAMES = { overview: 'Overview', reach: 'Reach', engagement: 'Engagement', audience: 'Audience', content: 'Content', research: 'Research' };

const pct = (v) => `${(+v).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
const dur = (s) => (s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${(+s).toFixed(1)} s`);
function metricValue(k, v) {
  if (typeof v !== 'number') return esc(String(v));
  if (/(^|_)pct(_|$)/.test(k)) return pct(v);
  if (k === 'avg_view_duration_s') return dur(v);
  if (k === 'revenue_usd') return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (k === 'watch_time_h') return v.toLocaleString('en-US', { maximumFractionDigits: 1 });
  return fmt(v);
}
const nice = (k) => k.replace(/_/g, ' ').replace(/\bpct\b/, '%').replace(/^./, (c) => c.toUpperCase());

export async function renderVideoStats(view, id, { nav, setCrumbs }) {
  nav('analytics');
  setCrumbs([['Analytics', '#/analytics'], ['Video']]);
  view.innerHTML = '<div class="page"><p class="empty">Loading the video\'s stats…</p></div>';
  let d;
  try { d = await get(`/api/analytics/video/${id}`); }
  catch (e) {
    view.innerHTML = `<div class="page"><h1 class="title">No stats for this video</h1><p class="lede">${esc(e.message)}</p>
      <p><a class="btn" href="#/analytics">Back to Analytics</a> <a class="btn" href="#/videos">My videos</a></p></div>`;
    return;
  }
  const v = d.video, st = d.studio || {}, card = d.card || {};
  setCrumbs([['Analytics', '#/analytics'], [v.title || id]]);

  // figures: public counts first, then every Studio number
  const pub = [
    [fmt(v.views), 'public views'], [v.viewsPerDay != null ? fmt(v.viewsPerDay) : '—', 'views per day'],
    [fmt(v.likes), 'likes'], [v.likeRate != null ? pct(v.likeRate * 100) : '—', 'like rate'], [fmt(v.comments), 'comments'],
    [`${d.rank.views} / ${d.rank.of}`, `by views among ${v.isShorts ? 'Shorts' : 'long videos'}`],
  ];
  const numKeys = Object.keys(st).filter((k) => typeof st[k] === 'number');
  const ordered = [...LABELS.filter(([k]) => k in st), ...numKeys.filter((k) => !LABELS.some(([l]) => l === k)).map((k) => [k, nice(k)])];
  const dicts = Object.entries(st).filter(([, x]) => x && typeof x === 'object' && !Array.isArray(x));
  const demo = st.demographics;
  const series = d.series || {};
  const seriesKeys = Object.keys(series).filter((k) => Array.isArray(series[k]) && series[k].length);
  const seen = Object.keys(d.pages || {});
  const missingPages = ['overview', 'reach', 'engagement', 'audience'].filter((p) => !seen.includes(p));
  const age = v.ageDays != null ? (v.ageDays < 2 ? `${Math.round(v.ageDays * 24)} hours old` : `${Math.floor(v.ageDays)} days old`) : '';

  const el = h(`<div class="page vstats">
    <div class="vs-head">
      <a class="vs-thumb ${v.isShorts ? 'short' : ''}" href="https://www.youtube.com/${v.isShorts ? 'shorts/' : 'watch?v='}${id}" target="_blank" rel="noopener"><img src="${thumb(id)}" alt=""></a>
      <div class="vs-title">
        <h1 class="title">${esc(v.title || id)}</h1>
        <p class="lede">${v.isShorts ? 'Short' : 'Long video'} · uploaded ${esc(v.upload || '?')}${age ? ` · ${age}` : ''}${v.project ? ` · <a class="link" href="#/p/${esc(v.project)}">${esc(v.project)}</a>` : ''}${v.lastSync ? ` · public counts synced ${ago(v.lastSync)}` : ''}</p>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:10px">
          <button class="btn small" id="vs-back">Back</button>
          <a class="btn small" href="https://studio.youtube.com/video/${id}/analytics/tab-overview/period-default" target="_blank" rel="noopener">Open in Studio</a>
          <a class="btn small" href="https://www.youtube.com/${v.isShorts ? 'shorts/' : 'watch?v='}${id}" target="_blank" rel="noopener">Open on YouTube</a>
          <a class="btn small" href="#/videos/${id}">Board card</a>
          <button class="btn small" id="vs-resync">Resync public counts</button>
        </div>
      </div>
    </div>

    <h2 class="h2 vs-sec">Public counts</h2>
    <div class="figures">${pub.map(([b, s]) => `<div class="fig"><b>${b}</b><span>${s}</span></div>`).join('')}</div>

    <h2 class="h2 vs-sec">From YouTube Studio</h2>
    ${ordered.length ? `<div class="figures">${ordered.map(([k, l]) => `<div class="fig"><b>${metricValue(k, st[k])}</b><span>${esc(l)}</span></div>`).join('')}
      ${demo && (demo.gender || demo.age) ? `<div class="fig"><b>${esc([demo.gender, demo.age].filter(Boolean).join(', '))}</b><span>top demographic</span></div>` : ''}</div>`
      : '<p class="empty">Nothing captured from Studio for this video yet. Open it in Studio, then click RAIO Capture → Save.</p>'}
    <p class="small muted" style="margin-top:10px">${seen.length ? `Captured from Studio: ${seen.map((p) => `${esc(PAGE_NAMES[p] || p)} ${ago(d.pages[p])}`).join(' · ')}.` : ''}
      ${missingPages.length ? ` Save the ${missingPages.map((p) => PAGE_NAMES[p]).join(', ')} tab${missingPages.length > 1 ? 's' : ''} with the extension to add their numbers here.` : ''}</p>

    <div class="grid" style="margin-top:22px">
      ${seriesKeys.map((k) => `<section class="panel ${k === 'views_over_time' ? 'span-12' : 'span-6 md-12'}"><div class="panel-head"><h2 class="h2">${esc((SERIES_LABELS[k] || [nice(k)])[0])}</h2><span class="small muted">${series[k].length} points</span></div><div id="vs-s-${k}"></div></section>`).join('')}
      <section class="panel span-6 md-12"><div class="panel-head"><h2 class="h2">Public views over time</h2><span class="small muted">every board sync · ${v.points} points</span></div><div id="vs-cal"></div></section>
      ${dicts.filter(([k]) => k !== 'demographics').map(([k, obj]) => `<section class="panel span-4 md-12"><div class="panel-head"><h2 class="h2">${esc(DICT_LABELS[k] || nice(k))}</h2></div>${hbars(obj, PCT_DICTS.has(k))}</section>`).join('')}
      <section class="panel span-6 md-12"><div class="panel-head"><h2 class="h2">Same age as your other ${v.isShorts ? 'Shorts' : 'long videos'}</h2><span class="small muted">public views at each age</span></div>
        <table class="list compact"><thead><tr><th>Age</th><th class="r">This video</th><th class="r">Median</th><th class="r">vs median</th><th class="r">Rank</th></tr></thead>
        <tbody>${DAYS.map((n) => { const s = d.sameAge[String(n)] || {}; const diff = s.this != null && s.median ? (s.this / s.median - 1) * 100 : null;
          return `<tr><td>Day ${n}</td><td class="r num"><b>${s.this != null ? fmt(s.this) : '<span class="dash">—</span>'}</b></td><td class="r num">${s.median != null ? fmt(s.median) : '<span class="dash">—</span>'}</td>
          <td class="r num ${diff == null ? '' : diff >= 0 ? 'up' : 'down'}">${diff == null ? '<span class="dash">—</span>' : `${diff >= 0 ? '+' : ''}${Math.round(diff)}%`}</td><td class="r num">${s.rank ? `${s.rank} / ${s.of}` : '<span class="dash">—</span>'}</td></tr>`; }).join('')}</tbody></table></section>
      <section class="panel span-6 md-12"><div class="panel-head"><h2 class="h2">Views by age vs the median</h2><span class="small muted">days since upload</span></div><div id="vs-age"></div></section>
      <section class="panel span-12"><div class="panel-head"><h2 class="h2">Captures</h2><span class="small muted">every save from the extension for this video</span></div>
        ${d.captures.length ? `<table class="list compact"><thead><tr><th>Studio tab</th><th>Range</th><th>Saved</th></tr></thead><tbody>${d.captures.map((c) => `<tr><td>${esc(PAGE_NAMES[c.page] || c.page)}</td><td class="muted">${esc(c.range || '')}</td><td class="muted">${ago(c.at)}</td></tr>`).join('')}</tbody></table>`
          : '<p class="empty">No captures yet.</p>'}</section>
    </div>
  </div>`);
  view.innerHTML = ''; view.append(el);

  el.querySelector('#vs-back').onclick = () => (history.length > 1 ? history.back() : (location.hash = '#/analytics'));
  el.querySelector('#vs-resync').onclick = async (e) => {
    e.target.disabled = true;
    try { await post(`/api/sb/card/${id}/resync`); toast('Resynced'); renderVideoStats(view, id, { nav, setCrumbs }); }
    catch (err) { toast(err.message, true); e.target.disabled = false; }
  };

  for (const k of seriesKeys) {
    const host = el.querySelector(`#vs-s-${k}`), pts = series[k];
    const unit = (SERIES_LABELS[k] || [0, 'value'])[1];
    if (k === 'views_48h_hourly') {
      timeBars(host, pts.map(([t, val]) => ({ t0: t, t1: t + 3600e3, value: val })), { height: 220, unit, stepMs: 3600e3 });
    } else if (k === 'retention') {
      lines(host, [{ id: k, name: 'Watching', points: pts, color: PALETTE[2] }], { height: 220, yUnit: '%', xLabel: (x) => dur(x) });
    } else {
      const time = pts[0][0] > 1e11;           // epoch ms vs a plain axis
      lines(host, [{ id: k, name: (SERIES_LABELS[k] || [nice(k)])[0], points: pts.map(([x, y]) => [x, Math.max(0, y)]), color: PALETTE[0] }], { height: k === 'views_over_time' ? 260 : 220, time, yUnit: unit });
    }
  }
  lines(el.querySelector('#vs-cal'), [{ id: 'pub', name: 'Public views', points: d.calendar, color: PALETTE[1] }], { height: 220, time: true });
  const upto = Math.max(1, v.ageDays || 30);    // the median only as far as this video's own age
  const med = [[0, 0], ...DAYS.filter((n) => n <= upto + 0.5 && d.sameAge[String(n)]?.median != null).map((n) => [n, d.sameAge[String(n)].median])];
  lines(el.querySelector('#vs-age'), [
    { id: 'this', name: 'This video', points: v.series, color: PALETTE[0], hl: true },
    { id: 'med', name: `Median ${v.isShorts ? 'Short' : 'long video'}`, points: med, color: PALETTE[7] },
  ], { height: 220, xLabel: (x) => `day ${Math.round(x * 10) / 10}` });
}

function hbars(obj, isPct) {
  const rows = Object.entries(obj).filter(([, x]) => typeof x === 'number').sort((a, b) => b[1] - a[1]);
  if (!rows.length) return `<p class="small">${Object.entries(obj).map(([a, b]) => `${esc(a)}: <b>${esc(String(b))}</b>`).join('<br>')}</p>`;
  const max = isPct ? Math.max(100, ...rows.map((r) => r[1])) : Math.max(...rows.map((r) => r[1])) || 1;
  const total = rows.reduce((s, r) => s + r[1], 0);
  return `<div class="hbars">${rows.map(([k, x]) => `<div class="hb"><span class="hb-l ellipsis" title="${esc(k)}">${esc(k)}</span>
    <span class="hb-bar"><i style="width:${Math.max(1, (x / max) * 100)}%"></i></span>
    <b class="num">${isPct ? pct(x) : fmt(x)}</b>${!isPct && total ? `<span class="hb-p muted num">${Math.round((x / total) * 100)}%</span>` : ''}</div>`).join('')}</div>`;
}
