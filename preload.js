const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (c) => ipcRenderer.invoke('config:set', c),
  pickFolder: (start) => ipcRenderer.invoke('dialog:folder', start),
  openPath: (p) => ipcRenderer.invoke('shell:open', p),
  parseGeo: (t) => ipcRenderer.invoke('geo:parse', t),
  openGoogleMaps: (point) => ipcRenderer.invoke('geo:open-maps', point),
  scan: (opts) => ipcRenderer.invoke('run:scan', opts),
  move: (item) => ipcRenderer.invoke('run:move', item),
  finish: (s) => ipcRenderer.invoke('run:finish', s),
  onProgress: (fn) => ipcRenderer.on('run:progress', (_e, p) => fn(p)),
  listRuns: () => ipcRenderer.invoke('runs:list'),
  openLog: () => ipcRenderer.invoke('runs:openLog'),
  undo: (id) => ipcRenderer.invoke('runs:undo', id),
  autoStatus: () => ipcRenderer.invoke('auto:status'),
  autoRegister: (t) => ipcRenderer.invoke('auto:register', t),
  autoUnregister: () => ipcRenderer.invoke('auto:unregister'),
  getPlaces: () => ipcRenderer.invoke('places:get'),
  placeThumbs: (paths) => ipcRenderer.invoke('places:thumbs', paths),
  ignorePlace: (p) => ipcRenderer.invoke('places:ignore', p),
  onAutoStart: (fn) => ipcRenderer.on('auto:start', () => fn()),
});
