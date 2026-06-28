const { contextBridge, ipcRenderer, shell, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // 窗口控制
  windowMinimize: () => ipcRenderer.send('window-minimize'),
  windowMaximize: () => ipcRenderer.send('window-maximize'),
  windowClose: () => ipcRenderer.send('window-close'),
  windowIsMaximized: () => ipcRenderer.invoke('window-is-maximized'),

  // 文件选择
  selectFile: () => ipcRenderer.invoke('select-file'),
  selectFiles: () => ipcRenderer.invoke('select-files'),
  // Electron 32+ 已移除 File.path，拖拽取真实路径需用 webUtils
  getPathForFile: (file) => webUtils.getPathForFile(file),
  selectDirectory: (title) => ipcRenderer.invoke('select-directory', title),

  // 视频信息
  probeVideo: (filePath) => ipcRenderer.invoke('probe-video', filePath),

  // 任务
  extractFrame: (params) => ipcRenderer.invoke('task-extract-frame', params),
  extractFrames: (params) => ipcRenderer.invoke('task-extract-frames', params),
  extractAudio: (params) => ipcRenderer.invoke('task-extract-audio', params),
  generateSprite: (params) => ipcRenderer.invoke('task-generate-sprite', params),
  generatePreview: (params) => ipcRenderer.invoke('task-generate-preview', params),
  runAll: (params) => ipcRenderer.invoke('task-run-all', params),
  cancelTask: (taskId) => ipcRenderer.send('cancel-task', taskId),
  getHwEncoders: () => ipcRenderer.invoke('get-hw-encoders'),

  // 截帧导出
  exportFrames: (params) => ipcRenderer.invoke('export-frames', params),

  // 文件操作
  openFile: (filePath) => ipcRenderer.invoke('open-file', filePath),
  openFolder: (filePath) => ipcRenderer.invoke('open-folder', filePath),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),

  // 进度
  onProgress: (callback) => {
    ipcRenderer.send('set-progress-callback');
    ipcRenderer.on('task-progress', (event, data) => callback(data));
  },

  // 设置
  loadSettings: () => ipcRenderer.invoke('load-settings'),
  saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
});
