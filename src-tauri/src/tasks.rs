//! 截帧 / 音频 / 雪碧图 三类任务。每个任务：参数先在这里校验钳制，再拼 ffmpeg 参数；
//! 临时文件放在本次任务专用目录；失败或取消时清理本次产物。

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::ff::{Cancel, Ff, FfError};
use crate::media::{self, MediaInfo};

pub type Progress<'a> = &'a (dyn Fn(f64, &str) + Send + Sync);

fn p(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

fn pct(done: f64, total: Option<f64>, span: f64) -> f64 {
    match total {
        Some(t) if t > 0.0 => media::clamp(done / t * span, 0.0, span),
        _ => 0.0,
    }
}

/// 从 0 秒起每 interval 秒一帧时应有的帧数。`fps=…:round=up` 在结尾会把最后一帧
/// 进到 t=时长 那一格，多出一张重复帧（时长恰为间隔整数倍时尤其明显），这里用于 `-frames:v` 封顶。
fn frame_limit(duration: Option<f64>, interval: f64) -> Option<Vec<String>> {
    let d = duration.filter(|d| *d > 0.0)?;
    let n = ((d / interval) - 1e-6).ceil().max(1.0) as i64;
    Some(vec!["-frames:v".into(), n.to_string()])
}

/// 截帧用的时长：优先视频轨自身时长，没有再用容器时长
fn video_duration(info: &MediaInfo) -> Option<f64> {
    info.video.as_ref().and_then(|v| v.duration).or(info.duration)
}

fn remove_all(paths: &[PathBuf]) {
    for f in paths {
        let _ = std::fs::remove_file(f);
    }
}

/// 列出目录里 `<prefix><数字>.<ext>` 的文件，按数字排序（审计 F13：不按字符串排）
fn numbered_files(dir: &Path, prefix: &str, ext: &str) -> Vec<PathBuf> {
    let mut v: Vec<(u64, PathBuf)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let num = name.strip_prefix(prefix)?.strip_suffix(&format!(".{ext}"))?.parse::<u64>().ok()?;
            Some((num, e.path()))
        })
        .collect();
    v.sort_by_key(|(n, _)| *n);
    v.into_iter().map(|(_, p)| p).collect()
}

// ================================================================ 间隔截帧

pub async fn extract_frames(ff: &Ff, input: &Path, job: &Path, info: &MediaInfo, opts: &Value, cancel: &Cancel, progress: Progress<'_>) -> Result<Value, FfError> {
    let interval = media::clamp(media::num(opts, "interval", 5.0), 0.1, 3600.0);
    let format = media::pick(opts, "format", media::IMAGE_FORMATS);
    let quality = opts.get("quality").map(|_| media::num(opts, "quality", 85.0));
    let target_h = media::int_in(opts, "height", 0, 0, 8640);

    let dir = job.join("frames");
    std::fs::create_dir_all(&dir)?;
    // 审计 P2-1：重跑前清掉上一次的帧，避免旧文件混入（只删本工具命名规则的文件）
    for ext in media::IMAGE_FORMATS {
        remove_all(&numbered_files(&dir, "frame_", ext));
    }

    let src_h = info.video.as_ref().map(|v| v.height).unwrap_or(0);
    // 与雪碧图一致：从 0 秒开始，每 interval 秒一帧（审计 A4）
    let mut vf = format!("fps=1/{interval}:round=up");
    if target_h > 0 && (src_h == 0 || target_h < src_h) {
        vf.push_str(&format!(",scale=-2:{}", media::even(target_h)));
    }

    let mut args: Vec<String> = vec!["-i".into(), p(input), "-map".into(), "0:v:0".into(), "-an".into(), "-sn".into(), "-vf".into(), vf];
    args.extend(media::image_opts(format, quality));
    args.extend(frame_limit(video_duration(info), interval).unwrap_or_default());
    args.extend(["-f".into(), "image2".into(), p(&dir.join(format!("frame_%06d.{format}")))]);

    progress(0.0, "开始批量截帧...");
    let res = ff.run(&args, cancel, |t| progress(pct(t, info.duration, 99.0), "批量截帧中")).await;
    let files = numbered_files(&dir, "frame_", format);
    if let Err(e) = res {
        remove_all(&files);
        return Err(e);
    }
    progress(100.0, &format!("批量截帧完成，共 {} 帧", files.len()));
    Ok(json!({ "success": true, "outputDir": p(&dir), "count": files.len() }))
}

// ================================================================ 音频

const MP3_RATES: &[&str] = &["192k", "128k", "256k", "320k"];
const OPUS_RATES: &[&str] = &["64k", "32k", "96k", "128k", "192k"];

fn audio_file_name(track: &media::AudioTrack, total: usize, ext: &str) -> String {
    if total <= 1 {
        return format!("audio.{ext}");
    }
    let mut name = format!("audio_t{}", track.index + 1);
    let lang: String = track.language.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(8).collect::<String>().to_lowercase();
    if !lang.is_empty() && lang != "und" {
        name.push('_');
        name.push_str(&lang);
    }
    format!("{name}.{ext}")
}

/// 按选择逐条导出音轨，每条一个文件。tracks 数组 = 显式选择；trackMode=default = 只导默认轨；否则全部。
/// 出错/取消时只清理当前这条的半成品，已完成的保留。
pub async fn extract_audio(ff: &Ff, input: &Path, job_of: impl FnOnce() -> std::io::Result<PathBuf>, info: &MediaInfo, opts: &Value, cancel: &Cancel, progress: Progress<'_>) -> Result<Value, FfError> {
    let tracks = &info.audio_tracks;
    if tracks.is_empty() {
        return Ok(json!({ "success": false, "skipped": true }));
    }
    let codec = media::pick(opts, "codec", &["mp3", "opus"]);
    // 审计 F5：码率按编码白名单校验，空串/不匹配回退到该编码的默认值
    let bitrate = media::pick(opts, "bitrate", if codec == "opus" { OPUS_RATES } else { MP3_RATES });
    let ext = if codec == "opus" { "ogg" } else { "mp3" };

    let mut wanted: Vec<usize> = match opts.get("tracks").and_then(Value::as_array) {
        Some(arr) => arr.iter().filter_map(Value::as_u64).map(|i| i as usize).filter(|i| *i < tracks.len()).collect(),
        None if media::pick(opts, "trackMode", &["all", "default"]) == "default" => {
            vec![tracks.iter().find(|t| t.is_default).unwrap_or(&tracks[0]).index]
        }
        None => tracks.iter().map(|t| t.index).collect(),
    };
    wanted.sort_unstable();
    wanted.dedup();
    if wanted.is_empty() {
        return Ok(json!({ "success": false, "skipped": true }));
    }

    let job = job_of()?;
    progress(0.0, &format!("开始提取音频 ({codec})..."));
    let mut outputs: Vec<(PathBuf, &media::AudioTrack)> = Vec::new();
    let n = wanted.len();
    for (k, &ti) in wanted.iter().enumerate() {
        let track = &tracks[ti];
        let out = job.join(audio_file_name(track, tracks.len(), ext));
        let mut args: Vec<String> = vec!["-i".into(), p(input), "-map".into(), format!("0:a:{ti}"), "-vn".into(), "-sn".into(), "-dn".into()];
        if codec == "opus" {
            args.extend(["-c:a".into(), "libopus".into()]);
        } else {
            args.extend(["-c:a".into(), "libmp3lame".into()]);
        }
        args.extend(["-b:a".into(), bitrate.into(), p(&out)]);
        let prefix = if n > 1 { format!("音轨 {}/{}：", k + 1, n) } else { String::new() };
        let msg = format!("{prefix}提取音频中");
        let r = ff
            .run(&args, cancel, |t| {
                let one = pct(t, info.duration, 99.0);
                progress((k as f64 * 100.0 + one) / n as f64, &msg)
            })
            .await;
        if let Err(e) = r {
            remove_all(&[out]);
            return Err(e);
        }
        outputs.push((out, track));
    }

    let count = outputs.len();
    progress(100.0, &if count > 1 { format!("音频提取完成，共 {count} 条音轨") } else { "音频提取完成".into() });
    let paths: Vec<String> = outputs.iter().map(|(o, _)| p(o)).collect();
    let tracks_json: Vec<Value> = outputs
        .iter()
        .map(|(o, t)| {
            let mut v = serde_json::to_value(t).unwrap_or(Value::Null);
            v["outputPath"] = json!(p(o));
            v
        })
        .collect();
    Ok(json!({
        "success": true,
        "outputPath": paths[0],
        "outputPaths": paths,
        "tracks": tracks_json,
        "count": count,
        "totalTracks": tracks.len(),
    }))
}

// ================================================================ 雪碧图

/// WebP 单张图片最大边长 16383；超过就拆成多张雪碧图
const WEBP_MAX: i64 = 16383;

pub async fn generate_sprite(ff: &Ff, input: &Path, job: &Path, info: &MediaInfo, opts: &Value, cancel: &Cancel, progress: Progress<'_>) -> Result<Value, FfError> {
    let v = info.video.as_ref().ok_or_else(|| FfError::msg("没有视频轨"))?;
    let interval = media::clamp(media::num(opts, "interval", 10.0), 0.5, 3600.0);
    let thumb_w = media::even(media::int_in(opts, "width", 160, 32, 1920));
    let cols = media::int_in(opts, "cols", 10, 1, 50);
    let quality = media::clamp(media::num(opts, "quality", 75.0), 1.0, 100.0);
    let format = media::pick(opts, "format", &["webp", "jpg"]);

    // 审计 A1/A2：用旋转后的显示尺寸；宽高异常时退回 16:9，不再出现 NaN
    let aspect = if v.width > 0 && v.height > 0 { v.width as f64 / v.height as f64 } else { 16.0 / 9.0 };
    let thumb_h = media::even((thumb_w as f64 / aspect).round() as i64);

    let tmp = media::run_tmp(job, "sprite");
    std::fs::create_dir_all(&tmp)?;
    let result = sprite_inner(ff, input, job, &tmp, info, interval, thumb_w, thumb_h, cols, quality, format, cancel, progress).await;
    let _ = std::fs::remove_dir_all(&tmp);
    result
}

#[allow(clippy::too_many_arguments)]
async fn sprite_inner(
    ff: &Ff, input: &Path, job: &Path, tmp: &Path, info: &MediaInfo, interval: f64, thumb_w: i64, thumb_h: i64, cols: i64, quality: f64, format: &str,
    cancel: &Cancel, progress: Progress<'_>,
) -> Result<Value, FfError> {
    let qopts = media::image_opts(format, Some(quality));

    progress(0.0, "开始生成雪碧图...");
    let mut args: Vec<String> = vec![
        "-i".into(), p(input), "-map".into(), "0:v:0".into(), "-an".into(), "-sn".into(),
        "-vf".into(), format!("fps=1/{interval}:round=up,scale={thumb_w}:{thumb_h}"),
    ];
    args.extend(qopts.clone());
    args.extend(frame_limit(video_duration(info), interval).unwrap_or_default());
    args.extend(["-f".into(), "image2".into(), p(&tmp.join(format!("thumb_%06d.{format}")))]);
    ff.run(&args, cancel, |t| progress(pct(t, info.duration, 90.0), "生成缩略图中")).await?;

    let thumbs = numbered_files(tmp, "thumb_", format);
    if thumbs.is_empty() {
        return Err(FfError::msg("未能提取任何缩略图"));
    }
    let count = thumbs.len() as i64;
    let rows_total = (count + cols - 1) / cols;
    let max_rows = if format == "webp" { (WEBP_MAX / thumb_h).max(1) } else { (65500 / thumb_h).max(1) };
    let sheets = (rows_total + max_rows - 1) / max_rows;

    // 旧产物（含之前拆分出的多张）先清掉，避免和本次混在一起
    for ext in ["webp", "jpg"] {
        let _ = std::fs::remove_file(job.join(format!("sprite.{ext}")));
        remove_all(&numbered_files(job, "sprite_", ext));
    }

    let sheet_name = |s: i64| if sheets == 1 { format!("sprite.{format}") } else { format!("sprite_{}.{format}", s + 1) };
    let mut written: Vec<PathBuf> = Vec::new();
    for s in 0..sheets {
        cancel.check().inspect_err(|_| remove_all(&written))?;
        progress(90.0 + 8.0 * s as f64 / sheets as f64, "拼接雪碧图中");
        let first = s * max_rows * cols;
        let in_sheet = (count - first).min(max_rows * cols);
        let rows = (in_sheet + cols - 1) / cols;
        let out = job.join(sheet_name(s));
        let mut a: Vec<String> = vec![
            "-framerate".into(), "1".into(), "-start_number".into(), (first + 1).to_string(),
            "-i".into(), p(&tmp.join(format!("thumb_%06d.{format}"))),
            "-vf".into(), format!("tile={cols}x{rows}"), "-frames:v".into(), "1".into(),
        ];
        a.extend(qopts.clone());
        a.push(p(&out));
        if let Err(e) = ff.run(&a, cancel, |_| {}).await {
            written.push(out);
            remove_all(&written);
            return Err(e);
        }
        written.push(out);
    }

    // VTT：每个缩略图一条 cue；最后一条以视频时长收尾
    let duration = video_duration(info).unwrap_or(count as f64 * interval);
    let mut vtt = String::from("WEBVTT\n\n");
    for i in 0..count {
        let start = i as f64 * interval;
        let end = ((i + 1) as f64 * interval).min(duration).max(start + 0.001);
        let sheet = i / (max_rows * cols);
        let local = i % (max_rows * cols);
        let (x, y) = ((local % cols) * thumb_w, (local / cols) * thumb_h);
        vtt.push_str(&format!("{} --> {}\n{}#xywh={x},{y},{thumb_w},{thumb_h}\n\n", media::vtt_time(start), media::vtt_time(end), sheet_name(sheet)));
    }
    let vtt_path = job.join("sprite.vtt");
    if let Err(e) = std::fs::write(&vtt_path, vtt) {
        remove_all(&written);
        return Err(e.into());
    }

    progress(100.0, "雪碧图生成完成");
    Ok(json!({
        "success": true,
        "spritePath": p(&written[0]),
        "spritePaths": written.iter().map(|w| p(w)).collect::<Vec<_>>(),
        "vttPath": p(&vtt_path),
        "width": cols * thumb_w,
        "height": rows_total.min(max_rows) * thumb_h,
        "thumbCount": count,
        "cols": cols,
        "rows": rows_total,
        "sheets": sheets,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_limit_excludes_trailing_frame() {
        let n = |d, i| frame_limit(Some(d), i).map(|v| v[1].clone());
        assert_eq!(n(12.0, 2.0).as_deref(), Some("6"));
        assert_eq!(n(12.0, 5.0).as_deref(), Some("3"));
        assert_eq!(n(12.0, 10.0).as_deref(), Some("2"));
        assert_eq!(n(0.3, 2.0).as_deref(), Some("1"));
        assert_eq!(frame_limit(None, 2.0), None);
    }

    #[test]
    fn numbered_files_sort_numerically() {
        let d = tempfile::tempdir().unwrap();
        for n in ["thumb_2.webp", "thumb_10.webp", "thumb_1.webp", "other.webp", "thumb_x.webp"] {
            std::fs::write(d.path().join(n), b"x").unwrap();
        }
        let names: Vec<String> = numbered_files(d.path(), "thumb_", "webp").iter().map(|p| p.file_name().unwrap().to_string_lossy().to_string()).collect();
        assert_eq!(names, vec!["thumb_1.webp", "thumb_2.webp", "thumb_10.webp"]);
    }
}
