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
      } else if (msg.type === 'unpair') {
        await save({ raioKey: '' }); reply({ ok: true });
      } else reply({ ok: false, error: 'unknown message' });
    } catch (e) { reply({ ok: false, error: e.message }); }
  })();
  return true;   // async reply
});
