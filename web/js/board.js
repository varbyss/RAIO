// Ideas and My videos: the video board built into RAIO (was the Sceneboard app) (thumbnail wall or table, detail drawer, every card action).
import { get, post, del, cached, forget, esc, h, toast, ago } from './api.js';
import { lines, fmt } from './charts.js';

const PREFS_KEY = 'raio.board.';
let B = null;

function prefs(shelf) {
  try { return { view: 'wall', sort: 'upload', dir: -1, status: 'all', kind: 'all', hidden: false, q: '', ...JSON.parse(localStorage.getItem(PREFS_KEY + shelf) || '{}') }; }
  catch { return { view: 'wall', sort: 'upload', dir: -1, status: 'all', kind: 'all', hidden: false, q: '' }; }
}
function savePrefs() { localStorage.setItem(PREFS_KEY + B.shelf, JSON.stringify(B.p)); }
const thumb = (id) => `/media/sb/thumb/${id}`;
const SORTS = { upload: ['Upload date', (c) => c.uploadIso || ''], added: ['Added', (c) => c.addedAt || ''], views: ['Views', (c) => c.views || 0],
  vpd: ['Views / day', (c) => c.viewsPerDay || 0], likes: ['Like rate', (c) => c.likeRate || 0], title: ['Title', (c) => (c.title || '').toLowerCase()] };

export async function renderBoard(view, shelf, selId, { nav, setCrumbs }) {
  nav(shelf); setCrumbs([[shelf === 'ideas' ? 'Ideas' : 'My videos']]);
  B = { shelf, p: prefs(shelf), sel: selId || null, cards: [], meta: null };
  view.innerHTML = '';
  const el = h(`<div class="page">
    <div class="spread"><div><h1 class="title" id="b-title">${shelf === 'ideas' ? 'Ideas' : 'My videos'}</h1><p class="lede" id="b-lede">Loading…</p></div>
      <div class="row"><button class="btn small warn-ink" id="b-retry" hidden>Retry partial</button><button class="btn small" id="b-compare" hidden>Compare</button>
        ${shelf === 'videos' ? '<button class="btn small" id="b-chancheck" title="Add your newest uploads that are not here yet (Settings → Video board → Your channel)">Check my channel</button>' : ''}<button class="btn small text" id="b-export" title="Stats of this shelf, as text">Export stats</button><button class="btn small" id="b-resync">Resync shown</button><button class="btn small primary" id="b-addbtn">Add links</button></div></div>
    <div class="toolbar">
      <input type="search" id="b-q" placeholder="Search title, channel, tag" value="${esc(B.p.q)}" style="width:min(320px,40vw)" aria-label="Search this shelf">
      <select id="b-status" aria-label="Status"></select>
      <div class="seg" role="group" aria-label="Kind" id="b-kind">${[['all', 'All'], ['short', 'Shorts'], ['long', 'Long']].map(([k, l]) => `<button data-k="${k}" aria-pressed="${B.p.kind === k}">${l}</button>`).join('')}</div>
      <select id="b-sort" aria-label="Sort">${Object.entries(SORTS).map(([k, [l]]) => `<option value="${k}" ${B.p.sort === k ? 'selected' : ''}>Sort: ${l}</option>`).join('')}</select>
      <button class="btn small text" id="b-dir" title="Reverse order">${B.p.dir < 0 ? '↓' : '↑'}</button>
      <label class="row small"><input type="checkbox" id="b-hidden" ${B.p.hidden ? 'checked' : ''}> Hidden cards</label>
      <span class="grow"></span>
      <div class="seg" role="group" aria-label="View" id="b-view">${[['wall', 'Wall'], ['table', 'Table']].map(([k, l]) => `<button data-v="${k}" aria-pressed="${B.p.view === k}">${l}</button>`).join('')}</div>
    </div>
    <div class="board" id="b-board"><div id="b-list" style="min-width:0"></div></div>
    <dialog id="b-add"><form method="dialog" style="display:grid;gap:14px">
      <h2 class="h2">Add to ${shelf === 'ideas' ? 'Ideas' : 'My videos'}</h2>
      <label class="field">YouTube links or ids: any number, one per line or separated by spaces<textarea id="b-urls" rows="6"></textarea></label>
      ${shelf === 'ideas' ? '<label class="field">Scene plan (optional, applied to every link)<textarea id="b-note" rows="2"></textarea></label>' : ''}
      <details><summary class="small muted" style="cursor:pointer">List a whole channel first</summary>
        <div class="row" style="margin-top:10px"><input type="text" id="b-chan" placeholder="https://www.youtube.com/@channel" style="flex:1"><button class="btn small" id="b-chan-go" type="button">List videos</button></div>
        <div id="b-chan-res" class="small muted" style="margin-top:8px"></div></details>
      <div class="row" style="justify-content:flex-end"><button class="btn small text" value="cancel">Cancel</button><button class="btn small primary" id="b-add-go" value="ok">Add</button></div>
    </form></dialog>
    <dialog id="b-cmp" style="width:min(1100px,94vw)"><div style="display:grid;gap:14px"><div class="spread"><h2 class="h2">Compare</h2><div class="row"><button class="btn small text" id="b-cmp-clear">Clear</button><button class="btn small" id="b-cmp-close">Close</button></div></div><div id="b-cmp-body"></div></div></dialog>
  </div>`);
  view.append(el);
  B.el = el;
  wire();
  window.__boardSelect = (id) => { B.sel = id || null; drawList(); drawDrawer(); };
  const esc2 = (e) => {
    if (e.key === 'Escape' && B && B.sel && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && !document.querySelector('dialog[open]')) location.hash = `#/${B.shelf}`;
  };
  document.addEventListener('keydown', esc2);
  window.addEventListener('hashchange', () => { if (!location.hash.startsWith(`#/${shelf}`)) document.removeEventListener('keydown', esc2); }, { once: false });
  const [cards, meta] = await Promise.all([cached(`/api/sb/cards?shelf=${shelf}`, (fresh) => { B.cards = fresh; drawList(); }), cached('/api/sb/meta').catch(() => ({ settings: {} }))]);
  B.cards = cards; B.meta = meta;
  B.statuses = (meta.settings?.statuses || {})[shelf] || [];
  el.querySelector('#b-status').innerHTML = `<option value="all">Every status</option>${B.statuses.map((s) => `<option value="${esc(s.id)}" ${B.p.status === s.id ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}<option value="partial" ${B.p.status === 'partial' ? 'selected' : ''}>Partial (fetch failed)</option>`;
  drawList(); drawDrawer();
}

function filtered() {
  const terms = B.p.q.toLowerCase().split(/\s+/).filter(Boolean);
  const [, key] = SORTS[B.p.sort] || SORTS.upload;
  return B.cards.filter((c) => (B.p.hidden ? c.hidden : !c.hidden)
      && (B.p.status === 'all' || (B.p.status === 'partial' ? c.partial : c.status === B.p.status))
      && (B.p.kind === 'all' || (B.p.kind === 'short' ? c.isShorts : !c.isShorts))
      && terms.every((t) => `${c.title} ${c.channel} ${(c.tags || []).join(' ')} ${c.id} ${c.note || ''}`.toLowerCase().includes(t)))
    .sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * B.p.dir; });
}
const statusOf = (c) => B.statuses.find((s) => s.id === c.status);

function drawList() {
  drawHeader();
  const list = filtered();
  const tot = list.reduce((s, c) => s + (c.views || 0), 0);
  B.el.querySelector('#b-lede').textContent = `${list.length} of ${B.cards.length} cards · ${fmt(tot)} views shown${B.shelf === 'ideas' ? '' : ' · public numbers from the last resync'}`;
  const host = B.el.querySelector('#b-list');
  if (B.p.view === 'wall') {
    const set = B.meta?.settings || {}, vf = set.visibleFields || {};
    host.innerHTML = list.length ? `<div class="wall ${set.density === 'compact' ? 'compact' : ''} ${set.shortsFit === 'fit' ? 'fit' : ''}">${list.map((c) => { const st = statusOf(c); return `<a class="chip ${c.isShorts ? '' : 'wide'} ${c.id === B.sel ? 'sel' : ''}" href="#/${B.shelf}/${c.id}" title="${esc(c.title)}">
      <div class="img" style="background-image:url(${thumb(c.id)})">${st ? `<span class="band" style="background:${esc(st.color)}"></span>` : ''}${c.partial ? '<span class="pill bad flag">partial</span>' : (c.links || []).length ? '<span class="pill flag">linked</span>' : ''}${cmpList().includes(c.id) ? '<span class="pill warn flag" style="left:auto;right:8px">compare</span>' : ''}</div>
      <div class="meta"><div class="t">${esc(c.title || c.id)}</div>${vf.channel !== false && B.shelf === 'ideas' ? `<div class="small muted ellipsis">${esc(c.channel || '')}</div>` : ''}<div class="v">${vf.views !== false ? `<b>${fmt(c.views)}</b>` : '<span></span>'}<span>${vf.upload !== false && c.uploadIso ? c.uploadIso.slice(0, 10) : ''}</span></div></div></a>`; }).join('')}</div>`
      : '<p class="empty">No card matches.</p>';
  } else {
    host.innerHTML = `<div class="panel"><div class="table-wrap"><table class="list"><thead><tr><th></th><th>Title</th><th>${B.shelf === 'ideas' ? 'Channel' : 'Linked idea'}</th><th>Status</th>
      <th class="r">Views</th><th class="r">Views/day</th><th class="r">Likes</th><th class="r">Like %</th><th class="r">Comments</th><th class="r">Length</th><th class="r">Uploaded</th></tr></thead><tbody>
      ${list.map((c) => { const st = statusOf(c); return `<tr class="click ${c.id === B.sel ? 'sel' : ''}" data-id="${c.id}"><td class="thumb"><img src="${thumb(c.id)}" alt="" loading="lazy"></td>
        <td><div class="ellipsis" style="max-width:480px">${esc(c.title)}</div><div class="small muted">${c.id}${c.partial ? ' · <span class="bad-ink">partial</span>' : ''}</div></td>
        <td class="small ellipsis" style="max-width:240px">${B.shelf === 'ideas' ? esc(c.channel || '') : esc((c.links || [])[0]?.title || '—')}</td>
        <td>${st ? `<span class="row small"><span class="swatch" style="background:${esc(st.color)}"></span>${esc(st.label)}</span>` : '—'}</td>
        <td class="r num"><b>${fmt(c.views)}</b></td><td class="r num">${fmt(c.viewsPerDay)}</td><td class="r num">${fmt(c.likes)}</td>
        <td class="r num">${c.likeRate != null ? (c.likeRate * 100).toFixed(2) : '—'}</td><td class="r num">${fmt(c.comments)}</td>
        <td class="r num">${c.duration ? `${Math.floor(c.duration / 60)}:${String(c.duration % 60).padStart(2, '0')}` : '—'}</td><td class="r muted">${c.uploadIso ? c.uploadIso.slice(0, 10) : '—'}</td></tr>`; }).join('') || '<tr><td colspan="11" class="empty">No card matches.</td></tr>'}
      </tbody></table></div></div>`;
    host.querySelectorAll('tr[data-id]').forEach((tr) => { tr.onclick = () => { location.hash = `#/${B.shelf}/${tr.dataset.id}`; }; });
  }
}

async function drawDrawer() {
  const board = B.el.querySelector('#b-board');
  let dr = board.querySelector('.drawer');
  if (!B.sel) { dr?.remove(); board.classList.remove('has-drawer'); return; }
  if (!dr) { dr = document.createElement('aside'); dr.className = 'drawer'; board.append(dr); }
  board.classList.add('has-drawer');
  const base = B.cards.find((c) => c.id === B.sel);
  dr.innerHTML = '<p class="muted">Loading…</p>';
  let card;
  try { card = (await get(`/api/sb/card/${B.sel}`)).card; } catch (e) { dr.innerHTML = `<p class="bad-ink">${esc(e.message)}</p>`; return; }
  if (B.sel !== card.id) return;
  card = { ...base, ...card };
  const other = B.shelf === 'ideas' ? 'videos' : 'ideas';
  const dset = B.meta?.settings || {}, dvf = dset.visibleFields || {};
  const st = statusOf(card);
  const local = card.media?.videoPath;
  dr.innerHTML = `
    <div class="spread" style="margin-bottom:12px"><span class="small muted">${card.id}</span><button class="btn small text" id="d-close" aria-label="Close">Close</button></div>
    <div id="d-hero">${local ? `<video class="hero" controls preload="metadata" src="/media/sb/video/${card.id}" poster="${thumb(card.id)}" style="max-height:${Math.round(52 * (dset.watchSize || 100) / 100)}vh"></video>` : dvf.thumbnail !== false ? `<img class="hero zoomable" id="d-thumb" src="${thumb(card.id)}" alt="" title="Click to zoom">` : ''}</div>
    ${card.partial || card.fetchError || card.syncError ? `<p class="small bad-ink" style="margin-top:10px">${card.partial ? 'Partial card: ' : 'Last resync failed: '}${esc(card.fetchError || card.syncError || 'metadata missing')}</p>` : ''}
    <h2 class="h2" style="margin-top:12px">${esc(card.title)}</h2>
    <p class="small muted">${esc(card.channel || '')} · ${card.uploadIso ? card.uploadIso.slice(0, 10) : 'no date'} · ${card.duration ? card.duration + ' s' : ''} ${card.isShorts ? '· Short' : ''}</p>
    <div class="figures" style="grid-template-columns:repeat(4,1fr);margin-top:14px;padding:12px 0">
      <div class="fig"><b style="font-size:22px">${fmt(card.views)}</b><span>views</span></div><div class="fig"><b style="font-size:22px">${fmt(card.viewsPerDay)}</b><span>per day</span></div>
      <div class="fig"><b style="font-size:22px">${card.likeRate != null ? (card.likeRate * 100).toFixed(2) + '%' : '—'}</b><span>likes</span></div><div class="fig"><b style="font-size:22px">${fmt(card.comments)}</b><span>comments</span></div></div>
    <div id="d-chart" style="margin-top:12px"></div>
    <p class="small muted">${(card.statLog || []).length} stat log points · last ${ago((card.statLog || []).slice(-1)[0]?.at)}</p>
    <div style="display:grid;gap:12px;margin-top:16px">
      <label class="field">Status<select id="d-status">${B.statuses.map((s) => `<option value="${esc(s.id)}" ${s.id === card.status ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label>
      <label class="field">${B.shelf === 'ideas' ? 'Blender scene plan' : 'Production note'}<textarea id="d-note" rows="5">${esc(card.note || '')}</textarea></label>
      ${(B.meta?.settings?.customTags || []).length ? `<div class="field small muted">Your tags<div class="tags" id="d-ctags" style="margin-top:4px">${B.meta.settings.customTags.map((t) => `<button type="button" class="ctag ${(card.customTags || []).includes(t.id) ? 'on' : ''}" data-ct="${esc(t.id)}" style="--c:${esc(t.color)}">${esc(t.name)}</button>`).join('')}</div></div>` : ''}
      <div class="row"><button class="btn small primary" id="d-save">Save</button><button class="btn small" id="d-hide">${card.hidden ? 'Show again' : 'Hide card'}</button>
        <button class="btn small" id="d-cmp">${cmpList().includes(card.id) ? 'Remove from compare' : 'Add to compare'}</button><span class="grow"></span><button class="btn small text bad-ink" id="d-del">Delete card</button></div>
    </div>
    <h3 class="small muted" style="margin:20px 0 6px">Linked ${other === 'ideas' ? 'idea' : 'video'}</h3>
    ${(card.links || []).length ? (card.links || []).map((l) => `<div class="row" style="align-items:flex-start;flex-wrap:nowrap"><img src="${thumb(l.id)}" alt="" style="width:36px;height:64px;object-fit:cover;border-radius:3px"><div style="min-width:0"><a class="link" href="#/${other}/${l.id}">${esc(l.title || l.id)}</a><p class="small soft" style="margin-top:4px">${esc(l.note || '')}</p>
      <button class="btn small text" data-unlink="${l.id}">Unlink</button></div></div>`).join('')
      : `<div class="row"><select id="d-linkto" style="flex:1;min-width:0"><option value="">Link to…</option></select><button class="btn small" id="d-link">Link</button></div>
         <textarea id="d-linknote" rows="2" placeholder="What changed against the ${other === 'ideas' ? 'idea' : 'video'} (stored on the link)" style="margin-top:8px"></textarea>`}
    <h3 class="small muted" style="margin:20px 0 6px">Actions</h3>
    <div class="row">
      ${B.shelf === 'videos' ? `<a class="btn small primary" href="#/stats/${card.id}">Full stats</a>` : ''}<button class="btn small" id="d-watch">Watch here</button><button class="btn small" id="d-resync">${card.partial ? 'Retry fetch' : 'Resync stats'}</button>
      <a class="btn small" href="https://www.youtube.com/${card.isShorts ? 'shorts/' : 'watch?v='}${card.id}" target="_blank" rel="noopener">Open on YouTube</a>
      <button class="btn small" data-dl="best">${local ? 'Downloaded' : 'Download video'}</button><button class="btn small" data-dl="720p">720p</button><button class="btn small" data-dl="audio">Audio</button>
    </div>
    <div class="row" style="margin-top:8px"><button class="btn small text" data-copy="title">Copy title</button><button class="btn small text" data-copy="tags">Copy tags</button>
      <button class="btn small text" data-copy="desc">Copy description</button><button class="btn small text" data-copy="seo">Copy SEO pack</button><button class="btn small text" data-copy="json">Copy JSON</button></div>
    ${dvf.categories !== false && (card.categories || []).length ? `<h3 class="small muted" style="margin:18px 0 6px">Categories</h3><div class="tags">${card.categories.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
    ${dvf.tags !== false && (card.tags || []).length ? `<h3 class="small muted" style="margin:18px 0 6px">Tags</h3><div class="tags">${card.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
    ${dvf.description !== false && card.description ? `<details style="margin-top:14px" ${dset.autoExpandDesc ? 'open' : ''}><summary class="small muted" style="cursor:pointer">Description (${card.description.length} characters)</summary><p class="small soft" style="white-space:pre-wrap;margin-top:8px">${esc(card.description)}</p></details>` : ''}`;
  const pts = (card.statLog || []).map((e) => [new Date(e.at).getTime(), e.views]).filter((p) => p[1] != null);
  const up = card.uploadIso ? new Date(card.uploadIso).getTime() : null;
  if (pts.length) {
    const series = (up ? [[0, 0]] : []).concat(pts.map(([t, v]) => [up ? Math.max(0, (t - up) / 864e5) : (t - pts[0][0]) / 864e5, v]));
    lines(dr.querySelector('#d-chart'), [{ name: 'views', points: series, hl: true }], { height: 150, xLabel: (x) => `day ${x.toFixed(x < 3 ? 1 : 0)}` });
  }
  const refreshCards = async () => { forget('/api/sb/'); B.cards = await get(`/api/sb/cards?shelf=${B.shelf}&fresh=1`); drawList(); drawDrawer(); };
  dr.querySelector('#d-close').onclick = () => { location.hash = `#/${B.shelf}`; };
  dr.querySelector('#d-save').onclick = async () => {
    try { await post(`/api/sb/card/${card.id}/edit`, { status: dr.querySelector('#d-status').value, note: dr.querySelector('#d-note').value }); toast('Saved'); refreshCards(); }
    catch (e) { toast(e.message, true); }
  };
  dr.querySelector('#d-hide').onclick = async () => {
    try { await post(`/api/sb/card/${card.id}/edit`, { hidden: !card.hidden }); toast(card.hidden ? 'Shown again' : 'Hidden'); refreshCards(); } catch (e) { toast(e.message, true); }
  };
  const zt = dr.querySelector('#d-thumb');
  if (zt) zt.onclick = () => {
    const d = document.createElement('dialog');
    d.style.cssText = 'padding:8px;width:auto;max-width:96vw';
    d.innerHTML = `<img src="${thumb(card.id)}" alt="" style="display:block;max-height:${Math.min(94, Math.round(70 * (dset.zoomSize || 100) / 100))}vh;max-width:94vw">`;
    d.onclick = () => d.close(); d.onclose = () => d.remove();
    document.body.append(d); d.showModal();
  };
  dr.querySelector('#d-watch').onclick = () => {
    dr.querySelector('#d-hero').innerHTML = `<iframe class="hero" style="width:100%;aspect-ratio:${card.isShorts ? '9/16' : '16/9'};border:0;max-height:${Math.round(62 * (dset.watchSize || 100) / 100)}vh" allow="autoplay; encrypted-media; fullscreen" allowfullscreen
      src="https://www.youtube-nocookie.com/embed/${card.id}?autoplay=1&rel=0"></iframe>`;
  };
  dr.querySelector('#d-del').onclick = async () => {
    if (!confirm(`Delete "${card.title}" from ${B.shelf === 'ideas' ? 'Ideas' : 'My videos'}? Its links go too. (The board keeps a daily backup.)`)) return;
    try { await post(`/api/sb/card/${card.id}/delete`); toast('Deleted'); forget('/api/sb/'); B.cards = await get(`/api/sb/cards?shelf=${B.shelf}`); location.hash = `#/${B.shelf}`; drawList(); }
    catch (e) { toast(e.message, true); }
  };
  dr.querySelector('#d-cmp').onclick = () => { toggleCmp(card.id); drawList(); drawDrawer(); };
  dr.querySelectorAll('#d-ctags [data-ct]').forEach((b) => b.onclick = async () => {
    const cur = new Set(card.customTags || []);
    if (cur.has(b.dataset.ct)) cur.delete(b.dataset.ct); else cur.add(b.dataset.ct);
    try { await post(`/api/sb/card/${card.id}/edit`, { customTags: [...cur] }); card.customTags = [...cur]; b.classList.toggle('on'); } catch (e) { toast(e.message, true); }
  });
  dr.querySelector('#d-resync').onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = 'Resyncing…';
    try { await post(`/api/sb/card/${card.id}/resync`); toast('Stats refreshed'); refreshCards(); } catch (err) { toast(err.message, true); e.target.disabled = false; }
  };
  dr.querySelectorAll('[data-dl]').forEach((b) => b.onclick = async () => {
    b.disabled = true; b.textContent = 'Downloading…';
    try { const r = await post(`/api/sb/card/${card.id}/media`, { quality: b.dataset.dl }); toast(`Saved: ${r.media?.videoPath || 'done'}`); refreshCards(); }
    catch (e) { toast(e.message, true); b.disabled = false; }
  });
  const copy = { title: card.title, tags: (card.tags || []).join(', '), desc: card.description || '',
    seo: `${card.title}\n\n${card.description || ''}\n\nTags: ${(card.tags || []).join(', ')}`, json: JSON.stringify(card, null, 2) };
  dr.querySelectorAll('[data-copy]').forEach((b) => b.onclick = async () => { await navigator.clipboard.writeText(copy[b.dataset.copy]); toast('Copied'); });
  dr.querySelectorAll('[data-unlink]').forEach((b) => b.onclick = async () => {
    if (!confirm('Remove this link? The link note is deleted with it.')) return;
    const ideaId = B.shelf === 'ideas' ? card.id : b.dataset.unlink, videoId = B.shelf === 'ideas' ? b.dataset.unlink : card.id;
    try { await del(`/api/sb/links?ideaId=${ideaId}&videoId=${videoId}`); toast('Unlinked'); refreshCards(); } catch (e) { toast(e.message, true); }
  });
  const linkSel = dr.querySelector('#d-linkto');
  if (linkSel) {
    const others = await cached(`/api/sb/cards?shelf=${other}`).catch(() => []);
    const pick = dset.hideLinked === false ? others : others.filter((o) => !(o.links || []).length);   // Sceneboard's "Hide linked"
    linkSel.innerHTML = `<option value="">Link to…</option>${pick.map((o) => `<option value="${o.id}">${(o.links || []).length ? '(linked) ' : ''}${esc((o.title || o.id).slice(0, 80))}</option>`).join('')}`;
    dr.querySelector('#d-link').onclick = async () => {
      if (!linkSel.value) return;
      const body = B.shelf === 'ideas' ? { ideaId: card.id, videoId: linkSel.value } : { ideaId: linkSel.value, videoId: card.id };
      const target = pick.find((o) => o.id === linkSel.value);
      if (target && (target.links || []).length) {
        if (!confirm('That card is already linked. Swap the link to this one?')) return;
        body.replace = true;
      }
      body.note = dr.querySelector('#d-linknote').value;
      try { await post('/api/sb/links', body); toast('Linked'); refreshCards(); } catch (e) { toast(e.message, true); }
    };
  }
}

// ---------------------------------------------------------------- compare (up to 4 cards, both shelves)
function cmpList() { try { return JSON.parse(localStorage.getItem('raio.compare') || '[]'); } catch { return []; } }
function toggleCmp(id) {
  let l = cmpList();
  if (l.includes(id)) l = l.filter((x) => x !== id);
  else { if (l.length >= 4) { toast('Compare holds 4 cards; remove one first', true); return; } l.push(id); }
  localStorage.setItem('raio.compare', JSON.stringify(l)); drawHeader();
}
async function openCompare() {
  const ids = cmpList();
  const cards = (await Promise.all(ids.map((id) => get(`/api/sb/card/${id}`).then((r) => r.card).catch(() => null)))).filter(Boolean);
  const rows = [['Views', (c) => c.views, 1], ['Views / day', (c) => c.viewsPerDay, 1], ['Likes', (c) => c.likes, 1], ['Like rate %', (c) => (c.likeRate != null ? +(c.likeRate * 100).toFixed(2) : null), 1],
    ['Comments', (c) => c.comments, 1], ['Age (days)', (c) => c.ageDays, 0], ['Length (s)', (c) => c.duration, 0], ['Uploaded', (c) => (c.uploadIso || '').slice(0, 10), 0]];
  const body = B.el.querySelector('#b-cmp-body');
  body.innerHTML = cards.length ? `<table class="list"><thead><tr><th></th>${cards.map((c) => `<th style="white-space:normal;max-width:220px"><img src="${thumb(c.id)}" alt="" style="width:60px;aspect-ratio:9/16;object-fit:cover;border-radius:4px;display:block;margin-bottom:6px">${esc(c.title)}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(([label, f, best]) => { const vals = cards.map(f); const top = best ? Math.max(...vals.filter((v) => typeof v === 'number')) : null;
      return `<tr><td class="muted">${label}</td>${vals.map((v) => `<td class="num ${best && v === top && cards.length > 1 ? 'good-ink' : ''}"><b>${typeof v === 'number' ? fmt(v) : esc(v ?? '—')}</b></td>`).join('')}</tr>`; }).join('')}</tbody></table>`
    : '<p class="empty">Add cards with Add to compare in a card.</p>';
  B.el.querySelector('#b-cmp').showModal();
}
function drawHeader() {
  const el = B.el;
  const partial = B.cards.filter((c) => c.partial).length;
  const r = el.querySelector('#b-retry'); r.hidden = !partial; r.textContent = `Retry ${partial} partial`;
  const c = el.querySelector('#b-compare'); const n = cmpList().length; c.hidden = !n; c.textContent = `Compare ${n}`;
}

function wire() {
  const el = B.el;
  el.querySelector('#b-retry').onclick = async () => {
    try { const r = await post('/api/sb/retry-partial', { shelf: B.shelf }); toast(`Retrying ${r.count} partial card(s) in the background`); } catch (e) { toast(e.message, true); }
  };
  el.querySelector('#b-compare').onclick = openCompare;
  const cc = el.querySelector('#b-chancheck');
  if (cc) cc.onclick = async () => {
    cc.disabled = true; cc.textContent = 'Checking…';
    try {
      const r = await post('/api/sb/channel-import', {});
      const parts = [`${r.added.length} new`, `${r.already} already here`];
      if (r.on_ideas.length) parts.push(`${r.on_ideas.length} on Ideas (left there)`);
      if (r.failed.length) parts.push(`${r.failed.length} failed`);
      toast(`${r.channel || 'Channel'}: checked ${r.checked} newest · ${parts.join(' · ')}${r.added.length ? ': ' + r.added.map((a) => a.title).join(', ') : ''}`, !!r.failed.length);
      if (r.added.length) { forget('/api/sb/'); B.cards = await get('/api/sb/cards?shelf=videos'); drawList(); }
    } catch (e) { toast(e.message, true); }
    cc.disabled = false; cc.textContent = 'Check my channel';
  };
  el.querySelector('#b-cmp-close').onclick = () => el.querySelector('#b-cmp').close();
  el.querySelector('#b-cmp-clear').onclick = () => { localStorage.setItem('raio.compare', '[]'); el.querySelector('#b-cmp').close(); drawHeader(); drawList(); };
  el.querySelector('#b-export').onclick = async () => {
    const r = await get(`/api/sb/export.txt?shelf=${B.shelf}`);
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.text], { type: 'text/plain' }));
    a.download = `raio-${B.shelf}-stats-${new Date().toISOString().slice(0, 10)}.txt`; a.click();
  };
  const redraw = () => { savePrefs(); drawList(); };
  el.querySelector('#b-q').oninput = (e) => { B.p.q = e.target.value; redraw(); };
  el.querySelector('#b-status').onchange = (e) => { B.p.status = e.target.value; redraw(); };
  el.querySelector('#b-sort').onchange = (e) => { B.p.sort = e.target.value; redraw(); };
  el.querySelector('#b-dir').onclick = (e) => { B.p.dir *= -1; e.target.textContent = B.p.dir < 0 ? '↓' : '↑'; redraw(); };
  el.querySelector('#b-hidden').onchange = (e) => { B.p.hidden = e.target.checked; redraw(); };
  el.querySelectorAll('#b-kind button').forEach((b) => b.onclick = () => { B.p.kind = b.dataset.k; el.querySelectorAll('#b-kind button').forEach((x) => x.setAttribute('aria-pressed', x === b)); redraw(); });
  el.querySelectorAll('#b-view button').forEach((b) => b.onclick = () => { B.p.view = b.dataset.v; el.querySelectorAll('#b-view button').forEach((x) => x.setAttribute('aria-pressed', x === b)); redraw(); });
  el.querySelector('#b-resync').onclick = async () => {
    const ids = filtered().map((c) => c.id);
    if (!ids.length || !confirm(`Resync ${ids.length} cards from YouTube? It runs in the background, three at a time.`)) return;
    const r = await post('/api/sb/resync', { ids }); toast(`Resyncing ${ids.length} cards (top bar shows progress)`); void r;
  };
  const dlg = el.querySelector('#b-add');
  el.querySelector('#b-addbtn').onclick = () => dlg.showModal();
  el.querySelector('#b-add-go').onclick = async (e) => {
    e.preventDefault();
    const text = el.querySelector('#b-urls').value;
    if (!text.trim()) { toast('Paste at least one link', true); return; }
    try {
      await post('/api/sb/add', { shelf: B.shelf, text, note: el.querySelector('#b-note')?.value || '' });
      dlg.close(); el.querySelector('#b-urls').value = '';
      toast('Adding in the background (top bar shows progress)');
      setTimeout(async () => { forget('/api/sb/'); B.cards = await get(`/api/sb/cards?shelf=${B.shelf}&fresh=1`); drawList(); }, 8000);
    } catch (err) { toast(err.message, true); }
  };
  el.querySelector('#b-chan-go').onclick = async () => {
    const out = el.querySelector('#b-chan-res'); out.textContent = 'Listing…';
    try {
      const r = await post('/api/sb/channel', { url: el.querySelector('#b-chan').value });
      const known = new Set(B.cards.map((c) => c.id));
      const fresh = (r.videos || []).filter((v) => !known.has(v.id));
      out.innerHTML = `${esc(r.channel || '')}: ${r.count} videos, ${fresh.length} not on this shelf. <button class="btn small text" type="button" id="b-chan-fill">Put the new ones in the box</button>`;
      out.querySelector('#b-chan-fill').onclick = () => { el.querySelector('#b-urls').value = fresh.map((v) => v.id).join('\n'); };
    } catch (err) { out.textContent = err.message; }
  };
}
