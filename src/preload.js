'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('get-state'),
  setSettings: (patch) => ipcRenderer.invoke('set-settings', patch),
  bands: (payload) => ipcRenderer.invoke('bands', payload),
  search: (payload) => ipcRenderer.invoke('search', payload),
  checkClipboard: () => ipcRenderer.invoke('check-clipboard'),
  signIn: () => ipcRenderer.invoke('sign-in'),
  signOut: () => ipcRenderer.invoke('sign-out'),
  checkAccount: () => ipcRenderer.invoke('check-account'),
  wantKeyboard: (on) => ipcRenderer.invoke('want-keyboard', on),
  setLocked: (on) => ipcRenderer.invoke('set-locked', on),
  hide: () => ipcRenderer.invoke('hide'),
  openQuery: (payload) => ipcRenderer.invoke('open-query', payload),
  checkUpdate: () => ipcRenderer.invoke('update-check'),
  installUpdate: () => ipcRenderer.invoke('update-install'),
  restartIntoUpdate: () => ipcRenderer.invoke('update-restart'),
  openUpdatePage: () => ipcRenderer.invoke('update-page'),
  onItem: (cb) => ipcRenderer.on('item', (_e, payload) => cb(payload)),
  onSearchProgress: (cb) => ipcRenderer.on('search-progress', (_e, payload) => cb(payload)),
  onNotice: (cb) => ipcRenderer.on('notice', (_e, text) => cb(text)),
  onAccount: (cb) => ipcRenderer.on('account', (_e, payload) => cb(payload)),
  onUpdate: (cb) => ipcRenderer.on('update', (_e, payload) => cb(payload)),
  onStateChanged: (cb) => ipcRenderer.on('state-changed', () => cb()),
});
