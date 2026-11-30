# RAIO Capture — the Brave extension

**Manifest V2** (the user runs Brave, which keeps MV2), plain JS, in `extension/`: `manifest.json`, `reader.js` (content script, the page reader), `background.js` (event page, the only part that talks to RAIO and holds the key), `popup.*`, `icons/` (drawn by `make_icons.py`). It reads stats from the page the user has open and sends them to RAIO.
It never logs in, never stores passwords, never calls YouTube APIs with keys, never crawls in the background.

## Install (once)

1. Brave → `brave://extensions` → Developer mode on → **Load unpacked** → pick `E:\Sacred\ai slop\RAIO\extension`.
2. Pin it. RAIO → Settings → **Pair extension** shows a 6-digit code (valid 5 minutes, works once). Click the
   extension, type the code, Pair. It gets its own key (not RAIO's token), kept in `chrome.storage.local`.
3. After editing the extension's files, press the reload arrow on its card in `brave://extensions`.

Auth: RAIO knows the extension by its Origin (`chrome-extension://…`, on POSTs) or by its key alone (its GETs carry no
Origin). The key opens only `/api/ping`, `/api/pair/finish`, `/api/ext/status`, `/api/stats/capture`; every other route
answers 403 to the extension. Unpair in Settings. Pairing through the real popup was tested in a separate headless
Brave with the unpacked extension (2026-11-28).

## Where it works

| Page | URL pattern | What it reads |
|---|---|---|
| Studio video analytics | `studio.youtube.com/video/<id>/analytics/hub_overview` · `hub_reach` · `hub_engagement` · `hub_audience` · `hub_revenue` | the tab, every card (title, range, values), the views / engaged-views chart, the retention curve, traffic sources |
| Studio channel analytics | `studio.youtube.com/channel/<cid>/analytics/hub_overview` | 28-day totals, 48-hour views, total subscribers, top content, traffic sources, monthly audience |
| Studio Earn | `studio.youtube.com/channel/<cid>/monetization*` | YPP progress: subscribers, valid public Shorts views (90 days), watch hours |
| Studio content list | `studio.youtube.com/channel/<cid>/videos/short*` | every row: id, title, date, views, comments, likes |
| Public watch / Shorts | `youtube.com/watch?v=`, `youtube.com/shorts/` | title, views, likes, comments, publish date |
| Meta Business Suite (later) | `business.facebook.com/latest/insights/*` | reel plays, reach, avg watch time, likes, shares |

## How it reads

Learned from 7 Studio pages the user saved on 2026-11-28 (`yt/`, local only: a channel overview, and for one Short the
overview, reach, engagement, audience and revenue tabs, plus one long-form overview). Numbers below are examples.

**DOM layer (primary, proven on the saved pages).**

- Studio's new analytics are built from generic cards: every card is a `yt-card-view-model`, its title is the first
  `yt-section-header-view-model` inside it, the second header line is the range (`Since published`, `Last 28 days`,
  `48 hours`, `First 7 days`), numbers sit in `ytcp-simple-metric-view-model`, charts in `ytcp-line-chart-view-model`
  / `ytcp-bar-chart-view-model` (SVG).
- So the reader is one generic card parser (title, range, the text items in order) plus a small **mapper per card
  title**, e.g.:

  | Card title | Gives |
  |---|---|
  | Views | `views` (e.g. 120.0K), a second value (meaning not yet confirmed: ask/verify live), `engaged_views` (e.g. 60.2K), "Typical: a – b" |
  | Engaged views (engagement tab) | `engaged_views` (e.g. 60.1K) and the exact count (e.g. 60,123) for "First N days, M hours" |
  | How viewers engaged | `stayed_to_watch_pct`, `swiped_away_pct` (e.g. 70.0 / 30.0) |
  | Key moments for audience retention | `avg_view_duration_s` 15, `avg_pct_viewed` 121 + the retention curve |
  | Average view duration (long-form) | `1:38 (20%)` → 98 s, 20 % |
  | Likes / Shares / Subscribers / Watch time (hours) / Unique viewers | the counts |
  | How viewers found this Short | traffic sources with % (Shorts feed, YouTube search, …) |
  | YouTube search terms | search terms with % |
  | Impressions / Click-through rate (long-form) | 45.4K, 7.9 % |
  | Watch behavior | new / casual / regular viewers % |
  | Top geographies / Top demographics | countries %, gender, age |
  | 48 hour views (channel) | 507,162 and the last hour's 13,274 |
  | Total subscribers | 16,257 |
  | Top content / Watched right now / Recent video performance | per-video rows (title + value) |

- **Numbers come in mixed locales**: the labels are English but some values use Polish formatting (`60.2 tys.`,
  `4.3 tys.`). The value parser handles `K`/`M`/`B`, `tys.`/`mln`/`mld`, `,` or `.` decimals, `+33`, `$2.02`,
  `70.0%`, `0:15`, `1:38 (20%)`, `Not enough data` (→ missing, never 0).
- **Charts**: the SVG `path.line-series` holds the curve in pixel coordinates (e.g. 209 points for the P07 retention)
  and the card text holds the axis ticks (`0:00 0:06 0:12`, `195% 130% 65% 0%`). The reader maps pixels to values
  with the ticks' positions, so the retention curve and the views-over-time line come out within about 1 %.
- Labels are matched in English, with Polish alternatives in the dictionary in case the UI language changes.

**Charts are read too.** `readChart` takes the curve from the SVG path and maps it through the axis labels' screen
positions: the y axis is the largest column of number labels beside the plot, the x axis the largest row of time
(`0:06`) or date labels. Result on the saved pages: the retention curve (audience % per second), the cumulative views curve since publish
(its last point lands within 0.2 % of the card's total) and engaged views over time (same accuracy).
RAIO feeds the views curve into Analytics as hour-level points.

**Tested 2026-11-28** on all 7 saved pages (headless Brave over CDP, the page's own scripts off): overview, reach,
engagement, audience, revenue, long-form overview, channel overview. Not tested (pages not saved yet): Earn (YPP),
the Content list, public watch pages (best-effort readers exist for all three), Meta (not built).

**Network layer (later, for exact series).** A script in the page's own world can keep the JSON of Studio's own
analytics requests. Not needed for v1; added only if the DOM charts prove too coarse.

**Still to learn**: the Earn / monetization page (YPP: valid public Shorts views in 90 days) and the Content list
(`/videos/short`) were not among the saved pages; the user is asked to save those two as well.

**The saved pages stay local.** They hold the user's channel data; they are used only as offline test fixtures
(`tests/test_studio_parse.py` reads `yt/` when it exists and skips otherwise), never copied into `extension/`, never
published.

The popup shows what it found as a table (metric, value, source layer) before saving, plus "raw" (the JSON kept) so a
reading can be checked. Nothing is sent until the user clicks **Save** (or **Save all tabs** after visiting each tab).

## Saving by itself (0.2.0)

No click needed. On every Studio analytics, Earn or Content page the content script reads the page every 1.5 s; once
two reads in a row agree (and charts with axis labels have had 8 s to draw) it sends the result to the background page,
which saves it to RAIO. It keeps watching that page for 3 minutes and saves again only when more shows up (a chart that
draws once scrolled into view, another range); a read with less on it than the last save is never sent. The background
page skips a save identical to one of the last 30 minutes (same video, tab and range), puts a green ✓ on the toolbar
icon for that tab, and keeps the last 15 automatic saves for the popup. A small note bottom right on the page says what
was saved, or why not (not paired, RAIO not running), once per page. Public YouTube watch pages are never saved
automatically. Switch it off in the popup ("Save by itself…"); the Save button still works for a manual save.

## What RAIO does with a capture

`POST /api/stats/capture` → a `stat_snapshots` row → then, per the Settings switches:

- **Sceneboard**: if the video is a My Videos card, `POST /api/cards/<id>/resync` (fresh public counts in its statLog);
  if it is not a card yet, offer "Add to My Videos" in RAIO (not automatic).
- **Obsidian**: the video's note in `Claude/Videos/` (found by `(<id>)` in the file name, the name
  `import_videos.py` uses) gets a `## Studio stats` section RAIO owns, placed right before `## My notes`: one table
  row per capture date with the key metrics, plus the latest retention numbers. RAIO replaces only that section;
  `## My notes` and everything else stay. If there is no note yet, RAIO creates one in the same format as
  `import_videos.py`.
- `import_videos.py` rewrites a note and keeps only what is under `## My notes`, so a re-import would erase the RAIO
  section. It gets a small patch (backup first) to keep the `## Studio stats` block too; RAIO also re-writes the block
  from its DB on the next sync, so nothing is lost either way.
- **Project link**: if the video id is linked to a RAIO item, the capture shows on that project's page.

## Metrics kept (YouTube)

`views`, `engaged_views`, `stayed_to_watch_pct`, `swiped_away_pct`, `avg_view_duration_s`, `avg_pct_viewed`,
`watch_time_h`, `likes`, `dislikes`, `comments`, `shares`, `subs_gained`, `subs_lost`, `impressions`, `ctr_pct`
(long-form), `unique_viewers`, `returning_viewers`, `new_viewers`; series: `views_by_day`, `retention`
(`[[pct_of_video, pct_audience]…]`), `traffic_sources` (`{name: share}`); YPP: `ypp_shorts_views_90d`,
`ypp_subscribers`, `ypp_watch_hours_365d`. Unknown metrics are kept by their label.

## Security

- `host_permissions`: only the Studio/YouTube/Meta hosts above and `http://127.0.0.1:6790/*`.
- RAIO accepts the extension's origin only after pairing; the token can be revoked in RAIO (re-pair).
- The captured raw JSON may contain account data from Studio's answers; it stays in RAIO's local DB and is never written
  to the vault (only the parsed metrics are).
