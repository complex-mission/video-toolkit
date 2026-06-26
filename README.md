# 视频工具箱 (Video Toolkit)

基于 Electron + Node.js 的 Windows 视频处理工具，使用 FFmpeg 实现。

## 功能

1. **截帧** — 支持单帧/批量截取，输出 PNG/JPG/WebP，可调画质
2. **音频提取** — 支持 MP3/Opus 编码，不同编码对应不同码率选项（含推荐提示）
3. **雪碧图** — 生成缩略图雪碧图 + WebVTT 字幕文件，可配置尺寸/列数/间隔
4. **预览视频** — 生成无音频的预览视频，支持 H.264/H.265，CRF 画质控制

## 开发

```bash
# 安装依赖
npm install

# 启动开发
npm start
```

## 打包

### 准备 FFmpeg

1. 下载 [ffmpeg-release-essentials.zip](https://www.gyan.dev/ffmpeg/builds/) (Windows)
2. 解压，在项目根目录创建 `bin/` 文件夹
3. 将 `ffmpeg.exe` 和 `ffprobe.exe` 复制到 `bin/` 目录

```
video-toolkit/
├── bin/
│   ├── ffmpeg.exe
│   └── ffprobe.exe
├── src/
├── assets/
└── ...
```

### 准备图标

1. 准备一张至少 256×256 的 PNG 图标
2. 转换为 ICO 格式（可用 https://convertico.com）
3. 保存为 `assets/icon.ico`
4. 同时保留一份 `assets/icon.png`（用于其他场景）

### 打包命令

```bash
# 打包为 NSIS 安装程序
npm run make
```

输出在 `out/make/` 目录下。

## 项目结构

```
video-toolkit/
├── package.json
├── forge.config.js          # Electron Forge 配置
├── bin/                     # ffmpeg.exe, ffprobe.exe
├── assets/
│   ├── icon.ico             # 应用图标
│   └── icon.png
├── src/
│   ├── main/
│   │   ├── index.js         # Electron 主进程
│   │   └── ffmpeg.js        # FFmpeg 封装
│   ├── preload/
│   │   └── index.js         # Context Bridge
│   └── renderer/
│       ├── index.html       # UI
│       ├── styles.css       # 样式
│       └── app.js           # 渲染进程逻辑
└── build/
```

## 依赖

- Electron 35.x
- fluent-ffmpeg 2.x
- @electron-forge/maker-nsis (NSIS 打包)
