const TOKEN = document.querySelector('meta[name="raio-token"]').content;

export async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-RAIO-Token': TOKEN, 'X-RAIO-Actor': 'user' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload;
  try { payload = await res.json(); } catch { throw new Error(`HTTP ${res.status}`); }
  if (!payload.ok) throw new Error(payload.error || `HTTP ${res.status}`);
  return payload.result;
}

export const get = (p) => api('GET', p);

// stale-while-revalidate: return the last answer at once (if any) and refresh it in the background
const memo = new Map();
export async function cached(path, onFresh, maxAge = 4000) {
  const hit = memo.get(path);
  const refresh = get(path).then((v) => { memo.set(path, { v, t: Date.now() }); return v; });
  if (hit) {
    if (Date.now() - hit.t > maxAge && onFresh) refresh.then((v) => { if (JSON.stringify(v) !== JSON.stringify(hit.v)) onFresh(v); }).catch(() => {});
    return hit.v;
  }
  return refresh;
}
export function forget(prefix) { for (const k of memo.keys()) if (k.startsWith(prefix)) memo.delete(k); }
export const post = (p, b = {}) => api('POST', p, b);
export const patch = (p, b = {}) => api('PATCH', p, b);
export const del = (p) => api('DELETE', p);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

let toastTimer;
export function toast(msg, err = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.toggle('err', err);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), err ? 6000 : 2600);
}

// m:ss.cc (hundredths of a second), the same format Claude's feedback uses
export function tc(t) {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}

export function ago(iso) {
  if (!iso) return '—';
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 60) return 'just now';
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export const VERDICT = {
  none: ['Waiting for review', ''],
  changes: ['Changes requested', 'bad'],
  approved: ['Approved', 'good'],
};

export function verdictPill(v) {
  const [label, cls] = VERDICT[v] || VERDICT.none;
  return `<span class="pill ${cls}">${label}</span>`;
}

export const ACTOR = { user: 'You', claude: 'Claude', cli: 'CLI', raio: 'RAIO', extension: 'Extension', api: 'Script (old API)' };
