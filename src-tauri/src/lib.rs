mod commands;
mod ff;
mod media;
mod preview;
mod settings;
mod tasks;
#[cfg(test)]
mod e2e_tests;

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::webview::PageLoadEvent;
use tauri::{Manager, RunEvent, WebviewWindowBuilder};

use commands::AppState;

pub fn run() {
    let app = tauri::Builder::default()
        // 单实例：再次启动时只把已有窗口调到前台（审计 P2-17）
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            // 1.x（Electron）的 userData 目录：%APPDATA%/video-toolkit
            let legacy = app.path().config_dir().ok().map(|d| d.join("video-toolkit"));
            let ff = ff::Ff::locate(app.path().resource_dir().ok());
            app.manage(AppState {
                ff,
                settings: settings::Settings::new(&config_dir, legacy),
                runs: Mutex::new(HashMap::new()),
                hw: tokio::sync::OnceCell::new(),
                exports: Mutex::new(HashMap::new()),
            });

            // 窗口在这里创建，以便挂上导航拦截：页面只能停留在应用自身（审计 P2-16）
            let conf = app.config().app.windows.first().cloned().expect("main window config");
            WebviewWindowBuilder::from_config(app.handle(), &conf)
                .map_err(|e| format!("window config: {e}"))?
                .on_navigation(|url| {
                    let host = url.host_str().unwrap_or("");
                    url.scheme() == "tauri" || host == "tauri.localhost" || (cfg!(debug_assertions) && matches!(host, "localhost" | "127.0.0.1"))
                })
                // 页面不能自行弹出新窗口；外部链接统一走 open_external 用系统浏览器打开（审计 S7）
                .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Deny)
                .on_page_load(|w, payload| {
                    if payload.event() == PageLoadEvent::Finished {
                        let _ = w.show();
                    }
                })
                .build()
                .map_err(|e| format!("create window: {e}"))?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::ffmpeg_status,
            commands::get_hw_encoders,
            commands::probe_video,
            commands::run_task,
            commands::cancel_task,
            commands::grab_frame,
            commands::export_begin,
            commands::export_frame,
            commands::export_end,
            commands::open_path,
            commands::reveal_path,
            commands::open_external,
            commands::pick_files,
            commands::pick_directory,
            commands::load_settings,
            commands::save_settings,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| {
        // 退出前取消所有任务，并给它们一点时间清理临时目录（审计 P2-17）
        if let RunEvent::Exit = event {
            let state = handle.state::<AppState>();
            state.cancel_all();
            let t0 = Instant::now();
            while state.running() > 0 && t0.elapsed() < Duration::from_millis(1500) {
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    });
}
