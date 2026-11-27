const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = ipcRenderer.invoke.bind(ipcRenderer);

contextBridge.exposeInMainWorld('framecut', {
  isElectron: true,
  probeFfmpeg: () => invoke('ffmpeg:probe'),
  renderTest: (options) => invoke('ffmpeg:render-test', options),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  makeProxy: (payload) => invoke('ffmpeg:make-proxy', payload),
  exportPrepare: (options) => invoke('framecut:export-prepare', options),
  exportAudio: (payload) => invoke('framecut:export-audio', payload),
  exportStart: (payload) => invoke('framecut:export-start', payload),
  exportFrame: (payload) => invoke('framecut:export-frame', payload),
  exportEnd: (id) => invoke('framecut:export-end', id),
  exportCancel: (id) => invoke('framecut:export-cancel', id),
  exportAudioFile: (id) => invoke('framecut:export-audio-file', id),
  /** 导出弹层「导出至」：原生目录选择框 */
  chooseExportDir: () => invoke('framecut:export-choose-dir'),

  /** 本地存储：草稿、素材、代理、缓存与设置全部落在磁盘目录里 */
  storage: {
    available: true,
    paths: () => invoke('storage:paths'),
    listProjects: () => invoke('storage:list-projects'),
    saveProject: (record) => invoke('storage:save-project', record),
    deleteProject: (id) => invoke('storage:delete-project', id),
    loadLibrary: () => invoke('storage:load-library'),
    saveLibrary: (assets) => invoke('storage:save-library', assets),
    getSettings: () => invoke('storage:get-settings'),
    saveSettings: (patch) => invoke('storage:save-settings', patch),
    chooseRoot: () => invoke('storage:choose-root'),
    openRoot: () => invoke('storage:open-root'),
    importAsset: (payload) => invoke('storage:import-asset', payload),
    deleteAsset: (ref) => invoke('storage:delete-asset', ref),
    assetExists: (ref) => invoke('storage:asset-exists', ref),
    readCache: (name) => invoke('storage:read-cache', name),
    writeCache: (payload) => invoke('storage:write-cache', payload),
    migrate: (payload) => invoke('storage:migrate', payload),
  },

  /** 关窗前刷盘：主进程会等这个回调完成再真正关闭窗口 */
  onBeforeClose: (callback) => {
    ipcRenderer.on('framecut:before-close', () => {
      void callback();
    });
  },
  confirmClose: () => invoke('framecut:ready-to-close'),

  /** 设置弹窗「关于」：应用版本与平台 */
  appInfo: () => invoke('framecut:app-info'),

  /** 无边框窗口：自绘标题栏上的最小化 / 最大化 / 关闭按钮 */
  window: {
    minimize: () => ipcRenderer.send('framecut:window-control', 'minimize'),
    toggleMaximize: () => ipcRenderer.send('framecut:window-control', 'toggle-maximize'),
    close: () => ipcRenderer.send('framecut:window-control', 'close'),
    getState: () => invoke('framecut:window-state'),
    onStateChange: (callback) => {
      ipcRenderer.on('framecut:window-state', (_event, state) => callback(state));
    },
  },
});