; Video Toolkit Custom NSIS Installer Script
; DaVinci Resolve Dark Theme Style
; High DPI Support

!macro NSIS_HOOK_PREINIT
  ; Enable DPI awareness
  System::Call 'shcore::SetProcessDpiAwareness(i 1)i'
!macroend

!macro NSIS_HOOK_GUIINIT
  ; Set dark theme colors
  !define MUI_BGCOLOR "0x1a1a1a"
  !define MUI_TEXTCOLOR "0xe0e0e0"
  !define MUI_INSTWINDOWSPAGE_COLOR "0x1a1a1a"
  
  ; Custom UI
  nsDialogs::Create 1018
  Pop $0
  
  ; Set installer window size
  StrCpy $mui.InstallPage.Header.Text "Video Toolkit"
  StrCpy $mui.InstallPage.Header.SubText "安装向导"
!macroend

; Custom page for installation
!macro MUI_PAGE_INSTFILES_CUSTOM
  !insertmacro MUI_HEADER_TEXT "正在安装 Video Toolkit" "请稍候，正在安装程序文件..."
!macroend

; Welcome page customization
!macro CUSTOM_WELCOME_PAGE
  !define MUI_WELCOMEPAGE_TITLE "欢迎安装 Video Toolkit"
  !define MUI_WELCOMEPAGE_TEXT "Video Toolkit 是一款专业的视频工具箱，支持截帧、音频提取、雪碧图生成和预览视频功能。$\r$\n$\r$\n此向导将引导您完成安装过程。$\r$\n$\r$\n点击 下一步 继续。"
!macroend

; Finish page customization
!macro CUSTOM_FINISH_PAGE
  !define MUI_FINISHPAGE_RUN "$INSTDIR\VideoToolkit.exe"
  !define MUI_FINISHPAGE_RUN_TEXT "启动 Video Toolkit"
  !define MUI_FINISHPAGE_LINK "访问项目主页"
  !define MUI_FINISHPAGE_LINK_LOCATION "https://github.com/video-toolkit"
!macroend

; Installer attributes
!define MUI_ICON "${__NSDIR}\Contrib\Graphics\Icons\modern-install.ico"
!define MUI_UNICON "${__NSDIR}\Contrib\Graphics\Icons\modern-uninstall.ico"

; No left side image
!define MUI_INSTALLPAGE_NO_IMAGE

; Custom colors for dark theme
!define MUI_INSTFILESPAGE_COLORS "0xe0e0e0 0x1a1a1a" ; Foreground: light gray, Background: dark

; Modern UI
!include "MUI2.nsh"
!include "nsDialogs.nsh"

; High DPI support
!define MUI_CUSTOMFUNCTION_GUIINIT onGUIInit

Function onGUIInit
  ; Set DPI awareness
  System::Call 'shcore::SetProcessDpiAwareness(i 1)i'
  
  ; Set window icon
  SendMessage $HWNDPARENT ${WM_SETICON} 0 $mui.InstallPage.Header.Icon
FunctionEnd

; Custom welcome page
Page custom welcomePageCreate welcomePageLeave

Function welcomePageCreate
  nsDialogs::Create 1018
  Pop $0
  
  ${If} $0 == error
    Abort
  ${EndIf}
  
  ; Title
  ${NSD_CreateLabel} 0 0 100% 20u "Video Toolkit 安装向导"
  Pop $0
  CreateFont $1 "Segoe UI" 16 700
  SendMessage $0 ${WM_SETFONT} $1 0
  SetCtlColors $0 0xe0e0e0 0x1a1a1a
  
  ; Description
  ${NSD_CreateLabel} 0 30u 100% 40u "Video Toolkit 是一款专业的视频工具箱，支持截帧、音频提取、雪碧图生成和预览视频功能。"
  Pop $0
  SetCtlColors $0 0xa0a0a0 0x1a1a1a
  
  ; Features
  ${NSD_CreateLabel} 0 80u 100% 20u "主要功能："
  Pop $0
  SetCtlColors $0 0xe0e0e0 0x1a1a1a
  
  ${NSD_CreateLabel} 20u 100u 100% 15u "• 视频截帧（支持多种格式）"
  Pop $0
  SetCtlColors $0 0xa0a0a0 0x1a1a1a
  
  ${NSD_CreateLabel} 20u 120u 100% 15u "• 音频提取（MP3/Opus）"
  Pop $0
  SetCtlColors $0 0xa0a0a0 0x1a1a1a
  
  ${NSD_CreateLabel} 20u 140u 100% 15u "• 雪碧图生成（用于视频预览）"
  Pop $0
  SetCtlColors $0 0xa0a0a0 0x1a1a1a
  
  ${NSD_CreateLabel} 20u 160u 100% 15u "• 预览视频生成（H.264/H.265）"
  Pop $0
  SetCtlColors $0 0xa0a0a0 0x1a1a1a
  
  nsDialogs::Show
FunctionEnd

Function welcomePageLeave
  ; Continue to next page
FunctionEnd

; Custom finish page
Page custom finishPageCreate finishPageLeave

Function finishPageCreate
  nsDialogs::Create 1018
  Pop $0
  
  ${If} $0 == error
    Abort
  ${EndIf}
  
  ; Title
  ${NSD_CreateLabel} 0 0 100% 20u "安装完成"
  Pop $0
  CreateFont $1 "Segoe UI" 16 700
  SendMessage $0 ${WM_SETFONT} $1 0
  SetCtlColors $0 0xe0e0e0 0x1a1a1a
  
  ; Message
  ${NSD_CreateLabel} 0 30u 100% 20u "Video Toolkit 已成功安装到您的计算机。"
  Pop $0
  SetCtlColors $0 0xa0a0a0 0x1a1a1a
  
  ; Run checkbox
  ${NSD_CreateCheckbox} 0 60u 100% 15u "立即启动 Video Toolkit"
  Pop $0
  SetCtlColors $0 0xe0e0e0 0x1a1a1a
  ${NSD_Check} $0
  
  nsDialogs::Show
FunctionEnd

Function finishPageLeave
  ; Get checkbox state
  ${NSD_GetState} $0 $1
  ${If} $1 == ${BST_CHECKED}
    Exec "$INSTDIR\VideoToolkit.exe"
  ${EndIf}
FunctionEnd
