const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { setupFFmpeg, probe, getAudioTracks, extractFrame, extractFramesByInterval, extractAudio, generateSprite, generatePreview, detectHwEncoders } = require('./ffmpeg');

let mainWindow;

// 默认设置
const DEFAULT_SETTINGS = {
  outputDir: '',
};

// 校验保存的窗口位置是否仍落在某个显示器内（避免外接屏拔掉后窗口跑到屏幕外）
function boundsVisible(b) {
  if (!b || typeof b.x !== 'number' || typeof b.y !== 'number') return false;
  return screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return b.x < a.x + a.width && b.x + (b.width || 0) > a.x &&
           b.y < a.y + a.height && b.y + (b.height || 0) > a.y;
  });
}

function createWindow() {
  const saved = readSettings();
  const b = saved.windowBounds || {};
  const useSavedPos = boundsVisible(b);

  mainWindow = new BrowserWindow({
    width: b.width || 1200,
    height: b.height || 800,
    x: useSavedPos ? b.x : undefined,
    y: useSavedPos ? b.y : undefined,
    minWidth: 1150,
    minHeight: 700,
    frame: false,
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    title: 'CM视频工具箱',
    backgroundColor: '#1a1a1a',
    show: false,
  });

  if (saved.windowMaximized) mainWindow.maximize();

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // 关闭时记住尺寸/位置/最大化状态（合并写入，不影响其它设置）
  mainWindow.on('close', () => {
    try {
      const s = readSettings();
      s.windowBounds = mainWindow.getNormalBounds();
      s.windowMaximized = mainWindow.isMaximized();
      writeSettings(s);
    } catch (e) { }
  });

  // DevTools 默认不自动打开（需要时按 F12 / Ctrl+Shift+I 手动打开）
}

app.whenReady().then(() => {
  setupFFmpeg();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ============ Window Controls ============

ipcMain.on('window-minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window-maximize', () => {
  if (mainWindow) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
});

ipcMain.on('window-close', () => {
  if (mainWindow) mainWindow.close();
});

ipcMain.handle('window-is-maximized', () => {
  return mainWindow ? mainWindow.isMaximized() : false;
});

// ============ IPC Handlers ============

// 选择文件
ipcMain.handle('select-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择视频文件',
    filters: [
      { name: '视频文件', extensions: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv', 'ts', 'm4v'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

// 选择多个文件（批量）
ipcMain.handle('select-files', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择视频文件',
    filters: [
      { name: '视频文件', extensions: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv', 'ts', 'm4v'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile', 'multiSelections']
  });
  if (result.canceled) return [];
  return result.filePaths;
});

// 选择目录
ipcMain.handle('select-directory', async (event, title = '选择目录') => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title,
    properties: ['openDirectory']
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

// 打开文件
ipcMain.handle('open-file', async (event, filePath) => {
  try {
    console.log('Opening file:', filePath);
    const result = await shell.openPath(filePath);
    console.log('Open file result:', result);
    return { success: true };
  } catch (err) {
    console.error('Open file error:', err);
    return { success: false, error: err.message };
  }
});

// 打开文件所在位置
ipcMain.handle('open-folder', async (event, filePath) => {
  try {
    console.log('Opening folder for:', filePath);
    shell.showItemInFolder(filePath);
    return { success: true };
  } catch (err) {
    console.error('Open folder error:', err);
    return { success: false, error: err.message };
  }
});

// 用系统默认浏览器打开外部链接（仅允许 http/https）
ipcMain.handle('open-external', async (event, url) => {
  try {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
      return { success: true };
    }
    return { success: false, error: 'invalid url' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// 获取视频信息
ipcMain.handle('probe-video', async (event, filePath) => {
  try {
    const metadata = await probe(filePath);
    const video = metadata.streams.find(s => s.codec_type === 'video');
    const audioTracks = getAudioTracks(metadata);
    const audio = metadata.streams.find(s => s.codec_type === 'audio');
    return {
      success: true,
      data: {
        duration: parseFloat(metadata.format.duration),
        size: parseInt(metadata.format.size),
        bitrate: parseInt(metadata.format.bit_rate),
        format: metadata.format.format_name,
        video: video ? {
          codec: video.codec_name,
          width: video.width,
          height: video.height,
          fps: parseFrameRate(video.r_frame_rate),
        } : null,
        // audio 保留为「第一条音轨」，供只关心有无音频的旧逻辑使用
        audio: audio ? {
          codec: audio.codec_name,
          sampleRate: audio.sample_rate,
          channels: audio.channels,
        } : null,
        audioTracks,
      }
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ffprobe 的 r_frame_rate 形如 "30000/1001"，解析成小数（不用 eval）
function parseFrameRate(rate) {
  if (!rate) return 0;
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec(String(rate).trim());
  if (m) {
    const den = parseInt(m[2], 10);
    return den ? parseInt(m[1], 10) / den : 0;
  }
  return parseFloat(rate) || 0;
}

// 任务进度通知
let progressCallback = null;

ipcMain.on('set-progress-callback', (event) => {
  progressCallback = (data) => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('task-progress', data);
    }
  };
});

function notifyProgress(taskId, progress, message) {
  if (progressCallback) {
    progressCallback({ taskId, progress, message });
  }
}

// 所有产物统一放到「以视频文件名命名的文件夹」中，避免批量处理时文件混乱
function getJobDir(outputDir, inputPath) {
  const baseName = path.basename(inputPath, path.extname(inputPath));
  const jobDir = path.join(outputDir, baseName);
  if (!fs.existsSync(jobDir)) fs.mkdirSync(jobDir, { recursive: true });
  return jobDir;
}

// 运行中任务的取消控制器：taskId -> { cancelled, current(ffmpeg cmd) }
const runningTasks = {};

// 点击「终止」：标记取消并杀掉当前 ffmpeg 进程
ipcMain.on('cancel-task', (event, taskId) => {
  const ctrl = runningTasks[taskId];
  if (!ctrl) return;
  ctrl.cancelled = true;
  if (ctrl.current) {
    try { ctrl.current.kill('SIGKILL'); } catch (e) {}
  }
});

// 删除半成品文件（取消后清理）
function cleanupFiles(paths) {
  for (const p of paths) {
    try { if (p && fs.existsSync(p)) fs.unlinkSync(p); } catch (e) {}
  }
}

// 多音轨导出时的文件名：单音轨仍叫 audio.xxx（保持兼容），多音轨加序号和语言标记
function audioFileName(track, totalTracks, ext) {
  if (totalTracks <= 1) return `audio.${ext}`;
  const parts = [`audio_t${track.index + 1}`];
  const lang = (track.language || '').replace(/[^A-Za-z0-9-]/g, '').toLowerCase().slice(0, 8);
  if (lang && lang !== 'und') parts.push(lang);
  return `${parts.join('_')}.${ext}`;
}

/**
 * 导出音轨：按选择逐条导出，每条一个文件。
 * 选轨规则：options.tracks 数组 = 显式选择；options.trackMode === 'default' = 只导默认轨；
 * 其余情况 = 全部音轨。
 * 出错/取消时只清理当前这条的半成品，已完成的音轨文件保留。
 */
async function extractAudioTracks({ inputPath, outputDir, options, controller, onProgress }) {
  let meta = null;
  try { meta = await probe(inputPath); } catch (e) { /* 探测失败则按无音轨处理 */ }
  const tracks = meta ? getAudioTracks(meta) : [];
  if (tracks.length === 0) return { success: false, skipped: true };

  const duration = meta ? parseFloat(meta.format.duration) || 0 : 0;
  const ext = (options.codec || 'mp3') === 'opus' ? 'ogg' : 'mp3';

  let wanted;
  if (Array.isArray(options.tracks)) {
    wanted = options.tracks.filter(i => Number.isInteger(i) && i >= 0 && i < tracks.length);
  } else if (options.trackMode === 'default') {
    wanted = [(tracks.find(tr => tr.isDefault) || tracks[0]).index];
  } else {
    wanted = tracks.map(tr => tr.index);
  }
  wanted = [...new Set(wanted)].sort((a, b) => a - b);
  if (wanted.length === 0) return { success: false, skipped: true };

  const jobDir = getJobDir(outputDir, inputPath);
  const outputs = [];
  let currentPath = null;
  try {
    for (let n = 0; n < wanted.length; n++) {
      const track = tracks[wanted[n]];
      currentPath = path.join(jobDir, audioFileName(track, tracks.length, ext));
      const prefix = wanted.length > 1 ? `音轨 ${n + 1}/${wanted.length}：` : '';
      await extractAudio(
        inputPath,
        currentPath,
        { ...options, trackIndex: track.index, duration },
        (pct, msg) => onProgress && onProgress(Math.round((n * 100 + pct) / wanted.length), prefix + msg),
        controller
      );
      outputs.push({ path: currentPath, track });
      currentPath = null;
    }
  } catch (err) {
    if (currentPath) cleanupFiles([currentPath]);
    err.outputs = outputs;
    throw err;
  }

  return {
    success: true,
    outputPath: outputs[0].path,          // 兼容只取单个产物的调用方
    outputPaths: outputs.map(o => o.path),
    tracks: outputs.map(o => ({ ...o.track, outputPath: o.path })),
    count: outputs.length,
    totalTracks: tracks.length,
  };
}

// 截帧
ipcMain.handle('task-extract-frame', async (event, { inputPath, outputDir, options }) => {
  try {
    notifyProgress('frame', 0, '开始截帧...');
    const format = options.format || 'png';
    const jobDir = getJobDir(outputDir, inputPath);
    const outputPath = path.join(jobDir, `frame.${format}`);

    await extractFrame(inputPath, outputPath, options);
    notifyProgress('frame', 100, '截帧完成');
    return { success: true, outputPath };
  } catch (err) {
    notifyProgress('frame', -1, `截帧失败: ${err.message}`);
    return { success: false, error: err.message };
  }
});

// 批量截帧
ipcMain.handle('task-extract-frames', async (event, { inputPath, outputDir, options }) => {
  try {
    notifyProgress('frames', 0, '开始批量截帧...');
    const frameDir = path.join(getJobDir(outputDir, inputPath), 'frames');
    if (!fs.existsSync(frameDir)) fs.mkdirSync(frameDir, { recursive: true });

    const files = await extractFramesByInterval(inputPath, frameDir, options, (pct, msg) => notifyProgress('frames', pct, msg));
    notifyProgress('frames', 100, `批量截帧完成，共 ${files.length} 帧`);
    return { success: true, outputDir: frameDir, count: files.length };
  } catch (err) {
    notifyProgress('frames', -1, `批量截帧失败: ${err.message}`);
    return { success: false, error: err.message };
  }
});

// 提取音频（支持多音轨：每条音轨一个文件）
ipcMain.handle('task-extract-audio', async (event, { inputPath, outputDir, options }) => {
  const controller = { cancelled: false, current: null };
  runningTasks['audio'] = controller;
  const codec = options.codec || 'mp3';
  try {
    notifyProgress('audio', 0, `开始提取音频 (${codec})...`);
    const res = await extractAudioTracks({
      inputPath, outputDir, options, controller,
      onProgress: (pct, msg) => notifyProgress('audio', pct, msg),
    });
    if (res.skipped) return res; // 源视频无音轨：跳过而非报错
    notifyProgress('audio', 100, res.count > 1 ? `音频提取完成，共 ${res.count} 条音轨` : '音频提取完成');
    return res;
  } catch (err) {
    if (controller.cancelled || err.cancelled) {
      return { success: false, cancelled: true };
    }
    notifyProgress('audio', -1, `音频提取失败: ${err.message}`);
    return { success: false, error: err.message, details: err.stderr || '' };
  } finally {
    delete runningTasks['audio'];
  }
});

// 生成雪碧图
ipcMain.handle('task-generate-sprite', async (event, { inputPath, outputDir, options }) => {
  const controller = { cancelled: false, current: null };
  runningTasks['sprite'] = controller;
  const jobDir = getJobDir(outputDir, inputPath);
  const format = options.format || 'webp';
  try {
    notifyProgress('sprite', 0, '开始生成雪碧图...');
    const result = await generateSprite(inputPath, jobDir, options, (pct, msg) => notifyProgress('sprite', pct, msg), controller);
    notifyProgress('sprite', 100, '雪碧图生成完成');
    return { success: true, ...result };
  } catch (err) {
    if (controller.cancelled || err.cancelled) {
      cleanupFiles([path.join(jobDir, `sprite.${format}`), path.join(jobDir, 'sprite.vtt')]);
      return { success: false, cancelled: true };
    }
    notifyProgress('sprite', -1, `雪碧图生成失败: ${err.message}`);
    return { success: false, error: err.message, details: err.stderr || '' };
  } finally {
    delete runningTasks['sprite'];
  }
});

// 获取本机可用的硬件编码器
ipcMain.handle('get-hw-encoders', async () => {
  try { return await detectHwEncoders(); } catch (e) { return []; }
});

// 生成预览视频
ipcMain.handle('task-generate-preview', async (event, { inputPath, outputDir, options }) => {
  const controller = { cancelled: false, current: null };
  runningTasks['preview'] = controller;
  const codec = options.codec || 'h264';
  const format = (options.format || 'mp4').toLowerCase();
  const ext = format === 'gif' ? 'gif' : (format === 'webp' ? 'webp' : 'mp4');
  const outputPath = path.join(getJobDir(outputDir, inputPath), `preview.${ext}`);
  try {
    notifyProgress('preview', 0, `开始生成预览 (${codec})...`);
    await generatePreview(inputPath, outputPath, options, (pct, msg) => notifyProgress('preview', pct, msg), controller);
    notifyProgress('preview', 100, '预览生成完成');
    let size = 0;
    try { size = fs.statSync(outputPath).size; } catch (e) {}
    return { success: true, outputPath, size };
  } catch (err) {
    if (controller.cancelled || err.cancelled) {
      cleanupFiles([outputPath]);
      return { success: false, cancelled: true };
    }
    notifyProgress('preview', -1, `预览视频生成失败: ${err.message}`);
    return { success: false, error: err.message, details: err.stderr || '' };
  } finally {
    delete runningTasks['preview'];
  }
});

// 导出截帧
ipcMain.handle('export-frames', async (event, { frames, format, quality, outputDir, inputPath }) => {
  try {
    // 直接存入「以视频文件名命名的文件夹」，与其它任务产物一致，不再询问
    const jobDir = getJobDir(outputDir, inputPath);

    // 接着已有的 frame_xxxx 序号继续编号，避免多次导出互相覆盖
    let startIndex = 0;
    try {
      fs.readdirSync(jobDir).forEach(f => {
        const m = /^frame_(\d+)\./.exec(f);
        if (m) startIndex = Math.max(startIndex, parseInt(m[1], 10));
      });
    } catch (e) {}

    const savedPaths = [];
    let totalSize = 0;
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      const fileName = `frame_${String(startIndex + i + 1).padStart(4, '0')}`;
      const outputPath = path.join(jobDir, `${fileName}.${format}`);

      // 从 data URL 解码并保存
      const base64Data = frame.dataUrl.replace(/^data:image\/\w+;base64,/, '');
      const buffer = Buffer.from(base64Data, 'base64');
      fs.writeFileSync(outputPath, buffer);
      savedPaths.push(outputPath);
      totalSize += buffer.length;
    }
    return { success: true, paths: savedPaths, dir: jobDir, size: totalSize };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// 批量执行所有任务
ipcMain.handle('task-run-all', async (event, { inputPath, outputDir, tasks }) => {
  const results = {};
  const jobDir = getJobDir(outputDir, inputPath);

  if (tasks.frame) {
    try {
      const format = tasks.frame.format || 'png';
      const outputPath = path.join(jobDir, `frame.${format}`);
      notifyProgress('frame', 0, '开始截帧...');
      await extractFrame(inputPath, outputPath, tasks.frame);
      notifyProgress('frame', 100, '截帧完成');
      results.frame = { success: true, outputPath };
    } catch (err) {
      notifyProgress('frame', -1, `截帧失败: ${err.message}`);
      results.frame = { success: false, error: err.message };
    }
  }

  if (tasks.audio) {
    try {
      const codec = tasks.audio.codec || 'mp3';
      notifyProgress('audio', 0, `开始提取音频 (${codec})...`);
      const res = await extractAudioTracks({
        inputPath, outputDir, options: tasks.audio,
        onProgress: (pct, msg) => notifyProgress('audio', pct, msg),
      });
      if (!res.skipped) {
        notifyProgress('audio', 100, res.count > 1 ? `音频提取完成，共 ${res.count} 条音轨` : '音频提取完成');
      }
      results.audio = res;
    } catch (err) {
      notifyProgress('audio', -1, `音频提取失败: ${err.message}`);
      results.audio = { success: false, error: err.message };
    }
  }

  if (tasks.sprite) {
    try {
      notifyProgress('sprite', 0, '开始生成雪碧图...');
      const result = await generateSprite(inputPath, jobDir, tasks.sprite, (pct, msg) => notifyProgress('sprite', pct, msg));
      notifyProgress('sprite', 100, '雪碧图生成完成');
      results.sprite = { success: true, ...result };
    } catch (err) {
      notifyProgress('sprite', -1, `雪碧图生成失败: ${err.message}`);
      results.sprite = { success: false, error: err.message };
    }
  }

  if (tasks.preview) {
    try {
      const codec = tasks.preview.codec || 'h264';
      notifyProgress('preview', 0, `开始生成预览视频 (${codec})...`);
      const outputPath = path.join(jobDir, 'preview.mp4');
      await generatePreview(inputPath, outputPath, tasks.preview, (pct, msg) => notifyProgress('preview', pct, msg));
      notifyProgress('preview', 100, '预览视频生成完成');
      results.preview = { success: true, outputPath };
    } catch (err) {
      notifyProgress('preview', -1, `预览视频生成失败: ${err.message}`);
      results.preview = { success: false, error: err.message };
    }
  }

  return results;
});

// 保存/加载设置
const settingsPath = path.join(app.getPath('userData'), 'settings.json');

function readSettings() {
  try {
    if (fs.existsSync(settingsPath)) {
      return JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
    }
  } catch (e) { }
  return { ...DEFAULT_SETTINGS };
}

function writeSettings(obj) {
  try {
    fs.writeFileSync(settingsPath, JSON.stringify(obj, null, 2), 'utf-8');
    return true;
  } catch (e) {
    return false;
  }
}

ipcMain.handle('load-settings', () => readSettings());

// 合并写入：渲染端只更新它关心的字段，不覆盖窗口位置/最近文件等其它字段
ipcMain.handle('save-settings', (event, settings) => {
  return writeSettings({ ...readSettings(), ...settings });
});
