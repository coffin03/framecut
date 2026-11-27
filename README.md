# FrameCut

[English](README.md) | [中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org)
[![Browsers](https://img.shields.io/badge/Chrome%2FEdge-114%2B-orange)](https://caniuse.com/webcodecs)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](https://www.electronjs.org)
[![Status](https://img.shields.io/badge/status-M1%20complete-brightgreen)](https://github.com/coffin03/framecut/milestones)

An open-source, cross-platform video editor that brings a CapCut-style workflow to the
web and the desktop. FrameCut decodes video in the browser with WebCodecs, composites
frames on Canvas, and exports finished MP4s either fully in-browser or through a local
FFmpeg — sharing one timeline model across both paths.

M0 technical validation is complete, and the **M1 milestone (M1-1 ~ M1-5) is done**:
timeline editing, real-time preview, media import, project management, and video export
all work end to end.

## Features

**Timeline editing**

- Click to select clips and inspect in / out / duration in the property panel
- Drag clips across same-type tracks with automatic collision avoidance; trim by dragging clip edges
- Horizontal wheel panning, `Ctrl + wheel` cursor-anchored zoom, plus a CapCut-style
  logarithmic zoom slider (4–400 px/s)
- `Space` play / pause, `Ctrl+B` split at playhead, `Delete` remove,
  `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y` undo / redo, `← / →` frame nudge
- Projects auto-persist to localStorage; pure-function edit ops
  (`addClip` / `removeClip` / `splitClip` / `trimClip` / `moveClip`) live in `packages/core`

**Preview player**

- mp4box.js demuxing + WebCodecs `VideoDecoder` on-demand frame fetching with GOP-aware
  seeking (same-GOP forward-only, rewind to nearest keyframe on jumps)
- `layersAt(project, playhead)` resolves the current frame; Canvas 2D composites at the
  project resolution
- Live position / scale / rotation, opacity, fades, blend modes
  (normal / multiply / screen / add / overlay) and scale keyframes
- Direct canvas manipulation: click to select, drag to move, corner handles to scale,
  bottom knob to rotate (Shift snapping) — one gesture counts as one undo step
- `requestAnimationFrame` playhead with a latest-frame-priority render queue that drops
  intermediate frames when decoding falls behind
- Per-clip hidden `<audio>` elements synced to the playhead with playback rate, volume
  and fade keyframes; automatic muting on pause / drag / mute

**Media library**

- Click-to-import and drag-and-drop file panels; batch imports run sequentially
- mp4box.js parses duration / dimensions / codec; first frame decoded into a 320 px
  thumbnail via WebCodecs; pure-audio files get duration and a peak waveform cover
- Original bytes persist in browser OPFS (`framecut-media/`), metadata and thumbnails in
  localStorage — everything survives a refresh
- Double-click or `+` to append at the playhead, or drag straight onto the timeline
  (missing track types are created automatically; audio only lands on audio tracks)
- All media references use an `opfs:` prefix, so the preview chain never branches on source

**Media pipeline**

- Import, waveform analysis and filmstrip generation run in one serialized background
  task queue with live progress and failure reasons
- Audio waveforms: 100 peak bins per second, canvas draws only visible pixel columns,
  cached in OPFS (`wave-*.json`)
- Video filmstrips: 8 evenly sampled frames per clip at 160 px JPEG, cached in OPFS
- Missing-media detection and relinking: broken `opfs:` references are surfaced on the
  clips, the property panel and the top bar; relinking re-imports in place and keeps undo
- Desktop-only 720p editing proxy: importing above-720p video in Electron also transcodes
  a 720p H.264 proxy for preview / filmstrip — export always reads the original

**Project management**

- Every edit goes through one `commit` (project snapshot + selection), 100-step history,
  redo cleared on new edits
- Export / import projects as `<name>-<date>.framecut.json` with structural validation

**Export**

- Web: per-frame compositing with `layersAt` + `drawComposite`, H.264 via `VideoEncoder`,
  mixed 48 kHz stereo AAC via `AudioEncoder`, muxed to MP4 with mp4-muxer
- Desktop: the same compositing feeds RGBA frames over IPC into a local FFmpeg process
  (`libx264 -preset veryfast -crf 20 -pix_fmt yuv420p`, `aac 128k`, `-shortest`,
  `-movflags +faststart`), writing directly to the Downloads folder with `drain` backpressure

## Quick Start

Requires Node 20+ and Chrome / Edge 114+ (WebCodecs).

```bash
pnpm install
pnpm assets      # generate 1080p / 4K / audio test assets
pnpm dev         # http://localhost:5174 — production web app
pnpm dev:spike   # http://localhost:5173 — M0 validation pages
```

Desktop app (Electron shell + local FFmpeg), in a second terminal:

```bash
pnpm desktop
```

If Electron or FFmpeg downloads are slow, set a mirror first:

```bash
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
```

If `pnpm install` reports `Ignored build scripts: electron, esbuild, ffmpeg-static`,
run `pnpm rebuild electron esbuild ffmpeg-static` once.

FFmpeg resolution order: `FRAMECUT_FFMPEG` env var → `ffmpeg-static` → system PATH.

Prebuilt Windows installers and portable binaries are attached to every
[GitHub Release](https://github.com/coffin03/framecut/releases).

## Architecture

pnpm monorepo:

```
apps/web              production web app (Vue 3 + Vite + TypeScript)
apps/web-spike        M0 browser validation pages (kept for reference)
apps/desktop-spike    Electron shell: local draft storage, FFmpeg export, editing proxy
packages/core         timeline model, evaluation logic, edit operations, sample project
scripts/make-assets   test asset generation
```

The key invariant from M0: **one timeline JSON is consumed by both the web compositor
and FFmpeg**. The web app owns all UI, preview and compositing code; the desktop shell
only adds local file access, the FFmpeg process bridge and proxy transcoding.

## Benchmarks

Test machine: Windows 11, Intel Arc iGPU (ANGLE / D3D11), Chromium-based browser,
FFmpeg 6.1.1.

| Metric | 1080p | 4K | Note |
| --- | --- | --- | --- |
| Demux (mp4box.js, full moov) | 8 ms | 6 ms | |
| Decode rate | 102.5 fps | 42.9 fps | first 150 frames |
| First frame latency | 46 ms | 171 ms | decode call → on screen |
| Random seek | 37 ms | 50 ms | to 3.0s incl. keyframe rewind |
| JS heap (decoding) | 72 MB | 152 MB | three-track composite: 107 MB |
| 3-layer composite avg FPS | 99.4 fps | — | worst frame 11 ms |
| Web export real-time factor | 1.43× | n/a | 1080p30 / 5s → 559 KB |
| FFmpeg export real-time factor | 3.8× | n/a | 1080p30 / 5s → 4.77 MB in 1.32 s |

M1-2 (production web app, hardware decoding):

| Metric | 1080p | 4K |
| --- | --- | --- |
| Sequential frame fetch (avg) | 2.5 ms | 10.4 ms |
| Cross-GOP seek (worst) | 55.6 ms | 248.8 ms |
| Playback new-frame rate | 27–31 fps | — |

M1-5 export (35s sample project, 1080p30, 3 video layers + audio): ~71s wall time
(0.49× real-time), 31.1 MiB output, H.264 High + AAC LC 48 kHz stereo; FFmpeg decodes
the result with exit code 0. The desktop FFmpeg path does the same 10s project in ~36.6s
(0.27× real-time) at 4.6 MiB.

## Roadmap

- **M0 — technical validation (done)**: demuxing + decoding, WebGL compositing,
  WebCodecs encode + mux, Electron + FFmpeg — all four chains verified.
- **M1 — editing experience (done)**: timeline kernel + Canvas UI, preview player,
  media import, task queue / waveforms / filmstrips / relinking / editing proxy,
  undo / redo / project files, web + desktop export.
- **M2 — next**: WebGL compositor replacing Canvas 2D, filters (LUT / blur and friends),
  transitions, subtitles, track management. Codec patents and FFmpeg's LGPL/GPL
  licensing must be settled before any stable release.

## Known Limitations

- MP4 / MOV containers only; decoding fails when WebCodecs lacks HEVC support.
- Preview requires WebCodecs — Chrome / Edge 114+ only. Compositing is Canvas 2D; no
  filters yet (WebGL switch is planned for M2).
- Preview audio uses hidden `<audio>` elements, so playback-rate changes also shift pitch;
  blocked autoplay or decode failures stay silent while video continues.
- Hardware decoders keep ~10 live `VideoFrame`s, so the frame cache is capped at 3 frames
  and long jumps re-decode from a keyframe (~250 ms worst case at 4K).
- Video: MP4 / MOV / M4V. Audio: whatever the browser can decode (MP3 / WAV / M4A / AAC /
  OGG / FLAC). 512 MB per-file cap; files are read fully into memory.
- The 720p editing proxy is desktop-only (no FFmpeg bridge in the browser); proxy
  generation adds import time and OPFS disk usage and carries no audio track.
- Filmstrips are 8-frame approximations — heavy zoom repeats the same frame.
- Media bytes, waveform and filmstrip caches live in OPFS and are lost when browser data
  is cleared; metadata and thumbnails live in localStorage and can hit quota.
- Export is H.264 + AAC only, serialized per frame (~0.5× real-time on web, ~0.27× on
  desktop). No audio panning, audio filters or video filters are applied on export.
- Timeline has no track create / delete, transitions or subtitles yet.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Please also read our
[Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). FFmpeg runs as a separate process built against LGPL to avoid
copyleft contamination.
