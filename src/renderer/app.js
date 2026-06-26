// ============ State ============
let currentFile = null;
let videoInfo = null;
let settings = {};
let capturedFrames = [];
let currentFrameIndex = -1;
let videoElement = null;
let isDraggingTimeline = false;

// ============ DOM Ready ============
document.addEventListener('DOMContentLoaded', async () => {
  settings = await window.api.loadSettings();
  videoElement = document.getElementById('frame-preview-video');
  setupWindowControls();
  setupEventListeners();
  setupProgressListener();
  updateAudioBitrateOptions();
  
  // 初始状态：文件区域撑满
  document.getElementById('file-section').classList.add('initial-state');
  
  // 响应式布局检测
  checkLayout();
  window.addEventListener('resize', checkLayout);
});

// ============ Layout Check ============
function checkLayout() {
  const tasksSection = document.getElementById('tasks-section');
  const logBottom = document.getElementById('log-section-bottom');
  const isWide = window.innerWidth > 1360;
  
  if (isWide) {
    tasksSection.classList.add('wide-layout');
    logBottom.classList.add('hidden');
  } else {
    tasksSection.classList.remove('wide-layout');
    // 只有在任务区显示时才显示底部日志
    if (!tasksSection.classList.contains('hidden')) {
      logBottom.classList.remove('hidden');
    }
  }
}

// ============ Window Controls ============
function setupWindowControls() {
  document.getElementById('btn-minimize').addEventListener('click', () => {
    window.api.windowMinimize();
  });

  document.getElementById('btn-maximize').addEventListener('click', async () => {
    window.api.windowMaximize();
    updateMaximizeIcon();
  });

  document.getElementById('btn-close').addEventListener('click', () => {
    window.api.windowClose();
  });

  // 监听最大化状态变化
  window.addEventListener('resize', () => {
    updateMaximizeIcon();
  });
}

function updateMaximizeIcon() {
  const btn = document.getElementById('btn-maximize');
  // 简化处理：通过检测窗口大小判断是否最大化
  if (window.innerWidth >= screen.availWidth - 10) {
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
        <path d="M6 6h4V4H4v6h2V6zm8 8h4v4h-6v-2h2v-2zM4 14h2v4h4v2H4v-6zm14-4h-2V4h-6v2h4v4z"/>
      </svg>
    `;
  } else {
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
        <path d="M4 4h16v16H4V4zm2 2v12h12V6H6z"/>
      </svg>
    `;
  }
}

// ============ Event Listeners ============
function setupEventListeners() {
  // 文件选择
  document.getElementById('btn-select-file').addEventListener('click', selectFile);
  document.getElementById('btn-change-file').addEventListener('click', selectFile);

  // 拖拽
  const dropZone = document.getElementById('file-drop');
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('drag-over');
  });
  dropZone.addEventListener('dragleave', () => {
    dropZone.classList.remove('drag-over');
  });
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    const files = e.dataTransfer.files;
    if (files.length > 0) {
      loadFile(files[0].path);
    }
  });

  // 时间轴交互
  setupTimeline();

  // 截帧按钮
  document.getElementById('btn-capture-frame').addEventListener('click', captureCurrentFrame);
  document.getElementById('btn-export-frames').addEventListener('click', openExportModal);
  document.getElementById('btn-clear-frames').addEventListener('click', clearFrames);

  // 导出弹窗
  document.getElementById('btn-close-export').addEventListener('click', closeExportModal);
  document.getElementById('btn-cancel-export').addEventListener('click', closeExportModal);
  document.getElementById('btn-confirm-export').addEventListener('click', confirmExport);
  document.getElementById('export-format').addEventListener('change', updateExportHint);
  document.getElementById('export-quality').addEventListener('input', () => {
    document.getElementById('export-quality-label').textContent = document.getElementById('export-quality').value;
  });

  // 音频选项
  document.getElementById('audio-codec').addEventListener('change', updateAudioBitrateOptions);
  document.getElementById('audio-bitrate').addEventListener('change', updateAudioBitrateHint);

  // 雪碧图间隔
  document.getElementById('sprite-interval').addEventListener('input', updateSpriteInterval);

  // 预览视频编码变化
  document.getElementById('preview-codec').addEventListener('change', updatePreviewHint);

  // 执行任务
  document.getElementById('btn-run-tasks').addEventListener('click', () => runTasks());

  // 设置
  document.getElementById('btn-settings').addEventListener('click', openSettings);
  document.getElementById('btn-close-settings').addEventListener('click', closeSettings);
  document.getElementById('btn-cancel-settings').addEventListener('click', closeSettings);
  document.getElementById('btn-save-settings').addEventListener('click', saveSettings);
  document.getElementById('btn-select-output-dir').addEventListener('click', async () => {
    const dir = await window.api.selectDirectory('选择默认输出目录');
    if (dir) document.getElementById('setting-output-dir').value = dir;
  });
  document.getElementById('btn-select-temp-dir').addEventListener('click', async () => {
    const dir = await window.api.selectDirectory('选择临时文件目录');
    if (dir) document.getElementById('setting-temp-dir').value = dir;
  });
}

// ============ Timeline ============
function setupTimeline() {
  const track = document.getElementById('timeline-track');
  const thumb = document.getElementById('timeline-thumb');

  const updateTimeFromPosition = (e) => {
    if (!videoElement || !videoElement.duration) return;
    const rect = track.getBoundingClientRect();
    let percent = (e.clientX - rect.left) / rect.width;
    percent = Math.max(0, Math.min(1, percent));
    const time = percent * videoElement.duration;
    seekTo(time);
  };

  track.addEventListener('mousedown', (e) => {
    isDraggingTimeline = true;
    updateTimeFromPosition(e);
  });

  document.addEventListener('mousemove', (e) => {
    if (isDraggingTimeline) {
      updateTimeFromPosition(e);
    }
  });

  document.addEventListener('mouseup', () => {
    isDraggingTimeline = false;
  });
}

function seekTo(time) {
  if (!videoElement || !videoElement.duration) return;
  time = Math.max(0, Math.min(time, videoElement.duration));
  videoElement.currentTime = time;
  updateTimeline(time);
}

function updateTimeline(time) {
  if (!videoElement || !videoElement.duration) return;
  const percent = (time / videoElement.duration) * 100;
  document.getElementById('timeline-progress').style.width = percent + '%';
  document.getElementById('timeline-thumb').style.left = percent + '%';
  document.getElementById('current-time').textContent = formatTimePrecise(time);
}

// ============ File Handling ============
async function selectFile() {
  const filePath = await window.api.selectFile();
  if (filePath) {
    await loadFile(filePath);
  }
}

async function loadFile(filePath) {
  currentFile = filePath;
  const dropZone = document.getElementById('file-drop');
  const fileInfo = document.getElementById('file-info');
  const fileContent = document.getElementById('file-drop-content');
  const fileSection = document.getElementById('file-section');

  // 获取视频信息
  const result = await window.api.probeVideo(filePath);
  if (!result.success) {
    alert('无法读取视频文件: ' + result.error);
    return;
  }

  videoInfo = result.data;

  // 更新 UI
  fileSection.classList.remove('initial-state');
  dropZone.classList.add('has-file');
  fileContent.classList.add('hidden');
  fileInfo.classList.remove('hidden');

  document.getElementById('file-name').textContent = filePath.split(/[/\\]/).pop();

  const metaParts = [];
  if (videoInfo.video) {
    metaParts.push(`${videoInfo.video.width}×${videoInfo.video.height}`);
  }
  metaParts.push(formatDuration(videoInfo.duration));
  metaParts.push(formatSize(videoInfo.size));
  if (videoInfo.video) metaParts.push(videoInfo.video.codec);
  if (videoInfo.audio) metaParts.push(videoInfo.audio.codec);
  else metaParts.push('无音频');

  document.getElementById('file-meta').innerHTML = metaParts.map(m => `<span>${m}</span>`).join('');

  // 显示任务面板
  document.getElementById('tasks-section').classList.remove('hidden');
  
  // 清空已截帧
  clearFrames();
  
  // 重置日志
  resetLogs();
  
  // 检查布局
  checkLayout();

  // 加载视频预览
  loadVideoPreview(filePath);
}

function loadVideoPreview(filePath) {
  // 将文件路径转换为 file:// URL
  const videoUrl = 'file:///' + filePath.replace(/\\/g, '/');

  videoElement.src = videoUrl;
  videoElement.classList.remove('hidden');
  document.getElementById('frame-placeholder').classList.add('hidden');

  videoElement.addEventListener('loadedmetadata', () => {
    document.getElementById('total-duration').textContent = formatDuration(videoElement.duration);
    document.getElementById('btn-capture-frame').disabled = false;
    seekTo(0);
    // 自动计算雪碧图间隔
    calculateSpriteInterval(videoElement.duration);
  });

  videoElement.addEventListener('seeked', () => {
    // 视频帧已更新
  });

  videoElement.addEventListener('timeupdate', () => {
    if (!isDraggingTimeline) {
      updateTimeline(videoElement.currentTime);
    }
  });
}

// ============ Frame Capture ============
async function captureCurrentFrame() {
  if (!videoElement || !videoElement.duration) return;

  const canvas = document.createElement('canvas');
  canvas.width = videoElement.videoWidth;
  canvas.height = videoElement.videoHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(videoElement, 0, 0);

  const dataUrl = canvas.toDataURL('image/png');
  const time = videoElement.currentTime;

  capturedFrames.push({
    dataUrl,
    time,
    index: capturedFrames.length
  });

  addFrameToList(dataUrl, time, capturedFrames.length - 1);
  updateFrameCount();
  document.getElementById('btn-export-frames').disabled = false;
}

function addFrameToList(dataUrl, time, index) {
  const frameList = document.getElementById('frame-list');
  const thumb = document.createElement('div');
  thumb.className = 'frame-thumb';
  thumb.dataset.index = index;
  
  // 根据视频比例计算缩略图尺寸
  const thumbWidth = 150;
  let thumbHeight = 85;
  if (videoElement && videoElement.videoWidth && videoElement.videoHeight) {
    const aspectRatio = videoElement.videoWidth / videoElement.videoHeight;
    thumbHeight = Math.round(thumbWidth / aspectRatio);
  }
  thumb.style.setProperty('--thumb-width', thumbWidth + 'px');
  thumb.style.setProperty('--thumb-height', thumbHeight + 'px');
  
  thumb.innerHTML = `
    <img src="${dataUrl}" alt="帧 ${index + 1}">
    <span class="frame-thumb-time">${formatTimePrecise(time)}</span>
    <button class="frame-thumb-delete" title="删除">
      <svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor">
        <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
      </svg>
    </button>
  `;

  thumb.addEventListener('click', (e) => {
    if (e.target.closest('.frame-thumb-delete')) {
      e.stopPropagation();
      removeFrame(index);
      return;
    }
    selectFrame(index);
  });

  frameList.appendChild(thumb);
  frameList.scrollLeft = frameList.scrollWidth;
}

function selectFrame(index) {
  if (index < 0 || index >= capturedFrames.length) return;
  currentFrameIndex = index;

  // 更新选中状态
  document.querySelectorAll('.frame-thumb').forEach(t => t.classList.remove('active'));
  const thumb = document.querySelector(`.frame-thumb[data-index="${index}"]`);
  if (thumb) thumb.classList.add('active');

  // 跳转到对应时间
  seekTo(capturedFrames[index].time);
}

function removeFrame(index) {
  capturedFrames = capturedFrames.filter((_, i) => i !== index);
  rebuildFrameList();
  updateFrameCount();

  if (capturedFrames.length === 0) {
    document.getElementById('btn-export-frames').disabled = true;
  }
}

function clearFrames() {
  capturedFrames = [];
  currentFrameIndex = -1;
  document.getElementById('frame-list').innerHTML = '';
  document.getElementById('btn-export-frames').disabled = true;
  updateFrameCount();
}

function rebuildFrameList() {
  const frameList = document.getElementById('frame-list');
  frameList.innerHTML = '';
  capturedFrames.forEach((frame, index) => {
    frame.index = index;
    addFrameToList(frame.dataUrl, frame.time, index);
  });
}

function updateFrameCount() {
  document.getElementById('frame-count').textContent = capturedFrames.length;
}

// ============ Export Modal ============
function openExportModal() {
  if (capturedFrames.length === 0) return;
  document.getElementById('modal-export').classList.remove('hidden');
  document.getElementById('export-frame-count').textContent = capturedFrames.length;

  // 默认选择当前帧
  const radioCurrent = document.querySelector('input[name="export-range"][value="current"]');
  const radioAll = document.querySelector('input[name="export-range"][value="all"]');
  if (currentFrameIndex >= 0) {
    radioCurrent.checked = true;
  } else {
    radioAll.checked = true;
  }

  updateExportHint();
}

function closeExportModal() {
  document.getElementById('modal-export').classList.add('hidden');
}

function updateExportHint() {
  const format = document.getElementById('export-format').value;
  const qualityGroup = document.getElementById('export-quality-group');
  const hint = document.getElementById('export-hint');

  if (format === 'png') {
    qualityGroup.style.display = 'none';
    hint.textContent = 'PNG 为无损格式，文件较大';
  } else {
    qualityGroup.style.display = 'flex';
    if (format === 'jpg') {
      hint.textContent = 'JPG 建议 85-95';
    } else {
      hint.textContent = 'WebP 同画质下比 JPG 更小，建议 80-90';
    }
  }
}

async function confirmExport() {
  const format = document.getElementById('export-format').value;
  const quality = parseInt(document.getElementById('export-quality').value);
  const range = document.querySelector('input[name="export-range"]:checked').value;

  let framesToExport = [];
  if (range === 'current' && currentFrameIndex >= 0) {
    framesToExport = [capturedFrames[currentFrameIndex]];
  } else {
    framesToExport = [...capturedFrames];
  }

  if (framesToExport.length === 0) {
    alert('没有可导出的帧');
    return;
  }

  // 选择保存目录
  const outputDir = await window.api.selectDirectory('选择保存目录');
  if (!outputDir) return;

  closeExportModal();

  // 对于 PNG，直接保存；对于 JPG/WebP，需要重新编码
  const framesToSave = framesToExport.map(frame => {
    if (format === 'png') {
      return frame;
    }
    // 重新编码为指定格式和画质
    return {
      ...frame,
      dataUrl: reencodeFrame(frame.dataUrl, format, quality)
    };
  });

  const result = await window.api.exportFrames({
    frames: framesToSave,
    format,
    quality,
    outputDir
  });

  if (result.success) {
    addLog('system', `导出完成，共 ${result.paths.length} 帧`, 'success');
  } else {
    addLog('system', `导出失败: ${result.error}`, 'error');
  }
}

function reencodeFrame(dataUrl, format, quality) {
  const img = new Image();
  img.src = dataUrl;

  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);

  const mimeType = format === 'jpg' ? 'image/jpeg' : 'image/webp';
  return canvas.toDataURL(mimeType, quality / 100);
}

// ============ Audio Options ============
function updateAudioBitrateOptions() {
  const codec = document.getElementById('audio-codec').value;
  const bitrateSelect = document.getElementById('audio-bitrate');

  if (codec === 'mp3') {
    bitrateSelect.innerHTML = `
      <option value="128k" selected>128 kbps</option>
      <option value="192k">192 kbps</option>
      <option value="256k">256 kbps</option>
      <option value="320k">320 kbps</option>
    `;
  } else if (codec === 'opus') {
    bitrateSelect.innerHTML = `
      <option value="32k" selected>32 kbps</option>
      <option value="64k">64 kbps</option>
      <option value="96k">96 kbps</option>
      <option value="128k">128 kbps</option>
      <option value="192k">192 kbps</option>
    `;
  }

  updateAudioBitrateHint();
}

function updateAudioBitrateHint() {
  const codec = document.getElementById('audio-codec').value;
  const bitrate = document.getElementById('audio-bitrate').value;
  const hint = document.getElementById('audio-hint');

  const hints = {
    mp3: {
      '128k': 'MP3 128kbps 适合语音播客，音乐场景可能听出压缩痕迹',
      '192k': 'MP3 192kbps 对大多数场景已足够，基本听不出与原始音质的区别',
      '256k': 'MP3 256kbps 高品质，适合对音质有要求的场景',
      '320k': 'MP3 320kbps 最高品质，文件较大但音质最佳',
    },
    opus: {
      '32k': 'Opus 32kbps 效率极高，适合语音场景，推荐日常使用',
      '64k': 'Opus 64kbps 高品质，基本听不出与高码率的区别',
      '96k': 'Opus 96kbps 极高品质，适合对音质敏感的场景',
      '128k': 'Opus 128kbps 超高品质，远超大多数人的听觉分辨能力',
      '192k': 'Opus 192kbps 顶级品质，适合专业音频工作',
    }
  };

  hint.textContent = hints[codec]?.[bitrate] || '';
}

// ============ Sprite Interval ============
function updateSpriteInterval() {
  const interval = document.getElementById('sprite-interval').value;
  document.getElementById('sprite-interval-label').textContent = interval + 's';
}

function calculateSpriteInterval(duration) {
  // 根据视频时长自动计算合适的间隔，目标约20-30帧
  let interval = Math.max(2, Math.min(60, Math.round(duration / 25)));
  document.getElementById('sprite-interval').value = interval;
  document.getElementById('sprite-interval-label').textContent = interval + 's';
}

// ============ Preview Hint ============
function updatePreviewHint() {
  const codec = document.getElementById('preview-codec').value;
  const hint = document.getElementById('preview-hint');
  if (codec === 'h264') {
    hint.textContent = 'H.264 + MP3 128kbps 兼容性好，适合分享';
  } else {
    hint.textContent = 'H.265 + Opus 64kbps 体积更小，画质更好';
  }
}

// ============ Task Execution ============
async function runTasks() {
  if (!currentFile) return;

  const outputDir = settings.outputDir || currentFile.replace(/[/\\][^/\\]+$/, '');
  
  // 清空默认日志
  const logLists = getActiveLogLists();
  logLists.forEach(logList => {
    logList.innerHTML = '';
  });

  const tasks = {};

  // 收集启用的任务
  if (document.getElementById('audio-enable').checked) {
    tasks.audio = {
      codec: document.getElementById('audio-codec').value,
      bitrate: document.getElementById('audio-bitrate').value,
    };
  }

  if (document.getElementById('sprite-enable').checked) {
    tasks.sprite = {
      width: parseInt(document.getElementById('sprite-width').value) || 160,
      cols: parseInt(document.getElementById('sprite-cols').value) || 10,
      interval: parseInt(document.getElementById('sprite-interval').value) || 10,
      quality: 75,
      format: 'webp',
    };
  }

  if (document.getElementById('preview-enable').checked) {
    tasks.preview = {
      width: parseInt(document.getElementById('preview-width').value) || 640,
      codec: document.getElementById('preview-codec').value,
      clips: parseInt(document.getElementById('preview-clips').value) || 5,
      clipDuration: parseFloat(document.getElementById('preview-clip-duration').value) || 1,
      random: document.getElementById('preview-random').checked,
      includeAudio: document.getElementById('preview-audio').checked,
    };
  }

  if (Object.keys(tasks).length === 0) {
    addLog('system', '请至少选择一个任务', 'error');
    return;
  }

  // 禁用按钮
  document.getElementById('btn-run-tasks').disabled = true;

  // 执行任务
  if (tasks.audio) {
    addLog('audio', '准备中...', 'running');
    console.log('Audio task:', tasks.audio);
    const res = await window.api.extractAudio({ inputPath: currentFile, outputDir, options: tasks.audio });
    console.log('Audio result:', res);
    updateLog('audio', res.success ? `完成` : `失败: ${res.error}`, res.success ? 'success' : 'error', res.outputPath);
  }

  if (tasks.sprite) {
    addLog('sprite', '准备中...', 'running');
    console.log('Sprite task:', tasks.sprite);
    const res = await window.api.generateSprite({ inputPath: currentFile, outputDir, options: tasks.sprite });
    console.log('Sprite result:', res);
    updateLog('sprite', res.success ? `完成` : `失败: ${res.error}`, res.success ? 'success' : 'error', res.spritePath);
  }

  if (tasks.preview) {
    addLog('preview', '准备中...', 'running');
    console.log('Preview task:', tasks.preview);
    const res = await window.api.generatePreview({ inputPath: currentFile, outputDir, options: tasks.preview });
    console.log('Preview result:', res);
    updateLog('preview', res.success ? `完成` : `失败: ${res.error}`, res.success ? 'success' : 'error', res.outputPath);
  }

  // 恢复按钮
  document.getElementById('btn-run-tasks').disabled = false;
}

// ============ Progress ============
function setupProgressListener() {
  window.api.onProgress(({ taskId, progress, message }) => {
    if (progress >= 0) {
      updateLog(taskId, message, 'running');
    } else {
      updateLog(taskId, message, 'error');
    }
  });
}

// ============ Logging ============
function resetLogs() {
  const logLists = getActiveLogLists();
  logLists.forEach(logList => {
    logList.innerHTML = `
      <div class="log-item">
        <span class="log-task">系统</span>
        <span class="log-msg">等待任务开始...</span>
        <span class="log-status idle">空闲</span>
      </div>
    `;
  });
}

function getActiveLogLists() {
  const lists = [];
  const logSide = document.getElementById('log-list-side');
  const logBottom = document.getElementById('log-list-bottom');
  
  if (logSide && logSide.offsetParent !== null) {
    lists.push(logSide);
  }
  if (logBottom && logBottom.offsetParent !== null) {
    lists.push(logBottom);
  }
  return lists;
}

function addLog(taskId, message, status) {
  const taskNames = {
    audio: '音频',
    sprite: '雪碧图',
    preview: '预览',
    system: '系统'
  };

  const logLists = getActiveLogLists();
  
  logLists.forEach(logList => {
    const item = document.createElement('div');
    item.className = 'log-item';
    item.id = `log-${taskId}-${logList.id}`;
    item.innerHTML = `
      <span class="log-task">${taskNames[taskId] || taskId}</span>
      <span class="log-msg">${message}</span>
      <span class="log-status ${status}">${status === 'running' ? '<span class="spinner"></span> 执行中' : status === 'success' ? '<span class="status-dot"></span>完成' : '<span class="status-dot"></span>失败'}</span>
    `;
    logList.appendChild(item);
    logList.scrollTop = logList.scrollHeight;
  });
}

function updateLog(taskId, message, status, filePath) {
  const logLists = getActiveLogLists();
  
  logLists.forEach(logList => {
    const item = document.getElementById(`log-${taskId}-${logList.id}`);
    if (!item) return;
    
    item.querySelector('.log-msg').textContent = message;
    const statusEl = item.querySelector('.log-status');
    statusEl.className = `log-status ${status}`;
    
    if (status === 'success' && filePath) {
      // 使用自定义属性存储路径，避免HTML转义问题
      statusEl.innerHTML = `
        <span class="log-actions">
          <button class="log-action btn-open-file" title="打开文件">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg>
            打开
          </button>
          <button class="log-action btn-open-folder" title="打开所在文件夹">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>
            文件夹
          </button>
        </span>
        <span class="status-dot"></span>完成
      `;
      
      // 绑定事件，使用闭包保存路径
      const openBtn = statusEl.querySelector('.btn-open-file');
      const folderBtn = statusEl.querySelector('.btn-open-folder');
      
      openBtn.addEventListener('click', () => {
        console.log('Opening file:', filePath);
        window.api.openFile(filePath);
      });
      
      folderBtn.addEventListener('click', () => {
        console.log('Opening folder:', filePath);
        window.api.openFolder(filePath);
      });
    } else {
      statusEl.innerHTML = status === 'running' ? '<span class="spinner"></span> 执行中' : status === 'success' ? '<span class="status-dot"></span>完成' : '<span class="status-dot"></span>失败';
    }
    
    logList.scrollTop = logList.scrollHeight;
  });
}

async function openFile(filePath) {
  await window.api.openFile(filePath);
}

async function openFolder(filePath) {
  await window.api.openFolder(filePath);
}

// ============ Utilities ============
function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatTimePrecise(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

// ============ Settings ============
function openSettings() {
  document.getElementById('modal-settings').classList.remove('hidden');
  document.getElementById('setting-output-dir').value = settings.outputDir || '';
  document.getElementById('setting-temp-dir').value = settings.tempDir || '';
  document.getElementById('setting-prefix').value = settings.filePrefix || 'output';
}

function closeSettings() {
  document.getElementById('modal-settings').classList.add('hidden');
}

async function saveSettings() {
  settings.outputDir = document.getElementById('setting-output-dir').value;
  settings.tempDir = document.getElementById('setting-temp-dir').value;
  settings.filePrefix = document.getElementById('setting-prefix').value;
  await window.api.saveSettings(settings);
  closeSettings();
}
