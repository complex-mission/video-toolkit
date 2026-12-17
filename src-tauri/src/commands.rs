//! 前端可调用的命令。所有来自页面的参数都在这里或下游校验：路径必须存在、格式走白名单、数值钳制。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::ff::{Cancel, Ff, FfError};
use crate::media;
use crate::preview::{self, HwEncoder};
use crate::settings::Settings;
use crate::tasks;

pub struct AppState {
    pub ff: Ff,
    pub settings: Settings,
    /// 运行中的任务：runId -> 取消令牌（审计 F3/P2-3：每次调用一个唯一 runId）
    pub runs: Mutex<HashMap<String, Cancel>>,
    pub hw: tokio::sync::OnceCell<Vec<HwEncoder>>,
    pub exports: Mutex<HashMap<u32, (PathBuf, u32)>>,
}

impl AppState {
    pub fn cancel_all(&self) {
        for c in self.runs.lock().unwrap_or_else(|e| e.into_inner()).values() {
            c.cancel();
        }
    }
    pub fn running(&self) -> usize {
        self.runs.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}

fn existing_file(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if p.is_absolute() && p.is_file() {
        Ok(p)
    } else {
        Err(format!("文件不存在: {path}"))
    }
}

fn ensure_output_dir(dir: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(dir);
    if !p.is_absolute() {
        return Err("输出目录必须是绝对路径".into());
    }
    std::fs::create_dir_all(&p).map_err(|e| format!("无法创建输出目录: {e}"))?;
    Ok(p)
}

fn fail(e: FfError) -> Value {
    if e.cancelled {
        json!({ "success": false, "cancelled": true })
    } else {
        json!({ "success": false, "error": e.message, "details": e.details })
    }
}

// ---------------------------------------------------------------- 环境

#[tauri::command]
pub async fn ffmpeg_status(state: State<'_, AppState>) -> Result<Value, ()> {
    let ff = &state.ff;
    let probe_ok = ff.quick_ok(&ff.ffprobe, &["-hide_banner", "-version"], std::time::Duration::from_secs(10)).await;
    Ok(match ff.version().await {
        Ok(v) if probe_ok => json!({ "ok": true, "version": v, "ffmpeg": ff.ffmpeg }),
        Ok(_) => json!({ "ok": false, "error": "ffprobe 无法运行", "ffmpeg": ff.ffmpeg }),
        Err(e) => json!({ "ok": false, "error": e, "ffmpeg": ff.ffmpeg }),
    })
}

#[tauri::command]
pub async fn get_hw_encoders(state: State<'_, AppState>) -> Result<Vec<HwEncoder>, ()> {
    Ok(state.hw.get_or_init(|| preview::detect_hw(&state.ff)).await.clone())
}

#[tauri::command]
pub async fn probe_video(app: AppHandle, state: State<'_, AppState>, path: String) -> Result<Value, ()> {
    let input = match existing_file(&path) {
        Ok(p) => p,
        Err(e) => return Ok(json!({ "success": false, "error": e })),
    };
    match state.ff.probe(&input).await {
        Ok(meta) => {
            let info = media::media_info(&meta);
            if info.video.is_none() && info.audio_tracks.is_empty() {
                return Ok(json!({ "success": false, "error": "文件中没有音视频流" }));
            }
            // 只把用户选中的这个文件放进 asset 协议白名单，供 <video> 预览（审计 F14：不再手拼 file:// URL）
            let _ = app.asset_protocol_scope().allow_file(&input);
            Ok(json!({ "success": true, "data": info }))
        }
        Err(e) => Ok(json!({ "success": false, "error": e.message, "details": e.details })),
    }
}

// ---------------------------------------------------------------- 任务

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn run_task(app: AppHandle, state: State<'_, AppState>, kind: String, run_id: String, input_path: String, output_dir: String, options: Value) -> Result<Value, ()> {
    let input = match existing_file(&input_path) {
        Ok(p) => p,
        Err(e) => return Ok(json!({ "success": false, "error": e })),
    };
    let out = match ensure_output_dir(&output_dir) {
        Ok(p) => p,
        Err(e) => return Ok(json!({ "success": false, "error": e })),
    };
    if run_id.is_empty() || run_id.len() > 64 {
        return Ok(json!({ "success": false, "error": "invalid runId" }));
    }

    let cancel = Cancel::new();
    state.runs.lock().unwrap_or_else(|e| e.into_inner()).insert(run_id.clone(), cancel.clone());

    // 进度按 runId 推送；同一百分比不重复发，减轻 IPC 压力
    let last = Mutex::new(-1i64);
    let emit_app = app.clone();
    let rid = run_id.clone();
    let progress = move |pct: f64, msg: &str| {
        let p = pct.round() as i64;
        let mut l = last.lock().unwrap_or_else(|e| e.into_inner());
        if p != *l || p == 0 || p == 100 {
            *l = p;
            let _ = emit_app.emit("task-progress", json!({ "runId": rid, "progress": p, "message": msg }));
        }
    };

    let result = run_kind(&state.ff, &kind, &input, &out, &options, &cancel, &progress).await;
    state.runs.lock().unwrap_or_else(|e| e.into_inner()).remove(&run_id);
    Ok(match result {
        // 附上产物目录（可能带哈希后缀），批量列表的「文件夹」按钮直接用它
        Ok(mut v) => {
            if v["success"] == true {
                if let Ok(dir) = media::job_dir(&out, &input) {
                    v["jobDir"] = json!(dir);
                }
            }
            v
        }
        Err(e) => fail(e),
    })
}


async fn run_kind(ff: &Ff, kind: &str, input: &Path, out: &Path, options: &Value, cancel: &Cancel, progress: tasks::Progress<'_>) -> Result<Value, FfError> {
    let meta = ff.probe(input).await?;
    let info = media::media_info(&meta);
    // 审计 P2-6：目录创建失败也走统一的错误返回，不再变成未捕获的 IPC 拒绝
    let job = || media::job_dir(out, input);
    match kind {
        "audio" => tasks::extract_audio(ff, input, job, &info, options, cancel, progress).await,
        "frames" => tasks::extract_frames(ff, input, &job()?, &info, options, cancel, progress).await,
        "sprite" => tasks::generate_sprite(ff, input, &job()?, &info, options, cancel, progress).await,
        "preview" => preview::generate_preview(ff, input, &job()?, &info, options, cancel, progress).await,
        _ => Err(FfError::msg(format!("未知任务: {kind}"))),
    }
}

#[tauri::command]
pub fn cancel_task(state: State<'_, AppState>, run_id: String) {
    if let Some(c) = state.runs.lock().unwrap_or_else(|e| e.into_inner()).get(&run_id) {
        c.cancel();
    }
}

/// 任意时间点抓一帧：画面预览（jpg，缩小）或截帧（png，原尺寸）。返回原始字节，不走 base64。
#[tauri::command]
pub async fn grab_frame(state: State<'_, AppState>, path: String, time: f64, max_width: i64, format: String) -> Result<Response, String> {
    let input = existing_file(&path)?;
    let fmt = if format == "jpg" { "jpg" } else { "png" };
    let t = if time.is_finite() { time.max(0.0) } else { 0.0 };
    preview::grab_frame(&state.ff, &input, t, max_width.clamp(0, 7680), fmt).await.map(Response::new).map_err(|e| e.message)
}

// ---------------------------------------------------------------- 截帧导出

/// 开始一次导出：确定目录与起始序号（接着已有 frame_xxxx 编号，多次导出不覆盖）
#[tauri::command]
pub fn export_begin(state: State<'_, AppState>, input_path: String, output_dir: String) -> Result<Value, String> {
    let input = existing_file(&input_path)?;
    let out = ensure_output_dir(&output_dir)?;
    let dir = media::job_dir(&out, &input).map_err(|e| e.to_string())?;
    let mut start = 0u32;
    for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if let Some(n) = name.strip_prefix("frame_").and_then(|r| r.split('.').next()).and_then(|n| n.parse::<u32>().ok()) {
            start = start.max(n);
        }
    }
    let token = fastrand::u32(1..);
    state.exports.lock().unwrap_or_else(|e| e.into_inner()).insert(token, (dir.clone(), start));
    Ok(json!({ "token": token, "dir": dir }))
}

/// 写入一帧：请求体是图片原始字节，头里只带 token 与格式；文件名由这里决定（审计 S2/S5）
#[tauri::command]
pub fn export_frame(state: State<'_, AppState>, request: Request<'_>) -> Result<Value, String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("需要二进制数据".into()) };
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let token: u32 = header("x-token").parse().map_err(|_| "invalid token")?;
    let format = header("x-format");
    let ok = match format.as_str() {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "webp" => bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    };
    if !ok {
        return Err("图片格式不符".into());
    }
    let mut map = state.exports.lock().unwrap_or_else(|e| e.into_inner());
    let (dir, next) = map.get_mut(&token).ok_or("导出会话已失效")?;
    *next += 1;
    let path = dir.join(format!("frame_{:04}.{format}", *next));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(json!({ "path": path, "size": bytes.len() }))
}

#[tauri::command]
pub fn export_end(state: State<'_, AppState>, token: u32) {
    state.exports.lock().unwrap_or_else(|e| e.into_inner()).remove(&token);
}

// ---------------------------------------------------------------- 文件与外部

const OPENABLE: &[&str] = &["mp4", "gif", "webp", "png", "jpg", "jpeg", "mp3", "ogg", "vtt"];

/// 只允许打开本工具会生成的媒体类型（审计 S4：不能借此启动 .exe/.bat）；返回真实结果（审计 F15）
#[tauri::command]
pub fn open_path(app: AppHandle, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !p.is_file() || !OPENABLE.contains(&ext.as_str()) {
        return Err("不支持打开该文件".into());
    }
    app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())
}

/// 文件 → 在资源管理器中定位；文件夹 → 直接打开该文件夹（审计 Q-03）
#[tauri::command]
pub fn reveal_path(app: AppHandle, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if p.is_dir() {
        app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())
    } else if p.is_file() {
        app.opener().reveal_item_in_dir(p).map_err(|e| e.to_string())
    } else {
        Err("路径不存在".into())
    }
}

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return Err("invalid url".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

const VIDEO_EXTS: &[&str] = &["mp4", "mkv", "avi", "mov", "webm", "flv", "wmv", "ts", "mts", "m2ts", "m4v", "mpg", "mpeg", "3gp"];

/// 对话框标题与筛选名由前端按当前语言传入（审计 P2-12）
#[tauri::command]
pub async fn pick_files(app: AppHandle, title: String, filter_name: String, all_name: String, multiple: bool) -> Result<Vec<String>, ()> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let dlg = app.dialog().file().set_title(title).add_filter(filter_name, VIDEO_EXTS).add_filter(all_name, &["*"]);
    if multiple {
        dlg.pick_files(move |r| {
            let _ = tx.send(r.unwrap_or_default());
        });
    } else {
        dlg.pick_file(move |r| {
            let _ = tx.send(r.into_iter().collect());
        });
    }
    let files = rx.await.unwrap_or_default();
    Ok(files.into_iter().filter_map(|f| f.into_path().ok()).map(|p| p.to_string_lossy().to_string()).collect())
}

#[tauri::command]
pub async fn pick_directory(app: AppHandle, title: String) -> Result<Option<String>, ()> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_title(title).pick_folder(move |r| {
        let _ = tx.send(r);
    });
    Ok(rx.await.ok().flatten().and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().to_string()))
}

// ---------------------------------------------------------------- 设置

#[tauri::command]
pub fn load_settings(state: State<'_, AppState>) -> Value {
    state.settings.load()
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: Value) -> bool {
    state.settings.save(settings)
}
