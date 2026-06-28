; Video Toolkit - electron-builder NSIS 自定义脚本
; 文档: https://www.electron.build/configuration/nsis
;
; 说明: electron-builder 已自带完整的 NSIS 安装流程(选择安装目录、
; 快捷方式、卸载等), 这里只通过它支持的宏做少量增强。
; 不要在此定义 Page / !include "MUI2.nsh" / 独立 Function,
; 否则会与 electron-builder 生成的脚本冲突。

; 安装器启动前: 开启高 DPI 感知, 避免高分屏下界面模糊
!macro preInit
  System::Call 'shcore::SetProcessDpiAwareness(i 1)i'
!macroend

; 预留: 文件安装完成后的自定义动作
!macro customInstall
!macroend

; 预留: 卸载时的自定义动作
!macro customUnInstall
!macroend
