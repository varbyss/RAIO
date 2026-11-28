import { get, post, esc, h, toast } from './api.js';

const call = (action, body = {}) => post(`/api/brm/call/${action}`, body);
const STATUS_PILL = { Done: 'good', Failed: 'bad', Rendering: 'warn', Stopped: 'warn' };
const FIELDS = [
  ['frames', 'Frames (e.g. 1-250)', 'text'], ['samples', 'Samples', 'number'], ['res_x', 'Width', 'number'], ['res_y', 'Height', 'number'],
  ['res_pct', 'Resolution %', 'number'], ['engine', 'Engine', 'select:CYCLES,BLENDER_EEVEE_NEXT,BLENDER_EEVEE,WORKBENCH'],
  ['file_format', 'Format', 'select:PNG,JPEG,OPEN_EXR,TIFF'], ['color_mode', 'Colour', 'select:RGB,RGBA,BW'], ['fps', 'FPS (MP4)', 'number'],
  ['camera', 'Camera', 'camera'], ['output', 'Output path', 'wide'], ['python_args', 'Python args', 'wide'],
];

let S = null;

export async function renderRender(view, { nav, setCrumbs, pageTimer }) {
  nav('render'); setCrumbs([['Render (BRM)']]);
  S = { sel: new Set(), last: null, filter: 'all', project: 'all', focus: null };
  view.innerHTML = '';
  const el = h(`<div class="page">
    <div class="spread"><div><h1 class="title" id="r-title">Render</h1><p class="lede" id="r-lede">Talking to BRM…</p></div>
      <div class="row" id="r-actions"></div></div>
    <div class="status-strip" id="r-strip" hidden></div>
    <div class="render-layout">
      <div style="min-width:0">
        <div class="toolbar">
          <div class="seg" role="group" aria-label="Status" id="r-filter">${['all', 'Pending', 'Rendering', 'Done', 'Failed', 'disabled'].map((f) => `<button data-f="${f}" aria-pressed="${f === 'all'}">${f === 'all' ? 'All' : f === 'disabled' ? 'Disabled' : f}</button>`).join('')}</div>
          <select id="r-project" aria-label="Project"><option value="all">All projects</option></select>
          <span class="grow"></span>
          <span class="small muted" id="r-selcount"></span>
        </div>
        <div class="row" id="r-bulk" style="margin-bottom:12px">
          <button class="btn small" data-bulk="enable">Enable</button><button class="btn small" data-bulk="disable">Disable</button>
          <button class="btn small" data-bulk="requeue">Render again</button><button class="btn small" data-bulk="duplicate_jobs">Duplicate</button>
          <button class="btn small" data-bulk="up">Move up</button><button class="btn small" data-bulk="down">Move down</button>
          <button class="btn small" data-bulk="probe">Re-read file info</button><button class="btn small" data-bulk="convert_mp4">Make MP4</button>
          <button class="btn small bad" data-bulk="remove_jobs">Remove</button>
        </div>
        <div class="panel"><div class="table-wrap" style="max-height:62vh"><table class="list compact" id="r-table"></table></div></div>
        <section class="panel" style="margin-top:var(--gap)"><div class="panel-head"><h2 class="h2">BRM log</h2><button class="btn small text" id="r-log-more">Show more</button></div><pre class="log" id="r-log"></pre></section>
      </div>
      <aside style="display:grid;gap:var(--gap);align-content:start;min-width:0">
        <section class="panel" id="r-job"><p class="empty">Select a job to see and change its settings.</p></section>
        <section class="panel"><div class="panel-head"><h2 class="h2">Add .blend files</h2></div>
          <label class="field">Files or folders, one per line<textarea id="r-paths" rows="3" placeholder="F:\\...\\P14_Something\\blend\\P14_L1.blend"></textarea></label>
          <div class="fields" style="margin-top:10px"><label class="field">Frames<input type="text" id="r-a-frames" placeholder="from file"></label>
            <label class="field">Samples<input type="number" id="r-a-samples" placeholder="from file"></label>
            <label class="field">Resolution %<input type="number" id="r-a-pct" placeholder="from file"></label></div>
          <label class="row small" style="margin-top:10px"><input type="checkbox" id="r-a-rec"> Include subfolders</label>
          <div class="row" style="margin-top:12px"><button class="btn small primary" id="r-add">Add to queue</button><span class="small muted">Or pick files on a project's page.</span></div>
        </section>
        <section class="panel"><div class="panel-head"><h2 class="h2">When the queue finishes</h2></div>
          <div class="seg" id="r-oc" role="group" aria-label="When the queue finishes">${['Do nothing', 'Sleep', 'Shutdown PC'].map((o) => `<button data-oc="${o}">${o}</button>`).join('')}</div>
          <details style="margin-top:16px"><summary class="small muted" style="cursor:pointer">More BRM settings</summary><div class="fields" id="r-settings" style="margin-top:12px"></div>
            <div class="row" style="margin-top:12px"><button class="btn small" id="r-save-settings">Save BRM settings</button></div></details>
        </section>
      </aside>
    </div></div>`);
  view.append(el);
  S.el = el;
  wire();
  await refresh(true);
  pageTimer(() => { if (!document.hidden && S) refresh(false); }, 2000);
}

async function refresh(full) {
  const el = S.el;
  let st, jobs;
  try {
    [st, jobs] = await Promise.all([get('/api/brm/status'), get('/api/brm/jobs').then((r) => r.jobs)]);
  } catch (e) {
    el.querySelector('#r-title').textContent = 'BRM is not reachable';
    el.querySelector('#r-lede').textContent = `${e.message}`;
    el.querySelector('#r-actions').innerHTML = '<button class="btn small primary" id="r-start-brm">Start BRM</button>';
    el.querySelector('#r-start-brm').onclick = async () => { await post('/api/services/ensure', { names: ['brm'], timeout: 40 }); refresh(true); };
    return;
  }
  S.st = st; S.jobs = jobs;
  const pend = (st.by_status || {}).Pending || 0, frac = st.progress?.fraction || 0;
  el.querySelector('#r-title').textContent = st.rendering ? `Rendering ${st.current_job?.name || ''}` : pend ? `${pend} ${pend === 1 ? 'job waits' : 'jobs wait'} to render` : 'Nothing waits to render';
  el.querySelector('#r-lede').textContent = `${jobs.length} jobs in the queue: ${Object.entries(st.by_status || {}).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(', ') || 'none'}. Blender ${st.blender_ok ? 'found' : 'NOT found'}.`;
  el.querySelector('#r-actions').innerHTML = st.rendering
    ? `<button class="btn small" id="r-pause">${st.paused ? 'Resume' : 'Pause'}</button><button class="btn small bad" id="r-stop">Stop render</button>`
    : `<button class="btn small" id="r-clear" ${(st.by_status || {}).Done ? '' : 'disabled'}>Clear finished</button><button class="btn small primary" id="r-go" ${pend ? '' : 'disabled'}>Start render</button>`;
  const strip = el.querySelector('#r-strip');
  strip.hidden = !st.rendering;
  if (st.rendering) strip.innerHTML = `<div><b>${esc(st.current_job?.name || '')}</b> <span class="muted">${esc(st.progress?.job || '')}</span><div class="bar"><i style="width:${frac * 100}%"></i></div>
      <div class="small muted" style="margin-top:6px">${esc(st.progress?.stats || '')}</div></div><div class="num" style="text-align:right"><b style="font-size:var(--fs-figure)">${Math.round(frac * 100)}%</b><div class="small muted">${esc(st.progress?.elapsed || '')}</div></div>`;
  wireActions();
  // projects filter
  const projs = [...new Set(jobs.map((j) => j.project).filter(Boolean))];
  const ps = el.querySelector('#r-project');
  if (ps.options.length - 1 !== projs.length) ps.innerHTML = `<option value="all">All projects</option>${projs.map((p) => `<option ${p === S.project ? 'selected' : ''}>${esc(p)}</option>`).join('')}`;
  drawTable();
  if (full || S.focus) drawJob();
  try {
    const lg = await post('/api/brm/call/get_log', { lines: S.logLines || 60 });
    const pre = el.querySelector('#r-log');
    const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 30;
    pre.textContent = (lg.lines || []).join('\n');
    if (atBottom) pre.scrollTop = pre.scrollHeight;
  } catch { /* log is optional */ }
  if (full) {
    try {
      const set = await call('get_settings');
      S.settings = set;
      el.querySelectorAll('#r-oc button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.oc === set.on_complete));
      el.querySelector('#r-settings').innerHTML = [['auto_restart', 'Restart after a crash', 'bool'], ['max_retries', 'Max retries', 'number'], ['retry_delay', 'Retry delay (s)', 'number'],
        ['ffmpeg_fps', 'MP4 fps', 'number'], ['ffmpeg_crf', 'MP4 quality (CRF)', 'number'], ['finish_sound', 'Sound when done', 'bool'], ['enable_discord', 'Discord messages', 'bool'],
        ['discord_interval', 'Discord every (min)', 'number'], ['gui_for_hurricane', 'GUI for simulation files', 'bool'], ['show_blender_console', 'Show Blender console', 'bool']]
        .map(([k, l, t]) => t === 'bool' ? `<label class="row small"><input type="checkbox" data-set="${k}" ${set[k] ? 'checked' : ''}> ${l}</label>`
          : `<label class="field">${l}<input type="number" step="any" data-set="${k}" value="${esc(set[k] ?? '')}"></label>`).join('');
    } catch { /* settings are optional */ }
  }
}

function visible() {
  return S.jobs.filter((j) => (S.filter === 'all' || (S.filter === 'disabled' ? !j.enabled : j.status === S.filter)) && (S.project === 'all' || j.project === S.project));
}

function drawTable() {
  const rows = visible();
  const t = S.el.querySelector('#r-table');
  const allSel = rows.length && rows.every((j) => S.sel.has(j.uid));
  t.innerHTML = `<thead><tr><th style="width:22px"></th><th><input type="checkbox" id="r-all" ${allSel ? 'checked' : ''} aria-label="Select all shown"></th><th class="r">#</th><th>Project</th><th>File</th><th>Status</th><th class="r">Frames</th><th class="r">Progress</th><th class="r">Size</th><th class="r">Samples</th><th>Engine</th><th class="r">Last run</th><th>RAIO</th></tr></thead><tbody>
    ${rows.map((j) => { const e = j.effective || {}; const tot = (e.frame_end ?? 0) - (e.frame_start ?? 0) + 1;
      const done = j.status === 'Done' ? tot : j.current_frame != null ? Math.max(0, j.current_frame - (e.frame_start ?? 0)) : 0;
      const movable = canMove(j.index);
      return `<tr class="click ${S.sel.has(j.uid) ? 'sel' : ''}" data-uid="${j.uid}" data-index="${j.index}" draggable="${movable}" style="${j.enabled ? '' : 'opacity:.5'}">
      <td class="grip" title="${movable ? 'Drag to reorder' : 'Rendering or already passed: it cannot move while the queue runs'}">${movable ? GRIP : ''}</td><td><input type="checkbox" data-pick="${j.uid}" ${S.sel.has(j.uid) ? 'checked' : ''} aria-label="Select ${esc(j.name)}"></td><td class="r num muted">${j.index + 1}</td>
      <td><b>${esc(j.project || '—')}</b></td><td class="ellipsis" style="max-width:300px" title="${esc(j.path)}">${esc(j.name)}${j.exists ? '' : ' <span class="pill bad">missing</span>'}</td>
      <td><span class="pill ${STATUS_PILL[j.status] || ''}">${esc(j.status)}</span>${j.enabled ? '' : ' <span class="pill">off</span>'}</td>
      <td class="r num">${e.frame_start ?? '—'}–${e.frame_end ?? '—'}</td>
      <td class="r" style="width:120px">${j.status === 'Rendering' || j.status === 'Stopped' ? `<div class="bar"><i style="width:${tot ? (done / tot) * 100 : 0}%"></i></div>` : j.status === 'Done' ? '<span class="good-ink small">done</span>' : '<span class="dash">—</span>'}</td>
      <td class="r num">${e.res_x ? `${e.res_x}×${e.res_y}${e.res_pct && e.res_pct !== 100 ? ` ${e.res_pct}%` : ''}` : '—'}</td><td class="r num">${e.samples ?? '—'}</td><td class="muted small">${esc((e.engine || '').replace('BLENDER_', ''))}</td>
      <td class="r muted small">${esc(j.last_duration || '—')}</td><td class="small">${j.raio ? `<a class="link" href="#/v/${j.raio.version_id}">v${j.raio.n}</a>` : ''}</td></tr>`; }).join('') ||
      `<tr><td colspan="13" class="empty">${S.jobs.length ? 'No job matches this filter.' : 'The queue is empty. Add .blend files on the right or from a project.'}</td></tr>`}</tbody>`;
  S.el.querySelector('#r-selcount').textContent = S.sel.size ? `${S.sel.size} selected` : `${rows.length} shown`;
  S.el.querySelectorAll('#r-bulk button').forEach((b) => { b.disabled = !S.sel.size; });
  t.querySelector('#r-all').onchange = (e) => { rows.forEach((j) => (e.target.checked ? S.sel.add(j.uid) : S.sel.delete(j.uid))); drawTable(); };
  t.querySelectorAll('tr[data-uid]').forEach((tr) => {
    tr.onclick = (e) => {
      const uid = tr.dataset.uid;
      if (e.target.matches('[data-pick]')) { e.target.checked ? S.sel.add(uid) : S.sel.delete(uid); drawTable(); return; }
      if (e.target.closest('a')) return;
      if (e.shiftKey && S.last) {
        const ids = rows.map((j) => j.uid); const [a, b] = [ids.indexOf(S.last), ids.indexOf(uid)].sort((x, y) => x - y);
        ids.slice(a, b + 1).forEach((i) => S.sel.add(i));
      } else if (e.ctrlKey || e.metaKey) { S.sel.has(uid) ? S.sel.delete(uid) : S.sel.add(uid); }
      else { S.sel = new Set([uid]); }
      S.last = uid; S.focus = uid; drawTable(); drawJob();
    };
    tr.ondragstart = (e) => {
      const uid = tr.dataset.uid;
      S.drag = S.sel.has(uid) ? S.jobs.filter((j) => S.sel.has(j.uid)).map((j) => j.uid) : [uid];
      e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', uid);
      tr.classList.add('dragging');
    };
    tr.ondragend = () => { tr.classList.remove('dragging'); t.querySelectorAll('.drop-above,.drop-below').forEach((x) => x.classList.remove('drop-above', 'drop-below')); };
    tr.ondragover = (e) => {
      if (!S.drag) return;
      const below = e.offsetY > tr.offsetHeight / 2;
      const target = +tr.dataset.index + (below ? 1 : 0);
      if (!canMove(target)) return;
      e.preventDefault();
      t.querySelectorAll('.drop-above,.drop-below').forEach((x) => x.classList.remove('drop-above', 'drop-below'));
      tr.classList.add(below ? 'drop-below' : 'drop-above');
    };
    tr.ondrop = (e) => {
      e.preventDefault();
      const below = e.offsetY > tr.offsetHeight / 2;
      reorder(S.drag, +tr.dataset.index + (below ? 1 : 0));
      S.drag = null;
    };
  });
}

const GRIP = '<svg viewBox="0 0 10 16" width="8" height="14" aria-hidden="true"><g fill="currentColor"><circle cx="2.5" cy="3" r="1.3"/><circle cx="7.5" cy="3" r="1.3"/><circle cx="2.5" cy="8" r="1.3"/><circle cx="7.5" cy="8" r="1.3"/><circle cx="2.5" cy="13" r="1.3"/><circle cx="7.5" cy="13" r="1.3"/></g></svg>';

// While BRM renders, only positions after the job being rendered can change (BRM walks the queue by position).
function curIndex() { const r = S.jobs.find((j) => j.status === 'Rendering'); return S.st?.rendering && r ? r.index : -1; }
function canMove(index) { const c = curIndex(); return c < 0 || index > c; }

// Put `uids` (in their current order) before position `target` (an index in the current list), with the fewest moves.
async function reorder(uids, target) {
  const order = S.jobs.map((j) => j.uid);
  const moving = order.filter((u) => uids.includes(u));
  const before = order.slice(0, target).filter((u) => !uids.includes(u));
  const after = order.slice(target).filter((u) => !uids.includes(u));
  const want = [...before, ...moving, ...after];
  const cur = [...order];
  const steps = [];
  for (let p = 0; p < want.length; p++) {
    if (cur[p] === want[p]) continue;
    const from = cur.indexOf(want[p]);
    cur.splice(p, 0, cur.splice(from, 1)[0]);
    steps.push([want[p], p]);
  }
  if (!steps.length) return;
  toast(`Moving ${moving.length} job${moving.length === 1 ? '' : 's'}…`);
  try { for (const [uid, to] of steps) await call('move_job', { job: uid, to }); toast('Queue order saved in BRM'); }
  catch (e) { toast(e.message, true); }
  refresh(true);
}

async function drawJob() {
  const box = S.el.querySelector('#r-job');
  const j = S.jobs.find((x) => x.uid === S.focus);
  if (!j) { box.innerHTML = '<p class="empty">Select a job to see and change its settings. Ctrl and Shift select several.</p>'; return; }
  if (box.dataset.uid === j.uid && box.contains(document.activeElement)) return;   // don't redraw under the cursor
  box.dataset.uid = j.uid;
  let cams = [];
  try { const full = await call('get_job', { job: j.uid }); cams = (full.probe?.scenes || []).flatMap((s) => s.cameras || []); } catch { /* no probe */ }
  const e = j.effective || {}, o = j.overrides || {};
  const val = (k) => (k === 'frames' ? (e.frame_start != null ? `${e.frame_start}-${e.frame_end}` : '') : e[k] ?? '');
  box.innerHTML = `<div class="panel-head"><h2 class="h2 ellipsis" title="${esc(j.path)}">${esc(j.name)}</h2><span class="pill ${STATUS_PILL[j.status] || ''}">${esc(j.status)}</span></div>
    <p class="small muted" style="word-break:break-all">${esc(j.path)}</p>
    <div class="fields" style="margin-top:14px">${FIELDS.map(([k, label, type]) => {
      const changed = k in o || (k === 'frames' && ('frame_start' in o || 'frame_end' in o));
      const lab = `${label}${changed ? ' <span class="warn-ink">· changed</span>' : ''}`;
      if (type.startsWith('select:')) return `<label class="field">${lab}<select data-k="${k}">${type.slice(7).split(',').map((x) => `<option ${x === val(k) ? 'selected' : ''}>${x}</option>`).join('')}</select></label>`;
      if (type === 'camera') return `<label class="field">${lab}<select data-k="camera">${[...new Set([val('camera'), ...cams])].filter(Boolean).map((c) => `<option ${c === val('camera') ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>`;
      return `<label class="field" style="${type === 'wide' ? 'grid-column:1/-1' : ''}">${lab}<input type="${type === 'number' ? 'number' : 'text'}" data-k="${k}" value="${esc(val(k))}"></label>`;
    }).join('')}</div>
    <div class="row" style="margin-top:12px"><label class="row small"><input type="checkbox" data-k="gui_mode" ${e.gui_mode || o.gui_mode ? 'checked' : ''}> Render in a visible Blender (simulations)</label></div>
    <div class="row" style="margin-top:14px"><button class="btn small primary" id="j-save">Save job</button><button class="btn small" id="j-reset">Back to the file's values</button>
      ${j.converted_mp4 ? `<span class="small muted">MP4: ${esc(j.converted_mp4)}</span>` : ''}</div>`;
  box.querySelector('#j-save').onclick = async () => {
    const settings = {};
    box.querySelectorAll('[data-k]').forEach((i) => {
      const k = i.dataset.k; const v = i.type === 'checkbox' ? i.checked : i.value.trim();
      if (i.type === 'checkbox') { if (v !== !!(e[k] || o[k])) settings[k] = v; return; }
      if (v === '' || String(v) === String(val(k))) return;
      settings[k] = i.type === 'number' ? Number(v) : v;
    });
    if (!Object.keys(settings).length) { toast('Nothing changed'); return; }
    try { const r = await call('update_job', { job: j.uid, settings }); toast(`Saved${r.warnings?.length ? ': ' + r.warnings.join(' ') : ''}`); box.dataset.uid = ''; refresh(true); }
    catch (err) { toast(err.message, true); }
  };
  box.querySelector('#j-reset').onclick = async () => {
    if (!confirm('Drop every change on this job and use the values saved in the .blend?')) return;
    const settings = Object.fromEntries(Object.keys(o).map((k) => [k, null]));
    try { await call('update_job', { job: j.uid, settings }); toast('Back to the file\'s values'); box.dataset.uid = ''; refresh(true); } catch (err) { toast(err.message, true); }
  };
}

function wireActions() {
  const el = S.el;
  const act = async (fn, okMsg) => { try { await fn(); if (okMsg) toast(okMsg); } catch (e) { toast(e.message, true); } refresh(true); };
  const go = el.querySelector('#r-go'), stop = el.querySelector('#r-stop'), pause = el.querySelector('#r-pause'), clear = el.querySelector('#r-clear');
  if (go) go.onclick = () => { if (confirm('Start rendering the queue now?')) act(() => call('start_render'), 'Render started'); };
  if (stop) stop.onclick = () => { if (confirm('Stop the render? The job resumes from its last frame next time.')) act(() => call('stop_render'), 'Stopped'); };
  if (pause) pause.onclick = () => act(() => call('pause_render', { paused: !S.st.paused }));
  if (clear) clear.onclick = () => { if (confirm('Remove every Done job from the queue? Rendered files stay on disk.')) act(() => call('clear_finished'), 'Finished jobs removed'); };
}

function wire() {
  const el = S.el;
  el.querySelectorAll('#r-filter button').forEach((b) => b.onclick = () => {
    S.filter = b.dataset.f; el.querySelectorAll('#r-filter button').forEach((x) => x.setAttribute('aria-pressed', x === b)); drawTable();
  });
  el.querySelector('#r-project').onchange = (e) => { S.project = e.target.value; drawTable(); };
  el.querySelector('#r-log-more').onclick = (e) => { S.logLines = S.logLines === 400 ? 60 : 400; e.target.textContent = S.logLines === 400 ? 'Show less' : 'Show more'; refresh(false); };
  el.querySelectorAll('#r-bulk button').forEach((b) => b.onclick = async () => {
    const jobs = [...S.sel]; const kind = b.dataset.bulk;
    try {
      if (kind === 'enable' || kind === 'disable') await call('set_enabled', { jobs, enabled: kind === 'enable' });
      else if (kind === 'up' || kind === 'down') {
        const idx = S.jobs.filter((j) => S.sel.has(j.uid)).map((j) => j.index);
        const target = kind === 'up' ? Math.min(...idx) - 1 : Math.max(...idx) + 2;
        if (target < 0 || target > S.jobs.length || !canMove(Math.max(0, target))) { toast("Can't move further"); return; }
        await reorder(jobs, target); return;
      } else if (kind === 'remove_jobs') {
        if (!confirm(`Remove ${jobs.length} job(s) from the queue? Files on disk are not touched.`)) return;
        await call('remove_jobs', { jobs }); S.sel.clear(); S.focus = null;
      } else await call(kind, { jobs });
      toast('Done');
    } catch (e) { toast(e.message, true); }
    refresh(true);
  });
  el.querySelector('#r-add').onclick = async () => {
    const paths = el.querySelector('#r-paths').value.split('\n').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
    if (!paths.length) { toast('Paste at least one .blend path or folder', true); return; }
    const settings = {};
    const fr = el.querySelector('#r-a-frames').value.trim(), sm = el.querySelector('#r-a-samples').value, pc = el.querySelector('#r-a-pct').value;
    if (fr) settings.frames = fr; if (sm) settings.samples = +sm; if (pc) settings.res_pct = +pc;
    try {
      const r = await call('add_files', { paths, settings, recursive: el.querySelector('#r-a-rec').checked, select: false });
      toast(`${r.added.length} added${r.skipped?.length ? `, ${r.skipped.length} skipped (${r.skipped.map((s) => s.reason).join('; ')})` : ''}`);
      el.querySelector('#r-paths').value = '';
    } catch (e) { toast(e.message, true); }
    refresh(true);
  };
  el.querySelectorAll('#r-oc button').forEach((b) => b.onclick = async () => {
    if (b.dataset.oc !== 'Do nothing' && !confirm(`${b.dataset.oc} when the last job finishes?`)) return;
    try { await call('update_settings', { settings: { on_complete: b.dataset.oc } }); toast(`When the queue finishes: ${b.dataset.oc}`); } catch (e) { toast(e.message, true); }
    refresh(true);
  });
  el.querySelector('#r-save-settings').onclick = async () => {
    const settings = {};
    el.querySelectorAll('[data-set]').forEach((i) => {
      const k = i.dataset.set; const v = i.type === 'checkbox' ? i.checked : Number(i.value);
      if (S.settings && v !== S.settings[k]) settings[k] = v;
    });
    if (!Object.keys(settings).length) { toast('Nothing changed'); return; }
    try { await call('update_settings', { settings }); toast('BRM settings saved'); } catch (e) { toast(e.message, true); }
    refresh(true);
  };
}
