import { get, post, cached, forget, esc, h, toast, ago, verdictPill, ACTOR } from './api.js';
import { renderReview, teardownReview } from './review.js';
import { renderRender } from './render.js';
import { renderBoard } from './board.js';
import { renderAnalytics } from './analytics.js';
import { renderVideoStats } from './videopage.js';
import { bars, fmt } from './charts.js';

const view = document.getElementById('view');
const crumbs = document.getElementById('crumbs');
let pageTimers = [];
export function pageTimer(fn, ms) { pageTimers.push(setInterval(fn, ms)); }

export function setCrumbs(parts) {
  crumbs.innerHTML = parts.map((p, i) => (i === parts.length - 1
    ? `<span class="cur">${esc(p[0])}</span>`
    : `<a href="${p[1]}">${esc(p[0])}</a><span class="sep">/</span>`)).join('');
  document.title = `${parts[parts.length - 1][0]} · RAIO`;
}
export function nav(name) {
  document.querySelectorAll('.nav-a').forEach((a) => a.classList.toggle('on', a.dataset.nav === name));
}
export function wireRows(el) {
  el.querySelectorAll('[data-href]').forEach((tr) => {
    if (!tr.matches('a')) tr.tabIndex = 0;
    tr.onclick = (e) => { if (e.target.closest('button, input, select, a[href]:not([data-href])')) return; location.hash = tr.dataset.href; };
    tr.onkeydown = (e) => { if (e.key === 'Enter') location.hash = tr.dataset.href; };
  });
}
const thumb = (id) => `/media/sb/thumb/${id}`;
const poster = (vid) => `/media/poster/${vid}`;

// ---------------------------------------------------------------- live shell: services, BRM progress, counts, tasks
async function refreshShell() {
  try {
    const s = await get('/api/status');
    const svc = Object.values(s.services);
    const down = svc.filter((x) => !x.up);
    const box = document.getElementById('services');
    box.innerHTML = svc.map((x) => `<span class="svc" title="${esc(x.title)} ${x.up ? 'running' : 'stopped'} · ${esc(x.url)}"><span class="dot ${x.up ? 'up' : ''}"></span><span class="svc-label">${esc(x.title)}</span></span>`).join('') +
      (down.length ? `<button class="btn small" id="svc-start" title="Start ${down.map((d) => d.title).join(' and ')}">Start</button>` : '');
    const b = document.getElementById('svc-start');
    if (b) b.onclick = async () => {
      b.disabled = true; b.textContent = '…';
      try {
        const r = await post('/api/services/ensure', { names: down.map((d) => d.name), timeout: 40 });
        const failed = Object.entries(r).filter(([, v]) => !v.up).map(([k]) => k);
        toast(failed.length ? `Did not come up: ${failed.join(', ')} (Settings shows the log)` : 'Started', !!failed.length);
      } catch (e) { toast(e.message, true); }
      refreshShell();
    };
    const cr = document.getElementById('c-review');
    cr.hidden = !s.waiting_review.length; cr.textContent = s.waiting_review.length; cr.classList.add('hot');
    const brmUp = s.services.brm?.up;
    const mini = document.getElementById('brm-mini');
    const crr = document.getElementById('c-render');
    if (brmUp) {
      const st = await get('/api/brm/status');
      const pend = (st.by_status || {}).Pending || 0;
      crr.hidden = !pend && !st.rendering; crr.textContent = st.rendering ? `${Math.round((st.progress?.fraction || 0) * 100)}%` : pend;
      mini.hidden = !st.rendering;
      if (st.rendering) mini.innerHTML = `<span>${esc(st.current_job?.name || 'Rendering')}</span><span class="bar"><i style="width:${(st.progress?.fraction || 0) * 100}%"></i></span><span>${Math.round((st.progress?.fraction || 0) * 100)}%</span>`;
    } else { mini.hidden = true; crr.hidden = true; }
    const t = (await get('/api/tasks')).filter((x) => x.state === 'running');
    const tk = document.getElementById('tasks');
    tk.hidden = !t.length;
    if (t.length) tk.textContent = t.map((x) => `${x.label} ${x.done}/${x.total}`).join(' · ');
  } catch {
    document.getElementById('services').innerHTML = '<span class="svc"><span class="dot"></span><span class="svc-label">RAIO server down</span></span>';
  }
}

// ---------------------------------------------------------------- global search ( / )
let searchIndex = null;
async function buildIndex() {
  const [ideas, videos, projects] = await Promise.all([
    cached('/api/sb/cards?shelf=ideas').catch(() => []), cached('/api/sb/cards?shelf=videos').catch(() => []), cached('/api/projects?state=all').catch(() => []),
  ]);
  searchIndex = [
    ...projects.map((p) => ({ kind: 'Project', text: `${p.id} ${p.name}`, label: `${p.id} · ${p.name}`, href: `#/p/${encodeURIComponent(p.id)}` })),
    ...videos.map((c) => ({ kind: 'My video', text: `${c.title} ${c.id}`, label: c.title, img: thumb(c.id), href: `#/videos/${c.id}` })),
    ...videos.map((c) => ({ kind: 'Stats', text: `stats ${c.title} ${c.id}`, label: c.title, img: thumb(c.id), href: `#/stats/${c.id}` })),
    ...ideas.map((c) => ({ kind: 'Idea', text: `${c.title} ${c.channel || ''} ${c.id}`, label: c.title, img: thumb(c.id), href: `#/ideas/${c.id}` })),
  ];
}
function wireSearch() {
  const q = document.getElementById('q'), res = document.getElementById('q-res');
  let sel = 0, hits = [];
  const draw = () => {
    res.hidden = !hits.length;
    res.innerHTML = hits.map((x, i) => `<a href="${x.href}" class="${i === sel ? 'on' : ''}">${x.img ? `<img src="${x.img}" alt="" loading="lazy">` : ''}<span class="ellipsis">${esc(x.label)}</span><span class="kind">${x.kind}</span></a>`).join('');
  };
  q.onfocus = () => { if (!searchIndex) buildIndex(); };
  q.oninput = async () => {
    if (!searchIndex) await buildIndex();
    const terms = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    hits = terms.length ? searchIndex.filter((x) => terms.every((t) => x.text.toLowerCase().includes(t))).slice(0, 12) : [];
    sel = 0; draw();
  };
  q.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(hits.length - 1, sel + 1); draw(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
    if (e.key === 'Enter' && hits[sel]) { location.hash = hits[sel].href; q.value = ''; hits = []; draw(); q.blur(); }
    if (e.key === 'Escape') { q.value = ''; hits = []; draw(); q.blur(); }
  };
  q.onblur = () => setTimeout(() => { res.hidden = true; }, 150);
  res.onclick = () => { q.value = ''; hits = []; res.hidden = true; };
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) { e.preventDefault(); q.focus(); }
  });
}

// ---------------------------------------------------------------- Today
async function renderHome() {
  nav('home'); setCrumbs([['Today']]);
  const draw = async () => {
    const [s, act, sum, ideas] = await Promise.all([
      get('/api/status'), get('/api/activity?limit=12'),
      cached('/api/analytics/summary').catch(() => null), cached('/api/sb/cards?shelf=ideas').catch(() => []),
    ]);
    let brm = null, jobs = [];
    if (s.services.brm?.up) { try { brm = await get('/api/brm/status'); jobs = (await cached('/api/brm/jobs')).jobs; } catch { /* BRM went away */ } }
    const vids = sum ? await cached('/api/analytics/videos').catch(() => []) : [];
    const waiting = s.waiting_review, inbox = s.inbox;
    const sbUp = true;                       // the board is built into RAIO now
    const daysLeft = Math.max(0, Math.ceil((new Date('2026-12-25T23:59:59') - new Date()) / 864e5) - 1);
    const SB_OFF = 'Sceneboard is stopped. Press Start in the sidebar to see this.';
    const pend = brm ? (brm.by_status || {}).Pending || 0 : 0;
    const brmLine = !s.services.brm?.up ? 'BRM is not running' : brm?.rendering ? `BRM is rendering ${brm.current_job?.name || ''}` : pend ? `${pend} jobs wait in BRM` : 'BRM is idle';
    const title = waiting.length ? `${waiting.length} ${waiting.length === 1 ? 'cut waits' : 'cuts wait'} for your review` : 'Nothing waits for your review';
    const statuses = { building: 0, todo: 1 };
    const nextIdeas = ideas.filter((c) => !c.hidden && c.status in statuses && !(c.links || []).length)
      .sort((a, b) => statuses[a.status] - statuses[b.status] || (b.viewsPerDay || 0) - (a.viewsPerDay || 0)).slice(0, 8);
    const recent = vids.slice(0, 20).reverse();
    view.innerHTML = '';
    const el = h(`<div class="page">
      <h1 class="title">${title}</h1>
      <p class="lede">${brmLine}. ${inbox.length ? `${inbox.length} finished ${inbox.length === 1 ? 'review is' : 'reviews are'} not read by Claude yet.` : 'Claude has read every finished review.'} ${daysLeft} days to the monetization deadline (25 Dec).${sbUp ? '' : ' Sceneboard is stopped, so views and ideas are hidden.'}</p>
      <div class="figures">
        <a class="fig" href="#/review"><b>${waiting.length}</b><span>waiting for you</span></a>
        <a class="fig" href="#/review"><b>${inbox.length}</b><span>unread by Claude</span></a>
        <a class="fig" href="#/render"><b>${brm?.rendering ? Math.round((brm.progress?.fraction || 0) * 100) + '%' : pend}</b><span>${brm?.rendering ? 'current render' : 'BRM jobs pending'}</span></a>
        <div class="fig"><b>${daysLeft}</b><span>days to 25 Dec</span></div>
        <a class="fig" href="#/analytics"><b>${sum ? fmt(sum.views_28d_uploads) : '—'}</b><span>public views, uploads of the last 28 days</span></a>
        <a class="fig" href="#/analytics"><b>${sum ? sum.uploads_28d : '—'}</b><span>uploads in 28 days${sum?.last_upload ? `, last ${sum.last_upload}` : ''}</span></a>
        <a class="fig" href="#/analytics"><b>${sum ? fmt(sum.total_views) : '—'}</b><span>public views, all ${sum ? sum.videos : ''} videos</span></a>
      </div>
      <div class="grid">
        <section class="panel span-8 md-12 xl-4"><div class="panel-head"><h2 class="h2">Waiting for your review</h2><a href="#/review">All reviews</a></div>
          ${waiting.length ? `<div class="posters">${waiting.map((w) => `<a class="poster" href="#/v/${w.version}"><div class="img" style="background-image:url(${poster(w.version)})"></div>
            <div><b>${esc(w.project)}</b> <span class="muted">v${w.n}</span><div class="small muted ellipsis">${esc(w.item)} · ${esc(ACTOR[w.submitted_by] || w.submitted_by)} · ${ago(w.created_at)}</div></div></a>`).join('')}</div>`
            : '<p class="empty">When Claude submits a cut (raio_submit), it shows up here.</p>'}
          ${inbox.length ? `<h3 class="small muted" style="margin:18px 0 6px">Reviewed, not read by Claude yet</h3><table class="list compact"><tbody>${inbox.map((w) => `<tr class="click" data-href="#/v/${w.version}"><td><b>${esc(w.project)}</b> ${esc(w.item)} v${w.n}</td><td>${verdictPill(w.verdict)}</td><td class="r num">${w.open_notes} open</td></tr>`).join('')}</tbody></table>` : ''}
        </section>
        <section class="panel span-4 md-12 xl-4"><div class="panel-head"><h2 class="h2">Render</h2><a href="#/render">Open BRM</a></div>
          ${!s.services.brm?.up ? '<p class="empty">BRM is not running. Start it from the sidebar.</p>' : `
          ${brm?.rendering ? `<p><b>${esc(brm.current_job?.name || '')}</b></p><div class="bar" style="margin:8px 0"><i style="width:${(brm.progress?.fraction || 0) * 100}%"></i></div><p class="small muted">${esc(brm.progress?.job || '')} · ${esc(brm.progress?.elapsed || '')}</p>` : `<p class="muted">${pend ? `${pend} pending, not rendering.` : 'Idle.'} ${Object.entries(brm?.by_status || {}).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(' · ')}</p>`}
          <table class="list compact" style="margin-top:10px"><tbody>${jobs.filter((j) => j.status !== 'Done').slice(0, 6).map((j) => `<tr><td class="ellipsis" style="max-width:220px">${esc(j.name)}</td><td class="r">${j.status === 'Rendering' ? '<span class="pill warn">Rendering</span>' : j.status === 'Failed' ? '<span class="pill bad">Failed</span>' : `<span class="pill">${esc(j.status)}</span>`}</td></tr>`).join('') ||
            ''}</tbody></table>
          <h3 class="small muted" style="margin:14px 0 4px">Recently finished</h3>
          <table class="list compact"><tbody>${jobs.filter((j) => j.status === 'Done').slice(-8).reverse().map((j) => `<tr><td><b>${esc(j.project || '')}</b></td><td class="ellipsis" style="max-width:220px">${esc(j.name)}</td><td class="r muted small">${esc(j.last_duration || '')}</td></tr>`).join('') || '<tr><td class="empty">Nothing rendered yet.</td></tr>'}</tbody></table>`}
        </section>
        <section class="panel span-8 md-12 xl-8"><div class="panel-head"><h2 class="h2">${sbUp ? `Views of your last ${recent.length} uploads` : 'Views of your uploads'}</h2><a href="#/analytics">Analytics</a></div>
          <div id="home-bars"></div><p class="small muted" style="margin-top:6px">Public views from the last resync. Blue: uploads since the mission started (25 Nov).</p></section>
        <section class="panel span-4 md-12 xl-4"><div class="panel-head"><h2 class="h2">Fastest recent uploads</h2><a href="#/videos">My videos</a></div>
          <table class="list compact"><tbody>${(sum?.top_recent || []).map((v) => `<tr class="click" data-href="#/stats/${v.id}"><td class="thumb"><img src="${thumb(v.id)}" alt="" loading="lazy"></td><td><div class="ellipsis" style="max-width:260px">${esc(v.title)}</div><div class="small muted">${esc(v.project || '')} ${v.upload}</div></td><td class="r num"><b>${fmt(v.viewsPerDay)}</b><div class="small muted">/day</div></td></tr>`).join('') || `<tr><td class="empty">${sbUp ? 'No uploads in the last 28 days.' : SB_OFF}</td></tr>`}</tbody></table></section>
        <section class="panel span-7 md-12 xl-12"><div class="panel-head"><h2 class="h2">Next ideas to build</h2><a href="#/ideas">All ideas</a></div>
          ${nextIdeas.length ? `<div class="wall">${nextIdeas.map((c) => `<a class="chip" href="#/ideas/${c.id}"><div class="img" style="background-image:url(${thumb(c.id)})"></div><div class="meta"><div class="t">${esc(c.title)}</div><div class="v"><b>${fmt(c.views)}</b><span>${fmt(c.viewsPerDay)}/d</span></div></div></a>`).join('')}</div>` : `<p class="empty">${sbUp ? 'No ideas marked to do or building.' : SB_OFF}</p>`}</section>
        <section class="panel span-5 md-12 xl-4"><div class="panel-head"><h2 class="h2">Latest activity</h2><a href="#/activity">Full log</a></div>
          <table class="list compact"><tbody>${act.map((a) => `<tr><td class="muted small" style="width:90px">${ago(a.at)}</td><td style="width:80px">${esc(ACTOR[a.actor] || a.actor)}</td><td class="ellipsis" style="max-width:420px">${esc(a.action)} <span class="muted">${esc(a.target)}</span></td></tr>`).join('')}</tbody></table></section>
      </div></div>`);
    view.append(el);
    wireRows(el);
    const since = '2026-11-25';
    const barsHost = el.querySelector('#home-bars');
    const drawBars = () => (!sbUp ? (barsHost.innerHTML = `<p class="empty">${SB_OFF}</p>`) : bars(barsHost, recent.map((v) => ({ label: v.upload.slice(5), value: v.views, hl: v.upload >= since,
      tip: `${esc(v.title)}<br>${v.upload} · <b>${fmt(v.views)}</b> views`, onClick: () => { location.hash = `#/stats/${v.id}`; } })), { height: 220 }));
    drawBars();
    const ro = new ResizeObserver(() => drawBars()); ro.observe(barsHost);
  };
  await draw();
  pageTimer(() => { if (!document.hidden && location.hash.replace('#/', '') === '') draw(); }, 15000);
}

// ---------------------------------------------------------------- Review (all cuts)
async function renderReviews() {
  nav('review'); setCrumbs([['Review']]);
  const [s, list] = await Promise.all([get('/api/status'), get('/api/projects?state=active')]);
  const withItems = list.filter((p) => p.items);
  const details = await Promise.all(withItems.map((p) => get(`/api/projects/${encodeURIComponent(p.id)}`)));
  const rows = details.flatMap((p) => p.items.map((it) => ({ p, it, v: it.versions[0] }))).filter((r) => r.v);
  view.innerHTML = '';
  const el = h(`<div class="page">
    <h1 class="title">Review</h1>
    <p class="lede">Every cut Claude (or you) submitted. Open one to watch it, leave notes and give a verdict.</p>
    <div class="grid">
      <section class="panel span-12"><div class="panel-head"><h2 class="h2">Waiting for you (${s.waiting_review.length})</h2></div>
        ${s.waiting_review.length ? `<div class="posters">${s.waiting_review.map((w) => `<a class="poster" href="#/v/${w.version}"><div class="img" style="background-image:url(${poster(w.version)})"></div><div><b>${esc(w.project)}</b> <span class="muted">v${w.n}</span><div class="small muted ellipsis">${esc(w.item)} · ${ago(w.created_at)}</div></div></a>`).join('')}</div>` : '<p class="empty">Nothing waits for you.</p>'}
      </section>
      <section class="panel span-12"><div class="panel-head"><h2 class="h2">All cuts</h2><a href="#/projects">Projects</a></div>
        <div class="table-wrap"><table class="list"><thead><tr><th></th><th>Project</th><th>Cut</th><th>Latest</th><th>Verdict</th><th class="r">Open notes</th><th class="r">Versions</th><th>From</th><th class="r">Submitted</th></tr></thead><tbody>
        ${rows.map(({ p, it, v }) => `<tr class="click ${it.rejected ? 'struck' : ''}" data-href="#/v/${v.id}"><td class="thumb"><img src="${poster(v.id)}" alt="" loading="lazy"></td><td><b>${esc(p.id)}</b> <span class="muted">${esc(p.name)}</span></td><td class="pname">${esc(it.key)}</td><td>v${v.n}</td><td>${verdictPill(v.verdict)}</td><td class="r num">${v.open_notes}</td><td class="r num">${it.versions.length}</td><td>${esc(ACTOR[v.submitted_by] || v.submitted_by)}</td><td class="r muted">${ago(v.created_at)}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">Nothing submitted yet.</td></tr>'}
        </tbody></table></div></section>
    </div></div>`);
  view.append(el); wireRows(el);
}

// ---------------------------------------------------------------- projects
let projectFilter = 'active';
async function renderProjects() {
  nav('projects'); setCrumbs([['Projects']]);
  const list = await get(`/api/projects?state=${projectFilter}`);
  view.innerHTML = '';
  const el = h(`<div class="page">
    <div class="spread"><div><h1 class="title">Projects</h1><p class="lede">Every folder in the project roots. Crossing out hides a project and never touches its files.</p></div>
      <div class="row"><div class="seg" role="group" aria-label="Show">
        ${['active', 'struck', 'all'].map((s) => `<button aria-pressed="${s === projectFilter}" data-f="${s}">${s === 'struck' ? 'Crossed out' : s[0].toUpperCase() + s.slice(1)}</button>`).join('')}
      </div><button class="btn small" id="rescan">Rescan folders</button></div></div>
    <div class="panel" style="margin-top:var(--gap)"><div class="table-wrap">
      <table class="list"><thead><tr><th>Project</th><th>Name</th><th class="r">Cuts</th><th class="r">Versions</th><th class="r">Open notes</th><th>Last verdict</th><th class="r">Last submit</th><th>Folder</th></tr></thead>
      <tbody>${list.map((p) => `<tr class="click ${p.state === 'struck' ? 'struck' : ''}" data-href="#/p/${encodeURIComponent(p.id)}">
        <td class="pname"><b>${esc(p.id)}</b></td><td class="pname">${esc(p.name)}</td>
        <td class="r num">${p.items || '<span class="dash">0</span>'}</td><td class="r num">${p.versions || '<span class="dash">0</span>'}</td>
        <td class="r num">${p.open_notes ? `<b class="bad-ink">${p.open_notes}</b>` : '<span class="dash">0</span>'}</td>
        <td>${p.last ? verdictPill(p.last.verdict) : '<span class="dash">—</span>'}</td>
        <td class="r muted">${p.last ? ago(p.last.created_at) : '—'}</td><td class="muted small ellipsis" style="max-width:420px">${esc(p.folder)}</td></tr>`).join('') ||
        `<tr><td colspan="8" class="empty">${projectFilter === 'struck' ? 'No crossed-out projects.' : 'No projects found in the project folders.'}</td></tr>`}</tbody></table>
    </div></div></div>`);
  view.append(el);
  el.querySelectorAll('[data-f]').forEach((b) => b.onclick = () => { projectFilter = b.dataset.f; renderProjects(); });
  el.querySelector('#rescan').onclick = async () => { const r = await post('/api/projects/rescan'); toast(`${r.projects} project folders`); renderProjects(); };
  wireRows(el);
}

async function renderProject(pid) {
  nav('projects');
  const [p, blends, vids] = await Promise.all([get(`/api/projects/${encodeURIComponent(pid)}`), get(`/api/projects/${encodeURIComponent(pid)}/blends`).catch(() => []),
    cached('/api/analytics/videos').catch(() => [])]);
  const uploads = vids.filter((v) => v.project === p.id);
  setCrumbs([['Projects', '#/projects'], [`${p.id} · ${p.name}`]]);
  const struck = p.state === 'struck';
  const unsub = p.unsubmitted.filter((f) => f.state !== 'submitted');
  view.innerHTML = '';
  const el = h(`<div class="page">
    <div class="spread">
      <div><h1 class="title" style="${struck ? 'text-decoration:line-through;text-decoration-color:var(--negative)' : ''}">${esc(p.id)} · ${esc(p.name)}</h1>
        <p class="lede">${struck ? `Crossed out ${ago(p.struck_at)}${p.struck_reason ? ': ' + esc(p.struck_reason) : ''}. Nothing was moved or deleted.` : esc(p.folder)}</p></div>
      <div class="row">
        <button class="btn small" id="claude">Open Claude here</button>
        ${struck ? '<button class="btn small good" id="recover">Recover project</button>' : '<button class="btn small bad" id="strike">Cross out</button>'}
      </div>
    </div>
    <div class="grid">
      <section class="panel span-8 md-12"><div class="panel-head"><h2 class="h2">Cuts under review</h2></div>
        ${p.items.length ? `<table class="list"><thead><tr><th></th><th>Cut</th><th>Kind</th><th>Latest</th><th>Verdict</th><th class="r">Open notes</th><th class="r">Versions</th><th></th></tr></thead><tbody>
        ${p.items.map((it) => { const v = it.versions[0]; return `<tr class="click ${it.rejected ? 'struck' : ''}" data-href="#/v/${v ? v.id : ''}">
          <td class="thumb">${v ? `<img src="${poster(v.id)}" alt="" loading="lazy">` : ''}</td><td class="pname"><b>${esc(it.key)}</b></td><td class="muted">${esc(it.kind)}</td><td>v${v ? v.n : '—'}</td><td>${v ? verdictPill(v.verdict) : ''}</td>
          <td class="r num">${v ? v.open_notes : '—'}</td><td class="r num">${it.versions.length}</td>
          <td class="r"><button class="btn small text" data-rej="${it.id}" data-on="${it.rejected ? 0 : 1}">${it.rejected ? 'Restore' : 'Cross out'}</button></td></tr>`; }).join('')}
        </tbody></table>` : '<p class="empty">Nothing submitted yet. Claude submits with raio_submit, or add a file from edit/.</p>'}
        <h3 class="small muted" style="margin:20px 0 6px">In edit/, not under review</h3>
        ${unsub.length ? `<table class="list compact"><tbody>${unsub.map((f) => `<tr><td>${esc(f.name)} ${f.state === 'changed' ? '<span class="pill warn">changed since its last version</span>' : ''}</td>
          <td>${f.timeline ? '<span class="pill good">timeline</span>' : '<span class="dash">no timeline</span>'}</td><td class="r num">${(f.size / 1048576).toFixed(1)} MB</td>
          <td class="r muted">${ago(new Date(f.mtime * 1000).toISOString())}</td>
          <td class="r"><button class="btn small" data-add="${esc(f.path)}" data-key="${esc(f.key)}">Add for review</button></td></tr>`).join('')}</tbody></table>` : '<p class="empty">Every video in edit/ is under review.</p>'}
      </section>
      <section class="panel span-4 md-12"><div class="panel-head"><h2 class="h2">On YouTube</h2><a href="#/videos">My videos</a></div>
        ${uploads.length ? `<table class="list compact"><tbody>${uploads.map((v) => `<tr class="click" data-href="#/videos/${v.id}"><td class="thumb"><img src="${thumb(v.id)}" alt="" loading="lazy"></td><td><div class="ellipsis" style="max-width:240px">${esc(v.title)}</div><div class="small muted">${v.upload}</div></td><td class="r num"><b>${fmt(v.views)}</b></td></tr>`).join('')}</tbody></table>`
          : '<p class="empty">No upload linked to this project yet (board link notes starting with the project id are matched).</p>'}
        <h3 class="small muted" style="margin:20px 0 6px">Project notes</h3>
        <textarea id="pnotes" rows="6" placeholder="Anything about this project as a whole">${esc(p.notes_md || '')}</textarea>
        <div class="row" style="margin-top:10px"><button class="btn small" id="savenotes">Save notes</button></div>
      </section>
      <section class="panel span-12"><div class="panel-head"><h2 class="h2">.blend files (${blends.length})</h2><a href="#/render">Render page</a></div>
        <div class="table-wrap"><table class="list compact"><thead><tr><th style="width:40px"><input type="checkbox" id="b-all" aria-label="Select all"></th><th>File</th><th class="r">Size</th><th class="r">Saved</th></tr></thead><tbody>
        ${blends.map((b) => `<tr><td><input type="checkbox" data-blend="${esc(b.path)}" aria-label="Select ${esc(b.name)}"></td><td>${esc(b.name)}</td><td class="r num">${(b.size / 1048576).toFixed(1)} MB</td><td class="r muted">${ago(new Date(b.mtime * 1000).toISOString())}</td></tr>`).join('')}
        </tbody></table></div>
        <div class="row" style="margin-top:12px"><button class="btn small" id="b-add" disabled>Add selected to BRM</button><span class="small muted">Adds with the settings saved in each .blend; change them on the Render page.</span></div>
      </section>
    </div></div>`);
  view.append(el); wireRows(el);
  el.querySelectorAll('[data-rej]').forEach((b) => b.onclick = async (e) => {
    e.stopPropagation();
    await post(`/api/items/${b.dataset.rej}/${b.dataset.on === '1' ? 'reject' : 'restore'}`); renderProject(pid);
  });
  el.querySelectorAll('[data-add]').forEach((b) => b.onclick = async () => {
    b.disabled = true; b.textContent = 'Copying…';
    try {
      const r = await post('/api/submit', { project: p.id, path: b.dataset.add, item: b.dataset.key, message: 'added by you from edit/' });
      toast(`v${r.n} added${r.timeline ? ' with its timeline' : ''}`); location.hash = `#/v/${r.version}`;
    } catch (e) { toast(e.message, true); b.disabled = false; b.textContent = 'Add for review'; }
  });
  const sb = el.querySelector('#strike'), rb = el.querySelector('#recover');
  if (sb) sb.onclick = async () => {
    const reason = prompt(`Cross out ${p.id}? Files stay where they are. Reason (optional):`, '');
    if (reason === null) return;
    await post(`/api/projects/${encodeURIComponent(pid)}/strike`, { reason }); toast(`${p.id} crossed out`); renderProject(pid);
  };
  if (rb) rb.onclick = async () => { await post(`/api/projects/${encodeURIComponent(pid)}/recover`); toast(`${p.id} recovered`); renderProject(pid); };
  el.querySelector('#savenotes').onclick = async () => { await post(`/api/projects/${encodeURIComponent(pid)}/notes`, { markdown: el.querySelector('#pnotes').value }); toast('Saved'); };
  el.querySelector('#claude').onclick = async () => { await post(`/api/projects/${encodeURIComponent(pid)}/claude`, {}); toast('Opened Claude Code in the project folder'); };
  const boxes = [...el.querySelectorAll('[data-blend]')], addB = el.querySelector('#b-add');
  const upd = () => { const n = boxes.filter((x) => x.checked).length; addB.disabled = !n; addB.textContent = n ? `Add ${n} to BRM` : 'Add selected to BRM'; };
  boxes.forEach((x) => x.onchange = upd);
  el.querySelector('#b-all').onchange = (e) => { boxes.forEach((x) => { x.checked = e.target.checked; }); upd(); };
  addB.onclick = async () => {
    const paths = boxes.filter((x) => x.checked).map((x) => x.dataset.blend);
    try { const r = await post('/api/brm/call/add_files', { paths, select: false }); toast(`${r.added.length} added to BRM${r.skipped?.length ? `, ${r.skipped.length} skipped` : ''}`); }
    catch (e) { toast(e.message, true); }
  };
}

// ---------------------------------------------------------------- activity
async function renderActivity() {
  nav('activity'); setCrumbs([['Activity']]);
  const rows = await get('/api/activity?limit=500');
  let who = 'all';
  view.innerHTML = '';
  const el = h(`<div class="page"><h1 class="title">Activity</h1><p class="lede">Everything you, Claude and RAIO did, newest first.</p>
    <div class="toolbar"><div class="seg" role="group" aria-label="Who">${['all', 'user', 'claude', 'raio', 'cli'].map((a) => `<button data-who="${a}" aria-pressed="${a === 'all'}">${a === 'all' ? 'Everyone' : ACTOR[a]}</button>`).join('')}</div></div>
    <div class="panel"><div class="table-wrap"><table class="list compact"><thead><tr><th>When</th><th>Who</th><th>What</th><th>On</th><th>Detail</th></tr></thead><tbody id="act"></tbody></table></div></div></div>`);
  view.append(el);
  const draw = () => {
    el.querySelector('#act').innerHTML = rows.filter((a) => who === 'all' || a.actor === who).map((a) => `<tr><td class="muted num" style="white-space:nowrap">${esc(a.at.slice(0, 16).replace('T', ' '))}</td><td>${esc(ACTOR[a.actor] || a.actor)}</td><td>${esc(a.action)}</td><td class="ellipsis" style="max-width:280px">${esc(a.target)}</td>
      <td class="muted small ellipsis" style="max-width:640px">${esc(Object.entries(a.detail || {}).filter(([k]) => k !== 'trace').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · '))}</td></tr>`).join('');
  };
  el.querySelectorAll('[data-who]').forEach((b) => b.onclick = () => { who = b.dataset.who; el.querySelectorAll('[data-who]').forEach((x) => x.setAttribute('aria-pressed', x === b)); draw(); });
  draw();
}

// ---------------------------------------------------------------- settings
async function renderSettings() {
  nav('settings'); setCrumbs([['Settings']]);
  const [cfg, svc] = await Promise.all([get('/api/settings'), get('/api/services')]);
  view.innerHTML = '';
  const el = h(`<div class="page"><h1 class="title">Settings</h1><p class="lede">Saved in RAIO's data/config.json. BRM's own settings are on the Render page.</p>
    <div class="grid">
    <section class="panel span-6 md-12"><div class="panel-head"><h2 class="h2">Services</h2></div><table class="list"><tbody>
      ${Object.values(svc).map((s) => `<tr><td><span class="svc"><span class="dot ${s.up ? 'up' : ''}"></span><b>${esc(s.title)}</b></span></td><td class="muted">${esc(s.url)}</td><td>${s.up ? `running${s.pid ? ' · pid ' + s.pid : ''}${s.started_by_raio ? ' · started by RAIO' : ''}` : 'stopped'}</td>
        <td class="r"><div class="row" style="justify-content:flex-end">${s.up ? `<button class="btn small" data-svc="${s.name}" data-op="restart">Restart</button><button class="btn small bad" data-svc="${s.name}" data-op="stop">Stop</button>` : `<button class="btn small" data-svc="${s.name}" data-op="start">Start</button>`}</div></td></tr>
        ${s.log.length ? `<tr><td colspan="4"><pre class="log">${esc(s.log.join('\n'))}</pre></td></tr>` : ''}`).join('')}
    </tbody></table>
    <label class="row" style="margin-top:14px"><input type="checkbox" id="autostart" ${cfg.autostart_services ? 'checked' : ''}> Start BRM when RAIO starts</label></section>
    <section class="panel span-6 md-12"><div class="panel-head"><h2 class="h2">Claude Code</h2></div>
      <p class="soft">RAIO's tools are registered in Claude Code as <b>raio</b> (14 tools) and the <b>raio</b> skill is installed.</p>
      <label class="field" style="margin-top:14px">"Send to Claude" prompt ({project} {item} {n} {version})<textarea id="prompt" rows="4">${esc(cfg.claude.prompt_template)}</textarea></label>
      <div class="row" style="margin-top:10px"><button class="btn small" id="saveprompt">Save prompt</button><button class="btn small bad" id="quit">Quit RAIO server</button></div></section>
    <section class="panel span-6 md-12"><div class="panel-head"><h2 class="h2">Brave extension (RAIO Capture)</h2></div>
      <ol class="soft" style="padding-left:18px;display:grid;gap:4px;list-style:decimal">
        <li>Open <b>brave://extensions</b>, switch on <b>Developer mode</b> (top right).</li>
        <li><b>Load unpacked</b> → pick <span class="kbd">E:\\Sacred\\ai slop\\RAIO\\extension</span>. Pin it.</li>
        <li>Press <b>Pair extension</b> below and type the code into the extension.</li></ol>
      <div class="row" style="margin-top:14px"><button class="btn small primary" id="pair">Pair extension</button><b id="pair-code" class="num" style="font-size:26px;letter-spacing:.12em"></b><span class="small muted" id="pair-left"></span></div>
      <table class="list compact" style="margin-top:12px"><tbody>${(cfg.paired_extensions || []).map((e) => `<tr><td class="small">${esc(e.origin)}</td><td class="muted small">${esc((e.at || '').slice(0, 16).replace('T', ' '))}</td><td class="r"><button class="btn small text" data-unpair="${esc(e.origin)}">Unpair</button></td></tr>`).join('') || '<tr><td class="muted small">No extension paired yet.</td></tr>'}</tbody></table></section>
    <section class="panel span-6 md-12"><div class="panel-head"><h2 class="h2">Hourly stats sync</h2></div>
      <p class="soft">RAIO resyncs your recent uploads from YouTube (yt-dlp) so Analytics has hour-level history.</p>
      <div class="fields" style="margin-top:12px"><label class="row small"><input type="checkbox" id="ss-on" ${cfg.stats_sync?.enabled !== false ? 'checked' : ''}> Sync automatically</label>
        <label class="field">Every (minutes)<input type="number" id="ss-every" min="15" value="${esc(cfg.stats_sync?.every_min ?? 60)}"></label>
        <label class="field">Uploads of the last (days)<input type="number" id="ss-days" min="1" value="${esc(cfg.stats_sync?.max_age_days ?? 14)}"></label></div>
      <div class="row" style="margin-top:10px"><button class="btn small" id="ss-save">Save</button></div></section>
    <section class="panel span-12" id="board-panel"><div class="panel-head"><h2 class="h2">Video board (Ideas and My videos)</h2><span class="small muted">built into RAIO since 30 Nov; replaces the Sceneboard app</span></div><p class="muted">Loading…</p></section>
    <section class="panel span-12"><div class="panel-head"><h2 class="h2">Folders</h2></div><div style="display:grid;gap:14px">
      <label class="field">Project folders (one per line)<textarea id="roots" rows="2">${esc(cfg.project_roots.join('\n'))}</textarea></label>
      <div class="fields" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
        <label class="field">BRM folder<input type="text" id="brm" value="${esc(cfg.brm.repo)}"></label>
        <label class="field">Board downloads folder (videos saved from Ideas / My videos)<input type="text" id="sb" value="${esc(cfg.board?.downloads_dir || 'E:\\Sacred\\ai slop\\video ideas\\downloads')}"></label>
        <label class="field">Obsidian vault<input type="text" id="vault" value="${esc(cfg.obsidian.vault)}"></label></div>
      <label class="row"><input type="checkbox" id="md" ${cfg.write_review_md ? 'checked' : ''}> Write each finished review to the project's review/ folder as Markdown</label>
      <div class="row"><button class="btn small primary" id="save">Save</button></div></div></section>
    </div></div>`);
  view.append(el);
  el.querySelectorAll('[data-svc]').forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try { await post(`/api/services/${b.dataset.svc}/${b.dataset.op}`); if (b.dataset.op !== 'stop') await post('/api/services/ensure', { names: [b.dataset.svc] }); }
    catch (e) { toast(e.message, true); }
    refreshShell(); renderSettings();
  });
  el.querySelector('#autostart').onchange = async (e) => { await post('/api/settings', { autostart_services: e.target.checked }); toast('Saved'); };
  el.querySelector('#save').onclick = async () => {
    try {
      await post('/api/settings', { project_roots: el.querySelector('#roots').value.split('\n').map((s) => s.trim()).filter(Boolean),
        brm: { repo: el.querySelector('#brm').value.trim() }, board: { downloads_dir: el.querySelector('#sb').value.trim() },
        obsidian: { vault: el.querySelector('#vault').value.trim() }, write_review_md: el.querySelector('#md').checked });
      toast('Saved');
    } catch (e) { toast(e.message, true); }
  };
  el.querySelector('#saveprompt').onclick = async () => { await post('/api/settings', { claude: { prompt_template: el.querySelector('#prompt').value } }); toast('Saved'); };
  el.querySelector('#pair').onclick = async () => {
    const r = await post('/api/pair/start');
    el.querySelector('#pair-code').textContent = r.code;
    let left = r.expires_in;
    const tick = setInterval(() => {
      left -= 1; el.querySelector('#pair-left').textContent = left > 0 ? `valid for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'expired';
      if (left <= 0 || !document.body.contains(el)) clearInterval(tick);
    }, 1000);
    pageTimer(async () => {   // once the extension pairs, show it
      const c = await get('/api/settings'); if ((c.paired_extensions || []).length > (cfg.paired_extensions || []).length) { toast('Extension paired'); renderSettings(); }
    }, 2000);
  };
  el.querySelectorAll('[data-unpair]').forEach((b) => b.onclick = async () => { if (!confirm('Unpair this extension? It will need a new code.')) return; await post('/api/pair/unpair', { origin: b.dataset.unpair }); renderSettings(); });
  drawBoardPanel(el.querySelector('#board-panel'));
  el.querySelector('#ss-save').onclick = async () => {
    await post('/api/settings', { stats_sync: { enabled: el.querySelector('#ss-on').checked, every_min: Math.max(15, +el.querySelector('#ss-every').value || 60), max_age_days: Math.max(1, +el.querySelector('#ss-days').value || 14) } });
    toast('Saved');
  };
  el.querySelector('#quit').onclick = async () => { if (confirm('Quit the RAIO server? Claude Code starts it again when it needs it.')) { await post('/api/quit'); toast('RAIO server stopped'); } };
}

// ---------------------------------------------------------------- settings: the built-in video board
async function drawBoardPanel(box) {
  const [hl, meta, st] = await Promise.all([get('/api/sb/health').catch((e) => ({ error: e.message })), get('/api/sb/meta'), get('/api/status')]);
  const set = meta.settings || {};
  const shelves = [['ideas', 'Ideas'], ['videos', 'My videos']];
  // the channel most of My videos come from, offered as "Use <name>"
  const mineCards = await get('/api/sb/cards?shelf=videos').catch(() => []);
  const tally = {};
  mineCards.forEach((c) => { if (c.channelId) { tally[c.channelId] = tally[c.channelId] || { n: 0, name: c.channel, id: c.channelId }; tally[c.channelId].n++; } });
  const guess = Object.values(tally).sort((a, b) => b.n - a.n)[0];
  const statusRows = (shelf) => (set.statuses?.[shelf] || []).map((x, i) => `<div class="row st-row" data-shelf="${shelf}" data-i="${i}">
    <input type="color" value="${esc(x.color)}" aria-label="Colour"><input type="text" value="${esc(x.label)}" aria-label="Label" style="flex:1">
    <span class="small muted num">${esc(x.id)}</span><button class="btn small text" data-up title="Move up">↑</button><button class="btn small text bad-ink" data-rm title="Remove">Remove</button></div>`).join('');
  box.innerHTML = `<div class="panel-head"><h2 class="h2">Video board (Ideas and My videos)</h2><span class="small muted">built into RAIO since 30 Nov; replaces the Sceneboard app</span></div>
    ${st.old_sceneboard ? `<p class="warn-ink" style="margin-bottom:12px">The old Sceneboard app is still running (pid ${st.old_sceneboard.pid}), so RAIO can't answer its API on port 6767. <button class="btn small" id="old-sb-stop">Stop it</button></p>` : ''}
    <div class="grid" style="margin-top:0">
      <div class="span-6 md-12" style="display:grid;gap:10px;align-content:start">
        <table class="list compact"><tbody>
          <tr><td class="muted">yt-dlp</td><td>${hl.ytdlp ? esc(hl.ytdlp) : '<span class="bad-ink">not found (py -m pip install -U yt-dlp)</span>'}</td></tr>
          <tr><td class="muted">JS runtime / ffmpeg</td><td>${esc(hl.jsRuntime || 'none')} · ffmpeg ${hl.ffmpeg ? 'found' : '<span class="bad-ink">missing</span>'}</td></tr>
          <tr><td class="muted">Board file</td><td class="small">${esc(hl.store || '')}</td></tr>
          <tr><td class="muted">Cards</td><td>${meta.counts.ideas} ideas · ${meta.counts.videos} videos · ${meta.links.length} links</td></tr>
        </tbody></table>
        <h3 class="small muted" style="margin-top:8px">Your channel</h3>
        <div class="row" style="flex-wrap:nowrap"><input type="text" id="bd-chan" style="flex:1" placeholder="https://www.youtube.com/@yourchannel" value="${esc(set.myChannel || '')}">
          ${!set.myChannel && guess ? `<button class="btn small text" id="bd-chan-guess" title="Your uploads on My videos come from this channel">Use ${esc(guess.name)}</button>` : ''}</div>
        <div class="fields"><label class="field">Look at the newest (per tab)<input type="number" id="bd-latest" min="1" max="50" value="${esc(set.importLatest ?? 5)}"></label></div>
        <label class="row small"><input type="checkbox" id="bd-auto" ${set.autoImport ? 'checked' : ''}> Add my new uploads to My videos by themselves (checked with the hourly sync; repeats are skipped)</label>
        <h3 class="small muted" style="margin-top:8px">Fetching</h3>
        <div class="fields"><label class="field">Short when up to (seconds)<input type="number" id="bd-th" min="10" max="180" value="${esc(set.shortsThreshold ?? 75)}"></label>
          <label class="field">Fetch timeout per link (s)<input type="number" id="bd-to" min="10" max="180" value="${esc(set.timeoutSec ?? 45)}"></label>
          <label class="field">Download quality<select id="bd-q">${['best', '720p', 'audio'].map((q) => `<option ${q === (set.quality || 'best') ? 'selected' : ''}>${q}</option>`).join('')}</select></label></div>
        <label class="row small"><input type="checkbox" id="bd-single" ${set.singleVideoOnly !== false ? 'checked' : ''}> Fetch only the video when a link includes a playlist (off: add every video of the playlist)</label>
        <h3 class="small muted" style="margin-top:8px">Display</h3>
        <div class="fields"><label class="field">Wall density<select id="bd-dens">${[['comfortable', 'Comfortable'], ['compact', 'Compact']].map(([v, l]) => `<option value="${v}" ${(set.density || 'comfortable') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="field">Thumbnails<select id="bd-fit">${[['fill', 'Fill the tile'], ['fit', 'Fit (whole frame)']].map(([v, l]) => `<option value="${v}" ${(set.shortsFit || 'fill') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="field">Watch size (%)<input type="number" id="bd-watch" min="50" max="300" step="5" value="${esc(set.watchSize ?? 100)}"></label>
          <label class="field">Thumbnail zoom (%)<input type="number" id="bd-zoom" min="50" max="300" step="5" value="${esc(set.zoomSize ?? 100)}"></label></div>
        <div class="row small" style="gap:6px 16px;flex-wrap:wrap"><span class="muted">Show on cards:</span>${[['thumbnail', 'Thumbnail'], ['views', 'Views'], ['upload', 'Upload date'], ['channel', 'Channel'], ['tags', 'Tags'], ['categories', 'Categories'], ['description', 'Description']]
          .map(([k, l]) => `<label class="row"><input type="checkbox" data-vf="${k}" ${(set.visibleFields || {})[k] !== false ? 'checked' : ''}> ${l}</label>`).join('')}</div>
        <label class="row small"><input type="checkbox" id="bd-desc" ${set.autoExpandDesc ? 'checked' : ''}> Open descriptions automatically</label>
        <label class="row small"><input type="checkbox" id="bd-hl" ${set.hideLinked !== false ? 'checked' : ''}> Hide already-linked cards in the link picker</label>
        <div class="row"><button class="btn small primary" id="bd-save-gen">Save board settings</button></div>
        <h3 class="small muted" style="margin-top:8px">Backups</h3>
        <div class="row"><button class="btn small" id="bd-exp">Download full backup (JSON)</button><button class="btn small" id="bd-imp">Import a backup…</button><input type="file" id="bd-file" accept=".json" hidden>
          <button class="btn small text" id="bd-resb" title="Copy the board from the old Sceneboard data.json again">Re-import from Sceneboard</button></div>
        <p class="small muted">Every save keeps the previous version and one copy a day (14 days) in RAIO's data/board_backups.</p>
      </div>
      <div class="span-6 md-12" style="display:grid;gap:12px;align-content:start">
        ${shelves.map(([k, l]) => `<div><h3 class="small muted" style="margin-bottom:6px">${l} statuses (the first is where new cards start; linking moves an idea from the first to the last)</h3>
          <div class="st-list" data-shelf="${k}" style="display:grid;gap:6px">${statusRows(k)}</div>
          <button class="btn small text" data-add="${k}" style="margin-top:6px">+ Add status</button></div>`).join('')}
        <div><h3 class="small muted" style="margin-bottom:6px">Your tags</h3><div id="ct-list" style="display:grid;gap:6px">${(set.customTags || []).map((t, i) => `<div class="row ct-row" data-i="${i}"><input type="color" value="${esc(t.color)}" aria-label="Colour"><input type="text" value="${esc(t.name)}" aria-label="Name" style="flex:1"><button class="btn small text bad-ink" data-rm>Remove</button></div>`).join('')}</div>
          <button class="btn small text" id="ct-add" style="margin-top:6px">+ Add tag</button></div>
        <div class="row"><button class="btn small primary" id="bd-save-st">Save statuses and tags</button></div>
      </div>
    </div>`;
  const q = (sel) => box.querySelector(sel);
  const ob = q('#old-sb-stop');
  if (ob) ob.onclick = async () => { const r = await post('/api/services/old-sceneboard/stop'); toast(r.compat_api ? 'Old Sceneboard stopped; RAIO now answers port 6767' : 'Stopped'); drawBoardPanel(box); };
  q('#bd-save-gen').onclick = async () => {
    const visibleFields = Object.fromEntries([...box.querySelectorAll('[data-vf]')].map((c) => [c.dataset.vf, c.checked]));
    try {
      await post('/api/sb/settings', { myChannel: q('#bd-chan').value.trim(), importLatest: +q('#bd-latest').value || 5, autoImport: q('#bd-auto').checked,
        shortsThreshold: +q('#bd-th').value || 75, timeoutSec: Math.max(10, Math.min(180, +q('#bd-to').value || 45)), quality: q('#bd-q').value,
        singleVideoOnly: q('#bd-single').checked, density: q('#bd-dens').value, shortsFit: q('#bd-fit').value,
        watchSize: Math.max(50, Math.min(300, +q('#bd-watch').value || 100)), zoomSize: Math.max(50, Math.min(300, +q('#bd-zoom').value || 100)),
        visibleFields, autoExpandDesc: q('#bd-desc').checked, hideLinked: q('#bd-hl').checked });
      forget('/api/sb/'); toast('Board settings saved');
    } catch (e) { toast(e.message, true); }
  };
  const gb = q('#bd-chan-guess');
  if (gb) gb.onclick = () => { q('#bd-chan').value = `https://www.youtube.com/channel/${guess.id}`; gb.remove(); };
  q('#bd-exp').onclick = async () => {
    const d = await get('/api/sb/export.json');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 1)], { type: 'application/json' }));
    a.download = `raio-board-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  };
  q('#bd-imp').onclick = () => q('#bd-file').click();
  q('#bd-file').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    let data; try { data = JSON.parse(await f.text()); } catch { toast('That file is not JSON', true); return; }
    const src = data.file || data;
    if (!confirm(`Replace the whole board with ${f.name} (${(src.ideas || []).length} ideas, ${(src.videos || []).length} videos)? The current board is saved first.`)) return;
    try { const r = await post('/api/sb/import', { data: src }); forget('/api/sb/'); toast(`Imported ${r.ideas} ideas, ${r.videos} videos`); drawBoardPanel(box); } catch (err) { toast(err.message, true); }
  };
  q('#bd-resb').onclick = async () => {
    if (!confirm('Copy the board again from the old Sceneboard data.json? This replaces RAIO\u2019s board (it is saved first). Only useful if you used the old app after the move.')) return;
    try { const r = await post('/api/sb/import', { from_sceneboard: true }); forget('/api/sb/'); toast(`Re-imported ${r.ideas} ideas, ${r.videos} videos`); drawBoardPanel(box); } catch (err) { toast(err.message, true); }
  };
  const readStatuses = () => Object.fromEntries(shelves.map(([k]) => [k, [...box.querySelectorAll(`.st-list[data-shelf="${k}"] .st-row`)].map((r) => {
    const label = r.querySelector('input[type=text]').value.trim() || 'Status';
    const id = r.querySelector('.num').textContent.trim() || label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `s${Date.now()}`;
    return { id, label, color: r.querySelector('input[type=color]').value };
  })]));
  const readTags = () => [...box.querySelectorAll('#ct-list .ct-row')].map((r, i) => ({ id: r.dataset.id || `t${Date.now().toString(36)}${i}`, name: r.querySelector('input[type=text]').value.trim() || 'tag', color: r.querySelector('input[type=color]').value }));
  box.querySelectorAll('.ct-row').forEach((r) => { r.dataset.id = (set.customTags || [])[+r.dataset.i]?.id || ''; });
  box.addEventListener('click', (e) => {
    const row = e.target.closest('.st-row, .ct-row');
    if (e.target.matches('[data-rm]') && row) row.remove();
    if (e.target.matches('[data-up]') && row && row.previousElementSibling) row.parentNode.insertBefore(row, row.previousElementSibling);
    if (e.target.matches('[data-add]')) {
      const list = box.querySelector(`.st-list[data-shelf="${e.target.dataset.add}"]`);
      list.insertAdjacentHTML('beforeend', `<div class="row st-row"><input type="color" value="#64748b" aria-label="Colour"><input type="text" value="New status" aria-label="Label" style="flex:1"><span class="small muted num"></span><button class="btn small text" data-up>↑</button><button class="btn small text bad-ink" data-rm>Remove</button></div>`);
    }
    if (e.target.id === 'ct-add') box.querySelector('#ct-list').insertAdjacentHTML('beforeend', `<div class="row ct-row"><input type="color" value="#4a8ad6" aria-label="Colour"><input type="text" value="tag" aria-label="Name" style="flex:1"><button class="btn small text bad-ink" data-rm>Remove</button></div>`);
  });
  q('#bd-save-st').onclick = async () => {
    const statuses = readStatuses();
    if (shelves.some(([k]) => !statuses[k].length)) { toast('Each shelf needs at least one status', true); return; }
    try { await post('/api/sb/settings', { statuses, customTags: readTags() }); forget('/api/sb/'); toast('Statuses and tags saved'); drawBoardPanel(box); } catch (e) { toast(e.message, true); }
  };
}

// ---------------------------------------------------------------- router
async function router() {
  teardownReview();
  pageTimers.forEach(clearInterval); pageTimers = [];
  const hash = location.hash || '#/';
  let m;
  try {
    if ((m = hash.match(/^#\/v\/(\d+)/))) { nav('review'); await renderReview(view, +m[1], setCrumbs); }
    else if ((m = hash.match(/^#\/p\/(.+)$/))) await renderProject(decodeURIComponent(m[1]));
    else if (hash.startsWith('#/projects')) await renderProjects();
    else if (hash.startsWith('#/review')) await renderReviews();
    else if (hash.startsWith('#/render')) await renderRender(view, { nav, setCrumbs, pageTimer });
    else if ((m = hash.match(/^#\/(ideas|videos)(?:\/([A-Za-z0-9_-]{11}))?/))) await renderBoard(view, m[1], m[2], { nav, setCrumbs });
    else if ((m = hash.match(/^#\/stats\/([A-Za-z0-9_-]{11})/))) await renderVideoStats(view, m[1], { nav, setCrumbs });
    else if (hash.startsWith('#/analytics')) await renderAnalytics(view, { nav, setCrumbs });
    else if (hash.startsWith('#/activity')) await renderActivity();
    else if (hash.startsWith('#/settings')) await renderSettings();
    else await renderHome();
  } catch (e) {
    view.innerHTML = `<div class="page"><h1 class="title">Could not load this page</h1><p class="lede">${esc(e.message)}</p></div>`;
  }
}

let lastRoute = '';
window.addEventListener('hashchange', () => {
  // the boards keep their own state when only the selected card changes
  const base = (location.hash.match(/^#\/(ideas|videos)/) || [])[0];
  if (base && lastRoute === base && window.__boardSelect) { window.__boardSelect(location.hash.split('/')[2]); return; }
  lastRoute = base || location.hash;
  router();
});
lastRoute = (location.hash.match(/^#\/(ideas|videos)/) || [])[0] || location.hash;
router();
refreshShell();
setInterval(() => { if (!document.hidden) refreshShell(); }, 4000);
wireSearch();
window.addEventListener('unhandledrejection', (e) => {
  const msg = e.reason?.message || String(e.reason || '');
  if (/Failed to fetch|NetworkError/.test(msg)) toast('RAIO server did not answer. Is it running? (Start it with RAIO.pyw)', true);
  else if (msg) toast(msg, true);
});
// warm the analytics data in the background so that page opens instantly
setTimeout(() => {
  const range = localStorage.getItem('raio.an.range') || '7d';
  ['/api/analytics/summary', '/api/analytics/videos', `/api/analytics/timeline?range=${range}`].forEach((u) => cached(u).catch(() => {}));
}, 1200);
document.getElementById('nav-back').onclick = () => history.back();
document.getElementById('nav-fwd').onclick = () => history.forward();
document.addEventListener('keydown', (e) => {
  if (!e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
  if (e.key === 'ArrowLeft' && !location.hash.startsWith('#/v/')) { e.preventDefault(); history.back(); }   // the review screen handles its own
  if (e.key === 'ArrowRight') { e.preventDefault(); history.forward(); }
});
