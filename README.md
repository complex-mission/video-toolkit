<div align="center">

# CM Video Toolkit

**An all-in-one desktop video toolkit — frame capture · audio extraction · sprite sheets · preview clips**

[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6)](https://vt.complexmission.com)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB)](https://tauri.app/)
[![License](https://img.shields.io/badge/license-MIT-007AFF)](#license)

[**Website**](https://vt.complexmission.com) · [**Download**](https://github.com/complex-mission/video-toolkit/releases) · [**Contact**](https://vt.complexmission.com)

**English** · [简体中文](README.zh-CN.md)

<img src="assets/screenshot-en.webp" alt="CM Video Toolkit interface" width="860">

</div>

---

## Overview

A Windows desktop tool built on **Rust + Tauri + FFmpeg**, focused on frame capture, audio extraction, sprite sheets and preview-clip generation. Everything runs **locally** — no network, no data collection. It supports **GPU hardware acceleration** and **batch processing**, with a **bilingual UI** (English / 简体中文, follows your system language). The installer is about **20 MB** (the pre-2.0 Electron build was ~138 MB).

> Website: **https://vt.complexmission.com** | Source: **https://github.com/complex-mission/video-toolkit**

## Features

| Feature | Description |
| --- | --- |
| **Frame capture** | Pick frames on the timeline or capture at intervals; export PNG / JPG / WebP, scaled by height (downscale only). Formats that can't play inline (AVI / FLV / WMV …) are previewed via FFmpeg and can still be captured |
| **Audio extraction** | MP3 / Opus at several bitrates; **multi-track detection** (MTS/MKV multi-language audio) with per-track export; skipped automatically if the source has no audio |
| **Sprite sheet + VTT** | Thumbnail sprite + WebVTT for player seek-bar previews; very long videos are split into several sheets |
| **Preview video** | Multiple clips stitched together; MP4 / GIF / animated WebP; H.264 / H.265 (AAC audio, `hvc1` tag, faststart — plays in browsers and on phones) |
| **Batch processing** | Queue many files with one set of options; per-task progress per file; outputs grouped in a folder per video (same-named videos from different folders are kept apart) |
| **Hardware acceleration** | NVENC / QSV / AMF are tested on your machine; choose software or hardware encoding |
| **Presets** | Save **batch** task combinations for reuse (the single-file panel is not saved) |
| **Bilingual** | English / 简体中文, switchable in Settings, defaults to your system language |

## Development

Requires **Rust (stable)** and **Node.js ≥ 22.12**.

```bash
npm install            # installs the Tauri CLI
npm run dev            # run a dev build (right-click → Inspect opens DevTools; release builds have no DevTools)
npm test               # unit + end-to-end tests (end-to-end tests are skipped if no working ffmpeg is found)
```

In development FFmpeg is looked up in the project's `bin/`, then on `PATH`.

## Packaging

### 1. FFmpeg (trimmed build)

The installer ships a static `ffmpeg.exe` / `ffprobe.exe` containing only the components this tool uses (~45 MB, ~18 MB compressed). It is cross-compiled on Linux with mingw-w64 by `scripts/ffmpeg/build.sh`; every source is pinned by SHA-256 / commit in `scripts/ffmpeg/versions.sh`.

- **CI**: `.github/workflows/ffmpeg.yml` builds it and caches by script hash — nothing to prepare by hand.
- **Local**: run `scripts/ffmpeg/build.sh bin` on Ubuntu 24.04 (or WSL), or download the `ffmpeg-win64` artifact from any Actions run into the project's `bin/`.

### 2. Build the installer

```bash
npm run build          # NSIS installer (English + Chinese); bundles bin/ and license files
```

Output: `src-tauri/target/release/bundle/nsis/` (e.g. `VideoToolkit_2.0.0_x64-setup.exe`).

## Project structure

```
video-toolkit/
├── package.json             # Tauri CLI and scripts
├── bin/                     # ffmpeg.exe / ffprobe.exe (not committed, see above)
├── scripts/ffmpeg/          # trimmed-FFmpeg cross-build script and pinned versions
├── assets/                  # icon source (icon.svg) and screenshots
├── build/installerSidebar.bmp
├── src-tauri/               # Rust backend
│   ├── tauri.conf.json      # window, CSP, installer config
│   ├── tauri.ffmpeg.conf.json # extra resources added when packaging (bin/ and licenses)
│   └── src/
│       ├── lib.rs           # app entry: plugins, single instance, navigation guard, exit cleanup
│       ├── commands.rs      # commands callable from the UI (argument validation)
│       ├── ff.rs            # FFmpeg processes: progress, cancel, children die with the app
│       ├── media.rs         # pure helpers: clamping, probe parsing, output folders
│       ├── tasks.rs         # frames / audio / sprite
│       ├── preview.rs       # preview video, hardware encoder detection, frame grab
│       └── settings.rs      # settings (migrates 1.x settings automatically)
└── src/renderer/            # UI (plain HTML / CSS / JS)
    ├── api.js               # bridge to the Rust backend
    ├── app.js · i18n.js · index.html · styles.css
    └── fonts/               # JetBrains Mono (woff2)
```

## Tech stack

- **Tauri 2** (Rust backend + system WebView2) · NSIS installer
- **FFmpeg 7.1** (trimmed static build, run as a child process)
- Plain HTML / CSS / JS (no framework)

## Releases

Pushing a `v*` tag makes GitHub Actions build (or reuse the cached) FFmpeg, run the tests, package, and publish the installer plus `SHA256SUMS.txt` to [Releases](https://github.com/complex-mission/video-toolkit/releases). The tag must match the version in `package.json`, `tauri.conf.json` and `Cargo.toml`.

> The installer is not code-signed yet, so Windows SmartScreen may show "Unknown publisher" on first run.

## License

MIT © Complex Mission. Third-party components (FFmpeg is a GPL build) are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
