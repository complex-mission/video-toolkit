const ffmpeg = require('fluent-ffmpeg');
const path = require('path');
const { app } = require('electron');
const fs = require('fs');
const { spawn } = require('child_process');

// ffmpeg 可执行文件路径（探测硬件编码器时直接 spawn，绕开 fluent-ffmpeg 对 lavfi 的校验）
let ffmpegBin = 'ffmpeg';

/**
 * 获取 ffmpeg/ffprobe 的实际路径
 * 开发时从系统 PATH，打包后从 resources/bin
 */
function getBinPath() {
  // 打包后在 resources/bin 目录
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'bin');
  }
  // 开发时优先用项目下的 bin，没有就用系统 PATH
  const localBin = path.join(__dirname, '..', '..', 'bin');
  if (fs.existsSync(localBin)) {
    return localBin;
  }
  return '';
}

function setupFFmpeg() {
  const binPath = getBinPath();
  if (binPath) {
    const ffmpegPath = path.join(binPath, 'ffmpeg.exe');
    const ffprobePath = path.join(binPath, 'ffprobe.exe');
    if (fs.existsSync(ffmpegPath)) {
      ffmpeg.setFfmpegPath(ffmpegPath);
      ffmpegBin = ffmpegPath;
    }
    if (fs.existsSync(ffprobePath)) {
      ffmpeg.setFfprobePath(ffprobePath);
    }
  }
}

/**
 * 把 ffmpeg 进度回调里的 timemark("HH:MM:SS.xx") 解析成秒
 */
function parseTimemark(tm) {
  if (typeof tm === 'number') return tm;
  if (!tm) return 0;
  const parts = String(tm).split(':');
  if (parts.length === 3) {
    return (+parts[0]) * 3600 + (+parts[1]) * 60 + parseFloat(parts[2]);
  }
  return parseFloat(tm) || 0;
}

/**
 * 运行一个已配置好的 ffmpeg 命令，支持取消。
 * controller: { cancelled: bool, current: cmd }；取消时由外部对 controller.current 调用 kill。
 * 取消导致的 error 统一抛出带 cancelled 标记的错误。
 */
function runCmd(cmd, controller) {
  return new Promise((resolve, reject) => {
    // 启动前已被取消则直接中止，避免 kill 落空后任务仍然跑完
    if (controller && controller.cancelled) {
      const e = new Error('CANCELLED');
      e.cancelled = true;
      reject(e);
      return;
    }
    if (controller) controller.current = cmd;
    cmd
      .on('end', () => resolve())
      .on('error', (err, stdout, stderr) => {
        if (controller && controller.cancelled) {
          const e = new Error('CANCELLED');
          e.cancelled = true;
          reject(e);
        } else {
          if (stderr) err.stderr = stderr;
          reject(err);
        }
      })
      .run();
  });
}

function throwIfCancelled(controller) {
  if (controller && controller.cancelled) {
    const e = new Error('CANCELLED');
    e.cancelled = true;
    throw e;
  }
}

// 实测某个编码器在本机是否真正可用（编进 ffmpeg ≠ 有对应硬件）
// 直接 spawn ffmpeg：fluent-ffmpeg 会在调用前拒绝 lavfi 虚拟输入，必须绕开。
// 分辨率不能太小、需 yuv420p、多给几帧——否则 AMF 等会因最小尺寸限制而 Init 失败被误判。
function testEncoder(name) {
  return new Promise((resolve) => {
    const args = [
      '-hide_banner',
      '-f', 'lavfi', '-i', 'testsrc=duration=0.3:size=320x240:rate=10',
      '-frames:v', '3', '-pix_fmt', 'yuv420p', '-c:v', name,
      '-f', 'null', '-'
    ];
    let done = false;
    const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
    try {
      const p = spawn(ffmpegBin, args, { windowsHide: true });
      p.on('error', () => finish(false));
      p.on('close', (code) => finish(code === 0));
      setTimeout(() => { try { p.kill(); } catch (e) {} finish(false); }, 8000);
    } catch (e) {
      finish(false);
    }
  });
}

// 检测可用的硬件编码器（结果缓存，启动后只测一次）
let hwEncodersCache = null;
async function detectHwEncoders() {
  if (hwEncodersCache) return hwEncodersCache;
  const candidates = [
    { key: 'nvenc', label: 'NVENC', h264: 'h264_nvenc', h265: 'hevc_nvenc' },
    { key: 'qsv', label: 'QSV', h264: 'h264_qsv', h265: 'hevc_qsv' },
    { key: 'amf', label: 'AMF', h264: 'h264_amf', h265: 'hevc_amf' },
    { key: 'videotoolbox', label: 'VideoToolbox', h264: 'h264_videotoolbox', h265: 'hevc_videotoolbox' },
  ];
  const result = [];
  for (const c of candidates) {
    const h264 = await testEncoder(c.h264);
    const h265 = await testEncoder(c.h265);
    if (h264 || h265) result.push({ key: c.key, label: c.label, h264, h265 });
  }
  hwEncodersCache = result;
  return result;
}

// 预览编码器 -> 实际 ffmpeg 编码器 + 质量参数
function getPreviewVideoCodec(codec) {
  const map = {
    h264: { vcodec: 'libx264', opts: ['-crf', '23'] },
    h265: { vcodec: 'libx265', opts: ['-crf', '28'] },
    h264_nvenc: { vcodec: 'h264_nvenc', opts: ['-rc', 'vbr', '-cq', '23', '-preset', 'p5'] },
    hevc_nvenc: { vcodec: 'hevc_nvenc', opts: ['-rc', 'vbr', '-cq', '28', '-preset', 'p5'] },
    h264_qsv: { vcodec: 'h264_qsv', opts: ['-global_quality', '23'] },
    hevc_qsv: { vcodec: 'hevc_qsv', opts: ['-global_quality', '28'] },
    h264_amf: { vcodec: 'h264_amf', opts: ['-rc', 'cqp', '-qp_i', '23', '-qp_p', '23'] },
    hevc_amf: { vcodec: 'hevc_amf', opts: ['-rc', 'cqp', '-qp_i', '28', '-qp_p', '28'] },
    h264_videotoolbox: { vcodec: 'h264_videotoolbox', opts: ['-q:v', '55'] },
    hevc_videotoolbox: { vcodec: 'hevc_videotoolbox', opts: ['-q:v', '55'] },
  };
  return map[codec] || map.h264;
}

// 预览音频编码：按编码家族选择(h264系→mp3, h265/hevc系→opus)
function isHevcFamily(codec) {
  return /265|hevc/i.test(codec);
}

/**
 * 获取视频信息
 */
function probe(inputPath) {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(inputPath, (err, metadata) => {
      if (err) return reject(err);
      resolve(metadata);
    });
  });
}

/**
 * 从 ffprobe 元数据里取出全部音轨。
 * index 是「第几条音轨」(0 基)，对应 ffmpeg 的 -map 0:a:<index>；
 * streamIndex 是容器内的绝对流号，仅用于展示（MTS/MKV 里两者通常不相等）。
 */
function getAudioTracks(metadata) {
  if (!metadata || !Array.isArray(metadata.streams)) return [];
  const tags = (s, name) => {
    if (!s.tags) return '';
    // 不同容器的 tag 大小写不统一（MKV 常见全大写）
    const key = Object.keys(s.tags).find(k => k.toLowerCase() === name);
    return key ? String(s.tags[key]).trim() : '';
  };
  return metadata.streams
    .filter(s => s.codec_type === 'audio')
    .map((s, i) => ({
      index: i,
      streamIndex: s.index,
      codec: s.codec_name || '',
      channels: s.channels || 0,
      channelLayout: s.channel_layout || '',
      sampleRate: parseInt(s.sample_rate) || 0,
      bitrate: parseInt(s.bit_rate) || 0,
      language: tags(s, 'language'),
      title: tags(s, 'title'),
      isDefault: !!(s.disposition && s.disposition.default),
    }));
}

/**
 * 截帧
 */
function extractFrame(inputPath, outputPath, options = {}) {
  return new Promise((resolve, reject) => {
    const cmd = ffmpeg(inputPath);

    if (options.time !== undefined) {
      cmd.seekInput(options.time);
    }

    const format = options.format || 'png';
    const quality = options.quality;

    cmd
      .noAudio()
      .frames(1)
      .outputOptions(getFrameOptions(format, quality))
      .output(outputPath)
      .on('end', () => resolve(outputPath))
      .on('error', (err) => reject(err))
      .run();
  });
}

function getFrameOptions(format, quality) {
  const opts = [];
  switch (format) {
    case 'jpg':
    case 'jpeg':
      if (quality !== undefined && quality !== null) {
        opts.push('-qscale:v', String(Math.round((100 - quality) / 100 * 31 + 1)));
      }
      break;
    case 'webp':
      if (quality !== undefined && quality !== null) {
        opts.push('-quality', String(quality));
      }
      break;
    case 'png':
      // png 是无损的，quality 影响压缩速度
      // 0=最快, 9=最小
      if (quality !== undefined && quality !== null) {
        opts.push('-compression_level', String(Math.round((100 - quality) / 100 * 9)));
      }
      break;
  }
  return opts;
}

/**
 * 批量截帧（按间隔）
 */
async function extractFramesByInterval(inputPath, outputDir, options = {}, onProgress) {
  let duration = 0;
  let srcHeight = 0;
  try {
    const meta = await probe(inputPath);
    duration = parseFloat(meta.format.duration) || 0;
    const vs = meta.streams.find(s => s.codec_type === 'video');
    srcHeight = vs ? vs.height : 0;
  } catch (e) {}

  return new Promise((resolve, reject) => {
    const interval = options.interval || 5; // 秒
    const format = options.format || 'png';
    const quality = options.quality;
    const targetHeight = parseInt(options.height) || 0; // 0 = 原始尺寸
    const outputPattern = path.join(outputDir, `frame_%06d.${format}`);

    // 按高度等比缩放，只缩小不放大
    const filters = [`fps=1/${interval}`];
    if (targetHeight > 0 && (!srcHeight || targetHeight < srcHeight)) {
      filters.push(`scale=-2:${targetHeight}`);
    }

    const cmd = ffmpeg(inputPath)
      .noAudio()
      .outputOptions([
        '-vf', filters.join(','),
        ...getFrameOptions(format, quality)
      ])
      .output(outputPattern);

    cmd
      .on('progress', (p) => {
        if (onProgress && duration > 0) {
          const pct = parseTimemark(p.timemark) / duration * 100;
          onProgress(Math.max(0, Math.min(99, pct)), '批量截帧中');
        }
      })
      .on('end', () => {
        const files = fs.readdirSync(outputDir)
          .filter(f => f.startsWith('frame_') && f.endsWith(`.${format}`))
          .map(f => path.join(outputDir, f));
        resolve(files);
      })
      .on('error', (err) => reject(err))
      .run();
  });
}

/**
 * 提取音频
 */
async function extractAudio(inputPath, outputPath, options = {}, onProgress, controller) {
  const codec = options.codec || 'mp3';
  const bitrate = options.bitrate || '192k';

  // 调用方已探测过时直接复用时长，避免多音轨逐条导出时反复 probe
  let duration = parseFloat(options.duration) || 0;
  if (!duration) {
    try { duration = parseFloat((await probe(inputPath)).format.duration) || 0; } catch (e) {}
  }

  const cmd = ffmpeg(inputPath)
    .noVideo()
    .audioBitrate(bitrate);

  // 多音轨：必须显式指定要导出哪一条。不给 -map 时 ffmpeg 只会自动挑一条「最佳」音轨，
  // MTS/MKV 里的其余音轨会被静默丢弃。
  if (Number.isInteger(options.trackIndex)) {
    cmd.outputOptions(['-map', `0:a:${options.trackIndex}`]);
  }

  switch (codec) {
    case 'mp3':
      cmd.audioCodec('libmp3lame');
      break;
    case 'opus':
      cmd.audioCodec('libopus');
      break;
  }

  cmd
    .output(outputPath)
    .on('progress', (p) => {
      if (onProgress) {
        let pct = 0;
        if (duration > 0 && p.timemark) pct = parseTimemark(p.timemark) / duration * 100;
        else if (p.percent) pct = p.percent;
        onProgress(Math.max(0, Math.min(99, pct)), '提取音频中');
      }
    });

  await runCmd(cmd, controller);
  return outputPath;
}

/**
 * 生成雪碧图 + VTT
 */
async function generateSprite(inputPath, outputDir, options = {}, onProgress, controller) {
  let thumbDir = null;
  try {
    const metadata = await probe(inputPath);
    const videoStream = metadata.streams.find(s => s.codec_type === 'video');
    const duration = parseFloat(metadata.format.duration);
    const videoWidth = videoStream ? videoStream.width : 16;
    const videoHeight = videoStream ? videoStream.height : 9;

    const interval = options.interval || 10;
    const baseWidth = options.width || 160;
    const cols = options.cols || 10;
    const format = options.format || 'webp';
    const quality = options.quality || 75;

    // 根据视频比例计算缩略图尺寸，避免黑边
    const aspectRatio = videoWidth / videoHeight;
    const thumbWidth = baseWidth;
    const thumbHeight = Math.round(baseWidth / aspectRatio);

    // 先提取缩略图
    thumbDir = path.join(outputDir, '_sprite_thumbs');
    if (!fs.existsSync(thumbDir)) fs.mkdirSync(thumbDir, { recursive: true });

    const outputPattern = path.join(thumbDir, `thumb_%04d.${format}`);

    // WebP 质量参数
    // 注意：webp 输出序列必须显式指定 libwebp 编码器，
    // 否则 ffmpeg 默认使用 libwebp_anim，会把所有帧合成到单个动画 webp 文件里，
    // 导致只生成一个缩略图文件（进而雪碧图只有一行）。
    const qualityOpt = format === 'webp'
      ? ['-c:v', 'libwebp', '-quality', String(quality)]
      : ['-qscale:v', '5'];

    // 提取所有缩略图（用 fps 滤镜抽帧，与下方 tile 一致，保证帧数匹配）
    throwIfCancelled(controller);
    const thumbCmd = ffmpeg(inputPath)
      .outputOptions([
        '-vf', `fps=1/${interval}:round=up,scale=${thumbWidth}:${thumbHeight}`,
        ...qualityOpt
      ])
      .output(outputPattern)
      .on('progress', (p) => {
        if (onProgress && duration > 0) {
          // 抽帧是耗时主体，占进度的 0~90%
          const pct = parseTimemark(p.timemark) / duration * 90;
          onProgress(Math.max(0, Math.min(90, pct)), '生成缩略图中');
        }
      });
    await runCmd(thumbCmd, controller);

    // 读取所有缩略图并拼接成雪碧图
    const thumbFiles = fs.readdirSync(thumbDir)
      .filter(f => f.startsWith('thumb_') && f.endsWith(`.${format}`))
      .sort()
      .map(f => path.join(thumbDir, f));

    console.log(`Sprite thumbs: ${thumbFiles.length}/${Math.ceil(duration / interval)}`);

    if (thumbFiles.length === 0) {
      throw new Error('未能提取任何缩略图');
    }

    const rows = Math.ceil(thumbFiles.length / cols);
    const spriteWidth = cols * thumbWidth;
    const spriteHeight = rows * thumbHeight;

    // 使用 ffmpeg 的 tile 滤镜生成雪碧图
    const spritePath = path.join(outputDir, `sprite.${format}`);
    if (onProgress) onProgress(92, '拼接雪碧图中');

    // 直接把已抽取的缩略图拼成雪碧图，避免再次整片解码（显著更快）
    throwIfCancelled(controller);
    const tileCmd = ffmpeg(path.join(thumbDir, `thumb_%04d.${format}`))
      .inputOptions(['-framerate', '1'])
      .outputOptions([
        '-vf', `tile=${cols}x${rows}`,
        ...qualityOpt,
        '-frames:v', '1'
      ])
      .output(spritePath);
    await runCmd(tileCmd, controller);

    // 生成 VTT 文件
    const vttPath = path.join(outputDir, 'sprite.vtt');
    let vttContent = 'WEBVTT\n\n';
    for (let i = 0; i < thumbFiles.length; i++) {
      const startTime = i * interval;
      const endTime = Math.min((i + 1) * interval, duration);
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = col * thumbWidth;
      const y = row * thumbHeight;

      vttContent += `${formatTime(startTime)} --> ${formatTime(endTime)}\n`;
      vttContent += `sprite.${format}#xywh=${x},${y},${thumbWidth},${thumbHeight}\n\n`;
    }

    fs.writeFileSync(vttPath, vttContent, 'utf-8');

    return {
      spritePath,
      vttPath,
      width: spriteWidth,
      height: spriteHeight,
      thumbCount: thumbFiles.length,
      cols,
      rows
    };
  } finally {
    // 无论成功/失败/取消，都清理缩略图临时目录
    if (thumbDir) {
      try { fs.rmSync(thumbDir, { recursive: true, force: true }); } catch (e) {}
    }
  }
}

function formatTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.round((seconds % 1) * 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad3(ms)}`;
}

function pad(n) { return String(n).padStart(2, '0'); }
function pad3(n) { return String(n).padStart(3, '0'); }

/**
 * 生成预览视频（多片段合并）
 */
async function generatePreview(inputPath, outputPath, options = {}, onProgress, controller) {
  const width = options.width || 640;
  const codec = options.codec || 'h264';
  const format = (options.format || 'mp4').toLowerCase(); // mp4 | gif | webp
  const gifColors = parseInt(options.gifColors) || 256;
  const webpQuality = parseInt(options.webpQuality) || 70;
  const clips = options.clips || 5;
  const clipDuration = options.clipDuration || 1;
  const fps = parseFloat(options.fps) || 0; // 0 = 保持原始帧率
  // gif/webp 为动图，无音频；只有 mp4 才考虑音频
  const includeAudio = (options.includeAudio || false) && format === 'mp4';
  const random = options.random !== false;

  const enc = getPreviewVideoCodec(codec);
  const isSoftware = enc.vcodec === 'libx264' || enc.vcodec === 'libx265';

  // 滤镜链：先按需反交错(仅处理被标记为交错的帧)，确保输出为逐行扫描(progressive)，
  // 避免交错源生成的预览在部分播放器中无法播放；再缩放；最后(可选)重采样帧率。
  const filters = ['yadif=deint=interlaced', `scale=${width}:-2`];
  if (fps > 0) filters.push(`fps=${fps}`);
  const vf = filters.join(',');

  // 获取视频信息
  const metadata = await probe(inputPath);
  const duration = parseFloat(metadata.format.duration);
  
  // 能放下的最多非重叠片段数；据此收敛片段数量
  const maxFit = duration > 0 ? Math.floor(duration / clipDuration) : 0;
  const wholeVideo = maxFit < 1;                 // 连一个完整片段都放不下 → 整段转码
  const segDur = wholeVideo ? null : clipDuration; // null = 取整段，不限制时长
  const effClips = wholeVideo ? 1 : Math.min(clips, maxFit);

  // 生成时间点：把视频均分成 effClips 个不重叠区间，每个区间放一个片段
  let timePoints = [];
  if (wholeVideo) {
    timePoints = [0];
  } else {
    const binW = duration / effClips;
    for (let i = 0; i < effClips; i++) {
      const off = random ? Math.random() * Math.max(0, binW - clipDuration) : 0;
      timePoints.push(Math.round((i * binW + off) * 10) / 10);
    }
    // 随机排序：打乱片段顺序；否则按时间顺序拼接
    if (random) {
      for (let i = timePoints.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = timePoints[i]; timePoints[i] = timePoints[j]; timePoints[j] = tmp;
      }
    }
  }
  
  const tmpDir = path.join(path.dirname(outputPath), '_preview_tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  
  try {
    // 截取每个片段
    const clipFiles = [];
    for (let i = 0; i < timePoints.length; i++) {
      throwIfCancelled(controller);
      const clipPath = path.join(tmpDir, `clip_${String(i).padStart(3, '0')}.ts`);
      if (onProgress) {
        onProgress(Math.round(i / timePoints.length * 90), wholeVideo ? '转码整段中' : `截取片段 ${i + 1}/${timePoints.length}`);
      }

      const cmd = ffmpeg(inputPath)
        .seekInput(timePoints[i])
        .videoFilters(vf)
        .videoCodec(enc.vcodec)
        .outputOptions(enc.opts);

      // 整段模式不限制时长；否则按每段时长截取
      if (segDur != null) cmd.duration(segDur);

      // 软件编码器才支持 -preset fast（硬件编码器各有自己的 preset，已在映射里给出）
      if (isSoftware) cmd.outputOptions(['-preset', 'fast']);

      if (includeAudio) {
        if (isHevcFamily(codec)) {
          cmd.audioCodec('libopus').audioBitrate('64k');
        } else {
          cmd.audioCodec('libmp3lame').audioBitrate('128k');
        }
      } else {
        cmd.noAudio();
      }

      cmd.output(clipPath);
      await runCmd(cmd, controller);

      clipFiles.push(clipPath);
    }

    // 合并片段
    throwIfCancelled(controller);
    const listPath = path.join(tmpDir, 'clips.txt');
    const listContent = clipFiles.map(f => `file '${f.replace(/\\/g, '/')}'`).join('\n');
    fs.writeFileSync(listPath, listContent, 'utf-8');

    let mergeCmd;
    if (format === 'gif') {
      if (onProgress) onProgress(95, '转码为 GIF 中');
      // 生成最优调色板再应用，max_colors 控制颜色数（越少体积越小）
      mergeCmd = ffmpeg()
        .input(listPath)
        .inputOptions(['-f', 'concat', '-safe', '0'])
        .complexFilter(`[0:v]split[a][b];[a]palettegen=max_colors=${gifColors}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3`)
        .outputOptions(['-an'])
        .output(outputPath);
    } else if (format === 'webp') {
      if (onProgress) onProgress(95, '转码为 WebP 中');
      // 动画 WebP，-q:v 控制画质/体积
      mergeCmd = ffmpeg()
        .input(listPath)
        .inputOptions(['-f', 'concat', '-safe', '0'])
        .outputOptions(['-c:v', 'libwebp', '-loop', '0', '-lossless', '0', '-q:v', String(webpQuality), '-an'])
        .output(outputPath);
    } else {
      if (onProgress) onProgress(95, '合并片段中');
      mergeCmd = ffmpeg()
        .input(listPath)
        .inputOptions(['-f', 'concat', '-safe', '0'])
        .outputOptions(['-c', 'copy'])
        .output(outputPath);
    }
    await runCmd(mergeCmd, controller);

  } finally {
    // 清理临时目录
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  
  return outputPath;
}

module.exports = {
  setupFFmpeg,
  probe,
  getAudioTracks,
  extractFrame,
  extractFramesByInterval,
  extractAudio,
  generateSprite,
  generatePreview,
  detectHwEncoders
};
