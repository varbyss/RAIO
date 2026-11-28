/* RAIO Capture: reads the stats on the open page. Runs as a content script; also loadable on a saved Studio page for
   tests (window.raioRead()). Reads only what the page shows; never clicks, never fetches. See docs/EXTENSION.md. */
(function () {
  'use strict';
  const INVIS = /[‎‏⁦-⁩ ]/g;
  const clean = (s) => (s || '').replace(INVIS, ' ').replace(/\s+/g, ' ').trim();

  // ---------------------------------------------------------------- numbers in any of the formats Studio shows
  const MULT = { k: 1e3, K: 1e3, tys: 1e3, 'tys.': 1e3, tyś: 1e3, M: 1e6, mln: 1e6, 'mln.': 1e6, B: 1e9, mld: 1e9, 'mld.': 1e9 };
  function parseNum(raw) {
    const s = clean(raw);
    if (!s || /^not enough data$/i.test(s) || /^brak/i.test(s)) return null;
    let m = s.match(/^(\d+):(\d{2})(?::(\d{2}))?(?:\s*\((\d+(?:[.,]\d+)?)%\))?$/);     // 0:15, 1:38 (20%), 1:02:03
    if (m) {
      const sec = m[3] != null ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : (+m[1]) * 60 + (+m[2]);
      return { value: sec, unit: 's', pct: m[4] != null ? parseFloat(m[4].replace(',', '.')) : undefined };
    }
    m = s.match(/^([+\-−]?)([$€£]|PLN\s?|zł\s?)?\s*([\d\s.,]+?)\s*(K|M|B|tys\.?|tyś|mln\.?|mld\.?)?\s*(%|zł|PLN)?$/i);
    if (!m) return null;
    let num = m[3].replace(/\s/g, '');
    const mult = m[4] ? MULT[m[4]] || MULT[m[4].toLowerCase()] || 1 : 1;
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(num)) num = num.replace(/,/g, '');          // 184,242 / 1,234.5
    else if (/^\d{1,3}(\.\d{3})+$/.test(num) && mult === 1 && !m[5]) num = num.replace(/\./g, '');   // 184.242 (pl thousands)
    else num = num.replace(',', '.');                                                   // 89,7 / 45,6%
    if (!/^\d+(\.\d+)?$/.test(num)) return null;
    let value = parseFloat(num) * mult;
    if (m[1] === '-' || m[1] === '−') value = -value;
    const unit = m[5] === '%' ? '%' : m[2] ? '$' : null;
    return { value: Math.round(value * 1000) / 1000, unit };
  }
  const isNum = (s) => parseNum(s) != null;

  // ---------------------------------------------------------------- page identity
  function pageUrl() {
    const saved = [...document.childNodes].find((n) => n.nodeType === 8 && /saved from url/.test(n.data));
    if (saved) { const m = saved.data.match(/saved from url=\(\d+\)(\S+)/); if (m) return m[1]; }
    return location.href;
  }
  function identify(url) {
    let m;
    if ((m = url.match(/studio\.youtube\.com\/video\/([A-Za-z0-9_-]{11})\/analytics\/(?:tab-|hub_)?([a-z_]+)/))) return { platform: 'youtube', video_id: m[1], page: m[2].replace(/^hub_/, '') };
    if ((m = url.match(/studio\.youtube\.com\/channel\/([A-Za-z0-9_-]+)\/analytics\/(?:tab-|hub_)?([a-z_]+)/))) return { platform: 'youtube', channel_id: m[1], page: 'channel_' + m[2].replace(/^hub_/, '') };
    if ((m = url.match(/studio\.youtube\.com\/channel\/([A-Za-z0-9_-]+)\/monetization/))) return { platform: 'youtube', channel_id: m[1], page: 'earn' };
    if ((m = url.match(/studio\.youtube\.com\/channel\/([A-Za-z0-9_-]+)\/videos(?:\/([a-z]+))?/))) return { platform: 'youtube', channel_id: m[1], page: 'content_' + (m[2] || 'upload') };
    if ((m = url.match(/youtube\.com\/(?:shorts\/|watch\?v=)([A-Za-z0-9_-]{11})/))) return { platform: 'youtube', video_id: m[1], page: 'public', source: 'public' };
    if (/business\.facebook\.com|facebook\.com\/.*insights/.test(url)) return { platform: 'meta', page: 'insights' };
    return { platform: 'unknown', page: 'unknown' };
  }

  // ---------------------------------------------------------------- Studio cards
  const PL = {   // Polish Studio titles → the English ones the mappers use
    'Wyświetlenia': 'Views', 'Wyświetlenia z zaangażowaniem': 'Engaged views', 'Czas oglądania (godziny)': 'Watch time (hours)',
    'Subskrybenci': 'Subscribers', 'Szacowane przychody': 'Estimated revenue', 'Polubienia': 'Likes', 'Udostępnienia': 'Shares',
    'Unikalni widzowie': 'Unique viewers', 'Średni czas oglądania': 'Average view duration', 'Wyświetlenia': 'Views',
    'Wyświetlenia w ciągu 48 godzin': '48 hour views', 'Łączna liczba subskrybentów': 'Total subscribers',
    'Utrzymanie uwagi odbiorców': 'Audience retention', 'Wyświetlenia (impresje)': 'Impressions', 'Współczynnik klikalności': 'Click-through rate',
  };
  function topCards() {
    return [...document.querySelectorAll('yt-card-view-model')].filter((c) => !c.parentElement.closest('yt-card-view-model'));
  }
  function readCard(card) {
    const head = card.querySelector('yt-section-header-view-model');
    let headLines = head ? head.innerText.split('\n').map(clean).filter(Boolean) : [];
    if (!headLines.length) headLines = card.innerText.split('\n').map(clean).filter(Boolean).slice(0, 1);   // compact cards
    let title = headLines[0] || '';
    title = PL[title] || title;
    const range = headLines.slice(1).join(' ').replace(/^•\s*/, '');
    // Studio sometimes glues a label to its value ("Engaged views89.7 tys."): split those into two items
    let items = card.innerText.split('\n').map(clean).filter(Boolean).flatMap((x) => {
      if (isNum(x)) return [x];
      const m = x.match(/^(.*?[A-Za-zżźćńółęąś)])\s*([+\-−]?\$?[\d.,]+\s*(?:K|M|B|tys\.?|mln\.?|%)?)$/);
      return m && parseNum(m[2]) ? [m[1], m[2]] : [x];
    });
    let k = 0; while (k < headLines.length && items[k] === headLines[k]) k++;
    items = items.slice(k);
    return { title, range, items, chart: readChart(card) };
  }

  // a chart's curve in data units: the SVG path mapped through the axis labels' positions on screen. The y axis is the
  // largest column of number labels (same right edge); the x axis the largest row of time (m:ss) or date labels.
  function group(list, key, tol) {
    const groups = [];
    for (const it of list) { const g = groups.find((x) => Math.abs(x.k - it[key]) <= tol); if (g) g.items.push(it); else groups.push({ k: it[key], items: [it] }); }
    return groups.sort((a, b) => b.items.length - a.items.length)[0]?.items || [];
  }
  const isTime = (t) => /^\d+:\d{2}(:\d{2})?$/.test(t);
  const dateOf = (t) => (/[A-Za-z]{3,}.*\d{4}|\d{4}-\d{2}-\d{2}/.test(t) ? Date.parse(t.replace(/,(?=\s*\d{1,2}:\d{2})/, '')) : NaN);
  function readChart(card) {
    const path = card.querySelector('path.line-series');
    if (!path || !path.getAttribute('d')) return null;
    const svg = path.ownerSVGElement; const ctm = path.getScreenCTM && path.getScreenCTM();
    if (!svg || !ctm) return null;
    const nums = (path.getAttribute('d').match(/-?\d+(\.\d+)?/g) || []).map(Number);
    const pts = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const p = svg.createSVGPoint(); p.x = nums[i]; p.y = nums[i + 1];
      const q = p.matrixTransform(ctm); pts.push([q.x, q.y]);
    }
    if (pts.length < 2) return null;
    const labels = [...card.querySelectorAll('*')].filter((e) => !e.children.length)
      .map((e) => ({ t: clean(e.textContent), r: e.getBoundingClientRect() }))
      .filter((x) => x.t && x.r.width > 0 && x.r.top > 1)
      .map((x) => ({ ...x, cx: x.r.left + x.r.width / 2, cy: x.r.top + x.r.height / 2, right: Math.round(x.r.right) }));
    const ys = pts.map((p) => p[1]), xs = pts.map((p) => p[0]);
    const top = Math.min(...ys), bottom = Math.max(...ys), l = Math.min(...xs), r = Math.max(...xs);
    // axis labels sit beside the plot (not over it) and within its height; headline numbers elsewhere in the card don't
    const yT = group(labels.filter((x) => !isTime(x.t) && parseNum(x.t) && x.cy >= top - 14 && x.cy <= bottom + 14
      && (x.r.right <= l + 8 || x.r.left >= r - 8)), 'right', 4).map((x) => ({ v: parseNum(x.t).value, y: x.cy, t: x.t }));
    const xT = group(labels.filter((x) => isTime(x.t) || !Number.isNaN(dateOf(x.t))), 'cy', 4)
      .map((x) => ({ v: isTime(x.t) ? parseNum(x.t).value : dateOf(x.t), x: x.cx, kind: isTime(x.t) ? 's' : 'date' }));
    if (yT.length < 2) return null;
    const y0 = yT.reduce((a, b) => (b.y > a.y ? b : a)), y1 = yT.reduce((a, b) => (b.y < a.y ? b : a));
    const fy = (py) => y0.v + ((py - y0.y) / (y1.y - y0.y || 1)) * (y1.v - y0.v);
    const left = pts[0][0], right = pts[pts.length - 1][0];
    let fx = null, xUnit = 'pct';
    if (xT.length >= 2) {
      const x0 = xT.reduce((a, b) => (b.x < a.x ? b : a)), x1 = xT.reduce((a, b) => (b.x > a.x ? b : a));
      xUnit = x0.kind;
      // dates label the first and last point of the curve; times are ticks placed under the axis
      fx = xUnit === 'date' ? (px) => x0.v + ((px - left) / (right - left || 1)) * (x1.v - x0.v)
        : (px) => x0.v + ((px - x0.x) / (x1.x - x0.x || 1)) * (x1.v - x0.v);
    }
    const r2 = (v) => Math.round(v * 100) / 100;
    return {
      xUnit, yUnit: yT.some((t) => /%/.test(t.t)) ? '%' : null,
      points: pts.map(([px, py]) => [fx ? (xUnit === 'date' ? Math.round(fx(px)) : Math.max(0, r2(fx(px)))) : r2(((px - left) / (right - left || 1)) * 100), r2(fy(py))]),
    };
  }

  const slug = (s) => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const first = (items) => { for (const it of items) { const n = parseNum(it); if (n) return n; } return null; };
  function pairsLabelValue(items) {    // "Shorts feed", "96.4%", "YouTube search", "2.4%" → {Shorts feed: 96.4, ...}
    const out = {};
    for (let i = 0; i + 1 < items.length; i++) if (!isNum(items[i]) && isNum(items[i + 1])) { out[items[i]] = parseNum(items[i + 1]).value; i++; }
    return out;
  }
  function pairsValueLabel(items) {    // "68.5%", "Stayed to watch" → {Stayed to watch: 68.5}
    const out = {};
    for (let i = 0; i + 1 < items.length; i++) if (isNum(items[i]) && !isNum(items[i + 1])) { out[items[i + 1]] = parseNum(items[i]); i++; }
    return out;
  }
  const after = (items, label) => { const i = items.indexOf(label); return i >= 0 && i + 1 < items.length ? parseNum(items[i + 1]) : null; };

  const MAP = {
    'Views': (c, m) => { m.views = first(c.items)?.value; const e = after(c.items, 'Engaged views'); if (e) m.engaged_views = e.value;
      const exact = c.items.find((x) => /^\d{1,3}(,\d{3})+$/.test(x)); if (exact) m.views_exact = parseNum(exact).value;
      const typ = c.items.find((x) => /^Typical:/i.test(x)); if (typ) m.views_typical = typ.replace(/^Typical:\s*/i, ''); },
    'Engaged views': (c, m) => { m.engaged_views = first(c.items)?.value; const exact = c.items.find((x) => /^\d{1,3}(,\d{3})+$/.test(x)); if (exact) m.engaged_views_exact = parseNum(exact).value; },
    'Watch time (hours)': (c, m) => { m.watch_time_h = first(c.items)?.value; },
    'Subscribers': (c, m) => { m.subs_gained = first(c.items)?.value; },
    'Estimated revenue': (c, m) => { m.revenue_usd = first(c.items)?.value; },
    '48 hour views': (c, m) => { const n = c.items.filter(isNum).map((x) => parseNum(x).value); m.views_48h = n[0]; },
    'Total subscribers': (c, m) => { m.subscribers = first(c.items)?.value; },
    'Unique viewers': (c, m) => { m.unique_viewers = first(c.items)?.value; },
    'Likes': (c, m) => { m.likes = first(c.items)?.value; },
    'Shares': (c, m) => { m.shares = first(c.items)?.value; },
    'Impressions': (c, m) => { m.impressions = first(c.items)?.value; },
    'Click-through rate': (c, m) => { m.ctr_pct = first(c.items)?.value; },
    'Monthly audience': (c, m) => { m.monthly_audience = first(c.items)?.value; },
    'RPM': (c, m) => { m.rpm_usd = first(c.items)?.value; },
    'Average view duration': (c, m) => { const n = first(c.items); if (n) { m.avg_view_duration_s = n.value; if (n.pct != null) m.avg_pct_viewed = n.pct; } },
    'Likes vs. dislikes': (c, m) => { const n = c.items.filter(isNum).map((x) => parseNum(x).value); m.like_pct = n[0]; m.dislike_pct = n[1]; },
    'How viewers engaged': (c, m) => { const p = pairsValueLabel(c.items); if (p['Stayed to watch']) m.stayed_to_watch_pct = p['Stayed to watch'].value; if (p['Swiped away']) m.swiped_away_pct = p['Swiped away'].value; },
    'Key moments for audience retention': (c, m, s) => { const p = pairsValueLabel(c.items);
      if (p['Average view duration']) m.avg_view_duration_s = p['Average view duration'].value;
      if (p['Average percentage viewed']) m.avg_pct_viewed = p['Average percentage viewed'].value;
      if (c.chart?.points) s.retention = c.chart.points; },
    'Audience retention': (c, m, s) => { if (c.chart?.points) s.retention = c.chart.points; },
    'Watch behavior': (c, m) => { m.viewer_types = pairsLabelValue(c.items); },
    'Top geographies': (c, m) => { m.geographies = pairsLabelValue(c.items); },
    'YouTube search terms': (c, m) => { const p = pairsLabelValue(c.items); m.search_share_pct = p['Total traffic share']; delete p['Total traffic share']; m.search_terms = p; },
    'External sites or apps': (c, m) => { const p = pairsLabelValue(c.items); delete p['Total traffic share']; m.external_sites = p; },
    'Content suggesting this video': (c, m) => { const p = pairsLabelValue(c.items); delete p['Total traffic share']; m.suggested_by = p; },
    'Watch time from subscribers': (c, m) => { const p = pairsValueLabel(c.items); if (p.Subscribed) m.watch_from_subs_pct = p.Subscribed.value; },
  };
  for (const t of ['How viewers found this Short', 'How viewers found this video', 'How viewers find your content']) {
    MAP[t] = (c, m) => { const key = /48 hours/.test(c.range) ? 'traffic_sources_48h' : 'traffic_sources'; m[key] = pairsLabelValue(c.items); };
  }

  // ---------------------------------------------------------------- other pages
  function readEarn(lines, m) {
    lines.forEach((l, i) => {
      if (/shorts views/i.test(l) || /wyświetle[nń].*shorts/i.test(l)) {
        const near = lines.slice(Math.max(0, i - 3), i + 4).map(parseNum).filter(Boolean);
        if (near.length) m.ypp_shorts_views_90d = Math.max(...near.map((n) => n.value));
      }
      if (/subscribers|subskrybent/i.test(l)) {
        const near = lines.slice(Math.max(0, i - 3), i + 4).map(parseNum).filter(Boolean);
        if (near.length && m.ypp_subscribers == null) m.ypp_subscribers = Math.max(...near.map((n) => n.value));
      }
    });
  }
  function readContentList(m) {
    const rows = [];
    document.querySelectorAll('ytcp-video-row, ytcp-video-list-cell-video').forEach((row) => {
      const a = row.querySelector('a[href*="/video/"]'); if (!a) return;
      const id = (a.getAttribute('href').match(/\/video\/([A-Za-z0-9_-]{11})/) || [])[1]; if (!id) return;
      const cells = row.innerText.split('\n').map(clean).filter(Boolean);
      rows.push({ id, title: clean(row.querySelector('#video-title, a#video-title')?.textContent) || cells[0], numbers: cells.filter(isNum).map((x) => parseNum(x).value) });
    });
    if (rows.length) m.rows = rows;
  }
  function readPublic(m) {
    const html = document.documentElement.innerHTML;
    let x = html.match(/"viewCount":"(\d+)"/); if (x) m.views = +x[1];
    x = html.match(/"likeCount":"?(\d+)/); if (x) m.likes = +x[1];
    const like = document.querySelector('like-button-view-model button, #like-button button');
    const lab = like && like.getAttribute('aria-label');
    if (lab && m.likes == null) { const n = lab.match(/([\d.,\s]+)/); if (n) m.likes = parseNum(n[1])?.value; }
    x = html.match(/"commentCount"[^\d]*(\d+)/); if (x) m.comments = +x[1];
  }

  // ---------------------------------------------------------------- the whole page
  window.raioRead = function raioRead() {
    const url = pageUrl();
    const id = identify(url);
    const out = { ...id, url, title: clean(document.title.replace(/ - YouTube Studio$/, '')), metrics: {}, series: {}, cards: [], read_at: new Date().toISOString() };
    if (id.platform === 'youtube' && id.page !== 'public') {
      for (const card of topCards()) {
        const c = readCard(card);
        if (!c.title) continue;
        out.cards.push({ title: c.title, range: c.range, items: c.items.slice(0, 60), chart: c.chart && c.chart.points ? { points: c.chart.points.length, xUnit: c.chart.xUnit, yUnit: c.chart.yUnit } : null });
        if (c.chart?.points && c.chart.xUnit === 'date') out.series[slug(c.title) + '_over_time'] = c.chart.points;
        const fn = MAP[c.title];
        if (fn) { try { fn(c, out.metrics, out.series); } catch (e) { out.cards[out.cards.length - 1].error = String(e); } }
        if (!out.range_label && /since published|last \d+ days|first \d+/i.test(c.range)) out.range_label = c.range;
      }
      const lines = document.body.innerText.split('\n').map(clean).filter(Boolean);
      if (id.page === 'earn') readEarn(lines, out.metrics);
      if (id.page.startsWith('content')) readContentList(out.metrics);
      const vt = document.querySelector('#entity-name, ytcp-entity-page .entity-name, #video-title');
      if (vt && id.video_id) out.title = clean(vt.textContent);
    } else if (id.page === 'public') {
      readPublic(out.metrics);
      out.title = clean(document.title.replace(/ - YouTube$/, ''));
    }
    for (const k of Object.keys(out.metrics)) if (out.metrics[k] == null || (typeof out.metrics[k] === 'number' && Number.isNaN(out.metrics[k]))) delete out.metrics[k];
    return out;
  };

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
      if (msg && msg.type === 'raio-read') { try { reply({ ok: true, data: window.raioRead() }); } catch (e) { reply({ ok: false, error: String(e) }); } }
      return false;
    });
  }
})();
