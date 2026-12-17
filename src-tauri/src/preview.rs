//! 预览视频（多片段拼接，MP4/GIF/WebP）、硬件编码器探测、任意时间点抓帧。

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

use crate::ff::{Cancel, Ff, FfError};
use crate::media::{self, MediaInfo};
use crate::tasks::Progress;

fn p(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

pub struct Encoder {
    pub name: &'static str,
    pub opts: &'static [&'static str],
    /// 送入编码器前的像素格式：一律 8-bit 4:2:0，保证浏览器/手机能播（审计 P1-3/C-04）
    pub pix_fmt: &'static str,
    pub hevc: bool,
}

pub const CODECS: &[&str] = &["h264", "h265", "h264_nvenc", "hevc_nvenc", "h264_qsv", "hevc_qsv", "h264_amf", "hevc_amf"];

pub fn encoder(codec: &str) -> Encoder {
    match codec {
        "h265" => Encoder { name: "libx265", opts: &["-crf", "28", "-preset", "fast"], pix_fmt: "yuv420p", hevc: true },
        "h264_nvenc" => Encoder { name: "h264_nvenc", opts: &["-rc", "vbr", "-cq", "23", "-preset", "p5"], pix_fmt: "yuv420p", hevc: false },
        "hevc_nvenc" => Encoder { name: "hevc_nvenc", opts: &["-rc", "vbr", "-cq", "28", "-preset", "p5"], pix_fmt: "yuv420p", hevc: true },
        "h264_qsv" => Encoder { name: "h264_qsv", opts: &["-global_quality", "23"], pix_fmt: "nv12", hevc: false },
        "hevc_qsv" => Encoder { name: "hevc_qsv", opts: &["-global_quality", "28"], pix_fmt: "nv12", hevc: true },
        "h264_amf" => Encoder { name: "h264_amf", opts: &["-rc", "cqp", "-qp_i", "23", "-qp_p", "23"], pix_fmt: "yuv420p", hevc: false },
        "hevc_amf" => Encoder { name: "hevc_amf", opts: &["-rc", "cqp", "-qp_i", "28", "-qp_p", "28"], pix_fmt: "yuv420p", hevc: true },
        _ => Encoder { name: "libx264", opts: &["-crf", "23", "-preset", "fast", "-profile:v", "high"], pix_fmt: "yuv420p", hevc: false },
    }
}

/// 预览参数：全部在这里校验钳制（审计 S1/P2-10）
#[derive(Debug, Clone)]
pub struct PreviewOpts {
    pub width: i64,
    pub codec: &'static str,
    pub format: &'static str,
    pub fps: f64,
    pub gif_colors: i64,
    pub webp_quality: i64,
    pub clips: i64,
    pub clip_duration: f64,
    pub random: bool,
    pub include_audio: bool,
}

impl PreviewOpts {
    pub fn from(v: &Value) -> Self {
        let fps = media::num(v, "fps", 0.0);
        let format = media::pick(v, "format", &["mp4", "gif", "webp"]);
        Self {
            width: media::even(media::int_in(v, "width", 640, 160, 3840)),
            codec: media::pick(v, "codec", CODECS),
            format,
            fps: if fps > 0.0 { media::clamp(fps, 1.0, 120.0) } else { 0.0 },
            gif_colors: media::int_in(v, "gifColors", 256, 2, 256),
            webp_quality: media::int_in(v, "webpQuality", 70, 0, 100),
            clips: media::int_in(v, "clips", 5, 1, 100),
            clip_duration: media::clamp(media::num(v, "clipDuration", 1.0), 0.2, 600.0),
            random: media::boolean(v, "random", true),
            // 动图没有音轨
            include_audio: format == "mp4" && media::boolean(v, "includeAudio", false),
        }
    }

    pub fn ext(&self) -> &'static str {
        self.format
    }
}

/// 片段起点：把视频均分为 n 段，每段放一个片段（可随机偏移、随机顺序）。
/// 返回 None 表示连一个完整片段都放不下 → 整段转码。
pub fn time_points(duration: Option<f64>, o: &PreviewOpts) -> Option<Vec<f64>> {
    let d = duration.filter(|d| *d > 0.0)?;
    let max_fit = (d / o.clip_duration).floor() as i64;
    if max_fit < 1 {
        return None;
    }
    let n = o.clips.min(max_fit);
    let bin = d / n as f64;
    let mut pts: Vec<f64> = (0..n)
        .map(|i| {
            let off = if o.random { fastrand::f64() * (bin - o.clip_duration).max(0.0) } else { 0.0 };
            ((i as f64 * bin + off) * 10.0).round() / 10.0
        })
        .collect();
    if o.random {
        fastrand::shuffle(&mut pts);
    }
    Some(pts)
}

pub async fn generate_preview(ff: &Ff, input: &Path, job: &Path, info: &MediaInfo, opts: &Value, cancel: &Cancel, progress: Progress<'_>) -> Result<Value, FfError> {
    if info.video.is_none() {
        return Err(FfError::msg("没有视频轨"));
    }
    let o = PreviewOpts::from(opts);
    let out = job.join(format!("preview.{}", o.ext()));
    let tmp = media::run_tmp(job, "preview");
    std::fs::create_dir_all(&tmp)?;
    let r = preview_inner(ff, input, &out, &tmp, info, &o, cancel, progress).await;
    let _ = std::fs::remove_dir_all(&tmp);
    match r {
        Ok(()) => {
            let size = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
            progress(100.0, "预览生成完成");
            Ok(json!({ "success": true, "outputPath": p(&out), "size": size }))
        }
        Err(e) => {
            // 审计 F-11：失败/取消都不留半成品
            let _ = std::fs::remove_file(&out);
            Err(e)
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn preview_inner(ff: &Ff, input: &Path, out: &Path, tmp: &Path, info: &MediaInfo, o: &PreviewOpts, cancel: &Cancel, progress: Progress<'_>) -> Result<(), FfError> {
    let points = time_points(info.duration, o);
    let whole = points.is_none();
    let points = points.unwrap_or_else(|| vec![0.0]);

    // 动图的中间片段用高质量 x264，最终再转 GIF/WebP；MP4 直接用所选编码器
    let enc = if o.format == "mp4" { encoder(o.codec) } else { encoder("h264") };
    let mut vf = format!("yadif=deint=interlaced,scale={}:-2", o.width);
    if o.fps > 0.0 {
        vf.push_str(&format!(",fps={}", o.fps));
    }
    vf.push_str(&format!(",format={}", enc.pix_fmt));

    progress(0.0, &format!("开始生成预览 ({})...", o.codec));
    let n = points.len();
    let mut clips: Vec<PathBuf> = Vec::with_capacity(n);
    for (i, t) in points.iter().enumerate() {
        cancel.check()?;
        let msg = if whole { "转码整段中".to_string() } else { format!("截取片段 {}/{}", i + 1, n) };
        progress(i as f64 / n as f64 * 90.0, &msg);
        let clip = tmp.join(format!("clip_{i:03}.ts"));
        let mut a: Vec<String> = Vec::new();
        if !whole {
            a.extend(["-ss".into(), media::secs(*t)]);
        }
        a.extend(["-i".into(), p(input)]);
        if !whole {
            a.extend(["-t".into(), media::secs(o.clip_duration)]);
        }
        a.extend(["-map".into(), "0:v:0".into(), "-sn".into(), "-dn".into(), "-vf".into(), vf.clone(), "-c:v".into(), enc.name.into()]);
        a.extend(enc.opts.iter().map(|s| s.to_string()));
        if o.include_audio {
            // 审计 P0-2/C-03：统一用 AAC（MP4 里兼容性最好），没有音轨也不报错
            a.extend(["-map".into(), "0:a:0?".into(), "-c:a".into(), "aac".into(), "-b:a".into(), "128k".into(), "-ac".into(), "2".into()]);
        } else {
            a.push("-an".into());
        }
        a.extend(["-f".into(), "mpegts".into(), p(&clip)]);
        let span = if whole { info.duration } else { Some(o.clip_duration) };
        let base = i as f64 / n as f64 * 90.0;
        ff.run(&a, cancel, |sec| {
            let part = match span {
                Some(s) if s > 0.0 => media::clamp(sec / s, 0.0, 1.0),
                _ => 0.0,
            };
            progress(base + part * 90.0 / n as f64, &msg)
        })
        .await?;
        clips.push(clip);
    }

    cancel.check()?;
    // 清单里写绝对路径并按规范转义（审计 F16）。不能用相对路径：concat 会把清单路径当 URL 解析，
    // 目录名里的 # 会被当成片段标识截断。
    let list = tmp.join("clips.txt");
    let body: Vec<String> = clips.iter().map(|c| media::concat_entry(&c.to_string_lossy().replace('\\', "/"))).collect();
    std::fs::write(&list, body.join("\n"))?;

    let mut a: Vec<String> = vec!["-f".into(), "concat".into(), "-safe".into(), "0".into(), "-i".into(), p(&list)];
    match o.format {
        "gif" => {
            progress(95.0, "转码为 GIF 中");
            a.extend([
                "-filter_complex".into(),
                format!("[0:v]split[a][b];[a]palettegen=max_colors={}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3", o.gif_colors),
                "-an".into(),
                "-loop".into(),
                "0".into(),
            ]);
        }
        "webp" => {
            progress(95.0, "转码为 WebP 中");
            a.extend(["-c:v".into(), "libwebp".into(), "-loop".into(), "0".into(), "-lossless".into(), "0".into(), "-q:v".into(), o.webp_quality.to_string(), "-an".into()]);
        }
        _ => {
            progress(95.0, "合并片段中");
            a.extend(["-c".into(), "copy".into(), "-movflags".into(), "+faststart".into()]);
            // 审计 C-03：H.265 用 hvc1 标签，Safari/QuickTime 才认
            if enc.hevc {
                a.extend(["-tag:v".into(), "hvc1".into()]);
            }
        }
    }
    a.push(p(out));
    ff.run(&a, cancel, |_| {}).await
}

// ================================================================ 硬件编码器探测

#[derive(Serialize, Clone, Debug)]
pub struct HwEncoder {
    pub key: &'static str,
    pub label: &'static str,
    pub h264: bool,
    pub h265: bool,
}

const VENDORS: &[(&str, &str, &str, &str)] = &[
    ("nvenc", "NVENC", "h264_nvenc", "hevc_nvenc"),
    ("qsv", "QSV", "h264_qsv", "hevc_qsv"),
    ("amf", "AMF", "h264_amf", "hevc_amf"),
];

async fn test_encoder(ff: &Ff, codec: &str) -> bool {
    let e = encoder(codec);
    let vf = format!("format={}", e.pix_fmt);
    let mut args: Vec<&str> = vec!["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=0.3:size=320x240:rate=10", "-frames:v", "3", "-vf", &vf, "-c:v", e.name];
    args.extend(e.opts.iter().copied());
    args.extend(["-f", "null", "-"]);
    ff.quick_ok(&ff.ffmpeg, &args, Duration::from_secs(6)).await
}

/// 用与正式任务相同的参数实测编码一小段（审计 P2-15：不只验证“编码器存在”），全部并行
pub async fn detect_hw(ff: &Ff) -> Vec<HwEncoder> {
    let handles: Vec<_> = VENDORS
        .iter()
        .map(|&(key, label, h264, h265)| {
            let ff = ff.clone();
            tokio::spawn(async move {
                let (h264, h265) = tokio::join!(test_encoder(&ff, h264), test_encoder(&ff, h265));
                HwEncoder { key, label, h264, h265 }
            })
        })
        .collect();
    let mut out = Vec::new();
    for h in handles {
        if let Ok(e) = h.await {
            if e.h264 || e.h265 {
                out.push(e);
            }
        }
    }
    out
}

// ================================================================ 抓帧

/// 抓取 time 秒处的一帧。max_width > 0 时缩小（用于不支持内嵌播放的格式的画面预览），
/// format = "png"（截帧，无损）| "jpg"（预览，快）。
pub async fn grab_frame(ff: &Ff, input: &Path, time: f64, max_width: i64, format: &str) -> Result<Vec<u8>, FfError> {
    let mut a: Vec<String> = vec!["-ss".into(), media::secs(time), "-i".into(), p(input), "-map".into(), "0:v:0".into(), "-frames:v".into(), "1".into(), "-an".into(), "-sn".into()];
    if max_width > 0 {
        a.extend(["-vf".into(), format!("scale='min({},iw)':-2", media::even(max_width))]);
    }
    if format == "jpg" {
        a.extend(["-c:v".into(), "mjpeg".into(), "-q:v".into(), "4".into(), "-f".into(), "image2pipe".into(), "pipe:1".into()]);
    } else {
        a.extend(["-c:v".into(), "png".into(), "-f".into(), "image2pipe".into(), "pipe:1".into()]);
    }
    ff.capture(&a, Duration::from_secs(30)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_opts_are_sanitized() {
        let o = PreviewOpts::from(&json!({ "width": 641, "codec": "evil", "format": "GIF", "fps": -5, "clips": 0, "includeAudio": true }));
        assert_eq!(o.width, 640);
        assert_eq!(o.codec, "h264");
        assert_eq!(o.format, "gif");
        assert_eq!(o.fps, 0.0);
        assert_eq!(o.clips, 1);
        assert!(!o.include_audio, "动图不带音频");
    }

    #[test]
    fn short_video_falls_back_to_whole() {
        let o = PreviewOpts::from(&json!({ "clipDuration": 5 }));
        assert!(time_points(Some(3.0), &o).is_none());
        assert!(time_points(None, &o).is_none());
        let o = PreviewOpts::from(&json!({ "clips": 10, "clipDuration": 1, "random": false }));
        assert_eq!(time_points(Some(4.0), &o).unwrap(), vec![0.0, 1.0, 2.0, 3.0]);
    }
}
