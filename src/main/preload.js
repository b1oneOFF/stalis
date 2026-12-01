const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('stalis', {
  getPendingOpen: call('get-pending-open'),
  settingsGet: call('settings-get'),
  settingsSet: call('settings-set'),
  openPdfDialog: call('open-pdf-dialog'),
  openImageDialog: call('open-image-dialog'),
  saveDialog: call('save-dialog'),
  readFile: call('read-file'),
  writeFile: call('write-file'),
  fileExists: call('file-exists'),
  showInFolder: call('show-in-folder'),
  confirm: call('confirm-dialog'),
  recoveryWrite: call('recovery-write'),
  recoveryClear: call('recovery-clear'),
  recoveryList: call('recovery-list'),
  recoveryBlob: call('recovery-blob'),
  confirmClose: call('confirm-close'),
  appVersion: call('app-version'),
  updateCheck: call('update-check'),
  updateInstall: call('update-install'),
  onUpdateStatus: (fn) => ipcRenderer.on('update-status', (_e, s) => fn(s)),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  onOpenPath: (fn) => ipcRenderer.on('open-path', (_e, p) => fn(p)),
  onRequestClose: (fn) => ipcRenderer.on('request-close', () => fn()),
});
