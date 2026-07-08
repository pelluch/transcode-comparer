# transcode-comparer

Local web tool for finding optimal ffmpeg encoding parameters. Pick one or
more short clips from a source video, encode them with N different parameter
sets, and compare the results against the source — visually (synced playback)
and objectively (VMAF / SSIM / PSNR / XPSNR with per-frame charts) — without
ever transcoding a whole file. Test several segments at once (a dark scene, a
high-motion cut, a flat gradient) and flip between them without re-configuring
your variants.

## Requirements

- Node.js ≥ 20 (npm workspaces)
- ffmpeg / ffprobe on PATH, built with `libvmaf`, `xpsnr`, and `zscale`
  (checked at boot; the Arch `ffmpeg` package has everything)

## Run

```sh
npm install
npm run dev
```

- Web UI: <http://localhost:5173> (Vite dev server, hot reload)
- API server: <http://localhost:5175> (restarting it clears the job queue and
  all session data — sessions are ephemeral by design)

To restart just the backend: `Ctrl-C` the `npm run dev` and rerun it, or
`pkill -f 'tsx src/index.ts'` and `npm run dev -w @tc/server`.

## How it works

1. **Clip selection** — two filmstrips: overview (whole file, drag/resize the
   white window, wheel to zoom) and a zoomable detail strip (wheel to zoom,
   drag to select). Thumbnails are extracted on demand and cached; at deep
   zoom (< 5 s grid) they are decoded frame-exact. An optional
   **"suggest segments"** analysis ranks hard-to-encode windows (high
   bitrate / motion & cuts / dark scenes) as clickable markers — check the
   ones you want and add them all as segments in one step.
2. **Mezzanine** — each selected segment is extracted once to lossless FFV1
   (bit depth preserved, CFR forced, rotation baked, colorimetry tagged).
   Every downstream artifact derives from it, so frame N means the same
   picture everywhere within that segment. A session can hold many segments;
   the compare view switches between them (segment chips, or `1`–`9` / `[` `]`)
   and each keeps its own mezzanine, encodes, and metrics. Variants are
   session-wide, so adding one encodes it on every segment.
3. **Variants** — each parameter set is encoded from the mezzanine (structured
   knobs per encoder + free-text extra args, tokenized — never shell-quoted).
   Each variant can use a different **ffmpeg build** for its encode step
   (add static builds by path in the variant form; decode/proxies/metrics
   always use the system ffmpeg). Every variant exposes its exact
   shell-replicable encode command via the `cmd` button.
4. **Proxies** — browsers can't decode HEVC/AV1 reliably, so each variant gets
   a visually-transparent H.264 proxy (CRF 10) for playback. HDR sources are
   tone-mapped to SDR for display only. Metrics always run on the real files.
5. **Metrics** — one ffmpeg run per variant computes VMAF, SSIM, PSNR and
   XPSNR against the mezzanine (both sides normalized to the pair's max bit
   depth). Per-frame charts with click-to-seek and worst-frame shortcuts.
6. **Inspect tab** — ground truth: PNG frames decoded from the real encoded
   files (verified pixel-exact), synced zoom/pan across tiles, amplified
   Δ-heatmaps vs source, pixel-true wipe, solo mode per variant. Worst-frame
   chips in Metrics jump straight here.

## Layout

```text
packages/shared    domain types + per-encoder capability table
packages/server    Fastify API, ffmpeg orchestration, job queue (SSE progress)
packages/web       React UI (Vite, zustand, uPlot)
```

Presets persist in `~/.config/transcode-comparer/presets.json`; working data
lives under `~/.cache/transcode-comparer/` and is swept on server start.

## Tests

```sh
npm test           # server unit tests (metric parsers, tokenizer, job queue)
npm run typecheck
```
