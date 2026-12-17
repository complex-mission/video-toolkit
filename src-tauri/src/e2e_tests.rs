//! 端到端测试：用 ffmpeg 合成素材，跑真实任务，校验产物。
//! 找不到可运行的 ffmpeg 时自动跳过（CI 的单元测试阶段不依赖 ffmpeg）。

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

use crate::ff::{Cancel, Ff};
use crate::{media, preview, tasks};

fn ff() -> Option<Ff> {
    let ff = Ff::locate(None);
    let ok = std::process::Command::new(&ff.ffmpeg).arg("-version").output().map(|o| o.status.success()).unwrap_or(false);
    if ok { Some(ff) } else { eprintln!("ffmpeg 不可用，跳过端到端测试"); None }
}

fn sh(ff: &Ff, args: &[&str]) {
    let st = std::process::Command::new(&ff.ffmpeg).args(["-hide_banner", "-loglevel", "error", "-y"]).args(args).status().unwrap();
    assert!(st.success(), "ffmpeg {args:?}");
}

/// 12 秒、1280x720、yuv422p（High 4:2:2）、两条音轨（eng/chi）的 MKV，文件名含 ' 和 #
fn sample(ff: &Ff, dir: &Path) -> PathBuf {
    let sub = dir.join("a'b #c");
    std::fs::create_dir_all(&sub).unwrap();
    let out = sub.join("q'uote#.mkv");
    sh(ff, &[
        "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=12",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=12",
        "-f", "lavfi", "-i", "sine=frequency=880:duration=12",
        "-map", "0:v", "-map", "1:a", "-map", "2:a",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv422p",
        "-c:a", "aac", "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=chi",
        out.to_str().unwrap(),
    ]);
    out
}

fn probe_json(ff: &Ff, file: &Path) -> Value {
    let o = std::process::Command::new(&ff.ffprobe)
        .args(["-v", "error", "-print_format", "json", "-show_streams", "-show_format"])
        .arg(file)
        .output()
        .unwrap();
    serde_json::from_slice(&o.stdout).unwrap()
}

fn stream<'a>(v: &'a Value, kind: &str) -> &'a Value {
    v["streams"].as_array().unwrap().iter().find(|s| s["codec_type"] == kind).unwrap_or(&Value::Null)
}

fn noop(_: f64, _: &str) {}

fn tmp_dir() -> tempfile::TempDir {
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target").join("e2e");
    std::fs::create_dir_all(&base).unwrap();
    tempfile::tempdir_in(base).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn full_pipeline() {
    let Some(ff) = ff() else { return };
    let tmp = tmp_dir();
    let input = sample(&ff, tmp.path());
    let out = tmp.path().join("out");
    std::fs::create_dir_all(&out).unwrap();

    let info = media::media_info(&ff.probe(&input).await.unwrap());
    assert_eq!(info.audio_tracks.len(), 2);
    assert!((info.duration.unwrap() - 12.0).abs() < 0.2);
    let job = media::job_dir(&out, &input).unwrap();
    let c = Cancel::new();

    // 间隔截帧：5 秒 → 0/5/10 共 3 帧；改 10 秒重跑 → 2 帧，旧文件不残留（审计 P2-1）
    let r = tasks::extract_frames(&ff, &input, &job, &info, &json!({ "interval": 5, "format": "jpg", "quality": 0, "height": 360 }), &c, &noop).await.unwrap();
    assert_eq!(r["count"], 3, "{r}");
    let r = tasks::extract_frames(&ff, &input, &job, &info, &json!({ "interval": 10, "format": "jpg" }), &c, &noop).await.unwrap();
    assert_eq!(r["count"], 2, "{r}");
    assert_eq!(std::fs::read_dir(job.join("frames")).unwrap().count(), 2);

    // 音频：两条音轨分别导出；非法码率回退到默认（审计 F5）
    let r = tasks::extract_audio(&ff, &input, || Ok(job.clone()), &info, &json!({ "codec": "mp3", "bitrate": "" }), &c, &noop).await.unwrap();
    assert_eq!(r["count"], 2, "{r}");
    assert!(job.join("audio_t1_eng.mp3").is_file() && job.join("audio_t2_chi.mp3").is_file());
    let r = tasks::extract_audio(&ff, &input, || Ok(job.clone()), &info, &json!({ "codec": "opus", "bitrate": "999k", "tracks": [1] }), &c, &noop).await.unwrap();
    assert_eq!(r["outputPath"].as_str().unwrap(), job.join("audio_t2_chi.ogg").to_str().unwrap());

    // 雪碧图 + VTT
    let r = tasks::generate_sprite(&ff, &input, &job, &info, &json!({ "interval": 2, "width": 160, "cols": 4 }), &c, &noop).await.unwrap();
    assert_eq!(r["thumbCount"], 6, "{r}");
    let vtt = std::fs::read_to_string(job.join("sprite.vtt")).unwrap();
    assert_eq!(vtt.matches("-->").count(), 6);
    assert!(vtt.contains("sprite.webp#xywh=160,90,160,90"));
    assert!(!job.read_dir().unwrap().any(|e| e.unwrap().file_name().to_string_lossy().starts_with(".sprite_")), "临时目录已清理");

    // 预览：奇数宽度 + 4:2:2 源 + H.265 + 音频 → 640 宽、yuv420p、hvc1、AAC（审计 P1-3/P0-2/C-03）
    let r = preview::generate_preview(&ff, &input, &job, &info, &json!({ "width": 641, "codec": "h265", "format": "mp4", "clips": 3, "clipDuration": 1, "includeAudio": true }), &c, &noop).await.unwrap();
    assert!(r["success"].as_bool().unwrap(), "{r}");
    let pj = probe_json(&ff, &job.join("preview.mp4"));
    let v = stream(&pj, "video");
    assert_eq!(v["codec_name"], "hevc");
    assert_eq!(v["codec_tag_string"], "hvc1");
    assert_eq!(v["pix_fmt"], "yuv420p");
    assert_eq!(v["width"], 640);
    assert_eq!(stream(&pj, "audio")["codec_name"], "aac");

    // H.264 预览：High profile、4:2:0
    preview::generate_preview(&ff, &input, &job, &info, &json!({ "width": 480, "codec": "h264", "clips": 2 }), &c, &noop).await.unwrap();
    let v = probe_json(&ff, &job.join("preview.mp4"));
    assert_eq!(stream(&v, "video")["profile"], "High");

    for fmt in ["gif", "webp"] {
        let r = preview::generate_preview(&ff, &input, &job, &info, &json!({ "width": 320, "format": fmt, "clips": 2, "fps": 10 }), &c, &noop).await.unwrap();
        assert!(job.join(format!("preview.{fmt}")).is_file(), "{fmt}: {r}");
    }

    // 抓帧（单引号/井号路径）
    let png = preview::grab_frame(&ff, &input, 3.0, 0, "png").await.unwrap();
    assert!(png.starts_with(b"\x89PNG"));
    let jpg = preview::grab_frame(&ff, &input, 3.0, 480, "jpg").await.unwrap();
    assert!(jpg.starts_with(&[0xFF, 0xD8]));
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_cleans_up() {
    let Some(ff) = ff() else { return };
    let tmp = tmp_dir();
    let input = tmp.path().join("long.mp4");
    sh(&ff, &["-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30:duration=120", "-c:v", "libx264", "-preset", "ultrafast", input.to_str().unwrap()]);
    let info = media::media_info(&ff.probe(&input).await.unwrap());
    let job = media::job_dir(tmp.path(), &input).unwrap();
    let c = Cancel::new();
    let c2 = c.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(800)).await;
        c2.cancel();
    });
    let t0 = std::time::Instant::now();
    let r = preview::generate_preview(&ff, &input, &job, &info, &json!({ "width": 1920, "codec": "h265", "clips": 20, "clipDuration": 5 }), &c, &noop).await;
    assert!(r.unwrap_err().cancelled);
    assert!(t0.elapsed() < Duration::from_secs(10), "取消应及时生效");
    let left: Vec<_> = std::fs::read_dir(&job).unwrap().map(|e| e.unwrap().file_name()).filter(|n| n != ".vtk-source").collect();
    assert!(left.is_empty(), "取消后不应残留文件: {left:?}");

    // 截帧任务同样可取消（审计 F1）
    let c = Cancel::new();
    let c2 = c.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(500)).await;
        c2.cancel();
    });
    let r = tasks::extract_frames(&ff, &input, &job, &info, &json!({ "interval": 0.1, "format": "png" }), &c, &noop).await;
    assert!(r.unwrap_err().cancelled);
    assert_eq!(std::fs::read_dir(job.join("frames")).unwrap().count(), 0);
}
