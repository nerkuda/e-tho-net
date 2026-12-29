'use strict';

/**
 * Preload стенда бенчмарка: единственный мост страницы к main-процессу.
 * Отдаёт странице отправку результата и снимок памяти процессов Electron.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('benchHost', {
  report: (result) => ipcRenderer.send('bench:report', result),
  memory: () => ipcRenderer.invoke('bench:memory'),
});
