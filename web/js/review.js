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
  const [v, status] = await Promise.all([get(`/api/versions/${vid}`), get('/api/status').catch(() => ({ waiting_review: [] }))]);
  setCrumbs([['Review', '#/review'], [v.project_id, `#/p/${encodeURIComponent(v.project_id)}`], [`${v.item_key} v${v.n}`]]);
  const queue = status.waiting_review.map((w) => w.version);
  const qi = queue.indexOf(v.id);
  const prev = qi > 0 ? queue[qi - 1] : null;
  const next = qi >= 0 ? queue[qi + 1] ?? null : queue[0] ?? null;
  S = { v, fps: v.fps || 60, sel: null, inMark: null, composing: false, rate: 1, editing: null, queue, prev, next, edit: null, seeking: false, pending: null };
  view.innerHTML = '';
  const el = h(`<div class="review">
    <div class="review-head">
      <div class="spread">
        <div class="row" style="gap:12px">
          <button class="btn small" id="r-back" title="Back (Alt+←)">← Back</button>
          <div class="row" style="gap:4px">
            <button class="btn small text" id="r-prev" ${prev ? '' : 'disabled'} title="Previous cut waiting for review (PageUp)">‹ Prev</button>
            <span class="small muted num">${qi >= 0 ? `${qi + 1} of ${queue.length} waiting` : queue.length ? `${queue.length} waiting` : 'none waiting'}</span>
            <button class="btn small text" id="r-next" ${next ? '' : 'disabled'} title="Next cut waiting for review (PageDown)">Next ›</button>
          </div>
          <span class="sep-v"></span>
          <a class="h2" href="#/p/${encodeURIComponent(v.project_id)}" title="Open the project">${esc(v.project_id)}</a>
          <nav class="vtabs" aria-label="Versions">${v.siblings.map((s) => `<a href="#/v/${s.id}" class="${s.id === v.id ? 'on' : ''}">v${s.n}</a>`).join('')}</nav>
          <span id="vpill">${verdictPill(v.verdict)}</span>
          <span class="muted small">${esc(ACTOR[v.submitted_by] || v.submitted_by)} · ${ago(v.created_at)} · ${v.width}×${v.height} · ${(v.fps || 0).toFixed(0)} fps</span>
        </div>
        <div class="row">
          <button class="btn small text" id="r-help" title="Keyboard shortcuts (?)">Keys</button>
          <button class="btn small" id="claude" title="Open Claude Code in the project folder with this review">Send to Claude</button>
          <button class="btn small" id="queue" ${v.verdict === 'approved' && v.render_spec ? '' : 'disabled'} title="${v.render_spec ? 'Send the render spec to BRM (approved versions only)' : 'This version has no render spec'}">Queue in BRM</button>
          <button class="btn small bad" id="changes">Request changes</button>
          <button class="btn small good" id="approve">Approve</button>
        </div>
      </div>
      <div class="row" id="r-after" hidden style="margin-top:10px"></div>
      ${v.message ? `<p class="small" style="margin-top:8px;color:var(--soft)"><span class="muted">${esc(ACTOR[v.submitted_by] || '')}:</span> ${esc(v.message)}</p>` : ''}
      ${v.timeline_problems.length ? `<p class="small" style="margin-top:6px;color:var(--pill-warning-ink)">Timeline: ${esc(v.timeline_problems.join(' · '))}</p>` : ''}
      ${v.rejected ? '<p class="small" style="margin-top:6px;color:var(--pill-negative-ink)">This cut is crossed out.</p>' : ''}
    </div>
    <div class="stage">
      <div class="player"><video id="vid" preload="auto" playsinline src="${v.media_url}"></video></div>
      <div class="pbar" id="pbar" title="Click or drag to seek"><div class="ptrack"><div class="pfill"></div><div class="pmarks"></div><div class="pknob"></div></div><div class="phover num" hidden></div></div>
      <div class="transport">
        <button class="icon-btn" id="back" aria-label="Back one frame" title="Back one frame (,)"><svg viewBox="0 0 16 16"><path d="M3 3h2v10H3zM13 3v10L6 8z"/></svg></button>
        <button class="icon-btn" id="play" aria-label="Play" title="Play / pause (Space)"><svg viewBox="0 0 16 16"><path id="playicon" d="M4 2l10 6-10 6z"/></svg></button>
        <button class="icon-btn" id="fwd" aria-label="Forward one frame" title="Forward one frame (.)"><svg viewBox="0 0 16 16"><path d="M11 3h2v10h-2zM3 3v10l7-5z"/></svg></button>
        <div><div class="tc num"><span id="tc">0:00.00</span><span class="tc-total"> / ${tc(v.duration || 0)}</span></div><div class="tc-sub num" id="fr">frame 0</div></div>
        <button class="speed" id="rate" title="Playback speed">1×</button>
        <button class="speed" id="loop" title="Loop the video" aria-pressed="false">Loop off</button>
        <span class="small warn-ink" id="proxy-note" ${v.proxy_ready ? 'hidden' : ''}>preparing smooth scrubbing…</span>
        <div class="where num" id="where"></div>
      </div>
    </div>
    <aside class="notes-col" aria-label="Notes">
      <div class="notes-head">
        <div class="finding" id="finding"></div>
        <div class="help" style="margin-top:6px"><span><span class="kbd">N</span> note</span><span><span class="kbd">I</span> span start</span><span><span class="kbd">,</span> <span class="kbd">.</span> frame</span><span><span class="kbd">?</span> all keys</span></div>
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
    <dialog id="r-keys"><div style="display:grid;gap:10px">
      <h2 class="h2">Keyboard</h2>
      <table class="list compact"><tbody>
        ${[['Space', 'play / pause'], [', and .', 'one frame back / forward'], ['← →', 'one second (Shift: five)'], ['J K L', 'back 1 s · pause · play faster'], ['Home End', 'start / end'],
          ['N', 'note at the playhead (from the span start when I was pressed)'], ['I', 'mark a span start'], ['↑ ↓', 'previous / next note'], ['Esc', 'cancel the span or the note'],
          ['PageUp PageDown', 'previous / next cut waiting for review'], ['Alt+←', 'back'], ['E', 'edit the cut (trim and reorder clips)'], ['?', 'this list']]
          .map(([k, d]) => `<tr><td><span class="kbd">${k}</span></td><td>${d}</td></tr>`).join('')}
      </tbody></table>
      <p class="small muted">On the strip: drag a note to move it, drag its ends to change its span. Shift+drag a point note to stretch it into a span.</p>
      <div class="row" style="justify-content:flex-end"><button class="btn small" id="r-keys-close">Close</button></div></div></dialog>
  </div>`);
  view.append(el);
  S.el = el;
  S.video = el.querySelector('#vid');
  wirePlayer();
  wirePbar();
  wireHead();
  wireComposer();
  drawStrip();
  drawNotes();
  const poll = setInterval(refreshNotes, 8000);
  cleanup.push(() => clearInterval(poll));
}

// ---------------------------------------------------------------- player
// a frame's start time f/fps comes back as e.g. 451.99998 frames: allow 1% of a frame of float error
function frameOf(t) { return Math.floor(t * S.fps + 0.01); }
function totalFrames() { return Math.round((S.v.duration || S.video.duration || 0) * S.fps); }

// Seeks are queued: while one is decoding, only the latest target is kept (scrubbing no longer piles up seeks).
function seekFrame(f) {
  const n = totalFrames();
  f = Math.max(0, Math.min(n - 1, f));
  if (S.seeking) { S.pending = f; updateClock((f + 0.5) / S.fps); return; }
  S.seeking = true;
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

let clockEls = null;
function updateClock(t) {
  if (!S) return;
  if (!clockEls || clockEls.root !== S.el) clockEls = { root: S.el, tc: S.el.querySelector('#tc'), fr: S.el.querySelector('#fr'), where: S.el.querySelector('#where') };
  const f = frameOf(t);
  clockEls.tc.textContent = tc(t, S.fps);
  clockEls.fr.textContent = `frame ${f} of ${totalFrames()}`;
  clockEls.where.textContent = where(f);
  const ph = S.el.querySelector('.playhead');
  const dur = S.v.duration || S.video.duration || 1;
  if (ph) ph.style.left = `${(t / dur) * 100}%`;
  const pct = `${Math.max(0, Math.min(100, (t / dur) * 100))}%`;
  if (!clockEls.fill) { clockEls.fill = S.el.querySelector('.pfill'); clockEls.knob = S.el.querySelector('.pknob'); }
  if (clockEls.fill) { clockEls.fill.style.width = pct; clockEls.knob.style.left = pct; }
}

// the bar under the video: seek by click/drag, hover shows the time, a dot per note (click selects it)
function wirePbar() {
  const bar = S.el.querySelector('#pbar'), track = bar.querySelector('.ptrack'), hover = bar.querySelector('.phover');
  const frac = (e) => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  const dur = () => S.v.duration || S.video.duration || 1;
  const seek = (e) => seekFrame(Math.floor(frac(e) * totalFrames()));
  bar.onpointerdown = (e) => {
    if (e.target.closest('.pm')) return;
    S.video.pause(); try { bar.setPointerCapture(e.pointerId); } catch { /* synthetic */ } seek(e);
    bar.onpointermove = (ev) => { seek(ev); showHover(ev); };
    bar.onpointerup = () => { bar.onpointermove = showHover; };
  };
  const showHover = (e) => { const f = frac(e); hover.hidden = false; hover.textContent = tc(f * dur()); hover.style.left = `${f * 100}%`; };
  bar.onpointermove = showHover;
  bar.onpointerleave = () => { hover.hidden = true; };
}
function drawPbarMarks() {
  const box = S.el.querySelector('#pbar .pmarks');
  if (!box) return;
  const dur = S.v.duration || 1;
  box.innerHTML = S.v.notes.map((n) => {
    const cls = n.status !== 'open' ? 'done' : n.severity;
    const w = n.t1 != null ? `;width:${((n.t1 - n.t0) / dur) * 100}%` : '';
    return `<i class="pm ${cls} ${n.t1 != null ? 'span' : ''} ${n.id === S.sel ? 'sel' : ''}" data-note="${n.id}" style="left:${(n.t0 / dur) * 100}%${w}" title="${esc(`${tc(n.t0)} · ${n.tag} · ${n.text}`)}"></i>`;
  }).join('');
  box.querySelectorAll('.pm').forEach((m) => m.onpointerdown = (e) => { e.stopPropagation(); selectNote(+m.dataset.note, true); });
}

function wirePlayer() {
  const vid = S.video;
  const tick = (now, meta) => {
    if (!S || S.video !== vid) return;
    updateClock(meta ? meta.mediaTime : vid.currentTime);
    vid.requestVideoFrameCallback(tick);
  };
  if ('requestVideoFrameCallback' in vid) vid.requestVideoFrameCallback(tick);
  on(vid, 'seeked', () => {
    if (!S) return;
    S.seeking = false;
    if (S.pending != null) { const p = S.pending; S.pending = null; seekFrame(p); return; }
    updateClock(vid.currentTime);
  });
  on(vid, 'play', () => S && S.el.querySelector('#playicon').setAttribute('d', 'M4 2h3v12H4zM9 2h3v12H9z'));
  on(vid, 'pause', () => S && S.el.querySelector('#playicon').setAttribute('d', 'M4 2l10 6-10 6z'));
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
    if (typing) { if (e.key === 'Escape') closeComposer(); return; }
    if (S.el.querySelector('#r-keys').open) return;
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); return; }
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
      case 'PageUp': e.preventDefault(); if (S.prev) location.hash = `#/v/${S.prev}`; break;
      case 'PageDown': e.preventDefault(); if (S.next) location.hash = `#/v/${S.next}`; break;
      case 'i': case 'I': case '[': S.inMark = vid.currentTime; drawStrip(); toast(`Span starts at ${tc(S.inMark)}. Press N at its end.`); break;
      case 'n': case 'N': e.preventDefault(); openComposer(); break;
      case 'e': case 'E': if (S.v.timeline) toggleEdit(); break;
      case '?': S.el.querySelector('#r-keys').showModal(); break;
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

function goBack() {
  if (history.length > 1) history.back(); else location.hash = '#/review';
}

// ---------------------------------------------------------------- head: navigation, verdict, claude, queue
function wireHead() {
  const v = S.v, el = S.el;
  el.querySelector('#r-back').onclick = goBack;
  el.querySelector('#r-prev').onclick = () => { if (S.prev) location.hash = `#/v/${S.prev}`; };
  el.querySelector('#r-next').onclick = () => { if (S.next) location.hash = `#/v/${S.next}`; };
  el.querySelector('#r-help').onclick = () => el.querySelector('#r-keys').showModal();
  el.querySelector('#r-keys-close').onclick = () => el.querySelector('#r-keys').close();
  const general = el.querySelector('#general');
  const saveGeneral = async () => {
    if (general.value === (S.v.general_notes_md || '')) return;
    await post(`/api/versions/${v.id}/general`, { markdown: general.value });
    S.v.general_notes_md = general.value;
  };
  general.onblur = saveGeneral;
  const after = (msg) => {
    const box = el.querySelector('#r-after');
    const nxt = S.queue.filter((id) => id !== v.id)[0];
    box.hidden = false;
    box.innerHTML = `<span class="soft">${msg}</span>${nxt ? `<button class="btn small primary" id="r-go-next">Open the next cut ›</button>` : '<span class="muted small">No other cut waits for review.</span>'}<a class="btn small text" href="#/review">All reviews</a>`;
    const b = box.querySelector('#r-go-next'); if (b) b.onclick = () => { location.hash = `#/v/${nxt}`; };
  };
  const verdict = async (kind) => {
    const open = S.v.notes.filter((n) => n.status === 'open' && n.severity === 'must').length;
    if (kind === 'approved' && open && !confirm(`${open} must-fix ${open === 1 ? 'note is' : 'notes are'} still open. Approve anyway?`)) return;
    try {
      const nv = await post(`/api/versions/${v.id}/verdict`, { verdict: S.v.verdict === kind ? 'none' : kind, general_notes: general.value });
      S.v.verdict = nv.verdict;
      el.querySelector('#vpill').innerHTML = verdictPill(nv.verdict);
      el.querySelector('#queue').disabled = !(nv.verdict === 'approved' && S.v.render_spec);
      if (nv.verdict === 'none') { el.querySelector('#r-after').hidden = true; toast('Back to review'); }
      else after(nv.verdict === 'approved' ? 'Approved. Claude sees it in its inbox.' : 'Changes requested. Claude sees it in its inbox.');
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

// ---------------------------------------------------------------- strip: ticks, montage clips, notes, playhead
const MIN_CLIP = 6;   // frames

function rowsFor(notes, dur, widthPx) {
  // stack notes into rows so markers never overlap; a point note takes ~10 px
  const pad = (12 / Math.max(200, widthPx)) * dur;
  const ends = [];
  const rows = {};
  for (const n of [...notes].sort((a, b) => a.t0 - b.t0)) {
    const end = (n.t1 ?? n.t0) + pad;
    let r = ends.findIndex((e) => e <= n.t0);
    if (r < 0) { r = ends.length; ends.push(end); } else ends[r] = end;
    rows[n.id] = r;
  }
  return { rows, count: Math.max(1, ends.length) };
}

function drawStrip() {
  const box = S.el.querySelector('#strip');
  const dur = S.v.duration || 1, tl = S.v.timeline;
  const step = dur > 120 ? 10 : dur > 40 ? 5 : dur > 15 ? 2 : 1;
  const ticks = [];
  for (let t = 0; t <= dur + 1e-6; t += step) ticks.push(`<i style="left:${(t / dur) * 100}%">${t >= 60 ? `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}` : `${t}s`}</i>`);
  const editing = !!S.edit;
  const clipsList = editing ? S.edit.clips : tl?.clips || [];
  const origTotal = tl ? tl.duration_frames || 1 : 1;
  const draftTotal = clipsList.reduce((s, c) => s + c.length, 0) || 1;
  const scaleF = Math.max(origTotal, draftTotal);
  let acc = 0;
  const clipsHtml = clipsList.map((c, i) => {
    const lv = (c.level || '').match(/\d+/);
    const orig = (tl?.clips || []).find((o) => o.id === c.id);
    const outside = orig && (c.source.in < orig.source.in || c.source.out > orig.source.out);
    const changed = orig && (c.source.in !== orig.source.in || c.source.out !== orig.source.out || i !== tl.clips.indexOf(orig));
    const left = editing ? acc : c.start; acc += c.length;
    return `<div class="clip lv${lv ? Math.min(5, +lv[0]) : 1} ${editing ? 'editable' : ''} ${changed ? 'changed' : ''} ${outside ? 'outside' : ''}" data-clip="${c.id}" data-i="${i}"
      style="left:${(left / scaleF) * 100}%;width:${(c.length / scaleF) * 100}%" title="${esc(`${c.level} ${c.title || ''} · source f${c.source.in}–${c.source.out} · ${c.source.blend || ''}${outside ? ' · uses frames outside the original cut: they may need rendering' : ''}`)}">
      ${editing ? '<span class="edge l"></span><span class="edge r"></span>' : ''}<b>${esc(c.level || c.id)}${c.title ? ' · ' + esc(c.title) : ''}</b><span class="num">f${c.source.in}–${c.source.out}</span></div>`;
  }).join('');
  const widthPx = box.clientWidth - 90;
  const { rows, count } = rowsFor(S.v.notes, dur, widthPx);
  const rowH = 12;
  const pins = S.v.notes.map((n) => {
    const left = (n.t0 / dur) * 100, width = n.t1 != null ? ((n.t1 - n.t0) / dur) * 100 : 0;
    const cls = n.status !== 'open' ? 'done' : n.severity;
    return `<div class="mk ${cls} ${n.t1 == null ? 'point' : 'range'} ${n.id === S.sel ? 'sel' : ''}" data-note="${n.id}" style="left:${left}%;top:${rows[n.id] * rowH + 3}px;${n.t1 != null ? `width:${width}%` : ''}" title="${esc(`${tc(n.t0)}${n.t1 != null ? '–' + tc(n.t1) : ''} · ${n.tag} · ${n.text}`)}">${n.t1 != null ? '<span class="edge l"></span><span class="edge r"></span>' : ''}</div>`;
  }).join('');
  const ops = editing ? diffCount() : 0;
  box.innerHTML = `
    <div class="strip-bar">
      <span class="small muted">${tl ? (editing ? 'Editing the cut: drag clip ends to trim, drag a clip to move it. The player still shows the current cut; Claude builds your proposal.' : `${tl.clips.length} clips · ${S.v.notes.length} notes`) : 'No timeline was sent with this version, so notes keep their time only.'}</span>
      <span class="grow"></span>
      ${editing ? `<span class="small ${ops ? 'warn-ink' : 'muted'}">${ops ? `${ops} change${ops === 1 ? '' : 's'}` : 'no changes yet'}</span>
        <button class="btn small text" id="ed-cancel">Discard</button><button class="btn small primary" id="ed-save" ${ops ? '' : 'disabled'}>Save as proposal</button>`
        : tl ? '<button class="btn small" id="ed-start" title="Trim and reorder clips (E)">Edit cut</button>' : ''}
    </div>
    <div class="strip-lanes">
      <span></span><div class="ticks num">${ticks.join('')}</div>
      <span class="lane-name clips">Montage</span><div class="lane clips" id="lane-clips">${clipsHtml}</div>
      <span class="lane-name">Notes</span><div class="lane notes" id="lane-notes" style="height:${count * rowH + 6}px">${pins}${S.inMark != null ? `<div class="mark-in" style="left:${(S.inMark / dur) * 100}%"></div>` : ''}</div>
    </div>`;
  // playhead + scrub area over the lanes (under the note markers and editable clips)
  const lanes = box.querySelector('.strip-lanes');
  const over = document.createElement('div');
  over.className = 'strip-over';
  over.innerHTML = '<div class="scrub"></div><div class="playhead"></div>';
  lanes.prepend(over);
  const scrub = over.querySelector('.scrub');
  const seekTo = (e) => {
    const r = scrub.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    seekFrame(Math.floor(x * totalFrames()));
  };
  scrub.onpointerdown = (e) => {
    S.video.pause(); try { scrub.setPointerCapture(e.pointerId); } catch { /* synthetic */ } seekTo(e);
    scrub.onpointermove = seekTo;
    scrub.onpointerup = () => { scrub.onpointermove = null; };
  };
  wireNoteMarkers(box, dur);
  drawPbarMarks();
  if (editing) wireClipEditing(box, scaleF);
  const st = box.querySelector('#ed-start'); if (st) st.onclick = toggleEdit;
  const cs = box.querySelector('#ed-cancel'); if (cs) cs.onclick = () => { S.edit = null; drawStrip(); };
  const sv = box.querySelector('#ed-save'); if (sv) sv.onclick = saveProposal;
  updateClock(S.video.currentTime || 0);
}

// drag a note to move it, drag its ends to resize it; Shift+drag a point note to stretch it into a span
function wireNoteMarkers(box, dur) {
  const lane = box.querySelector('#lane-notes');
  lane.querySelectorAll('.mk').forEach((mk) => {
    mk.onpointerdown = (e) => {
      e.stopPropagation();
      const n = S.v.notes.find((x) => x.id === +mk.dataset.note);
      if (!n) return;
      const r = lane.getBoundingClientRect();
      const secPerPx = dur / r.width;
      const mode = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : (e.shiftKey && n.t1 == null ? 'stretch' : 'move');
      const x0 = e.clientX;
      let t0 = n.t0, t1 = n.t1, moved = false;
      try { mk.setPointerCapture(e.pointerId); } catch { /* synthetic or lost pointer */ }
      mk.onpointermove = (ev) => {
        const d = (ev.clientX - x0) * secPerPx;
        if (Math.abs(ev.clientX - x0) > 3) moved = true;
        if (!moved) return;
        const snap = (t) => Math.max(0, Math.min(dur, Math.round(t * S.fps) / S.fps));
        if (mode === 'move') { const len = n.t1 != null ? n.t1 - n.t0 : 0; t0 = snap(Math.min(dur - len, n.t0 + d)); t1 = n.t1 != null ? t0 + len : null; }
        else if (mode === 'l') { t0 = snap(Math.min(n.t1 - 1 / S.fps, n.t0 + d)); }
        else if (mode === 'r') { t1 = snap(Math.max(n.t0 + 1 / S.fps, n.t1 + d)); }
        else { t1 = snap(Math.max(n.t0 + 1 / S.fps, n.t0 + d)); }
        mk.style.left = `${(t0 / dur) * 100}%`;
        if (t1 != null) { mk.style.width = `${((t1 - t0) / dur) * 100}%`; mk.classList.remove('point'); mk.classList.add('range'); }
        seekFrame(Math.round((mode === 'r' || mode === 'stretch' ? t1 : t0) * S.fps));
      };
      mk.onpointerup = async () => {
        mk.onpointermove = null; mk.onpointerup = null;
        if (!moved) { selectNote(n.id, true); return; }
        try { await patch(`/api/notes/${n.id}`, { t0, t1 }); S.sel = n.id; await refreshNotes(true); }
        catch (err) { toast(err.message, true); drawStrip(); }
      };
    };
  });
}

// ---------------------------------------------------------------- cut editing (proposals)
function toggleEdit() {
  if (S.edit) { if (diffCount() && !confirm('Discard your changes to the cut?')) return; S.edit = null; }
  else S.edit = { clips: JSON.parse(JSON.stringify(S.v.timeline.clips)) };
  drawStrip();
}

function diffCount() {
  if (!S.edit) return 0;
  const orig = S.v.timeline.clips;
  let n = 0;
  S.edit.clips.forEach((c, i) => {
    const o = orig.find((x) => x.id === c.id);
    if (!o) return;
    if (o.source.in !== c.source.in) n++;
    if (o.source.out !== c.source.out) n++;
    if (orig.indexOf(o) !== i) n++;
  });
  return n + (orig.length - S.edit.clips.length);
}

function wireClipEditing(box, scaleF) {
  const lane = box.querySelector('#lane-clips');
  lane.querySelectorAll('.clip.editable').forEach((el) => {
    el.onpointerdown = (e) => {
      e.stopPropagation();
      const i = +el.dataset.i;
      const c = S.edit.clips[i];
      const r = lane.getBoundingClientRect();
      const framesPerPx = scaleF / r.width;
      const mode = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : 'move';
      const x0 = e.clientX, in0 = c.source.in, out0 = c.source.out;
      let moved = false;
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetic or lost pointer */ }
      el.onpointermove = (ev) => {
        const df = Math.round((ev.clientX - x0) * framesPerPx);
        if (Math.abs(ev.clientX - x0) > 3) moved = true;
        if (!moved) return;
        if (mode === 'l') c.source.in = Math.min(out0 - MIN_CLIP + 1, Math.max(0, in0 + df));
        else if (mode === 'r') c.source.out = Math.max(in0 + MIN_CLIP - 1, out0 + df);
        if (mode !== 'move') {
          c.length = c.source.out - c.source.in + 1;
          el.querySelector('.num').textContent = `f${c.source.in}–${c.source.out}`;
          el.style.width = `${(c.length / scaleF) * 100}%`;
        } else {
          el.style.transform = `translateX(${ev.clientX - x0}px)`; el.style.zIndex = 5;
        }
      };
      el.onpointerup = (ev) => {
        el.onpointermove = null; el.onpointerup = null;
        if (moved && mode === 'move') {
          // drop position → new index among the clips
          const x = ev.clientX - r.left;
          let acc = 0, to = S.edit.clips.length - 1;
          for (let k = 0; k < S.edit.clips.length; k++) {
            const w = (S.edit.clips[k].length / scaleF) * r.width;
            if (x < acc + w / 2) { to = k; break; }
            acc += w;
          }
          const [m] = S.edit.clips.splice(i, 1);
          S.edit.clips.splice(to > i ? to - 1 : to, 0, m);
        }
        drawStrip();
      };
    };
  });
}

async function saveProposal() {
  let start = 0;
  const clips = S.edit.clips.map((c) => { const o = { ...c, start }; start += c.length; return o; });
  try {
    await post(`/api/versions/${S.v.id}/proposals`, { clips });
    S.edit = null;
    toast('Proposal saved. Claude sees the new EDL in this version\'s feedback.');
    await refreshNotes(true);
  } catch (e) { toast(e.message, true); }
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

function proposalsHtml() {
  const open = (S.v.proposals || []).filter((p) => p.status === 'open');
  if (!open.length) return '';
  return `<div class="proposals">${open.map((p) => `<div class="proposal"><div class="nt"><span class="pill warn">edit proposal</span><span class="small muted">${ago(p.created_at)}</span></div>
    <div class="small soft">${p.diff.map((o) => o.op === 'trim' ? `${esc(o.level)} ${o.field} ${o.from} → ${o.to}` : o.op === 'move' ? `${esc(o.clip)} to position ${o.to_index + 1}` : `${o.op} ${esc(o.level || o.clip)}`).join(' · ')}</div></div>`).join('')}</div>`;
}

function drawNotes() {
  drawFinding();
  const box = S.el.querySelector('#notes');
  if (!S.v.notes.length) {
    box.innerHTML = proposalsHtml() + `<p class="empty" style="padding:18px">Press <span class="kbd">N</span> at the moment something is wrong. For a span, press <span class="kbd">I</span> at its start and <span class="kbd">N</span> at its end.</p>`;
    return;
  }
  const noteHtml = (n) => {
    const closed = n.status !== 'open';
    const sel = n.id === S.sel;
    return `<article class="note ${closed ? 'closed' : ''} ${sel ? 'sel' : ''}" data-id="${n.id}" tabindex="0">
      <div class="nt"><span class="sev ${n.severity}"></span><span class="time num">${tc(n.t0)}${n.t1 != null ? '–' + tc(n.t1) : ''}</span><span>${esc(n.tag)}</span>
        ${n.carried_from ? '<span>· carried over</span>' : ''}${closed ? `<span class="pill good">${n.status === 'resolved' ? 'resolved' : "won't fix"}${n.resolved_by && n.resolved_by !== 'user' ? ' by ' + esc(ACTOR[n.resolved_by] || n.resolved_by) : ''}</span>` : ''}</div>
      ${S.editing === n.id ? `<textarea class="edit-text" rows="3">${esc(n.text)}</textarea>` : `<div class="txt">${esc(n.text)}</div>`}
      ${sel && mapLine(n) ? `<div class="src num">${mapLine(n)}</div>` : ''}
      ${n.reply ? `<div class="reply">${esc(n.reply)}</div>` : ''}
      ${sel && n.still_url ? `<img class="still" alt="Frame at ${tc(n.t0)}" src="${n.still_url}">` : ''}
      <div class="acts">
        ${S.editing === n.id ? '<button class="btn small primary" data-act="save">Save</button><button class="btn small text" data-act="cancel">Cancel</button>'
          : `${closed ? '<button class="btn small" data-act="open">Reopen</button>' : '<button class="btn small good" data-act="resolved">Resolve</button>'}
             <button class="btn small text" data-act="start" title="Move the start to the playhead">Start here</button><button class="btn small text" data-act="end" title="Make it a span that ends at the playhead">End here</button>
             <button class="btn small text" data-act="edit">Edit</button><button class="btn small text" data-act="delete">Delete</button>`}
      </div></article>`;
  };
  // folders: notes made on this version first, then the ones carried over from earlier versions, then the done ones
  const open = S.v.notes.filter((n) => n.status === 'open');
  const groups = [
    ['new', `This version (v${S.v.n})`, open.filter((n) => !n.carried_from)],
    ['carried', `Carried over from v${S.v.n - 1}`, open.filter((n) => n.carried_from)],
    ['done', 'Done', S.v.notes.filter((n) => n.status !== 'open')],
  ].filter(([, , list]) => list.length);
  const folded = JSON.parse(localStorage.getItem('raio.review.folded') || '{"done":true}');
  const selIn = (list) => list.some((n) => n.id === S.sel);
  box.innerHTML = proposalsHtml() + groups.map(([key, label, list]) => {
    const shut = folded[key] && !selIn(list);
    const must = list.filter((n) => n.status === 'open' && n.severity === 'must').length;
    return `<section class="nfold ${shut ? 'shut' : ''}" data-fold="${key}"><button class="nfold-head" type="button" aria-expanded="${!shut}">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg><b>${label}</b><span class="muted">${list.length}${must ? ` · ${must} must-fix` : ''}</span></button>
      ${shut ? '' : list.map(noteHtml).join('')}</section>`;
  }).join('');
  box.querySelectorAll('.nfold-head').forEach((h) => h.onclick = () => {
    const key = h.parentElement.dataset.fold;
    const f = JSON.parse(localStorage.getItem('raio.review.folded') || '{"done":true}');
    f[key] = h.getAttribute('aria-expanded') === 'true';
    localStorage.setItem('raio.review.folded', JSON.stringify(f));
    drawNotes();
  });
  drawPbarMarks();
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
  drawNotes();
  S.el.querySelectorAll('#lane-notes .mk').forEach((m) => m.classList.toggle('sel', +m.dataset.note === id));
  S.el.querySelector(`.note[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
}

async function noteAction(id, act, art) {
  const n = S.v.notes.find((x) => x.id === id);
  const now = (frameOf(S.video.currentTime) + 0.0) / S.fps;
  try {
    if (act === 'resolved' || act === 'open') await patch(`/api/notes/${id}`, { status: act });
    else if (act === 'start') {
      if (n.t1 != null && now >= n.t1) { toast('The start must be before the end', true); return; }
      await patch(`/api/notes/${id}`, { t0: now });
    } else if (act === 'end') {
      if (now <= n.t0) { toast('Move the playhead after the note first, then press End here', true); return; }
      await patch(`/api/notes/${id}`, { t1: now });
    }
    else if (act === 'delete') { if (!confirm('Delete this note? Resolve keeps it as history; delete removes it.')) return; await del(`/api/notes/${id}`); }
    else if (act === 'edit') { S.editing = id; drawNotes(); art.ownerDocument.querySelector(`.note[data-id="${id}"] textarea`)?.focus(); return; }
    else if (act === 'cancel') { S.editing = null; drawNotes(); return; }
    else if (act === 'save') { await patch(`/api/notes/${id}`, { text: art.querySelector('textarea').value }); S.editing = null; }
    await refreshNotes(true);
  } catch (e) { toast(e.message, true); }
}

async function refreshNotes(force) {
  if (!S || ((S.composing || S.editing || S.edit) && !force)) return;
  const id = S.v.id;
  const v = await get(`/api/versions/${id}`).catch(() => null);
  if (!v || !S || S.v.id !== id) return;
  const changed = JSON.stringify([v.notes, v.proposals]) !== JSON.stringify([S.v.notes, S.v.proposals]);
  Object.assign(S.v, { notes: v.notes, verdict: v.verdict, proposals: v.proposals });
  if (v.proxy_ready && !S.v.proxy_ready) swapToProxy(v.media_url);
  if (changed || force) { drawNotes(); drawStrip(); }
}

// the smooth-scrub copy is ready: switch to it at the same moment, keeping play/pause
function swapToProxy(url) {
  const vid = S.video, t = vid.currentTime, playing = !vid.paused;
  S.v.proxy_ready = true;
  S.v.media_url = url;
  vid.src = url;
  vid.addEventListener('loadedmetadata', () => { vid.currentTime = t; if (playing) vid.play(); }, { once: true });
  S.el.querySelector('#proxy-note').hidden = true;
}

// ---------------------------------------------------------------- composer
function wireComposer() {
  const el = S.el;
  const pick = (group) => el.querySelectorAll(`#${group} button`).forEach((b) => b.onclick = () => {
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
  S.el.querySelector('#ctime').textContent = `${tc(t0)}${t1 != null ? ' – ' + tc(t1) : ''} · ${where(Math.floor(t0 * S.fps + 0.01)) || 'frame ' + Math.floor(t0 * S.fps + 0.01)}`;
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
