//! 纯函数：参数校验/钳制、探测结果整理、路径与文本格式。无 IO 副作用（job_dir 除外），便于单元测试。

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

// ---------------------------------------------------------------- 数值与枚举

/// 把任意 JSON 值读成有限的 f64，失败给默认值
pub fn num(v: &Value, key: &str, default: f64) -> f64 {
    let x = match v.get(key) {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
        _ => None,
    };
    match x {
        Some(x) if x.is_finite() => x,
        _ => default,
    }
}

pub fn clamp(x: f64, lo: f64, hi: f64) -> f64 {
    x.max(lo).min(hi)
}

/// 取整并钳制到 [lo, hi]
pub fn int_in(v: &Value, key: &str, default: i64, lo: i64, hi: i64) -> i64 {
    (num(v, key, default as f64).round() as i64).clamp(lo, hi)
}

/// 偶数宽度：H.264/H.265 + 4:2:0 要求宽高为偶数（审计 P1-3）
pub fn even(x: i64) -> i64 {
    let e = x - (x % 2);
    e.max(2)
}

pub fn boolean(v: &Value, key: &str, default: bool) -> bool {
    v.get(key).and_then(Value::as_bool).unwrap_or(default)
}

/// 白名单枚举：不在名单里就回退到第一个（默认值）
pub fn pick<'a>(v: &Value, key: &str, allowed: &[&'a str]) -> &'a str {
    let s = v.get(key).and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
    allowed.iter().find(|a| **a == s).copied().unwrap_or(allowed[0])
}

// ---------------------------------------------------------------- 图片质量参数

pub const IMAGE_FORMATS: &[&str] = &["png", "jpg", "webp"];

/// 图片编码参数。quality 0..100（越大越好）。
pub fn image_opts(format: &str, quality: Option<f64>) -> Vec<String> {
    let q = quality.map(|q| clamp(q, 0.0, 100.0));
    match (format, q) {
        // mjpeg 的 qscale 有效范围 1..31（越小越好）；先算再钳制（审计 F18）
        ("jpg", Some(q)) => vec!["-q:v".into(), (((100.0 - q) / 100.0 * 30.0).round() as i64 + 1).clamp(1, 31).to_string()],
        ("jpg", None) => vec!["-q:v".into(), "3".into()],
        ("webp", q) => vec!["-c:v".into(), "libwebp".into(), "-quality".into(), (q.unwrap_or(80.0).round() as i64).to_string()],
        ("png", Some(q)) => vec!["-compression_level".into(), (((100.0 - q) / 100.0 * 9.0).round() as i64).clamp(0, 9).to_string()],
        _ => vec![],
    }
}

// ---------------------------------------------------------------- 探测结果

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VideoStream {
    pub codec: String,
    /// 显示尺寸（已按旋转元数据交换宽高）
    pub width: i64,
    pub height: i64,
    pub coded_width: i64,
    pub coded_height: i64,
    pub rotation: i64,
    pub fps: f64,
    pub pix_fmt: String,
    /// 视频轨自身时长（MKV 在 tags.DURATION）。容器时长取各轨最长者，
    /// AAC 等音轨常比画面长几十毫秒，按画面截帧时应以此为准
    pub duration: Option<f64>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrack {
    /// 第几条音轨（0 基），对应 -map 0:a:<index>
    pub index: usize,
    /// 容器内绝对流号，仅展示用
    pub stream_index: i64,
    pub codec: String,
    pub channels: i64,
    pub channel_layout: String,
    pub sample_rate: i64,
    pub bitrate: i64,
    pub language: String,
    pub title: String,
    pub is_default: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FirstAudio {
    pub codec: String,
    pub sample_rate: i64,
    pub channels: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    /// 探测不到时为 None（审计 A3：不再传 NaN）
    pub duration: Option<f64>,
    pub size: i64,
    pub bitrate: i64,
    pub format: String,
    pub video: Option<VideoStream>,
    pub audio: Option<FirstAudio>,
    pub audio_tracks: Vec<AudioTrack>,
}

fn as_i64(v: Option<&Value>) -> i64 {
    match v {
        Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)).unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<f64>().map(|f| f as i64).unwrap_or(0),
        _ => 0,
    }
}

fn as_f64(v: Option<&Value>) -> Option<f64> {
    let x = match v {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
        _ => None,
    }?;
    if x.is_finite() { Some(x) } else { None }
}

fn as_str(v: Option<&Value>) -> String {
    v.and_then(Value::as_str).unwrap_or("").to_string()
}

/// "30000/1001" → 29.97；不用 eval
pub fn parse_frame_rate(s: &str) -> f64 {
    let s = s.trim();
    if let Some((a, b)) = s.split_once('/') {
        let (a, b) = (a.trim().parse::<f64>().unwrap_or(0.0), b.trim().parse::<f64>().unwrap_or(0.0));
        return if b > 0.0 { a / b } else { 0.0 };
    }
    s.parse::<f64>().unwrap_or(0.0)
}

/// 读取 tag（不同容器大小写不一，MKV 常见全大写）
fn tag(stream: &Value, name: &str) -> String {
    stream
        .get("tags")
        .and_then(Value::as_object)
        .and_then(|m| m.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

/// "00:00:12.000000000" → 12.0
fn parse_hms(s: &str) -> Option<f64> {
    let mut total = 0.0;
    for part in s.trim().split(':') {
        total = total * 60.0 + part.trim().parse::<f64>().ok()?;
    }
    if total.is_finite() && total > 0.0 { Some(total) } else { None }
}

/// 旋转角度：新版 ffprobe 放在 side_data_list[].rotation，旧文件可能是 tags.rotate
pub fn rotation(stream: &Value) -> i64 {
    if let Some(list) = stream.get("side_data_list").and_then(Value::as_array) {
        for sd in list {
            if let Some(r) = as_f64(sd.get("rotation")) {
                return r.round() as i64;
            }
        }
    }
    tag(stream, "rotate").parse::<f64>().map(|r| r.round() as i64).unwrap_or(0)
}

pub fn media_info(meta: &Value) -> MediaInfo {
    let empty = vec![];
    let streams = meta.get("streams").and_then(Value::as_array).unwrap_or(&empty);
    let fmt = meta.get("format").cloned().unwrap_or(Value::Null);

    let video = streams
        .iter()
        // 封面图（attached_pic）不是视频轨
        .find(|s| as_str(s.get("codec_type")) == "video" && as_i64(s.get("disposition").and_then(|d| d.get("attached_pic"))) == 0)
        .map(|s| {
            let cw = as_i64(s.get("width"));
            let ch = as_i64(s.get("height"));
            let rot = rotation(s);
            // 审计 A1：竖屏手机视频编码为横向 + 旋转元数据，显示尺寸需交换
            let swap = rot.rem_euclid(180) == 90;
            let fps = {
                let r = parse_frame_rate(&as_str(s.get("avg_frame_rate")));
                if r > 0.0 && r < 1000.0 { r } else { parse_frame_rate(&as_str(s.get("r_frame_rate"))) }
            };
            VideoStream {
                codec: as_str(s.get("codec_name")),
                width: if swap { ch } else { cw },
                height: if swap { cw } else { ch },
                coded_width: cw,
                coded_height: ch,
                rotation: rot,
                fps,
                pix_fmt: as_str(s.get("pix_fmt")),
                duration: as_f64(s.get("duration")).filter(|d| *d > 0.0).or_else(|| parse_hms(&tag(s, "DURATION"))),
            }
        });

    let audio_tracks: Vec<AudioTrack> = streams
        .iter()
        .filter(|s| as_str(s.get("codec_type")) == "audio")
        .enumerate()
        .map(|(i, s)| AudioTrack {
            index: i,
            stream_index: as_i64(s.get("index")),
            codec: as_str(s.get("codec_name")),
            channels: as_i64(s.get("channels")),
            channel_layout: as_str(s.get("channel_layout")),
            sample_rate: as_i64(s.get("sample_rate")),
            bitrate: as_i64(s.get("bit_rate")),
            language: tag(s, "language"),
            title: tag(s, "title"),
            is_default: as_i64(s.get("disposition").and_then(|d| d.get("default"))) != 0,
        })
        .collect();

    let audio = audio_tracks.first().map(|a| FirstAudio { codec: a.codec.clone(), sample_rate: a.sample_rate, channels: a.channels });

    let duration = as_f64(fmt.get("duration")).filter(|d| *d > 0.0);
    MediaInfo {
        duration,
        size: as_i64(fmt.get("size")),
        bitrate: as_i64(fmt.get("bit_rate")),
        format: as_str(fmt.get("format_name")),
        video,
        audio,
        audio_tracks,
    }
}

// ---------------------------------------------------------------- 文本格式

/// WebVTT 时间戳：先整数化为毫秒再拆分，杜绝 "00:00:01.1000"（审计 F17/A-01）
pub fn vtt_time(seconds: f64) -> String {
    let total = (seconds.max(0.0) * 1000.0).round() as u64;
    let (h, rem) = (total / 3_600_000, total % 3_600_000);
    let (m, rem) = (rem / 60_000, rem % 60_000);
    let (s, ms) = (rem / 1000, rem % 1000);
    format!("{h:02}:{m:02}:{s:02}.{ms:03}")
}

/// ffconcat 清单中的路径：单引号按规范写成 '\''（审计 F16/P2-7）
pub fn concat_entry(path: &str) -> String {
    format!("file '{}'", path.replace('\'', "'\\''"))
}

/// 数字 + 秒数格式（ffmpeg -ss/-t 用），避免科学计数法
pub fn secs(x: f64) -> String {
    format!("{:.3}", x.max(0.0))
}

// ---------------------------------------------------------------- 输出目录

const MARKER: &str = ".vtk-source";

fn stable_hash(s: &str) -> u64 {
    // FNV-1a：跨版本稳定（std 的 DefaultHasher 不保证）
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

/// Windows 不允许的文件名字符与结尾的点/空格
pub fn sanitize_name(name: &str) -> String {
    let s: String = name.chars().map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '_' } else { c }).collect();
    let s = s.trim_end_matches(['.', ' ']).to_string();
    if s.is_empty() { "video".into() } else { s }
}

/// 产物目录：<输出目录>/<视频文件名>。目录里放一个标记文件记录来源；
/// 不同路径下的同名视频（A\v.mp4 与 B\v.mp4）会改用 <文件名>_<路径哈希>，互不覆盖（审计 F11/P2-4）。
pub fn job_dir(output_dir: &Path, input: &Path) -> std::io::Result<PathBuf> {
    let stem = input.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let base = sanitize_name(&stem);
    let src = input.to_string_lossy().to_string();
    let key = if cfg!(windows) { src.to_lowercase() } else { src.clone() };

    let candidates = [base.clone(), format!("{base}_{:08x}", stable_hash(&key) as u32)];
    for (i, name) in candidates.iter().enumerate() {
        let dir = output_dir.join(name);
        let marker = dir.join(MARKER);
        if !dir.exists() {
            std::fs::create_dir_all(&dir)?;
            let _ = std::fs::write(&marker, &src);
            return Ok(dir);
        }
        match std::fs::read_to_string(&marker) {
            Ok(owner) => {
                let owner_key = if cfg!(windows) { owner.trim().to_lowercase() } else { owner.trim().to_string() };
                if owner_key == key {
                    return Ok(dir);
                }
            }
            // 旧版本生成的目录没有标记：认领它（与 1.x 行为一致）
            Err(_) if i == 0 => {
                let _ = std::fs::write(&marker, &src);
                return Ok(dir);
            }
            Err(_) => return Ok(dir),
        }
    }
    // 两个候选都被其它来源占用（哈希碰撞，几乎不可能）
    let dir = output_dir.join(format!("{base}_{:016x}", stable_hash(&key)));
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// 本次任务专用的临时目录名（审计 P2-3：不同任务互不踩踏）
pub fn run_tmp(job: &Path, prefix: &str) -> PathBuf {
    job.join(format!(".{prefix}_{:08x}", fastrand::u32(..)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn vtt_time_never_has_four_digit_ms() {
        assert_eq!(vtt_time(1.9996), "00:00:02.000");
        assert_eq!(vtt_time(2.9996), "00:00:03.000");
        assert_eq!(vtt_time(3725.5), "01:02:05.500");
        assert_eq!(vtt_time(-1.0), "00:00:00.000");
    }

    #[test]
    fn concat_escapes_quotes() {
        assert_eq!(concat_entry("a'b.ts"), "file 'a'\\''b.ts'");
    }

    #[test]
    fn jpg_qscale_is_clamped() {
        assert_eq!(image_opts("jpg", Some(0.0)), vec!["-q:v", "31"]);
        assert_eq!(image_opts("jpg", Some(100.0)), vec!["-q:v", "1"]);
        assert_eq!(image_opts("jpg", Some(-50.0)), vec!["-q:v", "31"]);
    }

    #[test]
    fn even_width() {
        assert_eq!(even(641), 640);
        assert_eq!(even(640), 640);
        assert_eq!(even(1), 2);
    }

    #[test]
    fn pick_falls_back_to_default() {
        let v = json!({ "format": "../../evil", "codec": "OPUS" });
        assert_eq!(pick(&v, "format", IMAGE_FORMATS), "png");
        assert_eq!(pick(&v, "codec", &["mp3", "opus"]), "opus");
    }

    #[test]
    fn num_rejects_injection() {
        let v = json!({ "width": "640,movie=x", "n": 12 });
        assert_eq!(num(&v, "width", 640.0), 640.0);
        assert_eq!(int_in(&v, "n", 1, 1, 10), 10);
    }

    #[test]
    fn rotation_swaps_dimensions() {
        let meta = json!({
            "streams": [{ "codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080,
                "avg_frame_rate": "30000/1001", "side_data_list": [{ "rotation": -90 }] }],
            "format": { "duration": "12.5" }
        });
        let info = media_info(&meta);
        let v = info.video.unwrap();
        assert_eq!((v.width, v.height), (1080, 1920));
        assert!((v.fps - 29.97).abs() < 0.01);
        assert_eq!(info.duration, Some(12.5));
    }

    #[test]
    fn video_duration_from_mkv_tag() {
        let info = media_info(&json!({
            "streams": [{ "codec_type": "video", "width": 2, "height": 2, "tags": { "DURATION": "00:01:02.500000000" } }],
            "format": { "duration": "62.523" }
        }));
        assert_eq!(info.video.unwrap().duration, Some(62.5));
        assert_eq!(parse_hms("bad"), None);
    }

    #[test]
    fn missing_duration_is_none() {
        let info = media_info(&json!({ "streams": [], "format": {} }));
        assert!(info.duration.is_none());
        assert!(info.video.is_none());
    }

    #[test]
    fn same_name_videos_get_separate_dirs() {
        let out = tempfile::tempdir().unwrap();
        let a = job_dir(out.path(), Path::new("C:/A/video.mp4")).unwrap();
        let b = job_dir(out.path(), Path::new("C:/B/video.mp4")).unwrap();
        let a2 = job_dir(out.path(), Path::new("C:/A/video.mp4")).unwrap();
        assert_ne!(a, b);
        assert_eq!(a, a2);
        assert!(a.ends_with("video"));
    }

    #[test]
    fn sanitize_strips_reserved() {
        assert_eq!(sanitize_name("a:b?. "), "a_b_");
        assert_eq!(sanitize_name("..."), "video");
    }
}
