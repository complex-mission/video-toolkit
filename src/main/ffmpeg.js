const ffmpeg = require('fluent-ffmpeg');
const path = require('path');
const { app } = require('electron');
const fs = require('fs');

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
    }
    if (fs.existsSync(ffprobePath)) {
      ffmpeg.setFfprobePath(ffprobePath);
    }
  }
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
function extractFramesByInterval(inputPath, outputDir, options = {}) {
  return new Promise((resolve, reject) => {
    const interval = options.interval || 5; // 秒
    const format = options.format || 'png';
    const quality = options.quality;
    const outputPattern = path.join(outputDir, `frame_%06d.${format}`);

    const cmd = ffmpeg(inputPath)
      .noAudio()
      .outputOptions([
        '-vf', `fps=1/${interval}`,
        ...getFrameOptions(format, quality)
      ])
      .output(outputPattern);

    cmd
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
function extractAudio(inputPath, outputPath, options = {}) {
  return new Promise((resolve, reject) => {
    const codec = options.codec || 'mp3';
    const bitrate = options.bitrate || '192k';

    console.log('extractAudio called:', { inputPath, outputPath, codec, bitrate });

    const cmd = ffmpeg(inputPath)
      .noVideo()
      .audioBitrate(bitrate);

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
      .on('end', () => {
        console.log('Audio extraction completed:', outputPath);
        resolve(outputPath);
      })
      .on('error', (err) => {
        console.error('Audio extraction ffmpeg error:', err);
        reject(err);
      })
      .run();
  });
}

/**
 * 生成雪碧图 + VTT
 */
function generateSprite(inputPath, outputDir, options = {}) {
  return new Promise(async (resolve, reject) => {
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
      const thumbDir = path.join(outputDir, '_sprite_thumbs');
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
      await new Promise((res, rej) => {
        ffmpeg(inputPath)
          .outputOptions([
            '-vf', `fps=1/${interval}:round=up,scale=${thumbWidth}:${thumbHeight}`,
            ...qualityOpt
          ])
          .output(outputPattern)
          .on('end', res)
          .on('error', rej)
          .run();
      });

      // 读取所有缩略图并拼接成雪碧图
      const thumbFiles = fs.readdirSync(thumbDir)
        .filter(f => f.startsWith('thumb_') && f.endsWith(`.${format}`))
        .sort()
        .map(f => path.join(thumbDir, f));

      console.log('Thumb files found:', thumbFiles.length, thumbFiles);
      console.log('Duration:', duration, 'Interval:', interval, 'Expected frames:', Math.ceil(duration / interval));

      if (thumbFiles.length === 0) {
        throw new Error('未能提取任何缩略图');
      }

      const rows = Math.ceil(thumbFiles.length / cols);
      const spriteWidth = cols * thumbWidth;
      const spriteHeight = rows * thumbHeight;

      // 使用 ffmpeg 的 tile 滤镜生成雪碧图
      const spritePath = path.join(outputDir, `sprite.${format}`);

      await new Promise((res, rej) => {
        ffmpeg(inputPath)
          .noAudio()
          .outputOptions([
            '-vf', `fps=1/${interval}:round=up,scale=${thumbWidth}:${thumbHeight},tile=${cols}x${rows}`,
            ...qualityOpt,
            '-frames:v', '1'
          ])
          .output(spritePath)
          .on('end', res)
          .on('error', rej)
          .run();
      });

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

      // 清理临时目录
      fs.rmSync(thumbDir, { recursive: true, force: true });

      resolve({
        spritePath,
        vttPath,
        width: spriteWidth,
        height: spriteHeight,
        thumbCount: thumbFiles.length,
        cols,
        rows
      });
    } catch (err) {
      reject(err);
    }
  });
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
async function generatePreview(inputPath, outputPath, options = {}) {
  const width = options.width || 640;
  const codec = options.codec || 'h264';
  const clips = options.clips || 5;
  const clipDuration = options.clipDuration || 1;
  const random = options.random !== false;
  const includeAudio = options.includeAudio || false;
  
  // 获取视频信息
  const metadata = await probe(inputPath);
  const duration = parseFloat(metadata.format.duration);
  
  // 生成时间点
  const maxStart = duration - clipDuration;
  let timePoints = [];
  
  if (random) {
    // 随机时间点
    const used = new Set();
    while (timePoints.length < clips && used.size < maxStart) {
      const t = Math.random() * maxStart;
      const rounded = Math.round(t * 10) / 10;
      if (!used.has(rounded)) {
        used.add(rounded);
        timePoints.push(rounded);
      }
    }
  } else {
    // 均匀分布
    const step = maxStart / clips;
    for (let i = 0; i < clips; i++) {
      timePoints.push(Math.round(step * i * 10) / 10);
    }
  }
  
  timePoints.sort((a, b) => a - b);
  
  const tmpDir = path.join(path.dirname(outputPath), '_preview_tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  
  try {
    // 截取每个片段
    const clipFiles = [];
    for (let i = 0; i < timePoints.length; i++) {
      const clipPath = path.join(tmpDir, `clip_${String(i).padStart(3, '0')}.ts`);
      
      await new Promise((resolve, reject) => {
        const cmd = ffmpeg(inputPath)
          .seekInput(timePoints[i])
          .duration(clipDuration)
          .videoFilters(`scale=${width}:-2`);
        
        if (codec === 'h264') {
          cmd.videoCodec('libx264').outputOptions(['-crf', '23']);
        } else {
          cmd.videoCodec('libx265').outputOptions(['-crf', '28']);
        }
        
        if (includeAudio) {
          if (codec === 'h264') {
            cmd.audioCodec('libmp3lame').audioBitrate('128k');
          } else {
            cmd.audioCodec('libopus').audioBitrate('64k');
          }
        } else {
          cmd.noAudio();
        }
        
        cmd
          .outputOptions(['-preset', 'fast'])
          .output(clipPath)
          .on('end', resolve)
          .on('error', reject)
          .run();
      });
      
      clipFiles.push(clipPath);
    }
    
    // 合并片段
    const listPath = path.join(tmpDir, 'clips.txt');
    const listContent = clipFiles.map(f => `file '${f.replace(/\\/g, '/')}'`).join('\n');
    fs.writeFileSync(listPath, listContent, 'utf-8');
    
    await new Promise((resolve, reject) => {
      ffmpeg()
        .input(listPath)
        .inputOptions(['-f', 'concat', '-safe', '0'])
        .outputOptions(['-c', 'copy'])
        .output(outputPath)
        .on('end', resolve)
        .on('error', reject)
        .run();
    });
    
  } finally {
    // 清理临时目录
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  
  return outputPath;
}

module.exports = {
  setupFFmpeg,
  probe,
  extractFrame,
  extractFramesByInterval,
  extractAudio,
  generateSprite,
  generatePreview
};
