const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('keyreaper', {
  // File path resolver (Electron 40 removed File.path)
  getPathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch (e) { return ''; } },
  // Window controls
  minimize: () => ipcRenderer.send('win:minimize'),
  maximize: () => ipcRenderer.send('win:maximize'),
  close: () => ipcRenderer.send('win:close'),

  // File picker
  openFile: (filters) => ipcRenderer.invoke('dialog:openFile', filters),

  // Cracking
  start: (config) => ipcRenderer.send('crack:start', config),
  stop: () => ipcRenderer.send('crack:stop'),
  pause: () => ipcRenderer.send('crack:pause'),
  resume: () => ipcRenderer.send('crack:resume'),
  benchmark: (rarPath, engine) => ipcRenderer.send('crack:benchmark', rarPath, engine),

  // History
  getHistory: () => ipcRenderer.invoke('history:get'),
  clearHistory: () => ipcRenderer.send('history:clear'),

  // Profiles
  listProfiles: () => ipcRenderer.invoke('profile:list'),
  saveProfile: (name, config) => ipcRenderer.invoke('profile:save', name, config),
  loadProfile: (id) => ipcRenderer.invoke('profile:load', id),
  deleteProfile: (id) => ipcRenderer.invoke('profile:delete', id),

  // Wordlists
  listWordlists: () => ipcRenderer.invoke('wordlist:list'),
  addWordlist: (filePath, category) => ipcRenderer.invoke('wordlist:add', filePath, category),
  removeWordlist: (id) => ipcRenderer.invoke('wordlist:remove', id),
  scanWordlist: (filePath) => ipcRenderer.invoke('wordlist:scan', filePath),
  getWordlistInfo: (id) => ipcRenderer.invoke('wordlist:info', id),
  generateWordlist: (config) => ipcRenderer.invoke('wordlist:generate', config),
  getPopularWordlists: () => ipcRenderer.invoke('wordlist:popular-list'),
  downloadWordlist: (id) => ipcRenderer.invoke('wordlist:download', id),
  onDownloadProgress: (cb) => {
    const handler = (e, data) => cb(data);
    ipcRenderer.on('wordlist:download-progress', handler);
    return () => ipcRenderer.removeListener('wordlist:download-progress', handler);
  },

  // Template
  runTemplate: (data) => ipcRenderer.invoke('template:run', data),
  stopTemplate: () => ipcRenderer.send('template:stop'),
  onTemplatePhase: (cb) => {
    const handler = (e, data) => cb(data);
    ipcRenderer.on('template:phase', handler);
    return () => ipcRenderer.removeListener('template:phase', handler);
  },
  onTemplateDone: (cb) => {
    const handler = (e, data) => cb(data);
    ipcRenderer.on('template:done', handler);
    return () => ipcRenderer.removeListener('template:done', handler);
  },

  // Events
  onStarted: (cb) => ipcRenderer.on('crack:started', (e, data) => cb(data)),
  onProgress: (cb) => ipcRenderer.on('crack:progress', (e, data) => cb(data)),
  onFound: (cb) => ipcRenderer.on('crack:found', (e, data) => cb(data)),
  onStopped: (cb) => ipcRenderer.on('crack:stopped', (e, data) => cb(data)),
  onPaused: (cb) => ipcRenderer.on('crack:paused', (e, data) => cb(data)),
  onResumed: (cb) => ipcRenderer.on('crack:resumed', (e, data) => cb(data)),
  onBenchmarkResult: (cb) => ipcRenderer.on('crack:benchmark-result', (e, data) => cb(data)),
  onWorkerDone: (cb) => ipcRenderer.on('crack:worker-done', (e, data) => cb(data)),
  onWorkerLog: (cb) => ipcRenderer.on('crack:worker-log', (e, data) => cb(data)),
  onWorkerExhausted: (cb) => ipcRenderer.on('crack:worker-exhausted', (e, data) => cb(data)),
  onAllExhausted: (cb) => ipcRenderer.on('crack:all-exhausted', (e, data) => cb(data)),
  onError: (cb) => ipcRenderer.on('crack:error', (e, data) => cb(data)),

  // Auto-update
  checkForUpdates: (manual) => ipcRenderer.invoke('update:check', { manual }),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  getVersion: () => ipcRenderer.invoke('app:version'),
  onUpdateStatus: (cb) => {
    const handler = (e, data) => cb(data);
    ipcRenderer.on('update:status', handler);
    return () => ipcRenderer.removeListener('update:status', handler);
  },
});
