// 渲染层与 Rust 后端之间的唯一桥梁（替代原 Electron preload）。
// 页面只通过 window.api 调用；每个任务调用生成唯一 runId，进度/取消都按 runId 区分（审计 F3/P2-3）。
(function () {
  const T = window.__TAURI__;
  const invoke = T.core.invoke;
  const win = T.window.getCurrentWindow();

  // 正式版屏蔽 WebView2 自带的浏览器右键菜单与快捷键（刷新会丢掉当前任务与已截帧；另存为/打印/查找无意义）。
  // 开发版（页面由 tauri dev 的本地服务提供）保留，方便右键「检查」打开 DevTools。
  const isDev = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
  if (!isDev) {
    const editable = 'input:not([type]), input[type="text"], input[type="number"], input[type="search"], textarea, [contenteditable="true"]';
    document.addEventListener('contextmenu', (e) => {
      // 输入框保留右键菜单（剪切/复制/粘贴）
      if (!(e.target instanceof Element && e.target.closest(editable))) e.preventDefault();
    });
    document.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      if (k === 'f5' || (ctrl && ['r', 'p', 's', 'f', 'u'].includes(k))) e.preventDefault();
    }, true);
  }

  // runId -> 进度回调
  const progressHandlers = new Map();
  T.event.listen('task-progress', (e) => {
    const { runId, progress, message } = e.payload || {};
    const cb = progressHandlers.get(runId);
    if (cb) cb(progress, message);
  });

  let seq = 0;
  function newRunId(kind) {
    seq += 1;
    return `${kind}-${Date.now().toString(36)}-${seq}`;
  }

  // 拖放：Tauri 接管系统拖放（不会把页面导航到被拖入的文件），这里按落点分发给对应区域
  const dropTargets = [];
  win.onDragDropEvent((e) => {
    const p = e.payload;
    const ratio = window.devicePixelRatio || 1;
    const at = p.position ? document.elementFromPoint(p.position.x / ratio, p.position.y / ratio) : null;
    for (const t of dropTargets) {
      const over = !!(at && t.el.contains(at) && t.enabled());
      if (p.type === 'over' || p.type === 'enter') t.el.classList.toggle('drag-over', over);
      else t.el.classList.remove('drag-over');
      if (p.type === 'drop' && over && p.paths && p.paths.length) t.onDrop(p.paths);
    }
  });

  window.api = {
    // 窗口
    windowMinimize: () => win.minimize(),
    windowToggleMaximize: () => win.toggleMaximize(),
    windowIsMaximized: () => win.isMaximized(),
    windowClose: () => win.close(),
    onWindowResized: (cb) => win.onResized(cb),

    // 环境
    ffmpegStatus: () => invoke('ffmpeg_status'),
    getHwEncoders: () => invoke('get_hw_encoders'),

    // 文件选择（标题/筛选名按当前语言传入）
    pickFiles: (title, filterName, allName, multiple) => invoke('pick_files', { title, filterName, allName, multiple }),
    pickDirectory: (title) => invoke('pick_directory', { title }),
    onFileDrop: (el, onDrop, enabled = () => true) => dropTargets.push({ el, onDrop, enabled }),

    // 视频
    probeVideo: (path) => invoke('probe_video', { path }),
    // asset 协议 URL：路径里的 # % 空格等由 convertFileSrc 正确编码（审计 F14）
    videoSrc: (path) => T.core.convertFileSrc(path),
    grabFrame: async (path, time, maxWidth, format) => {
      const buf = await invoke('grab_frame', { path, time, maxWidth, format });
      return new Blob([buf], { type: format === 'jpg' ? 'image/jpeg' : 'image/png' });
    },

    // 任务：kind = audio | sprite | preview | frames
    // 返回 { runId, done }；done 解析为后端结果对象（永不 reject）
    runTask(kind, { inputPath, outputDir, options }, onProgress) {
      const runId = newRunId(kind);
      if (onProgress) progressHandlers.set(runId, onProgress);
      const done = invoke('run_task', { kind, runId, inputPath, outputDir, options })
        .catch((err) => ({ success: false, error: String(err) }))
        .finally(() => progressHandlers.delete(runId));
      return { runId, done };
    },
    cancelTask: (runId) => invoke('cancel_task', { runId }),

    // 截帧导出：二进制直传，不再经过 base64（审计 P2-8）
    exportBegin: (inputPath, outputDir) => invoke('export_begin', { inputPath, outputDir }),
    exportFrame: async (token, format, blob) => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return invoke('export_frame', bytes, { headers: { 'x-token': String(token), 'x-format': format } });
    },
    exportEnd: (token) => invoke('export_end', { token }),

    // 打开
    openFile: (path) => invoke('open_path', { path }),
    openFolder: (path) => invoke('reveal_path', { path }),
    openExternal: (url) => invoke('open_external', { url }),

    // 设置
    loadSettings: () => invoke('load_settings'),
    saveSettings: (settings) => invoke('save_settings', { settings }),
  };
})();
