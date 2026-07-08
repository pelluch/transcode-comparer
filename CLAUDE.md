# transcode-comparer — notes for Claude

Local single-user web tool for comparing ffmpeg encode parameters on short
clips. See README.md for architecture; the original design doc lives at
`~/.claude/plans/i-do-a-lot-splendid-mccarthy.md`.

## Working agreements

- Pablo tests all UI changes **himself in his browser** — give him a short
  numbered checklist of what to try and what to report. Never launch
  headless browsers. Backend/API verification via curl is fine to do
  autonomously.
- Pablo runs the dev servers himself (`npm run dev`: server 5175 via
  `tsx watch`, web 5173 via Vite). Don't kill his `tsx watch` process; for
  server-side experiments start an isolated instance:
  `TC_PORT=5199 TC_CACHE_DIR=/tmp/... TC_CONFIG_DIR=/tmp/... npx tsx src/index.ts`
- The backend serves `packages/web/dist` when it exists; **rebuild dist
  after web changes** (`npm run build -w @tc/web`) or users on :5175 see a
  stale UI.
- `npm run typecheck` and `npm test` (vitest, packages/server) must stay
  green. Fixture-based parser tests live in `packages/server/test/`.
- Commit at feature boundaries with descriptive messages (established
  pattern in `git log`).

## Invariants that must not break

- **Frame index N means the same picture everywhere.** Everything (encodes,
  metrics, proxies, inspect PNGs) derives from the FFV1 mezzanine (CFR,
  even dims, rotation baked, colorimetry tagged). Frame extraction seeks to
  `(N - 0.5)/fps` and is verified pixel-exact against full decodes.
- **All ffmpeg invocations are argv arrays** (never shell strings); the
  extra-args box is tokenized (`ffmpeg/args.ts`). **Never put user file
  paths inside filtergraph strings** — lavfi escaping breaks on real-world
  names (apostrophes/brackets). Use `-i` + pipes (see `analyzeArgs`, which
  streams metadata over `pipe:3` with double-escaped colon).
- **Colorimetry is passed explicitly at every conversion boundary**
  (`ColorInfo` struct). Proxies/thumbnails/inspect-PNGs normalize to SDR
  limited-range; HDR (PQ/HLG) is tone-mapped for display only; metrics run
  on original values at the pair's max bit depth.
- Per-variant ffmpeg builds apply to the **encode step only**; decode,
  proxies, metrics, frames always use the system ffmpeg.
- **A session owns many segments** (`Session.segments: SegmentEntry[]`),
  each with its own mezzanine, `frameCount`/`fps`, and `variants[]`.
  Variants are session-wide: a variant shares one `id` across every segment
  (same column everywhere) and each segment holds that variant's own
  results. Adding a variant fans out an encode onto every segment; adding a
  segment fans every existing variant onto it (`addSegment`/`addVariant` in
  `jobs/pipelines.ts`). All on-disk artifacts and `/media` + frame URLs are
  namespaced per segment: `sessions/<id>/seg/<segId>/{mezz.mkv,variants,
  proxy,metrics,frames}`; jobs carry `segmentId`. Frame index N still means
  the same picture within a given segment.
- Sessions/cache are ephemeral (swept on server boot); only presets, the
  ffmpeg-build registry, and encoder-picker prefs persist
  (`~/.config/transcode-comparer/`: `presets.json`, `ffmpegs.json`,
  `encoder-prefs.json` — the last holds `{ disabled: string[] }`, the
  encoder ids hidden from the Add-variant picker).

## Known pitfalls (learned the hard way)

- `metadata=print:file=` truncates its file on filtergraph reinit — don't
  reintroduce it; stream over a pipe instead.
- Per-spawn `-hwaccel` is a net loss (~200 ms CUDA context init per
  process); thumbnail/frame extraction stays software. The real future
  optimization is a persistent decoder process per source.
- Vite HMR preserves React state — default-value changes in forms need a
  full page refresh to observe.
- ABI mismatches between system ffmpeg and swapped-in encoder libs (e.g.
  svt-av1 forks) produce nonsense encoder errors; the per-variant static
  ffmpeg feature exists precisely for that.

## Remaining roadmap (agreed with Pablo)

- ~~M4 leftover: VMAF model selector~~ **done** — HD/4K model is a
  per-session field (`Session.vmafModel`), chosen at session creation and
  auto-defaulted from source resolution (`defaultVmafModel`, UHD→4K). The
  registry lives in `packages/shared/src/metrics.ts`; the metrics job reads
  `st.session.vmafModel`. Fixed per session so all variants stay comparable.
- ~~Multiple segments per session~~ **done** — switchable, non-destructive
  multi-segment (see the invariant above). Compare view has a segment tab
  bar (`CompareView.tsx`); switch with the chips or `1`–`9` / `[` `]`.
  `ClipView` adds a segment to the current session (non-destructive) when
  one exists for the source, and can bulk-add checked "✨ suggest segments"
  (deduped against existing ranges).
- M5 stretch: persistent decode worker for instant thumbnails, exportable
  comparison report (now per-segment + cross-segment aggregate), WebCodecs/
  mosaic playback (only if rVFC sync ever falls short), server-side
  full-depth heatmap, cross-segment metrics summary.
- Pablo has unspecified "UI improvements for the future" — ask before
  assuming.
