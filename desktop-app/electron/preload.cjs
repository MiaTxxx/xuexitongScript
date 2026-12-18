const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const listener = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('xxtDesktop', {
  profile: {
    list: () => ipcRenderer.invoke('profile:list'),
    save: (input) => ipcRenderer.invoke('profile:save', input),
    delete: (id) => ipcRenderer.invoke('profile:delete', id),
    activate: (id, actAs) => ipcRenderer.invoke('profile:activate', id, actAs),
    setActAs: (actAs) => ipcRenderer.invoke('profile:setActAs', actAs),
    test: (baseUrl) => ipcRenderer.invoke('profile:test', baseUrl),
  },
  auth: {
    status: (profileId) => ipcRenderer.invoke('auth:status', profileId),
    remoteLogin: (profileId, username, password, rememberPassword) =>
      ipcRenderer.invoke('auth:remoteLogin', profileId, username, password, rememberPassword),
    remoteLogout: (profileId) => ipcRenderer.invoke('auth:remoteLogout', profileId),
  },
  api: {
    request: (req) => ipcRenderer.invoke('api:request', req),
    binary: (req) => ipcRenderer.invoke('api:binary', req),
  },
  sse: {
    subscribe: (profileId, actAs, force) => ipcRenderer.invoke('sse:subscribe', profileId, actAs, force),
    unsubscribe: () => ipcRenderer.invoke('sse:unsubscribe'),
    onState: (cb) => subscribe('sse:state', cb),
    onStatus: (cb) => subscribe('sse:status', cb),
  },
  engine: {
    status: () => ipcRenderer.invoke('engine:status'),
    restart: () => ipcRenderer.invoke('engine:restart'),
    openDataDir: () => ipcRenderer.invoke('engine:openDataDir'),
    onStatus: (cb) => subscribe('engine:status', cb),
  },
  window: {
    control: (action) => ipcRenderer.invoke('window:control', action),
    setMini: (enabled, opacity) => ipcRenderer.invoke('window:setMini', enabled, opacity),
    onMiniClosed: (cb) => subscribe('window:miniClosed', cb),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    onMaximizedChange: (cb) => subscribe('window:maximized', cb),
    openExamCompanion: () => ipcRenderer.invoke('window:openExamCompanion'),
    closeExamCompanion: () => ipcRenderer.invoke('window:closeExamCompanion'),
    setAlwaysOnTop: (flag) => ipcRenderer.invoke('window:setAlwaysOnTop', flag),
    onNavigate: (cb) => subscribe('window:navigate', cb),
    onActiveChanged: (cb) => subscribe('window:activeChanged', cb),
  },
  shell: {
    getPrefs: () => ipcRenderer.invoke('shell:getPrefs'),
    setPrefs: (patch) => ipcRenderer.invoke('shell:setPrefs', patch),
    onPrefsChanged: (cb) => subscribe('shell:prefsChanged', cb),
    savePng: (dataUrl, defaultName) => ipcRenderer.invoke('shell:savePng', dataUrl, defaultName),
    getMeta: () => ipcRenderer.invoke('shell:getMeta'),
    openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
    openLocalPath: (filePath, reveal) => ipcRenderer.invoke('shell:openLocalPath', filePath, reveal),
    readLocalFileBase64: (filePath) => ipcRenderer.invoke('shell:readLocalFileBase64', filePath),
    pickLocalFile: (opts) => ipcRenderer.invoke('shell:pickLocalFile', opts),
  },
});
