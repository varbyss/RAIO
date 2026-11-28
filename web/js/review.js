import { get, post, patch, del, esc, h, toast, tc, ago, verdictPill, ACTOR } from './api.js';

const TAGS = ['picture', 'camera', 'motion', 'sound', 'timing', 'label', 'brand', 'other'];
let S = null;            // state of the open review
let cleanup = [];

export function teardownReview() {
  cleanup.forEach((f) => f());
  cleanup = [];
  S = null;
}

function on(target, ev, fn, opts) {
  target.addEventListener(ev, fn, opts);
  cleanup.push(() => target.removeEventListener(ev, fn, opts));
}

export async function renderReview(view, vid, setCrumbs) {
  const v = await get(`/api/versions/${vid}`);
  setCrumbs([['Projects', '#/projects'], [v.project_id, `#/p/${encodeURIComponent(v.project_id)}`], [`${v.item_key} v${v.n}`]]);
  S = { v, fps: v.fps || 60, sel: null, inMark: null, composing: false, rate: 1, editing: null };
  view.innerHTML = '';
  const el = h(`<div class="review">
    <div class="review-head">
      <div class="spread">
        <div class="row" style="gap:18px">
          <nav class="vtabs" aria-label="Versions">${v.siblings.map((s) => `<a href="#/v/${s.id}" class="${s.id === v.id ? 'on' : ''}">v${s.n}</a>`).join('')}</nav>
          <span id="vpill">${verdictPill(v.verdict)}</span>
          <span class="muted small">${esc(ACTOR[v.submitted_by] || v.submitted_by)} · ${ago(v.created_at)} · ${v.width}×${v.height} · ${(v.fps || 0).toFixed(0)} fps · ${v.timeline ? `${v.timeline.clips.length} clips` : 'no timeline'}</span>
        </div>
        <div class="row">
          <button class="btn small" id="claude" title="Open Claude Code in the project folder with this review">Send to Claude</button>
          <button class="btn small" id="queue" ${v.verdict === 'approved' && v.render_spec ? '' : 'disabled'} title="${v.render_spec ? 'Send the render spec to BRM (approved versions only)' : 'This version has no render spec'}">Queue in BRM</button>
          <button class="btn small bad" id="changes">Request changes</button>
          <button class="btn small good" id="approve">Approve</button>
        </div>
      </div>
      ${v.message ? `<p class="small" style="margin-top:8px;color:var(--soft)"><span class="muted">${esc(ACTOR[v.submitted_by] || '')}:</span> ${esc(v.message)}</p>` : ''}
      ${v.timeline_problems.length ? `<p class="small" style="margin-top:6px;color:var(--pill-warning-ink)">Timeline: ${esc(v.timeline_problems.join(' · '))}</p>` : ''}
      ${v.rejected ? '<p class="small" style="margin-top:6px;color:var(--pill-negative-ink)">This cut is crossed out.</p>' : ''}
    </div>
    <div class="stage">
      <div class="player"><video id="vid" preload="auto" playsinline src="${v.media_url}"></video></div>
      <div class="transport">
        <button class="icon-btn" id="back" aria-label="Back one frame" title="Back one frame (,)"><svg viewBox="0 0 16 16"><path d="M3 3h2v10H3zM13 3v10L6 8z"/></svg></button>
        <button class="icon-btn" id="play" aria-label="Play" title="Play / pause (Space)"><svg viewBox="0 0 16 16"><path id="playicon" d="M4 2l10 6-10 6z"/></svg></button>
        <button class="icon-btn" id="fwd" aria-label="Forward one frame" title="Forward one frame (.)"><svg viewBox="0 0 16 16"><path d="M11 3h2v10h-2zM3 3v10l7-5z"/></svg></button>
        <div><div class="tc num" id="tc">0:00.00</div><div class="tc-sub num" id="fr">frame 0</div></div>
        <button class="speed" id="rate" title="Playback speed">1×</button>
        <button class="speed" id="loop" title="Loop the video" aria-pressed="false">Loop off</button>
        <div class="where num" id="where"></div>
      </div>
    </div>
    <aside class="notes-col" aria-label="Notes">
      <div class="notes-head">
        <div class="finding" id="finding"></div>
        <div class="help" style="margin-top:6px"><span><span class="kbd">N</span> note</span><span><span class="kbd">I</span> mark range start</span><span><span class="kbd">,</span> <span class="kbd">.</span> frame</span><span><span class="kbd">←</span> <span class="kbd">→</span> 1 s</span></div>
      </div>
      <div class="notes-list" id="notes"></div>
      <div class="composer" id="composer" hidden>
        <div class="ctime num" id="ctime"></div>
        <textarea id="ntext" rows="3" placeholder="What's wrong here? Enter saves, Shift+Enter new line"></textarea>
        <div class="tagrow seg" id="ntag" role="group" aria-label="Tag">${TAGS.map((t) => `<button type="button" data-tag="${t}" aria-pressed="${t === 'other'}">${t}</button>`).join('')}</div>
        <div class="spread"><div class="seg" id="nsev" role="group" aria-label="Severity"><button type="button" data-sev="must" aria-pressed="true">Must fix</button><button type="button" data-sev="nice" aria-pressed="false">Nice to have</button></div>
          <div class="row"><button class="btn small text" id="ncancel">Cancel</button><button class="btn small primary" id="nsave">Save note</button></div></div>
      </div>
      <div class="composer" id="general-box">
        <label class="field">General notes for this version<textarea id="general" rows="2" placeholder="Overall impression, things not tied to a moment">${esc(v.general_notes_md || '')}</textarea></label>
      </div>
    </aside>
    <div class="strip" id="strip"></div>
  </div>`);
  view.append(el);
  S.el = el;
  S.video = el.querySelector('#vid');
  wirePlayer();
  wireHead();
  wireComposer();
  drawStrip();
  drawNotes();
  const poll = setInterval(refreshNotes, 10000);
  cleanup.push(() => clearInterval(poll));
}

// ---------------------------------------------------------------- player
// a frame's start time f/fps comes back as e.g. 451.99998 frames: allow 1% of a frame of float error
function frameOf(t) { return Math.floor(t * S.fps + 0.01); }
function totalFrames() { return Math.round((S.v.duration || S.video.duration || 0) * S.fps); }

function seekFrame(f) {
  const n = totalFrames();
  f = Math.max(0, Math.min(n - 1, f));
  S.video.currentTime = (f + 0.5) / S.fps;
}

function where(f) {
  const tl = S.v.timeline;
  if (!tl) return '';
  for (const c of tl.clips) {
    if (f >= c.start && f < c.start + c.length) {
      const src = c.source.in + Math.floor((f - c.start) * (c.speed || 1));
      return `${c.level || c.id}${c.title ? ' · ' + c.title : ''} · src f${src}${c.source.blend ? ' · ' + c.source.blend.split('/').pop() : ''}`;
    }
  }
  return '';
}

function updateClock(t) {
  const f = frameOf(t);
  S.el.querySelector('#tc').textContent = tc(t, S.fps);
  S.el.querySelector('#fr').textContent = `frame ${f} of ${totalFrames()}`;
  S.el.querySelector('#where').textContent = where(f);
  const ph = S.el.querySelector('.playhead');
  const dur = S.v.duration || S.video.duration || 1;
  if (ph) ph.style.left = `${(t / dur) * 100}%`;
}

function wirePlayer() {
  const vid = S.video;
  const tick = (now, meta) => {
    if (!S || S.video !== vid) return;
    updateClock(meta ? meta.mediaTime : vid.currentTime);
    vid.requestVideoFrameCallback(tick);
  };
  if ('requestVideoFrameCallback' in vid) vid.requestVideoFrameCallback(tick);
  on(vid, 'timeupdate', () => updateClock(vid.currentTime));
  on(vid, 'seeked', () => updateClock(vid.currentTime));
  on(vid, 'play', () => S.el.querySelector('#playicon').setAttribute('d', 'M4 2h3v12H4zM9 2h3v12H9z'));
  on(vid, 'pause', () => S.el.querySelector('#playicon').setAttribute('d', 'M4 2l10 6-10 6z'));
  on(vid, 'error', () => toast('The video could not be loaded (snapshot missing?)', true));
  const toggle = () => (vid.paused ? vid.play() : vid.pause());
  S.el.querySelector('#play').onclick = toggle;
  S.el.querySelector('#back').onclick = () => { vid.pause(); seekFrame(frameOf(vid.currentTime) - 1); };
  S.el.querySelector('#fwd').onclick = () => { vid.pause(); seekFrame(frameOf(vid.currentTime) + 1); };
  vid.onclick = toggle;
  const rates = [0.25, 0.5, 1, 1.5, 2];
  S.el.querySelector('#rate').onclick = (e) => {
    S.rate = rates[(rates.indexOf(S.rate) + 1) % rates.length];
    vid.playbackRate = S.rate; e.target.textContent = `${S.rate}×`;
  };
  S.el.querySelector('#loop').onclick = (e) => {
    vid.loop = !vid.loop; e.target.textContent = vid.loop ? 'Loop on' : 'Loop off'; e.target.setAttribute('aria-pressed', vid.loop);
  };
  on(document, 'keydown', (e) => {
    if (!S) return;
    const typing = /^(TEXTAREA|INPUT|SELECT)$/.test(document.activeElement?.tagName);
    if (typing) {
      if (e.key === 'Escape') { closeComposer(); }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const f = frameOf(vid.currentTime);
    switch (e.key) {
      case ' ': case 'k': case 'K': e.preventDefault(); if (e.key === ' ') toggle(); else vid.pause(); break;
      case 'l': case 'L': vid.playbackRate = vid.paused ? S.rate : Math.min(4, vid.playbackRate * 2); vid.play(); break;
      case 'j': case 'J': vid.pause(); seekFrame(f - S.fps); break;
      case ',': vid.pause(); seekFrame(f - 1); break;
      case '.': vid.pause(); seekFrame(f + 1); break;
      case 'ArrowLeft': e.preventDefault(); seekFrame(f - (e.shiftKey ? 5 * S.fps : S.fps)); break;
      case 'ArrowRight': e.preventDefault(); seekFrame(f + (e.shiftKey ? 5 * S.fps : S.fps)); break;
      case 'Home': seekFrame(0); break;
      case 'End': seekFrame(totalFrames() - 1); break;
      case 'i': case 'I': case '[': S.inMark = vid.currentTime; drawStrip(); toast(`Range starts at ${tc(S.inMark, S.fps)}. Press N at its end.`); break;
      case 'n': case 'N': e.preventDefault(); openComposer(); break;
      case 'Escape': S.inMark = null; drawStrip(); break;
      case 'ArrowUp': case 'ArrowDown': {
        e.preventDefault();
        const notes = S.v.notes; if (!notes.length) break;
        let k = notes.findIndex((n) => n.id === S.sel);
        k = e.key === 'ArrowDown' ? Math.min(notes.length - 1, k + 1) : Math.max(0, k - 1);
        selectNote(notes[k].id, true); break;
      }
      default:
    }
  });
}

// ---------------------------------------------------------------- head: verdict, claude, queue
function wireHead() {
  const v = S.v, el = S.el;
  const general = el.querySelector('#general');
  const saveGeneral = async () => {
    if (general.value === (S.v.general_notes_md || '')) return;
    await post(`/api/versions/${v.id}/general`, { markdown: general.value });
    S.v.general_notes_md = general.value;
  };
  general.onblur = saveGeneral;
  const verdict = async (kind) => {
    const open = S.v.notes.filter((n) => n.status === 'open' && n.severity === 'must').length;
    if (kind === 'approved' && open && !confirm(`${open} must-fix ${open === 1 ? 'note is' : 'notes are'} still open. Approve anyway?`)) return;
    try {
      const nv = await post(`/api/versions/${v.id}/verdict`, { verdict: S.v.verdict === kind ? 'none' : kind, general_notes: general.value });
      S.v.verdict = nv.verdict;
      el.querySelector('#vpill').innerHTML = verdictPill(nv.verdict);
      el.querySelector('#queue').disabled = !(nv.verdict === 'approved' && S.v.render_spec);
      toast(nv.verdict === 'none' ? 'Back to review' : nv.verdict === 'approved' ? 'Approved. Claude sees it in its inbox.' : 'Changes requested. Claude sees it in its inbox.');
      drawFinding();
    } catch (e) { toast(e.message, true); }
  };
  el.querySelector('#changes').onclick = () => verdict('changes');
  el.querySelector('#approve').onclick = () => verdict('approved');
  el.querySelector('#claude').onclick = async () => {
    await saveGeneral();
    try { await post(`/api/versions/${v.id}/claude`); toast('Claude Code opened with this review'); } catch (e) { toast(e.message, true); }
  };
  el.querySelector('#queue').onclick = async () => {
    const jobs = (S.v.render_spec?.jobs || []).length;
    if (!confirm(`Add ${jobs} job${jobs === 1 ? '' : 's'} for v${v.n} to the BRM queue? Nothing starts rendering by itself.`)) return;
    try { const r = await post(`/api/versions/${v.id}/queue`); toast(`${r.added.length} jobs added to BRM`); } catch (e) { toast(e.message, true); }
  };
}

// ---------------------------------------------------------------- strip
function drawStrip() {
  const box = S.el.querySelector('#strip');
  const dur = S.v.duration || 1, tl = S.v.timeline;
  const step = dur > 120 ? 10 : dur > 40 ? 5 : dur > 15 ? 2 : 1;
  const ticks = [];
  for (let t = 0; t <= dur + 1e-6; t += step) ticks.push(`<i style="left:${(t / dur) * 100}%">${t >= 60 ? `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}` : `${t}s`}</i>`);
  const totalF = tl ? tl.duration_frames || 1 : 1;
  const clips = tl ? tl.clips.map((c) => {
    const lv = (c.level || '').match(/\d+/);
    return `<div class="clip lv${lv ? Math.min(5, +lv[0]) : 1}" data-start="${c.start}" style="left:${(c.start / totalF) * 100}%;width:${(c.length / totalF) * 100}%" title="${esc(`${c.level} ${c.title || ''} · source f${c.source.in}–${c.source.out} · ${c.source.blend || ''}`)}">
      <b>${esc(c.level || c.id)}${c.title ? ' · ' + esc(c.title) : ''}</b><span class="num">f${c.source.in}–${c.source.out}</span></div>`;
  }).join('') : '';
  const pins = S.v.notes.map((n) => {
    const left = (n.t0 / dur) * 100, width = n.t1 != null ? ((n.t1 - n.t0) / dur) * 100 : 0;
    const cls = n.status !== 'open' ? 'done' : n.severity;
    return `<div class="pin ${cls} ${n.t1 == null ? 'point' : ''} ${n.id === S.sel ? 'sel' : ''}" data-note="${n.id}" style="left:${left}%;${n.t1 != null ? `width:${width}%` : ''}" title="${esc(tc(n.t0, S.fps) + ' ' + n.text)}"></div>`;
  }).join('');
  box.innerHTML = `<div class="strip-lanes">
    <span></span><div class="ticks num">${ticks.join('')}</div>
    <span class="lane-name clips">Montage</span><div class="lane clips" id="lane-clips">${tl ? clips : '<span class="no-tl" style="line-height:40px">No timeline was sent with this version, so notes keep their time only.</span>'}</div>
    <span class="lane-name">Notes</span><div class="lane" id="lane-notes">${pins}${S.inMark != null ? `<div class="mark-in" style="left:${(S.inMark / dur) * 100}%"></div>` : ''}</div>
    <span></span><div class="lane" style="height:0"></div>
  </div>`;
  // one playhead and one scrub area over the clip and note lanes
  const lanes = box.querySelector('.strip-lanes');
  const over = document.createElement('div');
  over.style.cssText = 'position:absolute;left:64px;right:0;top:16px;bottom:0;';
  over.innerHTML = '<div class="scrub"></div><div class="playhead"></div>';
  lanes.append(over);
  const scrub = over.querySelector('.scrub');
  const seekTo = (e) => {
    const r = scrub.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    seekFrame(Math.floor(x * totalFrames()));
  };
  scrub.onpointerdown = (e) => {
    const pin = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x.dataset && x.dataset.note);
    if (pin) { selectNote(+pin.dataset.note, true); return; }
    S.video.pause(); scrub.setPointerCapture(e.pointerId); seekTo(e);
    scrub.onpointermove = seekTo;
    scrub.onpointerup = () => { scrub.onpointermove = null; };
  };
  updateClock(S.video.currentTime || 0);
}

// ---------------------------------------------------------------- notes
function drawFinding() {
  const open = S.v.notes.filter((n) => n.status === 'open');
  const must = open.filter((n) => n.severity === 'must').length;
  const carried = open.filter((n) => n.carried_from).length;
  const f = S.el.querySelector('#finding');
  if (!S.v.notes.length) f.textContent = 'No notes yet';
  else if (!open.length) f.textContent = 'Every note is closed';
  else f.textContent = `${must} must-fix, ${open.length - must} nice-to-have open` + (carried ? ` · ${carried} carried over from v${S.v.n - 1}` : '');
}

function mapLine(n) {
  if (!n.mapping?.length) return '';
  return n.mapping.map((m) => `${esc(m.level || m.clip)} src f${m.src_frame}${m.src_frame_end != null && m.src_frame_end !== m.src_frame ? '–' + m.src_frame_end : ''}${m.blend ? ' · ' + esc(m.blend.split('/').pop()) : ''}`).join(' → ');
}

function drawNotes() {
  drawFinding();
  const box = S.el.querySelector('#notes');
  if (!S.v.notes.length) {
    box.innerHTML = `<p class="empty" style="padding:18px">Press <span class="kbd">N</span> at the moment something is wrong. For a span, press <span class="kbd">I</span> at its start and <span class="kbd">N</span> at its end.</p>`;
    return;
  }
  box.innerHTML = S.v.notes.map((n) => {
    const closed = n.status !== 'open';
    return `<article class="note ${closed ? 'closed' : ''} ${n.id === S.sel ? 'sel' : ''}" data-id="${n.id}" tabindex="0">
      <div class="nt"><span class="sev ${n.severity}"></span><span class="time num">${tc(n.t0, S.fps)}${n.t1 != null ? '–' + tc(n.t1, S.fps) : ''}</span><span>${esc(n.tag)}</span>
        ${n.carried_from ? '<span>· carried over</span>' : ''}${closed ? `<span class="pill good">${n.status === 'resolved' ? 'resolved' : "won't fix"}${n.resolved_by && n.resolved_by !== 'user' ? ' by ' + esc(ACTOR[n.resolved_by] || n.resolved_by) : ''}</span>` : ''}</div>
      ${S.editing === n.id ? `<textarea class="edit-text" rows="3">${esc(n.text)}</textarea>` : `<div class="txt">${esc(n.text)}</div>`}
      ${mapLine(n) ? `<div class="src num">${mapLine(n)}</div>` : ''}
      ${n.reply ? `<div class="reply">${esc(n.reply)}</div>` : ''}
      ${n.id === S.sel && n.still_url ? `<img class="still" alt="Frame at ${tc(n.t0, S.fps)}" src="${n.still_url}">` : ''}
      <div class="acts">
        ${S.editing === n.id ? '<button class="btn small primary" data-act="save">Save</button><button class="btn small text" data-act="cancel">Cancel</button>'
          : `${closed ? '<button class="btn small" data-act="open">Reopen</button>' : '<button class="btn small good" data-act="resolved">Resolve</button>'}
             <button class="btn small text" data-act="edit">Edit</button><button class="btn small text" data-act="delete">Delete</button>`}
      </div></article>`;
  }).join('');
  box.querySelectorAll('.note').forEach((a) => {
    const id = +a.dataset.id;
    a.onclick = (e) => { if (e.target.closest('button, textarea')) return; selectNote(id, true); };
    a.onkeydown = (e) => { if (e.key === 'Enter' && e.target === a) selectNote(id, true); };
    a.querySelectorAll('[data-act]').forEach((b) => b.onclick = (e) => { e.stopPropagation(); noteAction(id, b.dataset.act, a); });
  });
}

function selectNote(id, seek) {
  S.sel = id;
  const n = S.v.notes.find((x) => x.id === id);
  if (n && seek) { S.video.pause(); seekFrame(n.frame0); }
  drawNotes(); drawStrip();
  S.el.querySelector(`.note[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
}

async function noteAction(id, act, art) {
  try {
    if (act === 'resolved' || act === 'open') await patch(`/api/notes/${id}`, { status: act });
    else if (act === 'delete') { if (!confirm('Delete this note? Resolve keeps it as history; delete removes it.')) return; await del(`/api/notes/${id}`); }
    else if (act === 'edit') { S.editing = id; drawNotes(); art.ownerDocument.querySelector(`.note[data-id="${id}"] textarea`)?.focus(); return; }
    else if (act === 'cancel') { S.editing = null; drawNotes(); return; }
    else if (act === 'save') { await patch(`/api/notes/${id}`, { text: art.querySelector('textarea').value }); S.editing = null; }
    await refreshNotes(true);
  } catch (e) { toast(e.message, true); }
}

async function refreshNotes(force) {
  if (!S || (S.composing || S.editing) && !force) return;
  const id = S.v.id;
  const v = await get(`/api/versions/${id}`).catch(() => null);
  if (!v || !S || S.v.id !== id) return;
  const changed = JSON.stringify(v.notes) !== JSON.stringify(S.v.notes);
  Object.assign(S.v, { notes: v.notes, verdict: v.verdict, proposals: v.proposals });
  if (changed || force) { drawNotes(); drawStrip(); }
}

// ---------------------------------------------------------------- composer
function wireComposer() {
  const el = S.el;
  const pick = (group, attr) => el.querySelectorAll(`#${group} button`).forEach((b) => b.onclick = () => {
    el.querySelectorAll(`#${group} button`).forEach((x) => x.setAttribute('aria-pressed', x === b));
  });
  pick('ntag'); pick('nsev');
  el.querySelector('#ncancel').onclick = closeComposer;
  el.querySelector('#nsave').onclick = saveNote;
  el.querySelector('#ntext').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveNote(); }
    if (e.key === 'Escape') closeComposer();
  };
}

function openComposer() {
  S.video.pause();
  const t = S.video.currentTime;
  let t0 = t, t1 = null;
  if (S.inMark != null) { t0 = Math.min(S.inMark, t); t1 = Math.max(S.inMark, t); if (t1 - t0 < 1 / S.fps) t1 = null; }
  S.draft = { t0, t1 };
  S.composing = true;
  const c = S.el.querySelector('#composer');
  c.hidden = false;
  S.el.querySelector('#general-box').hidden = true;
  S.el.querySelector('#ctime').textContent = `${tc(t0, S.fps)}${t1 != null ? ' – ' + tc(t1, S.fps) : ''} · ${where(Math.floor(t0 * S.fps + 0.01)) || 'frame ' + Math.floor(t0 * S.fps + 0.01)}`;
  const ta = S.el.querySelector('#ntext');
  ta.value = '';
  ta.focus();
}

function closeComposer() {
  if (!S) return;
  S.composing = false;
  S.el.querySelector('#composer').hidden = true;
  S.el.querySelector('#general-box').hidden = false;
  document.activeElement?.blur();
}

async function saveNote() {
  const text = S.el.querySelector('#ntext').value.trim();
  if (!text) { toast('Write what is wrong first', true); return; }
  const tag = S.el.querySelector('#ntag [aria-pressed=true]')?.dataset.tag || 'other';
  const severity = S.el.querySelector('#nsev [aria-pressed=true]')?.dataset.sev || 'must';
  try {
    const n = await post(`/api/versions/${S.v.id}/notes`, { t0: S.draft.t0, t1: S.draft.t1, text, tag, severity });
    S.inMark = null;
    closeComposer();
    S.sel = n.id;
    await refreshNotes(true);
    setTimeout(() => refreshNotes(true), 1500);   // the still arrives a moment later
  } catch (e) { toast(e.message, true); }
}
