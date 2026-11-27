# Contributing to FrameCut

Thanks for your interest in FrameCut! This document describes how to set up the project
and what we expect from contributions.

## Getting started

Requirements:

- Node 20+
- pnpm 10 (`corepack enable` or `npm i -g pnpm`)
- Chrome / Edge 114+ (WebCodecs is required for preview and web export)

```bash
pnpm install
pnpm assets      # generate 1080p / 4K / audio test assets
pnpm dev         # http://localhost:5174 — production web app
pnpm dev:spike   # http://localhost:5173 — M0 validation pages
```

Desktop app (Electron shell + local FFmpeg) — start the dev server first, then in a
second terminal:

```bash
pnpm desktop
```

Notes:

- If `pnpm install` reports `Ignored build scripts: electron, esbuild, ffmpeg-static`,
  run `pnpm rebuild electron esbuild ffmpeg-static` once.
- FFmpeg is resolved in this order: `FRAMECUT_FFMPEG` env var → `ffmpeg-static` →
  system PATH.
- The project currently has no automated test suite. Please verify changes manually:
  run the affected flows in the web app, and for anything touching preview, export or
  the desktop shell, verify in the packaged app (`pnpm desktop:dist`).

## Repository layout

```
apps/web              production web app (Vue 3 + Vite + TypeScript)
apps/web-spike        M0 browser validation pages
apps/desktop-spike    Electron shell: local draft storage, FFmpeg export, editing proxy
packages/core         timeline model, evaluation logic, edit operations, sample project
scripts/make-assets   test asset generation
```

`apps/desktop-spike` is a shell only — all preview / timeline code lives in
`apps/web/src` and is shared by both platforms. If you touch something in
`apps/web/src`, it affects web and desktop at the same time.

## Making changes

- Keep PRs focused: one logical change per PR, with a clear description of the problem
  and the approach.
- Follow the existing code style (TypeScript, no `any` where avoidable, Vue SFCs with
  `<script setup>`).
- Commit messages: short imperative subject (`fix: ...`, `feat: ...`, `docs: ...`,
  `chore: ...`).
- New features should preserve the core invariant: **one timeline JSON consumable by
  both the web compositor and FFmpeg**. Keep edit operations as pure functions in
  `packages/core` and route mutations through the project `commit` history so undo /
  redo keeps working.
- WebCodecs specifics worth respecting (learned the hard way): close every `VideoFrame`
  right after `createImageBitmap`, keep the live-frame cache small, and feed
  `depth + 1` chunks before the first frame comes out.

## Reporting bugs

Use the bug report issue template and include: what happened, exact steps to reproduce,
your environment (OS, browser + version, app version from the release), and any error
output or logs.

## License

By contributing you agree that your contributions are licensed under the
[MIT License](LICENSE).
