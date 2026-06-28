<div align="center">

# CM Video Toolkit

**An all-in-one desktop video toolkit — frame capture · audio extraction · sprite sheets · preview clips**

[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6)](https://vt.complexmission.com)
[![Electron](https://img.shields.io/badge/Electron-42-47848F)](https://www.electronjs.org/)
[![License](https://img.shields.io/badge/license-MIT-007AFF)](#license)

[**Website**](https://vt.complexmission.com) · [**Download**](https://github.com/complex-mission/video-toolkit/releases) · [**Contact**](https://vt.complexmission.com)

**English** · [简体中文](README.zh-CN.md)

<img src="assets/screenshot-en.webp" alt="CM Video Toolkit interface" width="860">

</div>

---

## Overview

A Windows desktop tool built on **Electron + FFmpeg**, focused on frame capture, audio extraction, sprite sheets and preview-clip generation. Everything runs **locally** — no network, no data collection. It supports **GPU hardware acceleration** and **batch processing**, with a **bilingual UI** (English / 简体中文, follows your system language).

> Website: **https://vt.complexmission.com** ｜ Source: **https://github.com/complex-mission/video-toolkit**

## Features

| Feature | Description |
| --- | --- |
| **Frame Capture** | Pick frames on a timeline or auto-extract by interval; export PNG / JPG / WebP, scaled by height (downscale only — e.g. a 720p poster from a 4K source) |
| **Audio Extraction** | MP3 / Opus at selectable bitrates; sources without an audio track are skipped automatically |
| **Sprite Sheet + VTT** | Thumbnail sprite sheet + WebVTT for hover-to-preview on a player's progress bar |
| **Preview Video** | Sample multiple clips and stitch them; MP4 / GIF / animated WebP; H.264 / H.265; short clips collapse to whole-video or a fitting clip count |
| **Batch Processing** | Multi-file queue, one config across all; per-file per-task progress; outputs grouped into a folder named after each file |
| **Hardware Acceleration** | Auto-detects NVENC / QSV / AMF / VideoToolbox; choose software or hardware encoding |
| **Presets** | Save common task combinations and reuse them in one click |
| **Bilingual** | English / 简体中文, switchable in settings, defaults to your system language |

## Development

```bash
npm install      # install dependencies
npm start        # run in dev (DevTools does not auto-open; press F12)
```

## Build

### 1. Provide FFmpeg

ffmpeg/ffprobe are large and not bundled in the repo — place them yourself:

1. Download Windows [FFmpeg](https://www.gyan.dev/ffmpeg/builds/) (essentials is fine)
2. Create `bin/` in the project root
3. Put `ffmpeg.exe` and `ffprobe.exe` into `bin/`

### 2. Provide icons

Put the app icons in `assets/`: `icon.ico` (Windows) and `icon.png` (≥ 1024×1024).

### 3. Build the installer

```bash
npm run make     # electron-builder produces an NSIS installer
```

Output goes to `dist/` (e.g. `VideoToolkit Setup 1.0.0.exe`).

> Note: on the first build, electron-builder extracts `winCodeSign`. If you hit a symlink permission error, enable Windows **Developer Mode** or run once as administrator.

## Structure

```
video-toolkit/
├── package.json            # includes the electron-builder build config
├── bin/                    # ffmpeg.exe / ffprobe.exe (not committed, provide yourself)
├── assets/                 # icon.ico / icon.png / screenshots
├── build/
│   └── installer.nsh       # NSIS customization
├── resources/              # bundled fonts, etc.
├── website/                # marketing site (deployed separately, not committed)
└── src/
    ├── main/
    │   ├── index.js         # main process: window, IPC, task scheduling
    │   └── ffmpeg.js        # FFmpeg wrapper (capture/audio/sprite/preview, hw detection)
    ├── preload/
    │   └── index.js         # contextBridge secure bridge
    └── renderer/
        ├── index.html       # UI
        ├── styles.css       # styles (dark theme)
        ├── app.js           # renderer logic
        └── i18n.js          # English / 简体中文
```

## Tech

- **Electron 42** · electron-builder (NSIS packaging)
- **fluent-ffmpeg** + bundled FFmpeg
- Plain HTML / CSS / JS (no front-end framework)

## Releases

Tagged builds are produced automatically by GitHub Actions: pushing a `v*` tag builds the installer on a Windows runner and publishes it to [Releases](https://github.com/complex-mission/video-toolkit/releases).

## License

MIT © Complex Mission
