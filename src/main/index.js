const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { setupFFmpeg, probe, extractFrame, extractFramesByInterval, extractAudio, generateSprite, generatePreview } = require('./ffmpeg');

let mainWindow;

// 默认设置
const DEFAULT_SETTINGS = {
  outputDir: '',
  tempDir: '',
  filePrefix: 'output',
};

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 1150,
    minHeight: 700,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    title: 'CM视频工具箱',
    backgroundColor: '#1a1a1a',
    show: false,
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // 开发时打开 DevTools
  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools();
  }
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

// 获取视频信息
ipcMain.handle('probe-video', async (event, filePath) => {
  try {
    const metadata = await probe(filePath);
    const video = metadata.streams.find(s => s.codec_type === 'video');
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
          fps: eval(video.r_frame_rate) || 0,
        } : null,
        audio: audio ? {
          codec: audio.codec_name,
          sampleRate: audio.sample_rate,
          channels: audio.channels,
        } : null,
      }
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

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

// 截帧
ipcMain.handle('task-extract-frame', async (event, { inputPath, outputDir, options }) => {
  try {
    notifyProgress('frame', 0, '开始截帧...');
    const format = options.format || 'png';
    const baseName = path.basename(inputPath, path.extname(inputPath));
    const outputPath = path.join(outputDir, `${baseName}_frame.${format}`);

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
    const baseName = path.basename(inputPath, path.extname(inputPath));
    const frameDir = path.join(outputDir, `${baseName}_frames`);
    if (!fs.existsSync(frameDir)) fs.mkdirSync(frameDir, { recursive: true });

    const files = await extractFramesByInterval(inputPath, frameDir, options);
    notifyProgress('frames', 100, `批量截帧完成，共 ${files.length} 帧`);
    return { success: true, outputDir: frameDir, count: files.length };
  } catch (err) {
    notifyProgress('frames', -1, `批量截帧失败: ${err.message}`);
    return { success: false, error: err.message };
  }
});

// 提取音频
ipcMain.handle('task-extract-audio', async (event, { inputPath, outputDir, options }) => {
  try {
    const codec = options.codec || 'mp3';
    notifyProgress('audio', 0, `开始提取音频 (${codec})...`);
    
    // 确保输出目录存在
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }
    
    const baseName = path.basename(inputPath, path.extname(inputPath));
    // opus使用ogg容器，提前设置好扩展名
    const ext = codec === 'opus' ? 'ogg' : 'mp3';
    const outputPath = path.join(outputDir, `${baseName}_audio.${ext}`);
    
    console.log('Audio extraction:', { inputPath, outputPath, codec, bitrate: options.bitrate });

    await extractAudio(inputPath, outputPath, options);
    notifyProgress('audio', 100, '音频提取完成');
    return { success: true, outputPath };
  } catch (err) {
    console.error('Audio extraction error:', err);
    notifyProgress('audio', -1, `音频提取失败: ${err.message}`);
    return { success: false, error: err.message };
  }
});

// 生成雪碧图
ipcMain.handle('task-generate-sprite', async (event, { inputPath, outputDir, options }) => {
  try {
    notifyProgress('sprite', 0, '开始生成雪碧图...');
    const baseName = path.basename(inputPath, path.extname(inputPath));
    const spriteDir = path.join(outputDir, `${baseName}_sprite`);
    if (!fs.existsSync(spriteDir)) fs.mkdirSync(spriteDir, { recursive: true });

    const result = await generateSprite(inputPath, spriteDir, options);
    notifyProgress('sprite', 100, '雪碧图生成完成');
    return { success: true, ...result };
  } catch (err) {
    notifyProgress('sprite', -1, `雪碧图生成失败: ${err.message}`);
    return { success: false, error: err.message };
  }
});

// 生成预览视频
ipcMain.handle('task-generate-preview', async (event, { inputPath, outputDir, options }) => {
  try {
    const codec = options.codec || 'h264';
    notifyProgress('preview', 0, `开始生成预览视频 (${codec})...`);
    const baseName = path.basename(inputPath, path.extname(inputPath));
    const outputPath = path.join(outputDir, `${baseName}_preview.mp4`);

    await generatePreview(inputPath, outputPath, options);
    notifyProgress('preview', 100, '预览视频生成完成');
    return { success: true, outputPath };
  } catch (err) {
    notifyProgress('preview', -1, `预览视频生成失败: ${err.message}`);
    return { success: false, error: err.message };
  }
});

// 导出截帧
ipcMain.handle('export-frames', async (event, { frames, format, quality, outputDir }) => {
  try {
    const savedPaths = [];
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      const baseName = `frame_${String(i + 1).padStart(4, '0')}`;
      const outputPath = path.join(outputDir, `${baseName}.${format}`);

      // 从 data URL 解码并保存
      const base64Data = frame.dataUrl.replace(/^data:image\/\w+;base64,/, '');
      const buffer = Buffer.from(base64Data, 'base64');
      fs.writeFileSync(outputPath, buffer);
      savedPaths.push(outputPath);
    }
    return { success: true, paths: savedPaths };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// 批量执行所有任务
ipcMain.handle('task-run-all', async (event, { inputPath, outputDir, tasks }) => {
  const results = {};

  if (tasks.frame) {
    try {
      const format = tasks.frame.format || 'png';
      const baseName = path.basename(inputPath, path.extname(inputPath));
      const outputPath = path.join(outputDir, `${baseName}_frame.${format}`);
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
      const baseName = path.basename(inputPath, path.extname(inputPath));
      const ext = codec === 'opus' ? 'ogg' : 'mp3';
      const outputPath = path.join(outputDir, `${baseName}_audio.${ext}`);
      await extractAudio(inputPath, outputPath, tasks.audio);
      notifyProgress('audio', 100, '音频提取完成');
      results.audio = { success: true, outputPath };
    } catch (err) {
      notifyProgress('audio', -1, `音频提取失败: ${err.message}`);
      results.audio = { success: false, error: err.message };
    }
  }

  if (tasks.sprite) {
    try {
      notifyProgress('sprite', 0, '开始生成雪碧图...');
      const baseName = path.basename(inputPath, path.extname(inputPath));
      const spriteDir = path.join(outputDir, `${baseName}_sprite`);
      if (!fs.existsSync(spriteDir)) fs.mkdirSync(spriteDir, { recursive: true });
      const result = await generateSprite(inputPath, spriteDir, tasks.sprite);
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
      const baseName = path.basename(inputPath, path.extname(inputPath));
      const outputPath = path.join(outputDir, `${baseName}_preview.mp4`);
      await generatePreview(inputPath, outputPath, tasks.preview);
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

ipcMain.handle('load-settings', () => {
  try {
    if (fs.existsSync(settingsPath)) {
      return JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
    }
  } catch (e) { }
  return DEFAULT_SETTINGS;
});

ipcMain.handle('save-settings', (event, settings) => {
  try {
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');
    return true;
  } catch (e) {
    return false;
  }
});
