# Benchmarks

All numbers measured on the reference machine below. These are single-machine results,
not guarantees — treat them as "what this architecture achieves on mid-range hardware".

## Reference machine

Windows 11, Intel Arc integrated GPU (ANGLE / D3D11), Chromium-based browser,
FFmpeg 6.1.1.

## M0 — chain validation (spike pages)

| Metric | 1080p | 4K | Note |
| --- | --- | --- | --- |
| Demux (mp4box.js) | 8 ms | 6 ms | full moov parse |
| Decode rate | 102.5 fps | 42.9 fps | first 150 frames |
| First frame latency | 46 ms | 171 ms | decode call → on screen |
| Random seek (to 3.0s) | 37 ms | 50 ms | incl. keyframe rewind |
| JS heap (decoding) | 72 MB | 152 MB | three-track composite: 107 MB |
| Three-track composite avg FPS | 99.4 fps | — | worst frame 11 ms |
| Web export real-time factor | 1.43× | n/a | 1080p30 / 5s → 559 KB |
| FFmpeg export real-time factor | 3.8× | n/a | 1080p30 / 5s → 4.77 MB in 1.32 s |

M0 conclusion: all four chains (demux + decode, compositing, in-browser encode + mux,
Electron + FFmpeg) ran within real-time preview budget on this hardware.

## M1-2 — preview player (production web app, hardware decoding)

| Metric | 1080p | 4K |
| --- | --- | --- |
| Sequential frame fetch (avg) | 2.5 ms | 10.4 ms |
| Cross-GOP seek (worst) | 55.6 ms | 248.8 ms |
| Playback new-frame rate | 27–31 fps (30 fps source) | — |

## M1-5 — export (sample project: 35s, 1080p30, 3 video layers + audio)

| Metric | Result |
| --- | --- |
| Web export wall time | ~71 s (0.49× real-time) |
| Output size | 31.1 MiB (7.4 Mbps) |
| Video | H.264 High, 1920×1080, 30 fps |
| Audio | AAC LC, 48 kHz stereo, 128 kbps (measured −19.0 dB avg) |
| Verification | FFmpeg full decode, exit code 0, no errors |

## Desktop FFmpeg export (same sample project trimmed to 10s, Electron 33)

| Metric | Result |
| --- | --- |
| Export wall time | ~36.6 s (0.27× real-time; RGBA over IPC + libx264 veryfast) |
| Output size | 4.6 MiB (3.9 Mbps) |
| Video | H.264 High, 1920×1080, 30 fps |
| Audio | AAC LC, 48 kHz stereo, 128 kbps (measured −18.8 dB avg) |
| Verification | FFmpeg full decode exit code 0; 3.0s frame grab confirms main + PiP composite |
| Output path | `Downloads/<project name>-<date>.mp4` |

## Methodology notes

- Decode rate and first-frame latency use the first 150 frames of the source.
- "Real-time factor" is source duration ÷ export wall time (> 1 means faster than
  real-time).
- The M1-5 and desktop numbers are for the bundled sample project; real-world speed
  depends on layer count, resolution and the host CPU / GPU.
