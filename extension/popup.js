/* RAIO Capture popup: asks the page's reader what it sees, shows it, and saves it through the background page. */
const $ = (id) => document.getElementById(id);
const bg = (msg) => new Promise((r) => chrome.runtime.sendMessage(msg, r));
let data = null;

const LABELS = {
  views: 'Views', engaged_views: 'Engaged views', stayed_to_watch_pct: 'Stayed to watch %', swiped_away_pct: 'Swiped away %',
  avg_pct_viewed: 'Average % viewed', avg_view_duration_s: 'Average view duration (s)', watch_time_h: 'Watch time (h)',
  subs_gained: 'Subscribers gained', likes: 'Likes', shares: 'Shares', comments: 'Comments', unique_viewers: 'Unique viewers',
  impressions: 'Impressions', ctr_pct: 'Click-through rate %', views_48h: 'Views, 48 h', subscribers: 'Total subscribers',
  revenue_usd: 'Estimated revenue $', monthly_audience: 'Monthly audience', ypp_shorts_views_90d: 'YPP Shorts views (90 d)',
};
const fmt = (v) => (typeof v === 'number' ? (Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { maximumFractionDigits: 2 })) : '');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function show(id) { $('pair').hidden = id !== 'pair'; $('main').hidden = id !== 'main'; }

let retried = false;
async function read() {
  $('msg').textContent = ''; $('save').disabled = true;
  const [tab] = await new Promise((r) => chrome.tabs.query({ active: true, currentWindow: true }, r));
  if (!tab || !/^https:\/\/(studio|www)\.youtube\.com\//.test(tab.url || '')) {
    $('page').innerHTML = 'Open a <b>YouTube Studio</b> analytics page (or a YouTube video) and click RAIO Capture again.';
    $('metrics').innerHTML = ''; return;
  }
  chrome.tabs.sendMessage(tab.id, { type: 'raio-read' }, (res) => {
    if (chrome.runtime.lastError || !res) {
      $('page').innerHTML = 'The page is still loading or was open before the extension. Reload the page, then try again.';
      return;
    }
    if (!res.ok) { $('page').textContent = res.error; return; }
    data = res.data;
    // charts still drawing: read once more by itself after a moment, then say which ones are missing
    const missing = data.cards.filter((c) => c.chartMissing).map((c) => c.title);
    if (missing.length && !retried) { retried = true; $('page').textContent = 'Charts are still drawing, reading again…'; setTimeout(read, 1500); return; }
    retried = false;
    const n = Object.keys(data.metrics).length + Object.keys(data.series).length;
    $('page').innerHTML = `<b>${esc(data.title || '')}</b><br>${esc(data.page)}${data.video_id ? ' · ' + data.video_id : ''}${data.range_label ? ' · ' + esc(data.range_label) : ''} · ${data.cards.length} cards`;
    const rows = Object.entries(data.metrics).filter(([, v]) => typeof v === 'number')
      .map(([k, v]) => `<tr><td>${esc(LABELS[k] || k)}</td><td>${fmt(v)}</td></tr>`);
    const objs = Object.entries(data.metrics).filter(([, v]) => v && typeof v === 'object')
      .map(([k, v]) => `<tr><td>${esc(k.replace(/_/g, ' '))}</td><td>${Object.entries(v).slice(0, 4).map(([a, b]) => `${esc(a)} ${fmt(b)}`).join('<br>')}</td></tr>`);
    const ser = Object.entries(data.series).map(([k, v]) => `<tr><td>${esc(k.replace(/_/g, ' '))}</td><td>${v.length} points</td></tr>`);
    $('metrics').innerHTML = n ? `<table>${rows.join('')}${objs.join('')}${ser.join('')}</table>` : '<p class="empty">Nothing readable on this page yet. Wait for the cards to load, then Read again.</p>';
    $('save').disabled = !n;
    if (missing.length) { $('msg').className = 'msg err'; $('msg').textContent = `Chart not read yet: ${missing.join(', ')}. Scroll it into view, wait a second, then Read again (or Save without it).`; }
  });
}

async function init() {
  const st = await bg({ type: 'status' });
  $('conn').textContent = st.paired ? 'paired' : (st.error ? 'not reachable' : 'not paired');
  $('url').value = st.url;
  if (!st.paired) { show('pair'); if (st.error && !/not paired/.test(st.error)) $('pair-msg').textContent = st.error; return; }
  show('main'); read(); autoPanel();
}

async function autoPanel(change) {
  const r = await bg({ type: 'auto-settings', ...(change !== undefined ? { autoSave: change } : {}) });
  $('auto').checked = r.autoSave;
  $('auto-tip').hidden = !r.autoSave;
  const when = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  $('auto-log').innerHTML = r.autoSave && r.autoLog.length ? `<span>Saved by itself:</span>${r.autoLog.slice(0, 6).map((x) => `<span><b>${esc(x.title || x.video_id || 'channel')}</b> · ${esc(x.page)} · ${x.metrics} numbers, ${x.series} charts · ${when(x.at)}</span>`).join('')}` : '';
}
$('auto').onchange = () => autoPanel($('auto').checked);

$('pair-go').onclick = async () => {
  $('pair-msg').className = 'msg'; $('pair-msg').textContent = 'Pairing…';
  const r = await bg({ type: 'pair', code: $('code').value.trim(), url: $('url').value.trim() });
  if (!r.ok) { $('pair-msg').className = 'msg err'; $('pair-msg').textContent = r.error; return; }
  init();
};
$('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('pair-go').click(); });
$('reread').onclick = read;
$('save').onclick = async () => {
  if (!data) return;
  $('save').disabled = true; $('msg').className = 'msg'; $('msg').textContent = 'Saving…';
  const r = await bg({ type: 'capture', data });
  if (!r.ok) { $('msg').className = 'msg err'; $('msg').textContent = r.error; $('save').disabled = false; return; }
  const res = r.result;
  $('msg').className = 'msg ok';
  $('msg').textContent = `Saved to RAIO.${res.obsidian && !String(res.obsidian).startsWith('no note') && !String(res.obsidian).startsWith('failed') ? ' Obsidian note updated.' : res.obsidian ? ' ' + res.obsidian : ''}${res.sceneboard ? ' Sceneboard ' + res.sceneboard + '.' : ''}`;
};
$('unpair').onclick = async () => { await bg({ type: 'unpair' }); init(); };
init();
