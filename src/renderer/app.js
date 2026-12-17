// ============ State ============
let currentFile = null;
let videoInfo = null;
let settings = {};
let capturedFrames = [];
let currentFrameIndex = -1;
let videoElement = null;
let isDraggingTimeline = false;
// 画面预览方式：'video' = 内嵌 <video>；'ffmpeg' = 格式不受 WebView 支持时由 FFmpeg 抓帧显示（审计 P1-1）
let previewMode = 'video';
let previewTime = 0;
const MAX_FRAMES = 300; // 截帧数量上限，防止内存无限增长（审计 P2-8）

// ============ DOM Ready ============
document.addEventListener('DOMContentLoaded', async () => {
  settings = await window.api.loadSettings();
  videoElement = document.getElementById('frame-preview-video');
  setupVideoElement();
  setupWindowControls();
  setupEventListeners();
  setupModeTabs();
  setupBatch();
  setupPresets();
  setupAudioTracks();
  updateAudioBitrateOptions();
  updatePreviewFormatFields();
  renderRecentFiles();

  // 初始状态 + 布局 + 语言：同步立即应用，确保首屏即正确（不被慢速硬件检测阻塞）
  document.getElementById('file-section').classList.add('initial-state');
  checkLayout();
  window.addEventListener('resize', checkLayout);

  window.I18n.setApplyHook(onLangApplied);
  window.I18n.capture();
  const lang = settings.lang || window.I18n.detect();
  document.getElementById('setting-lang').value = lang;
  window.I18n.apply(lang);

  // 启动自检：ffmpeg/ffprobe 缺失或缺 DLL 时立即明确提示（审计 C2/Q-07）
  checkFfmpeg();

  // 硬件编码器检测较慢（会跑 ffmpeg），放后台异步进行，完成后再填充编码下拉与徽章
  populatePreviewCodecs();
});

async function checkFfmpeg() {
  let st;
  try { st = await window.api.ffmpegStatus(); } catch (e) { st = { ok: false, error: String(e) }; }
  if (!st.ok) {
    const msg = t('FFmpeg 不可用，转码类功能无法使用：') + (st.error || '');
    addLog('system', msg, 'error');
    alert(msg);
  }
}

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
  document.getElementById('btn-minimize').addEventListener('click', () => window.api.windowMinimize());
  document.getElementById('btn-maximize').addEventListener('click', () => window.api.windowToggleMaximize());
  document.getElementById('btn-close').addEventListener('click', () => window.api.windowClose());
  window.api.onWindowResized(() => updateMaximizeIcon());
  updateMaximizeIcon();
}

async function updateMaximizeIcon() {
  const btn = document.getElementById('btn-maximize');
  let max = false;
  try { max = await window.api.windowIsMaximized(); } catch (e) {}
  btn.innerHTML = max
    ? `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
        <rect x="4" y="8" width="12" height="12" rx="1.5"/>
        <path d="M8 8V4h12v12h-4"/>
      </svg>`
    : `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
        <rect x="5" y="5" width="14" height="14" rx="1.5"/>
      </svg>`;
}

// ============ Event Listeners ============
function setupEventListeners() {
  // 文件选择 - 点击整个导入区域(含边距)即可选择；已加载文件时交给“更换文件”按钮
  document.getElementById('file-drop').addEventListener('click', () => {
    if (document.getElementById('file-drop').classList.contains('has-file')) return;
    selectFile();
  });
  document.getElementById('btn-change-file').addEventListener('click', (e) => {
    e.stopPropagation();
    selectFile();
  });

  // 拖拽：由 Tauri 提供真实路径；拖到别处不会让页面导航到被拖入的文件（审计 P2-16）
  const dropZone = document.getElementById('file-drop');
  window.api.onFileDrop(dropZone, (paths) => loadFile(paths[0]),
    () => !document.getElementById('view-single').classList.contains('hidden'));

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
  document.getElementById('export-size').addEventListener('change', updateSizeHint);
  document.getElementById('export-quality').addEventListener('input', () => {
    document.getElementById('export-quality-label').textContent = document.getElementById('export-quality').value;
  });

  // 音频选项
  document.getElementById('audio-codec').addEventListener('change', updateAudioBitrateOptions);
  document.getElementById('audio-bitrate').addEventListener('change', updateAudioBitrateHint);

  // 雪碧图间隔
  document.getElementById('sprite-interval').addEventListener('input', updateSpriteInterval);

  // 预览视频：任一设置变化都刷新底部「当前设置 + 预计体积」摘要
  ['preview-width', 'preview-codec', 'preview-format', 'preview-fps', 'preview-gif-colors', 'preview-webp-quality', 'preview-clips', 'preview-clip-duration', 'preview-audio']
    .forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', updatePreviewSummary);
    });
  // 帧率额外刷新其提示
  document.getElementById('preview-fps').addEventListener('change', updatePreviewFpsHint);
  // 格式变化：刷新提示 + 动态显隐相关字段
  document.getElementById('preview-format').addEventListener('change', () => {
    updatePreviewFormatHint();
    updatePreviewFormatFields();
  });
  // WebP 画质滑块数值显示
  document.getElementById('preview-webp-quality').addEventListener('input', () => {
    document.getElementById('preview-webp-quality-label').textContent = document.getElementById('preview-webp-quality').value;
  });

  // 任务队列「终止」按钮（事件委托，卡片动态生成）
  ['log-list-side', 'log-list-bottom'].forEach(id => {
    const list = document.getElementById(id);
    if (list) list.addEventListener('click', (e) => {
      const cancelBtn = e.target.closest('.log-cancel');
      if (cancelBtn) {
        const card = cancelBtn.closest('.log-item');
        if (card && card.dataset.task) cancelTask(card.dataset.task);
        return;
      }
      const detailsBtn = e.target.closest('.log-details-toggle');
      if (detailsBtn) {
        const pre = detailsBtn.closest('.log-item')?.querySelector('.log-details');
        if (pre) pre.classList.toggle('show');
      }
    });
  });

  // 执行任务
  document.getElementById('btn-run-tasks').addEventListener('click', () => runTasks());

  // 设置
  document.getElementById('btn-settings').addEventListener('click', openSettings);
  document.getElementById('btn-close-settings').addEventListener('click', closeSettings);
  document.getElementById('btn-cancel-settings').addEventListener('click', closeSettings);
  // 语言切换：即时生效并持久化
  document.getElementById('setting-lang').addEventListener('change', (e) => {
    settings.lang = e.target.value;
    window.api.saveSettings(settings);
    window.I18n.apply(settings.lang);
  });

  // 外部链接：用系统浏览器打开（事件委托，帮助正文会随语言重建）
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-ext-url]');
    if (a) {
      e.preventDefault();
      window.api.openExternal(a.getAttribute('data-ext-url'));
    }
  });

  // 帮助
  const openHelp = () => document.getElementById('modal-help').classList.remove('hidden');
  const closeHelp = () => document.getElementById('modal-help').classList.add('hidden');
  document.getElementById('btn-help').addEventListener('click', openHelp);
  document.getElementById('btn-close-help').addEventListener('click', closeHelp);
  document.getElementById('btn-ok-help').addEventListener('click', closeHelp);
  document.getElementById('btn-save-settings').addEventListener('click', saveSettings);
  document.getElementById('btn-select-output-dir').addEventListener('click', async () => {
    const dir = await window.api.pickDirectory(t('选择默认输出目录'));
    if (dir) document.getElementById('setting-output-dir').value = dir;
  });
  // 清空 = 恢复为「与源文件相同目录」（审计 F-12）
  document.getElementById('btn-reset-output-dir').addEventListener('click', () => {
    document.getElementById('setting-output-dir').value = '';
  });

  // Esc 关闭最上层弹窗（审计 U-03）
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = [...document.querySelectorAll('.modal:not(.hidden)')].pop();
    if (open) open.classList.add('hidden');
  });
}

// ============ Timeline ============
function previewDuration() {
  if (previewMode === 'video') return videoElement && videoElement.duration ? videoElement.duration : 0;
  return (videoInfo && videoInfo.duration) || 0;
}

function setupTimeline() {
  const track = document.getElementById('timeline-track');

  const updateTimeFromPosition = (e) => {
    const dur = previewDuration();
    if (!dur) return;
    const rect = track.getBoundingClientRect();
    const percent = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekTo(percent * dur);
  };

  track.addEventListener('mousedown', (e) => {
    isDraggingTimeline = true;
    updateTimeFromPosition(e);
  });
  document.addEventListener('mousemove', (e) => {
    if (isDraggingTimeline) updateTimeFromPosition(e);
  });
  document.addEventListener('mouseup', () => { isDraggingTimeline = false; });

  // 键盘：←/→ 1 秒，Shift 加速到 10 秒，Home/End 跳到首尾（审计 U-03）
  track.addEventListener('keydown', (e) => {
    const dur = previewDuration();
    if (!dur) return;
    const step = e.shiftKey ? 10 : 1;
    const map = { ArrowLeft: previewTime - step, ArrowRight: previewTime + step, Home: 0, End: dur };
    if (e.key in map) {
      e.preventDefault();
      seekTo(map[e.key]);
    }
  });
}

// 拖动时用 rAF 合并多次 seek，避免每个 mousemove 都触发解码（审计 F20）
let pendingSeek = null;
function seekTo(time) {
  const dur = previewDuration();
  if (!dur) return;
  time = Math.max(0, Math.min(time, dur));
  previewTime = time;
  updateTimeline(time);
  if (previewMode === 'ffmpeg') {
    scheduleFfmpegPreview(time);
    return;
  }
  if (pendingSeek === null) {
    pendingSeek = requestAnimationFrame(() => {
      pendingSeek = null;
      videoElement.currentTime = previewTime;
    });
  }
}

function updateTimeline(time) {
  const dur = previewDuration();
  if (!dur) return;
  const percent = (time / dur) * 100;
  document.getElementById('timeline-progress').style.width = percent + '%';
  document.getElementById('timeline-thumb').style.left = percent + '%';
  document.getElementById('current-time').textContent = formatTimePrecise(time);
  document.getElementById('timeline-track').setAttribute('aria-valuenow', String(Math.round(percent)));
}

// FFmpeg 预览：停手 150ms 后才抓帧；过期的结果丢弃
let ffPreviewTimer = null;
let ffPreviewSeq = 0;
let ffPreviewUrl = null;
function scheduleFfmpegPreview(time) {
  clearTimeout(ffPreviewTimer);
  ffPreviewTimer = setTimeout(async () => {
    const seq = ++ffPreviewSeq;
    const file = currentFile;
    try {
      const blob = await window.api.grabFrame(file, time, 960, 'jpg');
      if (seq !== ffPreviewSeq || file !== currentFile) return;
      if (ffPreviewUrl) URL.revokeObjectURL(ffPreviewUrl);
      ffPreviewUrl = URL.createObjectURL(blob);
      document.getElementById('frame-preview-img').src = ffPreviewUrl;
    } catch (e) { /* 片尾等位置可能抓不到帧，保留上一张 */ }
  }, 150);
}

// ============ File Handling ============
async function selectFile() {
  const paths = await window.api.pickFiles(t('选择视频文件'), t('视频文件'), t('所有文件'), false);
  if (paths && paths[0]) await loadFile(paths[0]);
}

// 记录最近打开的文件（去重、置顶、上限 8）
// 兼容旧格式（字符串数组）→ 统一为 {path, ts}
function normalizeRecent(list) {
  return (Array.isArray(list) ? list : []).map(x => (typeof x === 'string') ? { path: x, ts: 0 } : x).filter(x => x && x.path);
}

function addRecentFile(p) {
  let list = normalizeRecent(settings.recentFiles).filter(x => x.path !== p);
  list.unshift({ path: p, ts: Date.now() });
  settings.recentFiles = list.slice(0, 8);
  window.api.saveSettings(settings);
  renderRecentFiles();
}

// 历史项时间格式：YYYY-MM-DD HH:MM
function formatDateTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 渲染导入区的「最近打开」列表（用 DOM 构建，避免路径转义/注入问题）
function renderRecentFiles() {
  const box = document.getElementById('recent-files');
  if (!box) return;
  box.innerHTML = '';

  const list = normalizeRecent(settings.recentFiles);
  if (list.length === 0) return;

  const head = document.createElement('div');
  head.className = 'recent-head';
  const label = document.createElement('span');
  label.textContent = t('最近打开');
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'recent-clear';
  clear.textContent = t('清空');
  clear.addEventListener('click', (e) => {
    e.stopPropagation(); // 避免冒泡到导入区触发选择文件
    settings.recentFiles = [];
    window.api.saveSettings(settings);
    renderRecentFiles();
  });
  head.appendChild(label);
  head.appendChild(clear);
  box.appendChild(head);

  const listEl = document.createElement('div');
  listEl.className = 'recent-list';
  list.forEach(item => {
    const p = item.path;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'recent-item';
    btn.title = p;

    const nameEl = document.createElement('span');
    nameEl.className = 'recent-name';
    nameEl.textContent = p.split(/[/\\]/).pop();
    btn.appendChild(nameEl);

    const timeEl = document.createElement('span');
    timeEl.className = 'recent-time';
    timeEl.textContent = formatDateTime(item.ts);
    btn.appendChild(timeEl);

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      loadFile(p);
    });
    listEl.appendChild(btn);
  });
  box.appendChild(listEl);
}

let loadingFile = false;
async function loadFile(filePath) {
  if (loadingFile) return;
  loadingFile = true;
  const fileName = filePath.split(/[/\\]/).pop();
  const captureBtn = document.getElementById('btn-capture-frame');
  const runBtn = document.getElementById('btn-run-tasks');
  captureBtn.disabled = true;
  runBtn.disabled = true;

  // 先探测；成功后才切换 currentFile 与界面（审计 P2-5：失败时不留下“旧界面 + 新文件”的错位状态）
  let result;
  try {
    result = await window.api.probeVideo(filePath);
  } catch (e) {
    result = { success: false, error: String(e) };
  } finally {
    loadingFile = false;
    runBtn.disabled = false;
    captureBtn.disabled = !currentFile;
  }
  if (!result.success) {
    alert(t('无法读取视频文件: ') + fileName + '\n' + result.error);
    return;
  }

  currentFile = filePath;
  videoInfo = result.data;
  addRecentFile(filePath);

  const dropZone = document.getElementById('file-drop');
  document.getElementById('file-section').classList.remove('initial-state');
  dropZone.classList.add('has-file');
  document.getElementById('file-drop-content').classList.add('hidden');
  document.getElementById('file-info').classList.remove('hidden');
  document.getElementById('file-name').textContent = fileName;

  currentAudioTracks = videoInfo.audioTracks || [];
  renderFileMeta();
  renderAudioTracks();

  document.getElementById('tasks-section').classList.remove('hidden');
  populatePreviewFps();
  populateExportSizes();
  clearFrames();
  resetLogs();
  checkLayout();
  loadVideoPreview(filePath);
}

// 文件信息行（动态内容，i18n 的静态快照管不到，切语言时需重新渲染）
function renderFileMeta() {
  const el = document.getElementById('file-meta');
  if (!el || !videoInfo) return;

  const parts = [];
  if (videoInfo.video) parts.push(`${videoInfo.video.width}×${videoInfo.video.height}`);
  if (videoInfo.duration) parts.push(formatDuration(videoInfo.duration));
  parts.push(formatSize(videoInfo.size));
  if (videoInfo.video) parts.push(videoInfo.video.codec);

  // 多音轨时标出条数
  if (currentAudioTracks.length > 1) {
    parts.push(currentAudioTracks[0].codec);
    parts.push(window.I18n.lang === 'en'
      ? `${currentAudioTracks.length} audio tracks`
      : `${currentAudioTracks.length} 条音轨`);
  } else if (videoInfo.audio) {
    parts.push(videoInfo.audio.codec);
  } else {
    parts.push(t('无音频'));
  }

  el.innerHTML = parts.map(m => `<span>${escHtml(m)}</span>`).join('');
}

// 监听器只注册一次（审计 F19：以前每加载一个文件就多叠一组）
function setupVideoElement() {
  videoElement.addEventListener('loadedmetadata', () => {
    if (previewMode !== 'video') return;
    document.getElementById('total-duration').textContent = formatDuration(videoElement.duration);
    document.getElementById('btn-capture-frame').disabled = false;
    seekTo(0);
    calculateSpriteInterval(videoElement.duration);
  });
  videoElement.addEventListener('timeupdate', () => {
    if (previewMode === 'video' && !isDraggingTimeline) updateTimeline(videoElement.currentTime);
  });
  // WebView 解不了的容器/编码（AVI/FLV/WMV 等）：改用 FFmpeg 抓帧预览，截帧照常可用（审计 P1-1）
  videoElement.addEventListener('error', () => {
    if (!currentFile || previewMode === 'ffmpeg' || !videoElement.getAttribute('src')) return;
    enterFfmpegPreview();
  });
}

function loadVideoPreview(filePath) {
  previewMode = 'video';
  previewTime = 0;
  document.getElementById('frame-preview-img').classList.add('hidden');
  document.getElementById('frame-preview-note').classList.add('hidden');
  document.getElementById('frame-placeholder').classList.add('hidden');
  videoElement.classList.remove('hidden');
  videoElement.src = window.api.videoSrc(filePath);
}

function enterFfmpegPreview() {
  previewMode = 'ffmpeg';
  videoElement.removeAttribute('src');
  videoElement.load();
  videoElement.classList.add('hidden');
  document.getElementById('frame-preview-img').classList.remove('hidden');
  document.getElementById('frame-preview-note').classList.remove('hidden');
  const dur = (videoInfo && videoInfo.duration) || 0;
  document.getElementById('total-duration').textContent = formatDuration(dur);
  document.getElementById('btn-capture-frame').disabled = !videoInfo || !videoInfo.video;
  if (dur) calculateSpriteInterval(dur);
  seekTo(0);
}

// ============ Frame Capture ============
function waitSeeked() {
  if (!videoElement.seeking) return Promise.resolve();
  return new Promise(resolve => videoElement.addEventListener('seeked', resolve, { once: true }));
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('encode failed'))), mime, quality));
}

// 列表里只放小缩略图；原图以 PNG Blob 保存，不再是巨大的 base64 字符串（审计 P2-8）
async function makeThumb(source, w, h) {
  const tw = 300;
  const th = Math.max(1, Math.round(tw * h / w));
  const c = document.createElement('canvas');
  c.width = tw;
  c.height = th;
  c.getContext('2d').drawImage(source, 0, 0, tw, th);
  return canvasToBlob(c, 'image/jpeg', 0.8);
}

let capturing = false;
async function captureCurrentFrame() {
  if (!currentFile || capturing) return;
  if (capturedFrames.length >= MAX_FRAMES) {
    alert(t('截帧数量已达上限，请先导出或清空'));
    return;
  }
  capturing = true;
  try {
    let blob, width, height, thumb;
    const time = previewTime;
    if (previewMode === 'video') {
      if (!videoElement.duration) return;
      if (pendingSeek !== null) { cancelAnimationFrame(pendingSeek); pendingSeek = null; videoElement.currentTime = previewTime; }
      await waitSeeked(); // 审计 A-03：拖动后立即截帧时等画面真正更新
      width = videoElement.videoWidth;
      height = videoElement.videoHeight;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(videoElement, 0, 0);
      blob = await canvasToBlob(canvas, 'image/png');
      thumb = await makeThumb(canvas, width, height);
    } else {
      blob = await window.api.grabFrame(currentFile, time, 0, 'png');
      const bmp = await createImageBitmap(blob);
      width = bmp.width;
      height = bmp.height;
      thumb = await makeThumb(bmp, width, height);
      bmp.close();
    }
    capturedFrames.push({ blob, thumbUrl: URL.createObjectURL(thumb), time, width, height });
    addFrameToList(capturedFrames[capturedFrames.length - 1], capturedFrames.length - 1);
    updateFrameCount();
    document.getElementById('btn-export-frames').disabled = false;
  } catch (e) {
    addLog('frame', t('截帧失败: ') + (e.message || e), 'error');
  } finally {
    capturing = false;
  }
}

function addFrameToList(frame, index) {
  const frameList = document.getElementById('frame-list');
  const thumb = document.createElement('div');
  thumb.className = 'frame-thumb';
  thumb.dataset.index = index;
  if (index === currentFrameIndex) thumb.classList.add('active');

  const thumbWidth = 150;
  const thumbHeight = frame.width && frame.height ? Math.round(thumbWidth * frame.height / frame.width) : 85;
  thumb.style.setProperty('--thumb-width', thumbWidth + 'px');
  thumb.style.setProperty('--thumb-height', thumbHeight + 'px');

  const img = document.createElement('img');
  img.src = frame.thumbUrl;
  img.alt = (window.I18n.lang === 'en' ? 'Frame ' : '帧 ') + (index + 1);
  const time = document.createElement('span');
  time.className = 'frame-thumb-time';
  time.textContent = formatTimePrecise(frame.time);
  const del = document.createElement('button');
  del.className = 'frame-thumb-delete';
  del.title = t('删除');
  del.setAttribute('aria-label', t('删除'));
  del.innerHTML = '<svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';
  thumb.append(img, time, del);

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
  document.querySelectorAll('.frame-thumb').forEach(el => el.classList.toggle('active', Number(el.dataset.index) === index));
  seekTo(capturedFrames[index].time);
}

// 审计 P1-2：删除后修正选中索引（删当前帧 → 取消选中；删前面的帧 → 索引前移）
function removeFrame(index) {
  const [removed] = capturedFrames.splice(index, 1);
  if (removed) URL.revokeObjectURL(removed.thumbUrl);
  if (currentFrameIndex === index) currentFrameIndex = -1;
  else if (currentFrameIndex > index) currentFrameIndex -= 1;
  rebuildFrameList();
  updateFrameCount();
  if (capturedFrames.length === 0) document.getElementById('btn-export-frames').disabled = true;
}

function clearFrames() {
  capturedFrames.forEach(f => URL.revokeObjectURL(f.thumbUrl));
  capturedFrames = [];
  currentFrameIndex = -1;
  document.getElementById('frame-list').innerHTML = '';
  document.getElementById('btn-export-frames').disabled = true;
  updateFrameCount();
}

function rebuildFrameList() {
  document.getElementById('frame-list').innerHTML = '';
  capturedFrames.forEach((frame, index) => addFrameToList(frame, index));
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
  const hasCurrent = currentFrameIndex >= 0 && currentFrameIndex < capturedFrames.length;
  radioCurrent.disabled = !hasCurrent;
  if (hasCurrent) {
    radioCurrent.checked = true;
  } else {
    radioAll.checked = true;
  }

  updateExportHint();
  updateSizeHint();
}

// 基于源视频高度生成导出尺寸候选：只列小于原始高度的常见分辨率(原始尺寸即上限，避免放大增体积)
function populateExportSizes() {
  const sel = document.getElementById('export-size');
  if (!sel) return;

  const labels = { 2160: '2160p (4K)', 1440: '1440p (2K)' };
  const srcH = (videoInfo && videoInfo.video && videoInfo.video.height) ? videoInfo.video.height : 0;
  const srcW = (videoInfo && videoInfo.video && videoInfo.video.width) ? videoInfo.video.width : 0;
  const srcLabel = srcH ? `${t('原始尺寸')} (${srcW}×${srcH})` : t('原始尺寸');

  let html = `<option value="0" selected>${srcLabel}</option>`;
  const candidates = srcH
    ? [2160, 1440, 1080, 720, 480, 360].filter(h => h < srcH)
    : [1080, 720, 480];
  candidates.forEach(h => {
    html += `<option value="${h}">${labels[h] || h + 'p'}</option>`;
  });
  sel.innerHTML = html;
}

// 根据所选高度与视频原始分辨率，提示缩放后的尺寸
function updateSizeHint() {
  const targetHeight = parseInt(document.getElementById('export-size').value) || 0;
  const hint = document.getElementById('export-size-hint');
  const en = window.I18n && window.I18n.lang === 'en';

  if (targetHeight === 0) {
    hint.textContent = en ? 'Keep original resolution' : '保持原始分辨率';
    return;
  }
  if (videoElement && videoElement.videoHeight) {
    const vw = videoElement.videoWidth;
    const vh = videoElement.videoHeight;
    if (targetHeight >= vh) {
      hint.textContent = en ? `Original is ${vw}×${vh}; won't upscale, keeps original size` : `原始为 ${vw}×${vh}，不放大，将保持原始尺寸`;
    } else {
      const w = Math.round(vw * targetHeight / vh / 2) * 2;
      hint.textContent = en ? `~${w}×${targetHeight} (scaled by height)` : `约 ${w}×${targetHeight}（按高度等比缩放）`;
    }
  } else {
    hint.textContent = en ? 'Scaled by height; never upscaled beyond original' : '按高度等比缩放，不会放大超过原始尺寸';
  }
}

function closeExportModal() {
  document.getElementById('modal-export').classList.add('hidden');
}

function updateExportHint() {
  const format = document.getElementById('export-format').value;
  const qualityGroup = document.getElementById('export-quality-group');
  const hint = document.getElementById('export-hint');

  const en = window.I18n && window.I18n.lang === 'en';
  if (format === 'png') {
    qualityGroup.style.display = 'none';
    hint.textContent = en ? 'PNG is lossless — largest files' : 'PNG 为无损格式，文件较大';
  } else {
    qualityGroup.style.display = 'flex';
    if (format === 'jpg') {
      hint.textContent = en ? 'JPG: 85–95 recommended' : 'JPG 建议 85-95';
    } else {
      hint.textContent = en ? 'WebP is smaller than JPG at equal quality; 80–90 recommended' : 'WebP 同画质下比 JPG 更小，建议 80-90';
    }
  }
}

let exporting = false;
async function confirmExport() {
  if (exporting) return;
  const format = document.getElementById('export-format').value;
  const quality = parseInt(document.getElementById('export-quality').value) || 90;
  const targetHeight = parseInt(document.getElementById('export-size').value) || 0;
  const range = document.querySelector('input[name="export-range"]:checked').value;

  // 再校验一次：只导出仍然存在的帧（审计 P1-2）
  const valid = currentFrameIndex >= 0 && currentFrameIndex < capturedFrames.length;
  const framesToExport = (range === 'current' && valid) ? [capturedFrames[currentFrameIndex]] : capturedFrames.slice();
  if (framesToExport.length === 0) {
    alert(t('没有可导出的帧'));
    return;
  }

  closeExportModal();
  exporting = true;
  const outputDir = settings.outputDir || parentDir(currentFile);
  const paths = [];
  let total = 0;
  let session = null;
  try {
    session = await window.api.exportBegin(currentFile, outputDir);
    // 逐帧编码、逐帧写盘：内存峰值只有一帧（审计 P2-8）
    for (const frame of framesToExport) {
      const blob = (format === 'png' && targetHeight === 0) ? frame.blob : await processFrame(frame.blob, format, quality, targetHeight);
      const r = await window.api.exportFrame(session.token, format, blob);
      paths.push(r.path);
      total += r.size;
    }
  } catch (e) {
    addLog('frame', t('导出失败: ') + (e.message || e), 'error');
    return;
  } finally {
    exporting = false;
    if (session) window.api.exportEnd(session.token);
  }

  const en = window.I18n && window.I18n.lang === 'en';
  let dims = en ? 'Original' : '原始尺寸';
  const f0 = framesToExport[0];
  if (f0.width && f0.height) {
    dims = (targetHeight > 0 && targetHeight < f0.height)
      ? `${Math.round(f0.width * targetHeight / f0.height / 2) * 2}×${targetHeight}`
      : `${f0.width}×${f0.height}`;
  }
  const qualityLabel = format === 'png' ? (en ? 'Lossless' : '无损') : (en ? `Q${quality}` : `质量${quality}`);
  const head = en ? `${paths.length} frame(s)` : `${paths.length}帧`;
  addFrameExportRecord(`${head} · ${format.toUpperCase()} · ${dims} · ${qualityLabel} · ${formatSize(total)}`, paths[0], session.dir);
}

function parentDir(p) {
  return p.replace(/[/\\][^/\\]+$/, '');
}

// 解码 -> (可选)按目标高度等比缩放 -> 按格式/画质重新编码
async function processFrame(blob, format, quality, targetHeight) {
  const img = await createImageBitmap(blob);
  let w = img.width;
  let h = img.height;
  if (targetHeight > 0 && targetHeight < h) { // 仅缩小，不放大
    w = Math.round(img.width * targetHeight / h / 2) * 2;
    h = targetHeight;
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  img.close();
  const mime = format === 'jpg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
  return canvasToBlob(canvas, mime, format === 'png' ? undefined : quality / 100);
}

// ============ Preview Options ============
// 帧率显示：整数显示整数，29.97 这类保留两位小数
function formatFps(fps) {
  return Number.isInteger(fps) ? String(fps) : String(Math.round(fps * 100) / 100);
}

// 基于源帧率生成候选帧率：只提供小于源帧率的常见值 + 源帧率的整数分频
function buildFpsCandidates(srcFps) {
  const set = new Set();
  [2, 3, 4].forEach(d => {
    const v = Math.round(srcFps / d);
    if (v >= 1) set.add(v);
  });
  [60, 50, 30, 25, 24, 15, 12, 10, 8, 5].forEach(v => {
    if (v < srcFps) set.add(v);
  });
  return [...set].filter(v => v >= 1 && v < srcFps).sort((a, b) => b - a);
}

// 加载视频后填充预览视频的帧率下拉
function populatePreviewFps() {
  const sel = document.getElementById('preview-fps');
  if (!sel) return;

  const srcFps = (videoInfo && videoInfo.video && videoInfo.video.fps) ? videoInfo.video.fps : 0;
  const srcLabel = srcFps ? `${t('原始帧率')} (${formatFps(srcFps)})` : t('原始帧率');

  let html = `<option value="0" selected>${srcLabel}</option>`;
  if (srcFps) {
    buildFpsCandidates(srcFps).forEach(v => {
      html += `<option value="${v}">${v} fps</option>`;
    });
  }
  sel.innerHTML = html;

  updatePreviewFpsHint();
  updatePreviewSummary();
}

// 各候选帧率的优势说明
function describeFps(v) {
  const en = window.I18n && window.I18n.lang === 'en';
  const mapEn = {
    60: 'very smooth, largest size; for high-motion content',
    50: 'PAL high frame rate',
    30: 'integer rate, universal for web/mobile',
    25: 'PAL TV standard (Europe)',
    24: 'cinematic, smaller size',
    15: 'small size, good for previews (recommended)',
    12: 'smaller, slightly choppy',
    10: 'smallest, noticeably choppy',
    8: 'tiny, quick browsing only',
    5: 'slideshow-like, smallest',
  };
  const mapZh = {
    60: '极流畅，体积最大；适合高动态画面',
    50: 'PAL 区高帧率',
    30: '整数帧率，网络/移动端通用',
    25: 'PAL 电视标准（欧洲）',
    24: '电影感，体积较小',
    15: '体积小，适合预览（推荐）',
    12: '体积更小，画面略卡',
    10: '体积最小，明显卡顿',
    8: '体积极小，仅快速浏览',
    5: '幻灯片式，体积最小',
  };
  return (en ? mapEn : mapZh)[v] || '';
}

// 帧率提示：解释当前所选帧率的优势/适用场景
function updatePreviewFpsHint() {
  const sel = document.getElementById('preview-fps');
  const hint = document.getElementById('preview-fps-hint');
  if (!sel || !hint) return;

  const en = window.I18n && window.I18n.lang === 'en';
  const v = parseFloat(sel.value) || 0;
  const srcFps = (videoInfo && videoInfo.video && videoInfo.video.fps) ? videoInfo.video.fps : 0;

  if (v === 0) {
    if (en) {
      let note = 'smoothest, largest size';
      if (srcFps >= 59.8) note += '; high frame rate is silkier';
      else if (srcFps >= 29.9 && srcFps < 30.1) note += '; 29.97 is the NTSC standard';
      else if (srcFps >= 24.9 && srcFps < 25.1) note += '; 25 is the PAL standard';
      else if (srcFps >= 23.9 && srcFps < 24.1) note += '; 24 is cinematic';
      hint.textContent = `Source rate${srcFps ? ' ' + formatFps(srcFps) : ''}: ${note}`;
    } else {
      let note = '画面最流畅、体积最大';
      if (srcFps >= 59.8) note += '；高帧率更顺滑';
      else if (srcFps >= 29.9 && srcFps < 30.1) note += '；29.97 为 NTSC 标准，兼容传统电视/设备';
      else if (srcFps >= 24.9 && srcFps < 25.1) note += '；25 为 PAL 标准';
      else if (srcFps >= 23.9 && srcFps < 24.1) note += '；24 富电影感';
      hint.textContent = `源帧率${srcFps ? ' ' + formatFps(srcFps) : ''}：${note}`;
    }
  } else {
    const d = describeFps(v);
    hint.textContent = `${v} fps${d ? ' — ' + d : ''}`;
  }
}

function previewIsHevc(codec) {
  return /265|hevc/i.test(codec || '');
}

// 体积校准的分组键：mp4 按编码家族，gif/webp 按格式
function previewCalibKey(s) {
  const fmt = (s.format || 'mp4').toLowerCase();
  if (fmt === 'gif' || fmt === 'webp') return fmt;
  return previewIsHevc(s.codec) ? 'mp4-h265' : 'mp4-h264';
}

function fillCodecSelect(sel, hw) {
  if (!sel) return;
  const current = sel.value;
  let html = '<option value="h264">' + t('H.264 (软件)') + '</option><option value="h265">' + t('H.265 (软件)') + '</option>';
  hw.forEach(e => {
    if (e.h264) html += `<option value="h264_${e.key}">H.264 (${e.label})</option>`;
    if (e.h265) html += `<option value="hevc_${e.key}">H.265 (${e.label})</option>`;
  });
  sel.innerHTML = html;
  sel.value = [...sel.options].some(o => o.value === current) ? current : 'h265';
}

let lastHw = [];

// 用 HW 检测结果填充编码下拉（软件 + 可用的硬件编码器），单文件与批量共用
async function populatePreviewCodecs() {
  let hw = [];
  try { hw = await window.api.getHwEncoders(); } catch (e) {}
  lastHw = hw;
  fillCodecSelect(document.getElementById('preview-codec'), hw);
  fillCodecSelect(document.getElementById('b-preview-codec'), hw);
  updateAccelBadge(hw);
  updateHelpHardware();
  updatePreviewSummary();
}

// 帮助里动态显示「本机实际检测到的硬件加速」（随探测结果与语言变化）
function updateHelpHardware() {
  const el = document.getElementById('help-hw-detected');
  if (!el) return;
  const en = window.I18n && window.I18n.lang === 'en';
  if (lastHw && lastHw.length) {
    const labels = lastHw.map(e => e.label).join(' / ');
    el.textContent = en
      ? `Detected on this machine: ${labels} — the codec dropdown shows H.264/H.265 (${labels}).`
      : `本机检测到：${labels} —— 编码下拉里会出现 H.264/H.265 (${labels}) 选项。`;
  } else {
    el.textContent = en
      ? 'No hardware acceleration detected on this machine; software encoding (libx264/libx265) is used.'
      : '本机未检测到硬件加速，使用软件编码（libx264/libx265）。';
  }
}

// 切换语言后重建带语言的动态内容
function onLangApplied() {
  fillCodecSelect(document.getElementById('preview-codec'), lastHw);
  fillCodecSelect(document.getElementById('b-preview-codec'), lastHw);
  updateAccelBadge(lastHw);
  updateHelpHardware();
  renderPresets();
  renderRecentFiles();
  updateAudioBitrateHint();
  renderFileMeta();
  renderAudioTracks();
  updatePreviewFpsHint();
  updatePreviewFormatHint();
  updatePreviewSummary();
  updateExportHint();
  updateSizeHint();
  renderBatchList();
  relocalizeLogs();
  rebuildFrameList();
}

// 标题栏显示检测到的编码加速
function updateAccelBadge(hw) {
  const el = document.getElementById('titlebar-accel');
  if (!el) return;
  if (hw && hw.length) {
    el.textContent = '⚡ ' + hw.map(e => e.label).join(' / ');
    el.title = (window.I18n && window.I18n.lang === 'en' ? 'Hardware encoders detected: ' : '检测到可用硬件加速编码器：') + hw.map(e => e.label).join(window.I18n && window.I18n.lang === 'en' ? ', ' : '、');
    el.classList.add('on');
  } else {
    el.textContent = t('软件编码');
    el.title = window.I18n && window.I18n.lang === 'en' ? 'No hardware acceleration detected; using software' : '未检测到可用硬件加速，使用软件编码';
    el.classList.remove('on');
  }
}

// 输出格式提示（含 Safari 大动图警告）
function updatePreviewFormatHint() {
  const sel = document.getElementById('preview-format');
  const hint = document.getElementById('preview-format-hint');
  if (!sel || !hint) return;
  const fmt = sel.value;
  const en = window.I18n && window.I18n.lang === 'en';
  hint.classList.remove('warn');
  if (fmt === 'gif') {
    hint.textContent = en ? 'Most compatible, but only 256 colors and larger files' : '兼容性最好，但仅 256 色、体积偏大';
  } else if (fmt === 'webp') {
    hint.textContent = en
      ? '⚠ Smaller than GIF; but large/long animated WebP may play slower and slower (or stall) in Safari — keep it small, short, low fps'
      : '⚠ 体积小于 GIF；但大尺寸/长时长的动画 WebP 在 Safari 下可能越播越慢甚至卡死，建议小尺寸、短时长、低帧率';
    hint.classList.add('warn');
  } else {
    hint.textContent = en ? 'General video — best size, most reliable playback' : '通用视频，体积最优、播放最稳';
  }
}

// 按输出格式动态显隐相关字段：编码/音频仅 MP4；颜色数量仅 GIF；画质仅 WebP
function updatePreviewFormatFields() {
  const fmt = document.getElementById('preview-format').value;
  const toggle = (id, show) => {
    const el = document.getElementById(id);
    if (el) el.style.display = show ? '' : 'none';
  };
  toggle('pv-group-codec', fmt === 'mp4');
  toggle('pv-group-audio', fmt === 'mp4');
  toggle('pv-group-gifcolors', fmt === 'gif');
  toggle('pv-group-webpquality', fmt === 'webp');
}

// 估算预览最终体积(粗略：码率≈分辨率×帧率×每像素比特×编码系数；含按实测校准的系数)
function estimatePreviewBytes(s) {
  let aspect = 16 / 9;
  if (videoInfo && videoInfo.video && videoInfo.video.width && videoInfo.video.height) {
    aspect = videoInfo.video.width / videoInfo.video.height;
  }
  const height = Math.max(2, Math.round(s.width / aspect / 2) * 2);
  const srcFps = (videoInfo && videoInfo.video && videoInfo.video.fps) ? videoInfo.video.fps : 25;
  const fps = s.fps > 0 ? s.fps : srcFps;
  // 与后端切片规则一致：最多切 floor(时长/每段) 段；一段都放不下时整段转码（审计 A5）
  let duration = (s.clips || 0) * (s.clipDuration || 0);
  if (videoInfo && videoInfo.duration && s.clipDuration > 0) {
    const maxFit = Math.floor(videoInfo.duration / s.clipDuration);
    duration = maxFit < 1 ? videoInfo.duration : Math.min(s.clips, maxFit) * s.clipDuration;
  }
  const fmt = (s.format || 'mp4').toLowerCase();

  let bpp;
  let audioBps = 0;
  if (fmt === 'gif') {
    const colors = s.gifColors || 256;
    bpp = 0.15 + 0.15 * (colors / 256); // 颜色越多体积越大
  } else if (fmt === 'webp') {
    const q = s.webpQuality || 70;
    bpp = 0.10 * (q / 70); // 画质越高体积越大
  } else {
    bpp = previewIsHevc(s.codec) ? 0.045 : 0.08;
    audioBps = s.includeAudio ? (previewIsHevc(s.codec) ? 64000 : 128000) : 0;
  }

  const raw = (s.width * height * fps * bpp + audioBps) * duration / 8;
  const factor = (settings.sizeCalibration && settings.sizeCalibration[previewCalibKey(s)]) || 1;
  return raw * factor;
}

// 用实际产物大小校准估算系数（指数平滑，限幅 0.2~5）
function calibrateSize(s, estBytes, actualBytes) {
  if (!estBytes || !actualBytes) return;
  const key = previewCalibKey(s);
  if (!settings.sizeCalibration) settings.sizeCalibration = {};
  const prev = settings.sizeCalibration[key] || 1;
  const rawEst = estBytes / prev;            // 去掉上次系数，还原模型原始预估
  const ratio = actualBytes / rawEst;        // 实际 / 模型
  const next = prev * 0.7 + ratio * 0.3;     // EMA
  settings.sizeCalibration[key] = Math.max(0.2, Math.min(5, next));
  window.api.saveSettings(settings);
  updatePreviewSummary();
}

// 底部提示：显示当前预览设置 + 预计体积
function updatePreviewSummary() {
  const hint = document.getElementById('preview-hint');
  if (!hint) return;

  const codec = document.getElementById('preview-codec').value;
  const fmt = document.getElementById('preview-format').value;
  const s = {
    width: parseInt(document.getElementById('preview-width').value) || 640,
    codec,
    format: fmt,
    fps: parseFloat(document.getElementById('preview-fps').value) || 0,
    gifColors: parseInt(document.getElementById('preview-gif-colors').value) || 256,
    webpQuality: parseInt(document.getElementById('preview-webp-quality').value) || 70,
    clips: parseInt(document.getElementById('preview-clips').value) || 10,
    clipDuration: parseFloat(document.getElementById('preview-clip-duration').value) || 1,
    includeAudio: document.getElementById('preview-audio').checked,
  };

  const en = window.I18n && window.I18n.lang === 'en';
  const fmtLabel = fmt === 'gif' ? 'GIF' : (fmt === 'webp' ? 'WebP' : 'MP4');
  const fpsLabel = s.fps > 0 ? `${s.fps}fps` : t('原始帧率');
  const totalDur = Math.round(s.clips * s.clipDuration * 10) / 10;
  const parts = [
    fmtLabel,
    // GIF/WebP 不走 H.264/H.265，不显示编码名（审计 F9）
    ...(fmt === 'mp4' ? [previewIsHevc(codec) ? 'H.265' : 'H.264'] : []),
    `${s.width}px`,
    fpsLabel,
    en ? `${s.clips}×${s.clipDuration}s≈${totalDur}s` : `${s.clips}段×${s.clipDuration}s≈${totalDur}s`,
  ];
  if (fmt === 'mp4') parts.push(s.includeAudio ? t('含音频') : t('无音频'));

  let warn = '';
  if (videoInfo && videoInfo.duration) {
    const maxFit = Math.floor(videoInfo.duration / s.clipDuration);
    if (maxFit < 1) {
      warn = en ? ' · video is short → whole clip transcoded' : ' · 视频较短，将直接转码整段';
    } else if (s.clips > maxFit) {
      warn = en ? ` · only ${maxFit} clip(s) fit` : ` · 实际仅切 ${maxFit} 段`;
    }
  }
  const est = formatSize(estimatePreviewBytes(s));
  hint.textContent = en
    ? `Current: ${parts.join(' · ')} · est. ~${est}${warn}`
    : `当前设置：${parts.join(' · ')} · 预计体积 ~${est}（估算）${warn}`;
}

// ============ Audio Options ============
// 按编码重建码率下拉；单文件与批量共用，保证选项与后端白名单一致（审计 F5）
function fillBitrateOptions(codec, bitrateSelect) {
  const prev = bitrateSelect.value;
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
  if ([...bitrateSelect.options].some(o => o.value === prev)) bitrateSelect.value = prev;
}

function updateAudioBitrateOptions() {
  fillBitrateOptions(document.getElementById('audio-codec').value, document.getElementById('audio-bitrate'));
  updateAudioBitrateHint();
}

// ---- 多音轨（MTS/MKV 等常见多语言音轨）----
// 当前文件的音轨列表，来自 ffprobe；index 即 ffmpeg 的 -map 0:a:<index>
let currentAudioTracks = [];

const LANG_NAMES = {
  chi: ['中文', 'Chinese'], zho: ['中文', 'Chinese'], cmn: ['中文', 'Chinese'], yue: ['粤语', 'Cantonese'],
  eng: ['英语', 'English'], jpn: ['日语', 'Japanese'], kor: ['韩语', 'Korean'],
  fra: ['法语', 'French'], fre: ['法语', 'French'], deu: ['德语', 'German'], ger: ['德语', 'German'],
  spa: ['西班牙语', 'Spanish'], rus: ['俄语', 'Russian'], ita: ['意大利语', 'Italian'],
  por: ['葡萄牙语', 'Portuguese'], tha: ['泰语', 'Thai'], vie: ['越南语', 'Vietnamese'],
  ara: ['阿拉伯语', 'Arabic'], hin: ['印地语', 'Hindi'], ind: ['印尼语', 'Indonesian'],
  zh: ['中文', 'Chinese'], en: ['英语', 'English'], ja: ['日语', 'Japanese'], ko: ['韩语', 'Korean'],
};

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function langLabel(code) {
  const key = String(code || '').toLowerCase();
  if (!key || key === 'und') return '';
  const hit = LANG_NAMES[key] || LANG_NAMES[key.split('-')[0]];
  if (hit) return window.I18n.lang === 'en' ? hit[1] : hit[0];
  return code.toUpperCase();
}

function channelLabel(tr) {
  if (tr.channels === 1) return t('单声道');
  if (tr.channels === 2) return t('立体声');
  if (tr.channels === 6) return '5.1';
  if (tr.channels === 8) return '7.1';
  return tr.channels ? `${tr.channels}ch` : '';
}

// 音轨描述：#序号 · 标题 · 语言 · 编码 · 声道 · 码率 · 默认
function audioTrackLabel(tr) {
  const parts = [`#${tr.index + 1}`];
  if (tr.title) parts.push(tr.title);
  const lang = langLabel(tr.language);
  if (lang) parts.push(lang);
  if (tr.codec) parts.push(tr.codec.toUpperCase());
  const ch = channelLabel(tr);
  if (ch) parts.push(ch);
  if (tr.bitrate) parts.push(`${Math.round(tr.bitrate / 1000)} kbps`);
  if (tr.isDefault) parts.push(t('默认'));
  return parts.join(' · ');
}

function collectSelectedAudioTracks() {
  return [...document.querySelectorAll('.audio-track-check')]
    .filter(el => el.checked)
    .map(el => parseInt(el.dataset.index, 10));
}

// 只有多于一条音轨才显示选择列表；单音轨/无音轨时行为与以前完全一致
function renderAudioTracks() {
  const block = document.getElementById('audio-tracks-block');
  const list = document.getElementById('audio-tracks');
  if (!block || !list) return;

  if (currentAudioTracks.length < 2) {
    block.classList.add('hidden');
    list.innerHTML = '';
    return;
  }

  // 语言切换会重新渲染，保留已有勾选；首次渲染（无 checkbox）默认全选
  const hadBoxes = list.querySelector('.audio-track-check') !== null;
  const prev = hadBoxes ? collectSelectedAudioTracks() : currentAudioTracks.map(tr => tr.index);

  block.classList.remove('hidden');
  list.innerHTML = currentAudioTracks.map(tr => `
    <label class="checkbox-label track-item">
      <input type="checkbox" class="audio-track-check" data-index="${tr.index}"${prev.includes(tr.index) ? ' checked' : ''}>
      <span class="checkbox-custom"></span>
      <span class="track-text">${escHtml(audioTrackLabel(tr))}</span>
    </label>
  `).join('');

  list.querySelectorAll('.audio-track-check').forEach(el => el.addEventListener('change', syncAudioTracksAll));
  syncAudioTracksAll();
}

// 同步「全选」勾选框的三态显示
function syncAudioTracksAll() {
  const all = document.getElementById('audio-tracks-all');
  if (!all) return;
  const boxes = [...document.querySelectorAll('.audio-track-check')];
  const checked = boxes.filter(el => el.checked).length;
  all.checked = boxes.length > 0 && checked === boxes.length;
  all.indeterminate = checked > 0 && checked < boxes.length;
}

function setupAudioTracks() {
  const all = document.getElementById('audio-tracks-all');
  if (!all) return;
  all.addEventListener('change', () => {
    document.querySelectorAll('.audio-track-check').forEach(el => { el.checked = all.checked; });
    syncAudioTracksAll();
  });
}

function updateAudioBitrateHint() {
  const codec = document.getElementById('audio-codec').value;
  const bitrate = document.getElementById('audio-bitrate').value;
  const hint = document.getElementById('audio-hint');

  const en = window.I18n && window.I18n.lang === 'en';
  const hints = en ? {
    mp3: {
      '128k': 'MP3 128kbps — good for speech/podcasts; music may show compression artifacts',
      '192k': 'MP3 192kbps — enough for most cases; hard to tell from the original',
      '256k': 'MP3 256kbps — high quality for quality-sensitive use',
      '320k': 'MP3 320kbps — top quality, larger files',
    },
    opus: {
      '32k': 'Opus 32kbps — very efficient, great for speech; fine for everyday use',
      '64k': 'Opus 64kbps — high quality, near-indistinguishable from higher rates',
      '96k': 'Opus 96kbps — very high quality for sensitive material',
      '128k': 'Opus 128kbps — ultra high quality, beyond most listeners',
      '192k': 'Opus 192kbps — top quality for professional audio',
    }
  } : {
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

  hint.textContent = (hints[codec] && hints[codec][bitrate]) || '';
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

// ============ Task Execution ============
// 读数字输入：解析失败用默认值，再钳制到 [lo, hi]，并把结果回写到输入框，让用户看到实际生效的值（审计 P2-10）
function readNum(id, def, lo, hi, opts = {}) {
  const el = document.getElementById(id);
  let v = opts.float ? parseFloat(el.value) : parseInt(el.value, 10);
  if (!Number.isFinite(v)) v = def;
  v = Math.max(lo, Math.min(hi, v));
  if (opts.even) v = Math.max(2, v - (v % 2)); // H.264/H.265 要求偶数宽度（审计 P1-3）
  if (String(v) !== el.value) el.value = v;
  return v;
}

// 单文件模式下各任务当前的 runId（取消用）
const singleRuns = {};

async function runTasks() {
  if (!currentFile) return;
  const outputDir = settings.outputDir || parentDir(currentFile);

  // 只移除「空闲」占位项，保留截帧/导出等历史记录
  getActiveLogLists().forEach(logList => {
    logList.querySelectorAll('.log-item').forEach(item => {
      if (item.querySelector('.log-status.idle')) item.remove();
    });
  });

  const tasks = {};
  if (document.getElementById('audio-enable').checked) {
    tasks.audio = {
      codec: document.getElementById('audio-codec').value,
      bitrate: document.getElementById('audio-bitrate').value,
    };
    // 多音轨：把勾选的音轨传给后端逐条导出；单音轨不传，沿用默认行为
    if (currentAudioTracks.length > 1) {
      const selected = collectSelectedAudioTracks();
      if (selected.length === 0) {
        addLog('system', '请至少选择一条音轨', 'error');
        return;
      }
      tasks.audio.tracks = selected;
    }
  }
  if (document.getElementById('sprite-enable').checked) {
    tasks.sprite = {
      width: readNum('sprite-width', 160, 32, 1920, { even: true }),
      cols: readNum('sprite-cols', 10, 1, 50),
      interval: readNum('sprite-interval', 10, 1, 3600),
      quality: 75,
      format: 'webp',
    };
  }
  if (document.getElementById('preview-enable').checked) {
    tasks.preview = collectPreviewOptions();
  }

  if (Object.keys(tasks).length === 0) {
    addLog('system', '请至少选择一个任务', 'error');
    return;
  }

  const runBtn = document.getElementById('btn-run-tasks');
  runBtn.disabled = true;

  // 并行执行：各任务独立的 ffmpeg 子进程，各自的 runId 与进度
  const jobs = [];
  const start = (key, options, pickPath, after) => {
    addLog(key, '准备中...', 'running');
    const { runId, done } = window.api.runTask(key, { inputPath: currentFile, outputDir, options },
      (pct, msg) => updateProgress(key, pct, msg));
    singleRuns[key] = runId;
    jobs.push(done.then(res => {
      if (singleRuns[key] === runId) delete singleRuns[key];
      applyResult(key, res, pickPath(res));
      if (after) after(res);
    }));
  };

  if (tasks.audio) start('audio', tasks.audio, r => r.outputPath);
  if (tasks.sprite) start('sprite', tasks.sprite, r => r.spritePath);
  if (tasks.preview) {
    const estBytes = estimatePreviewBytes(tasks.preview); // 记录本次预估，用于完成后校准
    start('preview', tasks.preview, r => r.outputPath, res => {
      if (res.success && res.size) calibrateSize(tasks.preview, estBytes, res.size);
    });
  }

  await Promise.allSettled(jobs);
  runBtn.disabled = false;
}

function collectPreviewOptions() {
  return {
    width: readNum('preview-width', 640, 160, 3840, { even: true }),
    codec: document.getElementById('preview-codec').value,
    format: document.getElementById('preview-format').value,
    fps: parseFloat(document.getElementById('preview-fps').value) || 0,
    gifColors: readNum('preview-gif-colors', 256, 2, 256),
    webpQuality: readNum('preview-webp-quality', 70, 0, 100),
    clips: readNum('preview-clips', 10, 1, 100),
    clipDuration: readNum('preview-clip-duration', 1, 0.2, 600, { float: true }),
    random: document.getElementById('preview-random').checked,
    includeAudio: document.getElementById('preview-audio').checked,
  };
}

// 翻译来自主进程的进度/阶段文案（精确匹配 + 组合文案正则）
function translateProgress(msg) {
  if (!msg || !window.I18n || window.I18n.lang !== 'en') return msg;
  const exact = t(msg);
  if (exact !== msg) return exact;
  let m;
  if ((m = msg.match(/^截取片段 (\d+)\/(\d+)$/))) return `Extracting clip ${m[1]}/${m[2]}`;
  if ((m = msg.match(/^完成（(\d+) 条音轨）$/))) return `Done (${m[1]} tracks)`;
  if ((m = msg.match(/^失败: ([\s\S]*)$/))) return `Failed: ${m[1]}`;
  if ((m = msg.match(/^开始提取音频 \((.+)\)\.\.\.$/))) return `Extracting audio (${m[1]})...`;
  if ((m = msg.match(/^开始生成预览 \((.+)\)\.\.\.$/))) return `Generating preview (${m[1]})...`;
  if ((m = msg.match(/^批量截帧完成，共 (\d+) 帧$/))) return `Batch frames done — ${m[1]} frames`;
  if ((m = msg.match(/^音频提取完成，共 (\d+) 条音轨$/))) return `Audio extracted — ${m[1]} tracks`;
  // 多音轨进度形如「音轨 2/3：提取音频中」，前缀单独译，后半段递归走本函数
  if ((m = msg.match(/^音轨 (\d+)\/(\d+)：(.+)$/))) return `Track ${m[1]}/${m[2]}: ${translateProgress(m[3])}`;
  if ((m = msg.match(/^(.+?)失败:\s*(.*)$/))) {
    const map = { '音频提取': 'Audio extraction', '雪碧图生成': 'Sprite generation', '预览视频生成': 'Preview generation', '截帧': 'Frame capture', '批量截帧': 'Batch frames', '导出': 'Export' };
    return `${map[m[1]] || m[1]} failed: ${m[2]}`;
  }
  return msg;
}

// ============ Logging ============
// 侧栏与底部两个日志列表始终同步更新，不再按“当前是否可见”决定（审计 P2-9）。
// 每张卡片记录原始（中文）文案与状态，切换语言时据此重绘（审计 P2-12）。
const TASK_NAMES = { frame: '截帧', frames: '批量截帧', audio: '音频', sprite: '雪碧图', preview: '预览', system: '系统' };

function getActiveLogLists() {
  return ['log-list-side', 'log-list-bottom'].map(id => document.getElementById(id)).filter(Boolean);
}

function resetLogs() {
  getActiveLogLists().forEach(logList => {
    logList.innerHTML = '';
    const item = document.createElement('div');
    item.className = 'log-item';
    item.dataset.task = 'system';
    item.dataset.rawMsg = '等待任务开始...';
    item.dataset.status = 'idle';
    item.innerHTML = `<span class="log-task"></span><span class="log-msg"></span><span class="log-status idle"></span>`;
    logList.appendChild(item);
    paintLogItem(item);
  });
}

function addLog(taskId, message, status) {
  getActiveLogLists().forEach(logList => {
    // 同名任务重跑时替换旧卡片，避免重复 id
    const old = document.getElementById(`log-${taskId}-${logList.id}`);
    if (old) old.remove();
    const item = document.createElement('div');
    item.className = 'log-item' + (status === 'running' ? ' running' : '');
    item.id = `log-${taskId}-${logList.id}`;
    item.dataset.task = taskId;
    item.dataset.rawMsg = message;
    item.dataset.status = status;
    item.innerHTML = `<span class="log-task"></span><span class="log-msg"></span><span class="log-status ${status}"></span>`;
    logList.appendChild(item);
    paintLogItem(item);
    logList.scrollTop = logList.scrollHeight;
  });
}

// 按卡片上记录的数据渲染文字（新建、更新、切换语言都走这里）
function paintLogItem(item) {
  const task = item.querySelector('.log-task');
  if (task) task.textContent = t(TASK_NAMES[item.dataset.task] || item.dataset.task);
  const msg = item.querySelector('.log-msg');
  if (msg && item.dataset.rawMsg !== undefined) msg.textContent = translateProgress(item.dataset.rawMsg);
  const statusEl = item.querySelector('.log-status');
  if (!statusEl) return;
  if (item.dataset.status === 'running') {
    if (!statusEl.querySelector('.log-pie')) statusEl.innerHTML = statusInner('running');
    return;
  }
  renderStatus(statusEl, item.dataset.status, item.dataset.file, item.dataset.dir);
}

function relocalizeLogs() {
  document.querySelectorAll('.log-item[data-raw-msg]').forEach(paintLogItem);
}

// 根据任务返回结果更新队列卡片（完成/失败/已终止/已跳过）
function applyResult(taskId, res, filePath) {
  if (res.success) {
    // 多音轨：状态里带上条数；「打开」仍指向第一条产物，「文件夹」可看到全部
    updateLog(taskId, res.count > 1 ? `完成（${res.count} 条音轨）` : '完成', 'success', filePath);
  } else if (res.cancelled) {
    updateLog(taskId, '已终止', 'cancelled');
  } else if (res.skipped) {
    updateLog(taskId, '原视频没有音轨，已跳过', 'skipped'); // 审计 U-01
  } else {
    updateLog(taskId, '失败: ' + (res.error || ''), 'error');
    if (res.details) attachErrorDetails(taskId, res.details);
  }
}

// 失败时附加可展开的 ffmpeg 详情（取 stderr 末尾若干行）
function attachErrorDetails(taskId, details) {
  const tail = String(details).trim().split('\n').slice(-40).join('\n');
  getActiveLogLists().forEach(logList => {
    const item = document.getElementById(`log-${taskId}-${logList.id}`);
    if (!item) return;
    let pre = item.querySelector('.log-details');
    if (!pre) {
      pre = document.createElement('pre');
      pre.className = 'log-details';
      item.appendChild(pre);
    }
    pre.textContent = tail;
    renderStatus(item.querySelector('.log-status'), 'error');
  });
}

// 点击「终止」：按 runId 通知后端取消，并即时反馈
function cancelTask(taskId) {
  const runId = singleRuns[taskId];
  if (runId) window.api.cancelTask(runId);
  getActiveLogLists().forEach(logList => {
    const item = document.getElementById(`log-${taskId}-${logList.id}`);
    const msg = item && item.querySelector('.log-msg');
    if (msg) {
      item.dataset.rawMsg = '正在终止...';
      msg.textContent = t('正在终止...');
    }
  });
}

function makeLogAction(label, type, onClick) {
  const btn = document.createElement('button');
  btn.className = 'log-action';
  btn.type = 'button';
  btn.innerHTML = type === 'file'
    ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>';
  btn.appendChild(document.createTextNode(label));
  btn.addEventListener('click', () => onClick().catch(e => alert(t('无法打开: ') + e)));
  return btn;
}

// 状态区：完成时带「打开/文件夹」按钮；其余显示圆点 + 文案
function renderStatus(statusEl, status, file, dir) {
  statusEl.className = `log-status ${status}`;
  if (status === 'success' && (file || dir)) {
    statusEl.innerHTML = '';
    const actions = document.createElement('span');
    actions.className = 'log-actions';
    if (file) actions.appendChild(makeLogAction(t('打开'), 'file', () => window.api.openFile(file)));
    actions.appendChild(makeLogAction(t('文件夹'), 'folder', () => window.api.openFolder(dir || file)));
    statusEl.appendChild(actions);
    const dot = document.createElement('span');
    dot.className = 'status-dot';
    statusEl.append(dot, document.createTextNode(t('完成')));
  } else {
    statusEl.innerHTML = statusInner(status);
  }
  const item = statusEl.closest('.log-item');
  if (item && item.querySelector('.log-details') && !statusEl.querySelector('.log-details-toggle')) {
    const btn = document.createElement('button');
    btn.className = 'log-details-toggle';
    btn.type = 'button';
    btn.textContent = t('详情');
    statusEl.appendChild(btn);
  }
}

// 每次截帧导出追加一条独立的「截帧」记录
let frameExportSeq = 0;
function addFrameExportRecord(message, file, dir) {
  const seq = ++frameExportSeq;
  getActiveLogLists().forEach(logList => {
    const item = document.createElement('div');
    item.className = 'log-item success';
    item.id = `log-frameexport-${seq}-${logList.id}`;
    item.dataset.task = 'frame';
    item.dataset.status = 'success';
    item.dataset.file = file || '';
    item.dataset.dir = dir || '';
    item.innerHTML = `<span class="log-task"></span><span class="log-msg"></span><span class="log-status success"></span>`;
    item.querySelector('.log-msg').textContent = message;
    logList.appendChild(item);
    paintLogItem(item);
    logList.scrollTop = logList.scrollHeight;
  });
}

function statusInner(status, percent = 0) {
  if (status === 'running') {
    const p = Math.round(percent);
    return `<span class="log-pie" style="--p:${p}"><span class="log-pct">${p}%</span></span>` +
      `<button class="log-cancel" type="button" title="${escHtml(t('终止任务'))}" aria-label="${escHtml(t('终止任务'))}"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h12v12H6z"/></svg></button>`;
  }
  const label = { success: '完成', error: '失败', cancelled: '已终止', skipped: '已跳过' }[status] || '空闲';
  return '<span class="status-dot"></span>' + escHtml(t(label));
}

// 更新运行中任务的进度与阶段文案（message 为后端原始中文，显示时翻译）
function updateProgress(taskId, percent, message) {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  getActiveLogLists().forEach(logList => {
    const item = document.getElementById(`log-${taskId}-${logList.id}`);
    if (!item || item.dataset.status !== 'running') return;
    if (message) {
      item.dataset.rawMsg = message;
      item.querySelector('.log-msg').textContent = translateProgress(message);
    }
    const statusEl = item.querySelector('.log-status');
    const pie = statusEl.querySelector('.log-pie');
    const pctEl = statusEl.querySelector('.log-pct');
    if (pie && pctEl) {
      pie.style.setProperty('--p', p);
      pctEl.textContent = p + '%';
    } else {
      statusEl.className = 'log-status running';
      statusEl.innerHTML = statusInner('running', p);
    }
  });
}

function updateLog(taskId, message, status, filePath) {
  getActiveLogLists().forEach(logList => {
    const item = document.getElementById(`log-${taskId}-${logList.id}`);
    if (!item) return;
    item.classList.remove('running', 'success', 'error', 'cancelled', 'skipped');
    if (['success', 'error', 'cancelled', 'skipped'].includes(status)) item.classList.add(status);
    item.dataset.rawMsg = message;
    item.dataset.status = status;
    item.dataset.file = (status === 'success' && filePath) ? filePath : '';
    item.dataset.dir = '';
    paintLogItem(item);
    logList.scrollTop = logList.scrollHeight;
  });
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
  document.getElementById('setting-lang').value = settings.lang || window.I18n.lang;
}

function closeSettings() {
  document.getElementById('modal-settings').classList.add('hidden');
}

async function saveSettings() {
  settings.outputDir = document.getElementById('setting-output-dir').value;
  await window.api.saveSettings(settings);
  closeSettings();
}

// ============ 模式切换（单文件 / 批量） ============
function setupModeTabs() {
  document.querySelectorAll('.mode-tab').forEach(tab => {
    tab.addEventListener('click', () => switchMode(tab.dataset.mode));
  });
}

function switchMode(mode) {
  document.querySelectorAll('.mode-tab').forEach(t => t.classList.toggle('active', t.dataset.mode === mode));
  document.getElementById('view-single').classList.toggle('hidden', mode !== 'single');
  document.getElementById('view-batch').classList.toggle('hidden', mode !== 'batch');
}

// ============ 批量处理 ============
let batchFiles = [];
let batchRunning = false;
let batchCancelAll = false;
let batchActiveIndex = -1;

function setupBatch() {
  document.getElementById('batch-add').addEventListener('click', addBatchFiles);
  const drop = document.getElementById('batch-drop');
  drop.addEventListener('click', addBatchFiles);
  // 批量视图整块都可接收拖入（列表非空时拖放区会隐藏）
  window.api.onFileDrop(document.getElementById('view-batch'), (paths) => {
    paths.forEach(addBatchPath);
    renderBatchList();
  }, () => !batchRunning && !document.getElementById('view-batch').classList.contains('hidden'));
  document.getElementById('b-audio-codec').addEventListener('change', () => {
    fillBitrateOptions(document.getElementById('b-audio-codec').value, document.getElementById('b-audio-bitrate'));
  });
  document.getElementById('batch-clear').addEventListener('click', () => {
    if (batchRunning) return;
    batchFiles = [];
    renderBatchList();
  });
  document.getElementById('batch-run').addEventListener('click', runBatch);
  document.getElementById('batch-stop').addEventListener('click', stopBatch);

  document.getElementById('b-preview-format').addEventListener('change', updateBatchPreviewFields);
  document.getElementById('b-preview-webp-quality').addEventListener('input', () => {
    document.getElementById('b-preview-webp-quality-label').textContent = document.getElementById('b-preview-webp-quality').value;
  });

  document.getElementById('b-frames-format').addEventListener('change', updateBatchFramesFields);
  document.getElementById('b-frames-quality').addEventListener('input', () => {
    document.getElementById('b-frames-quality-label').textContent = document.getElementById('b-frames-quality').value;
  });

  updateBatchPreviewFields();
  updateBatchFramesFields();
  renderBatchList();
}

// 间隔截帧：PNG 无损 → 隐藏画质
function updateBatchFramesFields() {
  const fmt = document.getElementById('b-frames-format').value;
  const el = document.getElementById('b-fr-quality');
  if (el) el.style.display = fmt === 'png' ? 'none' : '';
}

function updateBatchPreviewFields() {
  const fmt = document.getElementById('b-preview-format').value;
  const t = (id, show) => { const el = document.getElementById(id); if (el) el.style.display = show ? '' : 'none'; };
  t('b-pv-codec', fmt === 'mp4');
  t('b-pv-gifcolors', fmt === 'gif');
  t('b-pv-webpquality', fmt === 'webp');
}

async function addBatchFiles() {
  if (batchRunning) return;
  const paths = await window.api.pickFiles(t('选择视频文件'), t('视频文件'), t('所有文件'), true);
  (paths || []).forEach(addBatchPath);
  renderBatchList();
}

function addBatchPath(p) {
  if (!p) return;
  if (batchFiles.some(f => f.path === p)) return; // 去重
  batchFiles.push({ path: p, name: p.split(/[/\\]/).pop(), status: 'pending', tasks: [], okCount: 0, total: 0, folder: '' });
}

const BATCH_TASK_NAMES = { audio: '音频', sprite: '雪碧图', preview: '预览', frames: '截帧' };

function btStateText(tk) {
  if (tk.status === 'processing') return Math.round(tk.pct) + '%';
  if (tk.status === 'done') return '✓';
  if (tk.status === 'error') return '✗';
  if (tk.status === 'skipped') return t('已跳过');
  if (tk.status === 'stopped') return t('已终止');
  return t('等待');
}

function batchBadge(f) {
  if (f.status === 'processing') return { cls: 'processing', txt: t('处理中') };
  if (f.status === 'done') return { cls: 'done', txt: t('完成') + ' ' + f.okCount + '/' + f.total };
  if (f.status === 'error') return { cls: 'error', txt: t('失败') + ' ' + f.okCount + '/' + f.total };
  if (f.status === 'stopped') return { cls: '', txt: t('已停止') };
  return { cls: '', txt: t('等待') };
}

function renderBatchList() {
  const list = document.getElementById('batch-list');
  const drop = document.getElementById('batch-drop');
  if (!list) return;
  document.getElementById('batch-count').textContent = batchFiles.length;
  if (drop) drop.style.display = batchFiles.length ? 'none' : '';
  list.innerHTML = '';
  batchFiles.forEach((f, i) => {
    const row = document.createElement('div');
    const borderCls = ['processing', 'done', 'error'].includes(f.status) ? ' ' + f.status : '';
    row.className = 'batch-item' + borderCls;
    row.dataset.index = i;

    // 顶部：文件名 + 状态徽章 + 文件夹/移除
    const top = document.createElement('div');
    top.className = 'batch-item-top';
    const name = document.createElement('span');
    name.className = 'batch-item-name';
    name.textContent = f.name;
    name.title = f.path;
    top.appendChild(name);

    const b = batchBadge(f);
    const badge = document.createElement('span');
    badge.className = 'batch-item-status' + (b.cls ? ' ' + b.cls : '');
    badge.textContent = b.txt;
    top.appendChild(badge);

    if (f.status === 'done' && f.folder) {
      const fb = document.createElement('button');
      fb.className = 'batch-item-folder';
      fb.title = t('文件夹');
      fb.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>' + t('文件夹');
      fb.addEventListener('click', () => window.api.openFolder(f.folder));
      top.appendChild(fb);
    }

    if (!batchRunning) {
      const rm = document.createElement('button');
      rm.className = 'batch-item-remove';
      rm.textContent = '✕';
      rm.title = t('移除');
      rm.addEventListener('click', () => {
        if (batchRunning) return;
        batchFiles.splice(i, 1);
        renderBatchList();
      });
      top.appendChild(rm);
    }
    row.appendChild(top);

    // 任务竖排：各任务独立进度
    if (f.tasks && f.tasks.length) {
      const tasksEl = document.createElement('div');
      tasksEl.className = 'batch-item-tasks';
      f.tasks.forEach(tk => {
        const tr = document.createElement('div');
        tr.className = 'batch-task-row';
        tr.dataset.key = tk.key;

        const tn = document.createElement('span');
        tn.className = 'bt-name';
        tn.textContent = t(BATCH_TASK_NAMES[tk.key] || tk.key);
        tr.appendChild(tn);

        const bar = document.createElement('span');
        bar.className = 'bt-bar';
        const fill = document.createElement('span');
        fill.className = 'bt-bar-fill';
        fill.style.width = (tk.status === 'done' ? 100 : (tk.status === 'processing' ? Math.round(tk.pct) : 0)) + '%';
        bar.appendChild(fill);
        tr.appendChild(bar);

        const state = document.createElement('span');
        state.className = 'bt-state ' + tk.status;
        state.textContent = btStateText(tk);
        tr.appendChild(state);

        tasksEl.appendChild(tr);
      });
      row.appendChild(tasksEl);

      f.tasks.filter(tk => tk.status === 'error' && tk.error).forEach(tk => {
        const err = document.createElement('div');
        err.className = 'batch-item-error';
        err.textContent = t(BATCH_TASK_NAMES[tk.key] || tk.key) + ': ' + tk.error;
        if (tk.details) {
          const toggle = document.createElement('button');
          toggle.className = 'log-details-toggle';
          toggle.type = 'button';
          toggle.textContent = t('详情');
          const pre = document.createElement('pre');
          pre.className = 'hidden';
          pre.textContent = String(tk.details).trim().split('\n').slice(-40).join('\n');
          toggle.addEventListener('click', () => pre.classList.toggle('hidden'));
          err.append(' ', toggle, pre);
        }
        row.appendChild(err);
      });
    }

    list.appendChild(row);
  });
}

// 进行中轻量更新某个任务的进度条与状态（不重建整行，避免闪烁）
function updateBatchTaskState(i, key) {
  const f = batchFiles[i];
  if (!f) return;
  const tk = f.tasks.find(x => x.key === key);
  if (!tk) return;
  const tr = document.querySelector('.batch-item[data-index="' + i + '"] .batch-task-row[data-key="' + key + '"]');
  if (!tr) return;
  const fill = tr.querySelector('.bt-bar-fill');
  if (fill) fill.style.width = (tk.status === 'done' ? 100 : (tk.status === 'processing' ? Math.round(tk.pct) : 0)) + '%';
  const state = tr.querySelector('.bt-state');
  if (state) { state.className = 'bt-state ' + tk.status; state.textContent = btStateText(tk); }
}

function setBatchProgress(msg) {
  const el = document.getElementById('batch-progress');
  if (el) el.textContent = msg;
}

function collectBatchTasks() {
  const gv = id => document.getElementById(id).value;
  const chk = id => document.getElementById(id).checked;
  const tasks = {};
  // 批量模式无法逐个文件选轨，因此只给「全部音轨 / 仅默认音轨」两种模式
  if (chk('b-audio-enable')) tasks.audio = {
    codec: gv('b-audio-codec'), bitrate: gv('b-audio-bitrate'),
    trackMode: chk('b-audio-all-tracks') ? 'all' : 'default',
  };
  if (chk('b-sprite-enable')) tasks.sprite = {
    width: readNum('b-sprite-width', 160, 32, 1920, { even: true }), cols: readNum('b-sprite-cols', 10, 1, 50),
    interval: readNum('b-sprite-interval', 10, 1, 3600), quality: 75, format: 'webp',
  };
  if (chk('b-preview-enable')) tasks.preview = {
    width: readNum('b-preview-width', 640, 160, 3840, { even: true }), codec: gv('b-preview-codec'), format: gv('b-preview-format'),
    fps: parseFloat(gv('b-preview-fps')) || 0, gifColors: readNum('b-preview-gif-colors', 256, 2, 256),
    webpQuality: readNum('b-preview-webp-quality', 70, 0, 100), clips: readNum('b-preview-clips', 10, 1, 100),
    clipDuration: readNum('b-preview-clip-duration', 1, 0.2, 600, { float: true }), random: true, includeAudio: false,
  };
  if (chk('b-frames-enable')) tasks.frames = {
    interval: readNum('b-frames-interval', 5, 0.1, 3600, { float: true }), format: gv('b-frames-format'),
    height: parseInt(gv('b-frames-size'), 10) || 0, quality: readNum('b-frames-quality', 85, 1, 100),
  };
  return tasks;
}

async function runBatch() {
  if (batchRunning) return;
  if (batchFiles.length === 0) { alert(t('请先添加视频文件')); return; }
  const tasks = collectBatchTasks();
  if (Object.keys(tasks).length === 0) { alert(t('请至少启用一个任务')); return; }

  batchRunning = true;
  batchCancelAll = false;
  document.getElementById('batch-run').disabled = true;
  document.getElementById('batch-stop').disabled = false;
  document.getElementById('batch-add').disabled = true;

  const enabledKeys = ['audio', 'sprite', 'preview', 'frames'].filter(k => tasks[k]);
  batchFiles.forEach(f => {
    f.status = 'pending';
    f.okCount = 0;
    f.total = enabledKeys.length;
    f.tasks = enabledKeys.map(k => ({ key: k, status: 'pending', pct: 0 }));
  });
  renderBatchList();

  let done = 0, failed = 0;
  for (let i = 0; i < batchFiles.length; i++) {
    if (batchCancelAll) break;
    const f = batchFiles[i];
    batchActiveIndex = i;
    f.status = 'processing';
    renderBatchList();
    setBatchProgress((window.I18n.lang === 'en' ? 'Processing ' : '处理中 ') + (i + 1) + '/' + batchFiles.length + (window.I18n.lang === 'en' ? ': ' : '：') + f.name);

    const outputDir = settings.outputDir || parentDir(f.path);
    const res = await processOneFile(f, i, outputDir, tasks);
    f.folder = res.jobDir || '';

    f.okCount = res.okCount;
    if (res.cancelled) { f.status = 'stopped'; renderBatchList(); break; }
    if (res.ok) { f.status = 'done'; done++; }
    else { f.status = 'error'; failed++; }
    renderBatchList();
  }

  batchActiveIndex = -1;
  batchRunning = false;
  document.getElementById('batch-run').disabled = false;
  document.getElementById('batch-stop').disabled = true;
  document.getElementById('batch-add').disabled = false;
  if (window.I18n.lang === 'en') {
    setBatchProgress('Batch done: ' + done + ' ok, ' + failed + ' failed' + (batchCancelAll ? ' (stopped)' : ''));
  } else {
    setBatchProgress('批量结束：成功 ' + done + '，失败 ' + failed + (batchCancelAll ? '（已停止）' : ''));
  }
  renderBatchList();
}

// 单个文件：启用的任务并行执行；每个任务各有 runId，进度与取消互不干扰
const batchRuns = new Set();

async function processOneFile(f, i, outputDir, tasks) {
  const res = { ok: true, okCount: 0, total: f.tasks.length, cancelled: false, jobDir: '' };
  const jobs = f.tasks.map(tk => {
    tk.error = '';
    tk.details = '';
    const { runId, done } = window.api.runTask(tk.key, { inputPath: f.path, outputDir, options: tasks[tk.key] }, (pct) => {
      if (tk.status === 'done' || tk.status === 'error') return;
      tk.status = 'processing';
      tk.pct = pct;
      updateBatchTaskState(i, tk.key);
    });
    batchRuns.add(runId);
    return done.then(r => {
      batchRuns.delete(runId);
      if (r && r.success) { tk.status = 'done'; tk.pct = 100; res.okCount++; res.jobDir = res.jobDir || r.jobDir || ''; }
      else if (r && r.cancelled) { tk.status = 'stopped'; res.cancelled = true; }
      else if (r && r.skipped) { tk.status = 'skipped'; } // 无音轨等：跳过，不算失败
      else { tk.status = 'error'; tk.error = (r && r.error) || ''; tk.details = (r && r.details) || ''; res.ok = false; }
      updateBatchTaskState(i, tk.key);
    });
  });
  await Promise.all(jobs);
  if (res.cancelled) res.ok = false;
  return res;
}

// 停止：取消当前文件的全部任务（含截帧，审计 F1/F2），后续文件不再开始
function stopBatch() {
  if (!batchRunning) return;
  batchCancelAll = true;
  batchRuns.forEach(id => window.api.cancelTask(id));
  setBatchProgress(t('正在停止…'));
}

// ============ 预设 ============
function setupPresets() {
  document.getElementById('preset-select').addEventListener('change', onPresetSelect);
  document.getElementById('preset-save').addEventListener('click', openPresetModal);
  document.getElementById('preset-delete').addEventListener('click', deletePreset);
  document.getElementById('btn-close-preset').addEventListener('click', closePresetModal);
  document.getElementById('btn-cancel-preset').addEventListener('click', closePresetModal);
  document.getElementById('btn-confirm-preset').addEventListener('click', confirmPreset);
  renderPresets();
}

function getPresets() {
  return (settings.presets && typeof settings.presets === 'object') ? settings.presets : {};
}

function renderPresets() {
  const sel = document.getElementById('preset-select');
  if (!sel) return;
  const cur = sel.value;
  const presets = getPresets();
  sel.innerHTML = '';
  const def = document.createElement('option');
  def.value = '';
  def.textContent = t('预设：自定义');
  sel.appendChild(def);
  Object.keys(presets).forEach(name => {
    const o = document.createElement('option');
    o.value = name;
    o.textContent = name;
    sel.appendChild(o);
  });
  if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
}

function onPresetSelect() {
  const name = document.getElementById('preset-select').value;
  if (!name) return;
  const cfg = getPresets()[name];
  if (cfg) applyBatchConfig(cfg);
}

function getBatchConfig() {
  const v = id => document.getElementById(id).value;
  const c = id => document.getElementById(id).checked;
  return {
    audio: { enabled: c('b-audio-enable'), codec: v('b-audio-codec'), bitrate: v('b-audio-bitrate'), allTracks: c('b-audio-all-tracks') },
    sprite: { enabled: c('b-sprite-enable'), width: v('b-sprite-width'), cols: v('b-sprite-cols'), interval: v('b-sprite-interval') },
    preview: { enabled: c('b-preview-enable'), format: v('b-preview-format'), codec: v('b-preview-codec'), width: v('b-preview-width'), fps: v('b-preview-fps'), gifColors: v('b-preview-gif-colors'), webpQuality: v('b-preview-webp-quality'), clips: v('b-preview-clips'), clipDuration: v('b-preview-clip-duration') },
    frames: { enabled: c('b-frames-enable'), interval: v('b-frames-interval'), format: v('b-frames-format'), size: v('b-frames-size'), quality: v('b-frames-quality') },
  };
}

function applyBatchConfig(cfg) {
  const setV = (id, val) => {
    const el = document.getElementById(id);
    if (!el || val === undefined || val === null) return;
    if (el.tagName === 'SELECT' && ![...el.options].some(o => o.value === String(val))) return; // 本机没有该选项（如硬件编码器）：保持当前值
    el.value = val;
  };
  const setC = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
  // allTracks 是后加的字段，老预设里没有 → 默认按「全部音轨」处理
  if (cfg.audio) {
    setC('b-audio-enable', cfg.audio.enabled);
    setV('b-audio-codec', cfg.audio.codec);
    fillBitrateOptions(document.getElementById('b-audio-codec').value, document.getElementById('b-audio-bitrate'));
    setV('b-audio-bitrate', cfg.audio.bitrate); setC('b-audio-all-tracks', cfg.audio.allTracks !== false); }
  if (cfg.sprite) { setC('b-sprite-enable', cfg.sprite.enabled); setV('b-sprite-width', cfg.sprite.width); setV('b-sprite-cols', cfg.sprite.cols); setV('b-sprite-interval', cfg.sprite.interval); }
  if (cfg.preview) {
    setC('b-preview-enable', cfg.preview.enabled);
    setV('b-preview-format', cfg.preview.format);
    setV('b-preview-codec', cfg.preview.codec);
    setV('b-preview-width', cfg.preview.width);
    setV('b-preview-fps', cfg.preview.fps);
    setV('b-preview-gif-colors', cfg.preview.gifColors);
    setV('b-preview-webp-quality', cfg.preview.webpQuality);
    setV('b-preview-clips', cfg.preview.clips);
    setV('b-preview-clip-duration', cfg.preview.clipDuration);
  }
  if (cfg.frames) {
    setC('b-frames-enable', cfg.frames.enabled);
    setV('b-frames-interval', cfg.frames.interval);
    setV('b-frames-format', cfg.frames.format);
    setV('b-frames-size', cfg.frames.size);
    setV('b-frames-quality', cfg.frames.quality);
  }
  document.getElementById('b-preview-webp-quality-label').textContent = document.getElementById('b-preview-webp-quality').value;
  document.getElementById('b-frames-quality-label').textContent = document.getElementById('b-frames-quality').value;
  updateBatchPreviewFields();
  updateBatchFramesFields();
}

function openPresetModal() {
  document.getElementById('preset-name-input').value = '';
  document.getElementById('modal-preset').classList.remove('hidden');
  setTimeout(() => document.getElementById('preset-name-input').focus(), 50);
}

function closePresetModal() {
  document.getElementById('modal-preset').classList.add('hidden');
}

function confirmPreset() {
  const name = document.getElementById('preset-name-input').value.trim();
  if (!name) { alert(t('请输入预设名称')); return; }
  if (!settings.presets) settings.presets = {};
  settings.presets[name] = getBatchConfig();
  window.api.saveSettings(settings);
  renderPresets();
  document.getElementById('preset-select').value = name;
  closePresetModal();
}

function deletePreset() {
  const name = document.getElementById('preset-select').value;
  if (!name) { alert(t('请先在下拉里选择一个预设')); return; }
  if (settings.presets) delete settings.presets[name];
  window.api.saveSettings(settings);
  renderPresets();
}
