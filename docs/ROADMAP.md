# FrameCut Roadmap

Current status: **M1 complete — v0.1.0 released** (2026-11-27)

This document tracks development milestones and future direction. For user-facing
documentation see the [README](../README.md); for implementation details see
[docs/ARCHITECTURE.md](ARCHITECTURE.md).

## Milestones

### M0 — Technical validation (done)

Proved the four chains the product depends on, in the browser:

- mp4box.js demuxing + WebCodecs frame-accurate decoding with random access
- Multi-layer compositing at real-time frame rates (WebGL / Canvas)
- In-browser encode + mux (VideoEncoder / AudioEncoder / mp4-muxer) to playable MP4
- Electron + FFmpeg as a desktop encode backend, driven by the same timeline JSON

Key acceptance criterion: **one timeline JSON consumable by both the web compositor and
FFmpeg** — this remains the core invariant of the data model in `packages/core`.

### M1 — Editing experience (done, shipped as v0.1.0)

- **M1-1 Timeline kernel + Canvas UI** — pure-function edit operations, custom
  ruler / track / clip rendering, drag / trim / zoom, localStorage persistence
- **M1-2 Preview player** — on-demand frame fetching, Canvas 2D compositing, direct
  canvas manipulation (move / scale / rotate), synced audio with volume / fade / speed
  keyframes
- **M1-3 Media import** — click / drag-and-drop import, metadata + thumbnails, OPFS
  persistence, drag onto timeline
- **M1-3+ Media pipeline** — background task queue, audio waveforms, video filmstrips,
  pure-audio import, missing-media detection and relinking, desktop 720p editing proxy
- **M1-4 Projects** — unified undo / redo history (100 steps), `.framecut.json`
  import / export
- **M1-5 Export** — in-browser H.264 + AAC MP4; desktop pipeline feeding RGBA frames
  over IPC into a local FFmpeg process

### M2 — Next

- WebGL compositor replacing Canvas 2D (higher ceiling for 4K and effects)
- Filters (LUT / blur and friends), transitions, subtitles
- Track management: add / remove / reorder
- Codec patent and FFmpeg (LGPL / GPL) licensing review before any stable 1.0
- Long-form performance work: faster export (GPU encode where available, parallel
  frame decode), lower memory on long projects

## Release policy

- Milestone tags on `main` (`v0.1.0`, ...); every release ships Windows installer +
  portable binaries built with `pnpm desktop:dist`
- Documentation-only changes do not bump the version
- Breaking changes to the `.framecut.json` schema are called out in the release notes

## Influencing the roadmap

Open an issue or discussion on GitHub. Bug reports with a sample file and exact steps
are the fastest way to get fixes in; feature requests that reference a concrete
CapCut / Premiere workflow are easiest to evaluate.
