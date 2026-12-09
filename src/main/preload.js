'use strict';
// The only bridge between the sandboxed UI and the main process.

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('mt', {
  platform: process.platform,

  /** Tell main the UI can take commands; resolves with { locale, openFile }. */
  appReady: () => ipcRenderer.invoke('app:ready'),
  /** cb(command, arg) for menu items and files opened from outside the window. */
  onCommand: (cb) => {
    ipcRenderer.on('app:command', (_e, command, arg) => cb(command, arg));
  },
  setLanguage: (lang) => ipcRenderer.send('ui:language', lang),

  openDialog: () => ipcRenderer.invoke('dialog:open'),
  saveDialog: (defaultName) => ipcRenderer.invoke('dialog:save', defaultName),
  revealFile: (file) => ipcRenderer.send('shell:reveal', file),
  pathForFile: (file) => webUtils.getPathForFile(file),

  /** Probe + start decoding. Resolves with stream info; PCM arrives through onMedia. */
  mediaOpen: (opts) => ipcRenderer.invoke('media:open', opts),
  mediaClose: (id) => ipcRenderer.invoke('media:close', id),
  mediaRead: (id, frameStart, frameCount) => ipcRenderer.invoke('media:read', id, frameStart, frameCount),
  /** cb({ id, type: 'chunk' | 'done' | 'error', ... }) */
  onMedia: (cb) => {
    ipcRenderer.on('media:event', (_e, msg) => cb(msg));
  },

  exportBegin: (opts) => ipcRenderer.invoke('export:begin', opts),
  exportWrite: (id, chunk) => ipcRenderer.invoke('export:write', id, chunk),
  exportEnd: (id) => ipcRenderer.invoke('export:end', id),
  exportAbort: (id) => ipcRenderer.invoke('export:abort', id),
});
