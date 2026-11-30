/* RAIO Capture background page: the only place that talks to RAIO (http://127.0.0.1:6790). It holds the pairing key in
   chrome.storage.local; the content script never sees it. */
const DEFAULT_URL = 'http://127.0.0.1:6790';

function store(get) { return new Promise((r) => chrome.storage.local.get(get, r)); }
function save(obj) { return new Promise((r) => chrome.storage.local.set(obj, r)); }

async function call(path, body) {
  const { raioUrl = DEFAULT_URL, raioKey = '' } = await store(['raioUrl', 'raioKey']);
  const res = await fetch(raioUrl + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-RAIO-Ext-Key': raioKey },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* not JSON */ }
  if (!data || !data.ok) throw new Error((data && data.error) || `RAIO answered HTTP ${res.status}`);
  return data.result;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    try {
      if (msg.type === 'status') {
        const { raioUrl = DEFAULT_URL, raioKey = '' } = await store(['raioUrl', 'raioKey']);
        if (!raioKey) return reply({ ok: true, paired: false, url: raioUrl });
        try { await call('/api/ext/status', {}); reply({ ok: true, paired: true, url: raioUrl }); }
        catch (e) { reply({ ok: true, paired: false, url: raioUrl, error: e.message }); }
      } else if (msg.type === 'pair') {
        if (msg.url) await save({ raioUrl: msg.url.replace(/\/+$/, '') });
        await save({ raioKey: '' });
        const r = await call('/api/pair/finish', { code: msg.code });
        await save({ raioKey: r.key });
        reply({ ok: true });
      } else if (msg.type === 'capture') {
        reply({ ok: true, result: await call('/api/stats/capture', msg.data) });
      } else if (msg.type === 'auto-capture') {
        // sent by the page by itself once a Studio page has finished loading (see reader.js autoSave)
        const { autoSave = true, raioKey = '', autoSeen = {}, autoLog = [] } = await store(['autoSave', 'raioKey', 'autoSeen', 'autoLog']);
        if (!autoSave) return reply({ ok: false, skipped: 'off' });
        if (!raioKey) return reply({ ok: false, skipped: 'not paired', error: 'not paired: open the RAIO Capture popup once to pair' });
        const d = msg.data;
        const key = [d.video_id || d.channel_id || '', d.page, d.range_label || ''].join('|');
        const sig = JSON.stringify([d.metrics, Object.keys(d.series).sort().map((k) => k + ':' + d.series[k].length)]);
        const now = Date.now();
        if (autoSeen[key] && autoSeen[key].sig === sig && now - autoSeen[key].at < 30 * 60e3) return reply({ ok: true, skipped: 'same' });
        let result;
        try { result = await call('/api/stats/capture', d); }
        catch (e) { return reply({ ok: false, error: /fetch/i.test(e.message) ? 'RAIO is not running' : e.message }); }
        autoSeen[key] = { sig, at: now };
        for (const k of Object.keys(autoSeen)) if (now - autoSeen[k].at > 86400e3) delete autoSeen[k];
        autoLog.unshift({ at: now, title: d.title || '', page: d.page, video_id: d.video_id || null, metrics: Object.keys(d.metrics).length, series: Object.keys(d.series).length });
        await save({ autoSeen, autoLog: autoLog.slice(0, 15) });
        const tabId = _sender.tab && _sender.tab.id;
        if (tabId != null) {
          chrome.browserAction.setBadgeBackgroundColor({ color: '#2f8f6a', tabId });
          chrome.browserAction.setBadgeText({ text: '✓', tabId });
        }
        reply({ ok: true, result });
      } else if (msg.type === 'auto-settings') {
        if (typeof msg.autoSave === 'boolean') await save({ autoSave: msg.autoSave });
        const { autoSave = true, autoLog = [] } = await store(['autoSave', 'autoLog']);
        reply({ ok: true, autoSave, autoLog });
      } else if (msg.type === 'unpair') {
        await save({ raioKey: '' }); reply({ ok: true });
      } else reply({ ok: false, error: 'unknown message' });
    } catch (e) { reply({ ok: false, error: e.message }); }
  })();
  return true;   // async reply
});
