# Analytics page

**Built 2026-11-28.** Ranges 24 h / 7 d / 30 d / 90 d / All (buckets: hour / 6 h / day / day / week). Every chart has a
crosshair over the whole plot, a tooltip with every series at the cursor, drag-to-zoom (double-click resets) and
click-to-select. Bars split into **measured** (between syncs close together) and **estimated** (spread over a gap
longer than three buckets; drawn lighter). Spans with no sync yet are shaded.

Data: Sceneboard's statLog (public views per resync) + the Studio views curve per video (extension) + RAIO's **hourly
sync** (`stats_sync` in config: every 60 min, uploads of the last 14 days, through Sceneboard's resync). Panels: views
gained per bucket, videos over time (top 8, legend toggles), top in range, channel views over time, views by age,
audience retention (Studio), same-age table, uploads per week, every video (Engaged / Stayed % / Avg viewed % columns
from Studio, CSV).


Data: RAIO's `stat_snapshots` (extension captures), Sceneboard's statLog (public counts over time, pulled by
`POST /api/stats/sync-sceneboard` and on every app start), and RAIO's own review history. All charts are SVG drawn by
`web/js/charts.js`, following the `dataviz` skill (one palette, light and dark, labelled axes, hover values).

## 1. Mission (top of the page)

| Tile | Source | Formula |
|---|---|---|
| Valid Shorts views, 90 days | latest Earn capture | value vs **10,000,000**; bar with the gap |
| Needed per day | same | `(10M − current) / days left to 2026-12-25`, vs the current 7-day average |
| Engaged views since 2026-11-25 | Studio channel captures | vs the **3M** target, with the pace line |
| Roll-off warning | Earn captures over time | when a big day leaves the 90-day window (the September spike, mid-December): the expected drop per day |
| Uploads | items with a `youtube_id` | count, and days since the last upload (the user posts daily from 2026-11-29) |

Each tile shows when its data was captured ("Earn page, 6 h ago"); stale (> 24 h) tiles say so and link to the page to
capture.

## 2. Videos table

Every video (YouTube first; Meta/TikTok rows when captured): thumbnail, title, project, age, views, views/day,
engaged views, stayed-to-watch, avg % viewed, avg view duration, like rate, comments, shares, subs gained, last
capture. Sort, filter (Shorts/long, project, platform, date), search, CSV export. A click opens the video detail.

## 3. Video detail

- Views (and engaged views) over time, with the capture points marked.
- Retention curve (latest capture), with the timeline's cut points drawn on it when the video is linked to a RAIO
  version — so a drop lines up with "L3 starts here".
- The Studio metrics with their history (small multiples).
- Traffic sources (bar).
- The project's review history: versions, note count by tag, verdict dates.

## 4. Same-age compare

Every upload's views at day 1, 2, 3, 7, 14, 30 since publish (interpolated from the capture/statLog points; a value is
shown only if a point exists within ±12 h of that age, otherwise "—"). Table + one line chart (views vs age, each video
a line, the selected one highlighted). Also stayed-to-watch at its first capture vs the 65 % / 70 % targets.

## 5. Projects

One row per project: versions until approval, open notes at approval, days from first submit to upload, and the
video's day-3 views — to see whether the review loop pays off.

## Limits

- Studio numbers come only from pages the user opened and saved. RAIO says what is missing instead of guessing.
- Sceneboard's statLog has public counts only (no retention, no engaged views).
- "Engaged views" for the mission is only known from Studio captures (public counts include non-engaged views).
