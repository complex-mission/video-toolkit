<div align="center">

# CM 视频工具箱

**一站式桌面视频工具：截帧 · 音频提取 · 雪碧图 · 预览视频**

[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6)](https://vt.complexmission.com)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB)](https://tauri.app/)
[![License](https://img.shields.io/badge/license-MIT-007AFF)](#许可)

[**官网**](https://vt.complexmission.com) · [**下载**](https://github.com/complex-mission/video-toolkit/releases) · [**联系**](https://vt.complexmission.com)

[English](README.md) · **简体中文**

<img src="assets/screenshot-cn.webp" alt="CM 视频工具箱界面" width="860">

</div>

---

## 简介

基于 **Rust + Tauri + FFmpeg** 的 Windows 桌面工具，专注于视频的截帧、音频提取、雪碧图与预览片段生成。全程**本地处理**，不联网、不收集任何数据；支持 **GPU 硬件加速**与**批量处理**，界面**中英双语**（跟随系统语言）。安装包约 **20 MB**（2.0 之前的 Electron 版约 138 MB）。

> 官网：**https://vt.complexmission.com** ｜ 源码：**https://github.com/complex-mission/video-toolkit**

## 功能特性

| 功能 | 说明 |
| --- | --- |
| **视频截帧** | 时间轴手动挑帧 + 自动间隔截帧；导出 PNG / JPG / WebP，按高度等比缩放（只缩小）。AVI / FLV / WMV 等无法内嵌播放的格式改由 FFmpeg 解码预览，截帧照常可用 |
| **音频提取** | MP3 / Opus，多档码率；**多音轨识别**（MTS/MKV 等多语言音轨）可勾选并分别导出；源无音轨自动跳过 |
| **雪碧图 + VTT** | 缩略图雪碧图 + WebVTT，用于播放器进度条悬停预览；超长视频自动拆成多张 |
| **预览视频** | 抽取多片段拼接；MP4 / GIF / 动画 WebP；H.264 / H.265（AAC 音频、`hvc1` 标签、faststart，浏览器与手机可直接播放） |
| **批量处理** | 多文件队列，一套设置批量跑，每个文件各任务独立进度，产物归入同名文件夹（不同目录下的同名视频自动区分） |
| **硬件加速** | 自动实测 NVENC / QSV / AMF，可选软件或硬件编码 |
| **预设** | 保存**批量处理**的任务组合，一键复用（单文件面板不保存） |
| **中英双语** | 简体中文 / English，设置内可切换，默认跟随系统语言 |

## 开发

需要 **Rust（stable）** 与 **Node.js ≥ 22.12**。

```bash
npm install            # 安装 Tauri CLI
npm run dev            # 启动开发版（调试版可右键「检查」打开 DevTools，发布版不包含 DevTools）
npm test               # 单元测试 + 端到端测试（需要能运行的 ffmpeg，否则自动跳过端到端部分）
```

开发时按以下顺序查找 FFmpeg：项目根 `bin/` → 系统 `PATH`。

## 打包

### 1. 准备 FFmpeg（按需裁剪版）

安装包内的 `ffmpeg.exe` / `ffprobe.exe` 是只包含本工具所需组件的静态构建（约 45 MB，压缩后约 18 MB），由 `scripts/ffmpeg/build.sh` 在 Linux 上用 mingw-w64 交叉编译，所有源码在 `scripts/ffmpeg/versions.sh` 中按 SHA-256 / 提交哈希固定。

- **CI**：`.github/workflows/ffmpeg.yml` 自动编译并按脚本哈希缓存，无需手工准备。
- **本地**：在 Ubuntu 24.04（或 WSL）里运行 `scripts/ffmpeg/build.sh bin`，或从任意一次 Actions 运行的 `ffmpeg-win64` 产物下载，放到项目根 `bin/`。

### 2. 生成安装包

```bash
npm run build          # 生成 NSIS 安装器（中英双语），自动把 bin/ 与许可证打进安装包
```

产物位于 `src-tauri/target/release/bundle/nsis/`（如 `VideoToolkit_2.0.0_x64-setup.exe`）。

## 项目结构

```
video-toolkit/
├── package.json             # Tauri CLI 与脚本
├── bin/                     # ffmpeg.exe / ffprobe.exe（不入库，见上文）
├── scripts/ffmpeg/          # 精简版 FFmpeg 的交叉编译脚本与固定版本
├── assets/                  # 图标源文件（icon.svg）与截图
├── build/installerSidebar.bmp
├── src-tauri/               # Rust 后端
│   ├── tauri.conf.json      # 窗口、CSP、安装包配置
│   ├── tauri.ffmpeg.conf.json # 打包时追加的资源（bin/ 与许可证）
│   └── src/
│       ├── lib.rs           # 应用入口：插件、单实例、导航拦截、退出清理
│       ├── commands.rs      # 前端可调用的命令（参数校验）
│       ├── ff.rs            # FFmpeg 进程：进度、取消、子进程随应用退出
│       ├── media.rs         # 参数钳制、探测解析、输出目录等纯函数
│       ├── tasks.rs         # 截帧 / 音频 / 雪碧图
│       ├── preview.rs       # 预览视频、硬件编码探测、抓帧
│       └── settings.rs      # 设置读写（自动迁移 1.x 设置）
└── src/renderer/            # 界面（原生 HTML / CSS / JS）
    ├── api.js               # 与 Rust 后端的桥接
    ├── app.js · i18n.js · index.html · styles.css
    └── fonts/               # JetBrains Mono（woff2）
```

## 技术栈

- **Tauri 2**（Rust 后端 + 系统 WebView2）· NSIS 安装包
- **FFmpeg 7.1**（按需裁剪的静态构建，以子进程方式调用）
- 原生 HTML / CSS / JS（无前端框架）

## 发布

推送 `v*` 标签后，GitHub Actions 会编译（或复用缓存的）FFmpeg、跑测试、打包，并把安装包与 `SHA256SUMS.txt` 发布到 [Releases](https://github.com/complex-mission/video-toolkit/releases)。标签必须与 `package.json`、`tauri.conf.json`、`Cargo.toml` 中的版本号一致。

> 安装包目前未做代码签名，首次运行时 Windows SmartScreen 可能提示「未知发布者」。

## 许可

MIT © Complex Mission。第三方组件（FFmpeg 为 GPL 构建）见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
