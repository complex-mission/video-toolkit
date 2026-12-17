# 应用图标 (assets)

| 文件 | 用途 |
|---|---|
| `icon.svg` | **源文件**。改图标只改它 |
| `icon.png` | 1024×1024，由 `icon.svg` 导出；也是生成各尺寸图标的输入 |
| `icon.ico` | 多尺寸 ico（16–256），文档/备用 |
| `screenshot-*.webp` | README 截图（不进安装包） |

## 更新图标

```bash
magick -background none -density 960 assets/icon.svg -resize 1024x1024 assets/icon.png
magick assets/icon.png -define icon:auto-resize=256,128,64,48,32,24,16 assets/icon.ico
magick assets/icon.png -resize 512x512 src/renderer/logo.png        # 标题栏
npx tauri icon assets/icon.png -o src-tauri/icons                   # 程序/安装包图标
```

`npx tauri icon` 会额外生成 Android/iOS/macOS 图标，本项目只需保留
`32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.ico`、`icon.png`。
