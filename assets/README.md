# 应用图标 (assets)

请把图标文件放在本目录，文件名必须完全一致：

| 文件名         | 用途                                | 必需 | 建议尺寸 |
|----------------|-------------------------------------|------|----------|
| `icon.ico`     | Windows 程序图标 / 安装器 / 窗口任务栏 | ✅ 必需 | 含 256×256，多尺寸打包 |
| `icon.png`     | 备用 / Linux / 文档用                | 可选 | 512×512 或 1024×1024 |
| `icon.icns`    | macOS 打包用                        | 可选（仅打 Mac 包时）| 1024×1024 源图生成 |

## 说明
- `forge.config.js` 中 `packagerConfig.icon` 写的是 `assets/icon`（不带扩展名），
  electron-forge 会按平台自动补全：Windows → `.ico`，macOS → `.icns`。
- NSIS 安装器的 `setupIcon` / `installerIcon` / `uninstallerIcon` 都指向 `assets/icon.ico`。
- 主进程窗口 (`src/main/index.js`) 也引用了 `assets/icon.ico` 作为任务栏图标。

## 如何制作 icon.ico
1. 准备一张 1024×1024 的正方形 PNG（透明背景，无圆角，系统会自行处理）。
2. 用在线工具或命令行转成多尺寸 .ico（建议包含 16/32/48/64/128/256）：
   - 在线：https://icoconvert.com/ 或 https://cloudconvert.com/png-to-ico
   - ImageMagick：`magick icon.png -define icon:auto-resize=256,128,64,48,32,16 icon.ico`
3. 把生成的 `icon.ico`（及可选的 `icon.png`）放入本目录。
