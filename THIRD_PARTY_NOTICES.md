# Third-Party Notices / 第三方组件说明

CM Video Toolkit itself is licensed under the MIT License (see `LICENSE`).
The installer also ships the following third-party components.

本工具自身以 MIT 许可发布；安装包中还包含以下第三方组件。

## FFmpeg (GPL v3 build) — `bin/ffmpeg.exe`, `bin/ffprobe.exe`

`ffmpeg.exe` and `ffprobe.exe` are **separate programs** invoked as child processes; they are not linked into
the application. They are built from unmodified upstream sources with `scripts/ffmpeg/build.sh`, configured with
`--enable-gpl`, and statically include:

| Component | License |
|---|---|
| FFmpeg 7.1.1 | GPL v3 (this build) / LGPL v2.1+ |
| x264 | GPL v2+ |
| x265 4.1 | GPL v2+ |
| LAME 3.100 | LGPL v2+ |
| Opus 1.5.2 | BSD-3-Clause |
| libwebp 1.5.0 | BSD-3-Clause |
| dav1d 1.5.1 | BSD-2-Clause |
| zlib 1.3.1 | zlib |
| libvpl 2.14.0 | MIT |
| AMF headers 1.4.36, nv-codec-headers 12.0.16.1 | MIT |

- Exact source URLs, SHA-256 checksums and git commits: `scripts/ffmpeg/versions.sh`
  (installed copy: `bin/FFMPEG_BUILD.txt`, together with the full `./configure` line).
- License texts are installed in `bin/licenses/`.
- **Source offer:** the corresponding source code is available from the URLs listed above. For three years from
  each release we will also provide it on request via the project's GitHub issues.

## Tauri (MIT / Apache-2.0)

The application runtime is built with [Tauri](https://tauri.app) and its plugins (dialog, opener, single-instance,
window-state), dual-licensed under MIT or Apache-2.0. Rust crate dependencies and their licenses are listed in
`src-tauri/Cargo.lock`.

## Microsoft Edge WebView2

The UI is rendered by the WebView2 runtime that ships with Windows 10/11 (installed on demand by the installer if
missing). It is not redistributed in this package.

## JetBrains Mono (SIL Open Font License 1.1)

Copyright 2020 The JetBrains Mono Project Authors. License text: `src/renderer/fonts/OFL.txt`.

*This file is informational and not legal advice. / 本文件仅为说明，不构成法律意见。*
