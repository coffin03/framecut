# FrameCut

[English](README.md) | [中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org)
[![Browsers](https://img.shields.io/badge/Chrome%2FEdge-114%2B-orange)](https://caniuse.com/webcodecs)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](https://www.electronjs.org)
[![Release](https://img.shields.io/github/v/release/coffin03/framecut)](https://github.com/coffin03/framecut/releases)
[![Status](https://img.shields.io/badge/status-M1%20complete-brightgreen)](docs/ROADMAP.md)

A CapCut-style video editor that runs entirely on your own machine — in the browser or
as a desktop app. No uploads, no accounts, no watermarks: FrameCut decodes, composites
and encodes video locally with WebCodecs, and exports finished MP4s either fully
in-browser or through a local FFmpeg.

FrameCut is under active development. The **M1 milestone is complete**: timeline
editing, real-time preview, media import, project management and video export all work
end to end. Prebuilt Windows binaries ship with every
[release](https://github.com/coffin03/framecut/releases).

## Features

**Timeline editing**

- Multi-track timeline: drag clips between tracks with automatic collision avoidance,
  trim by dragging edges, `Ctrl+B` split at the playhead, `Delete` to remove
- CapCut-style navigation: wheel to pan, `Ctrl + wheel` for cursor-anchored zoom,
  plus a continuous logarithmic zoom slider
- Frame-accurate nudging (`← / →`), 100-step undo / redo, autosave to local storage
- Direct manipulation on the preview canvas: drag to move, corner handles to scale,
  bottom knob to rotate, with Shift snapping

**Real-time preview**

- mp4box.js demuxing + WebCodecs hardware decoding with GOP-aware seeking
- Live transforms, opacity, fades, blend modes and keyframes — what you see is what
  you export
- Audio playback with per-clip volume, fade and speed keyframes, synced to the playhead

**Media library**

- Import by click or drag-and-drop; duration, dimensions, thumbnails, audio waveforms
  and video filmstrips are all generated locally
- Imported media persists (browser OPFS / desktop disk) and survives refreshes
- Missing-file detection with one-click relinking
- The desktop app generates 720p editing proxies for smooth 4K editing — export always
  reads the original files, so output quality is unaffected

**Projects & export**

- Portable `.framecut.json` project files with structural validation on import
- Web export: in-browser H.264 + AAC MP4 via VideoEncoder / AudioEncoder — no server
  ever sees your footage
- Desktop export: the same compositing pipeline drives a local FFmpeg process and
  writes straight to your Downloads folder

## Quick start

Requires Node 20+ and Chrome / Edge 114+ (WebCodecs).

```bash
pnpm install
pnpm assets      # generate 1080p / 4K / audio test assets
pnpm dev         # http://localhost:5174 — web app
```

Desktop app (Electron + local FFmpeg) — start the dev server first, then in a second
terminal:

```bash
pnpm desktop
```

**No build needed?** Download the latest Windows installer or portable binary from the
[releases page](https://github.com/coffin03/framecut/releases).

If `pnpm install` reports `Ignored build scripts: electron, esbuild, ffmpeg-static`,
run `pnpm rebuild electron esbuild ffmpeg-static` once. FFmpeg is resolved in this
order: `FRAMECUT_FFMPEG` env var → `ffmpeg-static` → system PATH.

## How it works

One timeline model powers everything. `packages/core` holds the pure-function edit
operations and the frame evaluation (`layersAt`); both the in-browser compositor and
the desktop FFmpeg pipeline consume the same project JSON, so preview and export can
never drift apart.

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — pipelines, media strategy, export details
- [docs/BENCHMARKS.md](docs/BENCHMARKS.md) — measured decode / composite / export numbers

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Benchmarks](docs/BENCHMARKS.md)
- [Roadmap](docs/ROADMAP.md) · [中文路线图](docs/ROADMAP.zh-CN.md)
- [Contributing](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## Known limitations

- MP4 / MOV containers only; preview requires WebCodecs (Chrome / Edge 114+)
- Compositing is Canvas 2D; filters, transitions and subtitles are not implemented yet
  (planned for M2)
- Export is H.264 + AAC, rendered frame by frame (~0.5× real-time on web, ~0.27× on
  desktop)
- Web-side media lives in the browser (OPFS / localStorage); clearing site data removes
  imported media and caches
- Codec patents and FFmpeg's LGPL/GPL licensing are not settled yet — see the
  [roadmap](docs/ROADMAP.md) before production use

## Contributing

Bug reports, feature ideas and pull requests are welcome. Start with
[CONTRIBUTING.md](CONTRIBUTING.md), and please follow our
[Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). FFmpeg is invoked as a separate process built against LGPL to avoid
copyleft contamination.
