<div align="center">

# CM 视频工具箱

**一站式桌面视频工具：截帧 · 音频提取 · 雪碧图 · 预览视频**

[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6)](https://vt.complexmission.com)
[![Electron](https://img.shields.io/badge/Electron-42-47848F)](https://www.electronjs.org/)
[![License](https://img.shields.io/badge/license-MIT-007AFF)](#许可)

[**官网**](https://vt.complexmission.com) · [**下载**](https://github.com/complex-mission/video-toolkit/releases) · [**联系**](https://vt.complexmission.com)

[English](README.md) · **简体中文**

<img src="assets/screenshot-cn.webp" alt="CM 视频工具箱界面" width="860">

</div>

---

## 简介

基于 **Electron + FFmpeg** 的 Windows 桌面工具，专注于视频的截帧、音频提取、雪碧图与预览片段生成。全程**本地处理**，不联网、不收集任何数据；支持 **GPU 硬件加速**与**批量处理**，界面**中英双语**（跟随系统语言）。

> 官网：**https://vt.complexmission.com** ｜ 源码：**https://github.com/complex-mission/video-toolkit**

## 功能特性

| 功能 | 说明 |
| --- | --- |
| **视频截帧** | 时间轴手动挑帧 + 自动间隔截帧；导出 PNG / JPG / WebP，按高度等比缩放（只缩小，如 4K 源导出 720p 海报） |
| **音频提取** | MP3 / Opus，多档码率；**多音轨识别**（MTS/MKV 等多语言音轨）可勾选并分别导出成独立文件；源无音轨自动跳过 |
| **雪碧图 + VTT** | 缩略图雪碧图 + WebVTT，用于播放器进度条悬停预览 |
| **预览视频** | 抽取多片段拼接；MP4 / GIF / 动画 WebP；H.264 / H.265；短视频自动整段或按可切数量收敛 |
| **批量处理** | 多文件队列，一套设置批量跑，每个文件各任务独立进度，产物归入同名文件夹 |
| **硬件加速** | 自动检测 NVENC / QSV / AMF / VideoToolbox，可选软件或硬件编码 |
| **预设** | 保存常用任务组合，一键复用 |
| **中英双语** | 简体中文 / English，设置内可切换，默认跟随系统语言 |

## 开发

```bash
npm install      # 安装依赖
npm start        # 启动开发（DevTools 默认不自动打开，按 F12 手动开启）
```

## 打包

### 1. 准备 FFmpeg

ffmpeg/ffprobe 体积较大、不随仓库提供，需自行放置。**务必用 shared 构建**（exe + av\*.dll）：static 构建里 ffmpeg.exe 和 ffprobe.exe 各自静态链接同一套编解码库，白白重复约 145MB，安装包会大 40MB 左右。

1. 下载 [ffmpeg-master-latest-win64-gpl-shared.zip](https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip)
2. 在项目根目录创建 `bin/`
3. 把压缩包里 `bin/` 下的 `ffmpeg.exe`、`ffprobe.exe` 以及全部 `av*.dll`、`sw*.dll` 一起放入项目的 `bin/`（DLL 必须与 exe 同目录才能加载；`ffplay.exe` 用不到，不必复制）

CI（`.github/workflows/release.yml`）已按同样方式自动下载，无需手工准备。

### 2. 准备图标

将应用图标放入 `assets/`：`icon.ico`（Windows）与 `icon.png`（≥ 1024×1024）。

### 3. 生成安装包

```bash
npm run make     # electron-builder 生成 NSIS 安装器
```

产物输出至 `dist/`（如 `VideoToolkit Setup 1.1.0.exe`）。

> 提示：首次打包时 electron-builder 需解压 `winCodeSign`，若遇符号链接权限报错，开启 Windows「开发者模式」或以管理员运行一次即可。

## 项目结构

```
video-toolkit/
├── package.json            # 含 electron-builder 的 build 配置
├── bin/                    # ffmpeg.exe / ffprobe.exe + av*.dll（shared 构建，不入库，自行放置）
├── assets/                 # icon.ico / icon.png / 截图
├── build/
│   ├── installer.nsh       # NSIS 自定义脚本
│   └── afterPack.js        # 打包后钩子：裁掉多余 Chromium 语言包
├── resources/              # 字体等打包资源
├── website/                # 官网静态站点（单独部署，不入库）
└── src/
    ├── main/
    │   ├── index.js         # 主进程：窗口、IPC、任务调度
    │   └── ffmpeg.js        # FFmpeg 封装（截帧/音频/雪碧图/预览、硬件探测）
    ├── preload/
    │   └── index.js         # contextBridge 安全桥接
    └── renderer/
        ├── index.html       # 界面
        ├── styles.css       # 样式（深色主题）
        ├── app.js           # 渲染进程逻辑
        └── i18n.js          # 中英双语
```

## 技术栈

- **Electron 42** · electron-builder（NSIS 打包）
- **fluent-ffmpeg** + 内置 FFmpeg
- 原生 HTML / CSS / JS（无前端框架）

## 发布

Tag 构建由 GitHub Actions 自动完成：推送 `v*` 标签会在 Windows runner 上打出安装包并发布到 [Releases](https://github.com/complex-mission/video-toolkit/releases)。

## 许可

MIT © Complex Mission
