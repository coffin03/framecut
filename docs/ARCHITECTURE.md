# Architecture

This document describes how FrameCut is put together. It is a deep-dive intended for
contributors and the curious; the [README](../README.md) covers the product view.

## Monorepo layout

```
apps/web              production web app (Vue 3 + Vite + TypeScript)
apps/web-spike        M0 browser validation pages (kept for reference)
apps/desktop-spike    Electron shell: local draft storage, FFmpeg export, editing proxy
packages/core         timeline model, evaluation logic, edit operations, sample project
scripts/make-assets   test asset generation
```

`apps/desktop-spike` is a shell only — all preview / timeline code lives in
`apps/web/src` and is shared by both platforms. In dev mode the Electron window loads
`http://localhost:5174`; the packaged app loads `apps/web/dist` over `app://framecut`.

## The core invariant

`packages/core` owns the project model and the pure edit operations
(`addClip` / `removeClip` / `splitClip` / `trimClip` / `moveClip`). Every mutation goes
through a project `commit` that records a snapshot (project + selection), which makes
undo / redo a stack of immutable states and keeps the desktop shell free of editing
logic.

**One timeline JSON is consumable by both the web compositor and FFmpeg.** Frame
evaluation is `layersAt(project, playhead)` — a pure function returning the layers
visible at a given time. The web preview, the web exporter and the desktop exporter all
call it, so preview and output cannot drift apart.

## Preview pipeline

```
media file ──mp4box.js──▶ samples ──WebCodecs VideoDecoder──▶ VideoFrame
                                                              │ createImageBitmap
                                                              ▼
                                              Canvas 2D composite (drawComposite)
                                                              │
                                              requestAnimationFrame playhead
```

- Demuxing happens once per file; the moov is cached in memory.
- Decoding is on-demand: forward within a GOP, and on a backward or cross-GOP jump the
  player rewinds to the nearest keyframe and re-decodes forward.
- The render loop is "latest frame wins": when decoding falls behind, intermediate
  frames are dropped instead of queued.
- The status bar reports actually-presented new frames, not draw-loop ticks.

### Audio

Each audible clip owns a hidden `<audio>` element (video clips use it for their sound
track too). The playhead syncs `currentTime`, `playbackRate`, volume and fades; track
mute, leaving the playhead, dragging the playhead and pausing mute automatically.
OPFS-resident media plays through blob URLs. Speed changes shift pitch (no time
stretching yet).

## Media pipeline

### Storage model

Like professional NLEs, FrameCut **references original files instead of copying them
into a project library**. Duplicating multi-gigabyte source footage into an opaque
project folder is a cost users pay on every import and a liability on every move or
rename; referencing keeps projects small, keeps exports on the pristine originals, and
matches what editors expect from a desktop tool.

- **Desktop**: drafts reference files by absolute path (stored in app data).
- **Web**: there is no stable local path in a browser, so original bytes are written to
  OPFS (`framecut-media/`) and referenced with an `opfs:` prefix. `VideoSource` resolves
  either form, so the rest of the pipeline never branches on the source.

Derived data (thumbnails, waveforms, filmstrips) is cached next to the media:
metadata + thumbnails in localStorage, waveform peaks (`wave-*.json`) and filmstrip
frames (`film-*.json`) in OPFS. Missing `opfs:` references are detected on startup and
after every project / library change; relinking re-imports the new file under the old
media id and rewrites every clip that pointed at it (trimming overhang), as one
undoable commit.

### Background task queue

Imports, waveform analysis and filmstrip generation run in a single serialized queue
with live progress and failure reporting in the top bar. Pure-audio files take a
dedicated import branch: PCM is decoded once and yields duration, waveform cover and
timeline waveform together.

### Desktop editing proxy

Importing above-720p video on the desktop also transcodes a 720p H.264 proxy
(`scale=-2:720`, veryfast / crf 23, video only) into OPFS. The proxy serves preview and
filmstrip extraction only — `playbackRef(ref)` — while export reads the original, so
output quality is unaffected. The proxy map lives in memory and is rebuilt from each
media entry's `proxyRef` on startup, with per-file existence checks; a missing or
undecodable proxy falls back to the original. The browser has no FFmpeg bridge and
never generates proxies.

## Export pipelines

### Web

Per-frame compositing (`layersAt` + `drawComposite`) feeds `VideoEncoder` (H.264).
Audio from every clip (including video soundtracks) is decoded with `decodeAudioData`,
mixed at 48 kHz stereo (`mixAudio`, applying volume / fades / speed), and encoded to AAC
with `AudioEncoder`; mp4-muxer writes the MP4. Export is serialized per frame, uses the
project snapshot taken at click time, and reports progress through the task center
(video 0–80 %, audio 80–98 %, muxing).

### Desktop

The renderer still composites and mixes; the mixed audio is encoded to a 16-bit WAV.
RGBA frames travel over IPC to the main process, which pipes them into `ffmpeg` stdin
with the WAV as a second input and applies `drain` backpressure:

```
libx264 -preset veryfast -crf 20 -pix_fmt yuv420p, aac 128k, -shortest,
-movflags +faststart
```

Output lands directly in the system Downloads folder (name collisions get `-2`, `-3`).
H.264 requires even dimensions — odd project sizes fail fast with a clear error.
The main process never re-implements timeline evaluation; it only moves bytes.

## Implementation notes (learned the hard way)

These constrain the preview pipeline and should not be regressed:

- Hardware decoders keep roughly 10 live `VideoFrame`s; frames must be closed right
  after `createImageBitmap`, and the frame cache / prefetch are capped at 3 / 1.
- A decoder needs `depth + 1` chunks fed before the first frame emerges; feeding fewer
  makes every frame wait for the full timeout.
- At a GOP boundary the decoder emits ~`depth + 1` frames at once — the cache must be
  sized for the depth, or the frame about to play gets evicted and triggers a full
  keyframe re-decode.
- Cache eviction is by insertion order; timestamp-based eviction deletes freshly
  decoded frames after backward seeks.
- The `framecut-media://` protocol (desktop storage) must answer Range requests with
  206 + `Content-Range` and include `Content-Length`, or Chromium refuses to treat
  `<audio>` / `<video>` as seekable and `currentTime` snaps back to 0.

## FFmpeg resolution

`FRAMECUT_FFMPEG` environment variable → bundled `ffmpeg-static` → system PATH.
