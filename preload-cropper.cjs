// Copyright (c) 2026 VeilAssist. All rights reserved.
// Minimal preload for the selective-screenshot cropper window.

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('cropperAPI', {
  confirmed: (bounds) => ipcRenderer.send('cropper-confirmed', bounds),
  cancelled: () => ipcRenderer.send('cropper-cancelled'),
  // True while a drag is in progress: the window must not jump to another screen mid-selection.
  drag: (active) => ipcRenderer.send('cropper-drag', active === true),
  onReset: (cb) => {
    const handler = (_e, data) => {
      try {
        cb?.(data)
      } catch (_) {}
    }
    ipcRenderer.on('reset-cropper', handler)
    return () => ipcRenderer.removeListener('reset-cropper', handler)
  },
})
