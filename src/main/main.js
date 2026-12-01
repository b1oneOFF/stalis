// Stalis — processus principal Electron
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Menu, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

const isDev = !app.isPackaged;
let win = null;
const pendingOpen = [];

// protocole interne stalis:// : l'interface et ses données (pdf.js, OCR) se chargent comme depuis un site, fetch compris
protocol.registerSchemesAsPrivileged([{ scheme: 'stalis', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const RENDERER = path.join(__dirname, '../renderer');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.gz': 'application/gzip' };
function serveRenderer() {
  protocol.handle('stalis', async (req) => {
    const p = path.normalize(path.join(RENDERER, decodeURIComponent(new URL(req.url).pathname)));
    if (!p.startsWith(RENDERER)) return new Response('', { status: 403 });
    try {
      const data = await fsp.readFile(p);
      return new Response(data, { headers: { 'content-type': MIME[path.extname(p).toLowerCase()] || 'application/octet-stream' } });
    } catch { return new Response('', { status: 404 }); }
  });
}

app.setAppUserModelId('com.stalis.pdf');
// auto-test (développement) : profil isolé, voir dev/smoke.js
const SMOKE = process.env.STALIS_SMOKE;
if (SMOKE) app.setPath('userData', path.join(app.getPath('temp'), 'stalis-smoke-profile'));
else {
  // reprise des réglages de l'ancienne version (Vega) : stylos, signatures, récents
  try {
    const oldDir = path.join(app.getPath('appData'), 'Vega');
    const newDir = app.getPath('userData');
    if (fs.existsSync(path.join(oldDir, 'settings.json')) && !fs.existsSync(path.join(newDir, 'settings.json'))) {
      fs.mkdirSync(newDir, { recursive: true });
      fs.copyFileSync(path.join(oldDir, 'settings.json'), path.join(newDir, 'settings.json'));
    }
  } catch { /* rien à migrer */ }
}

// ---------- instance unique : les PDF ouverts depuis l'explorateur arrivent dans la fenêtre existante
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const files = pdfArgs(argv);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      files.forEach((f) => win.webContents.send('open-path', f));
    }
  });
}

function pdfArgs(argv) {
  return argv.slice(1).filter((a) => /\.pdf$/i.test(a) && fs.existsSync(a));
}
pendingOpen.push(...pdfArgs(process.argv));

// ---------- réglages persistants (fichier JSON dans userData)
const userDir = () => app.getPath('userData');
const settingsFile = () => path.join(userDir(), 'settings.json');
function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function writeSettings(s) {
  fs.mkdirSync(userDir(), { recursive: true });
  const tmp = settingsFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, settingsFile());
}

function createWindow() {
  const s = readSettings();
  const b = s.windowBounds || { width: 1400, height: 900 };
  nativeTheme.themeSource = 'dark';
  win = new BrowserWindow({
    ...b,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: '#0e0f13',
    show: false,
    title: 'Stalis',
    icon: path.join(__dirname, '../../build/icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0e0f13', symbolColor: '#c9ccd6', height: 40 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  if (s.maximized) win.maximize();
  Menu.setApplicationMenu(null);
  win.loadURL('stalis://app/index.html');
  win.once('ready-to-show', () => { if (!SMOKE) win.show(); });
  if (SMOKE) {
    const logs = [];
    win.webContents.on('console-message', (e) => logs.push(`[${e.level}] ${e.message}`));
    win.webContents.once('did-finish-load', async () => {
      try {
        const script = fs.readFileSync(SMOKE, 'utf8');
        const res = await win.webContents.executeJavaScript(script);
        if (process.env.STALIS_SHOT) {
          await new Promise((r) => setTimeout(r, 800));
          fs.writeFileSync(process.env.STALIS_SHOT, (await win.webContents.capturePage()).toPNG());
        }
        process.stdout.write(`SMOKE_RESULT ${JSON.stringify(res)}\nSMOKE_LOGS ${JSON.stringify(logs.filter((l) => !l.startsWith('[info]')).slice(0, 20))}\n`);
      } catch (err) { process.stdout.write(`SMOKE_ERROR ${err.stack || err}\n`); }
      app.exit(0);
    });
  }

  const saveBounds = () => {
    if (!win || win.isDestroyed()) return;
    const cur = readSettings();
    cur.maximized = win.isMaximized();
    if (!win.isMaximized() && !win.isMinimized()) cur.windowBounds = win.getBounds();
    writeSettings(cur);
  };
  win.on('resize', debounce(saveBounds, 500));
  win.on('move', debounce(saveBounds, 500));

  // Le renderer décide si on peut fermer (documents non enregistrés)
  allowClose = false;
  win.on('close', (e) => {
    if (allowClose) return;
    if (win.webContents.isCrashed() || win.webContents.isLoading()) return;
    e.preventDefault();
    win.webContents.send('request-close');
  });
  ipcMain.removeHandler('confirm-close');
  ipcMain.handle('confirm-close', () => { allowClose = true; win.close(); });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (isDev) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.key === 'F12' && input.type === 'keyDown') win.webContents.toggleDevTools();
    });
  }
}

let allowClose = false;

// ---------- mises à jour automatiques (releases GitHub publiques de b1oneOFF/stalis)
let updater = null;
function sendUpdate(state, extra = {}) { if (win && !win.isDestroyed()) win.webContents.send('update-status', { state, ...extra }); }
function setupUpdater() {
  // test : STALIS_UPDATE_TEST=1.0.0 fait croire à l'app qu'elle est en 1.0.0, sans rien télécharger
  const fakeVersion = process.env.STALIS_UPDATE_TEST;
  if (!app.isPackaged || (SMOKE && !fakeVersion)) return;
  try {
    ({ autoUpdater: updater } = require('electron-updater'));
  } catch (e) { console.warn('electron-updater indisponible', e); return; }
  if (fakeVersion) {
    const { SemVer } = require('semver');
    updater.currentVersion = new SemVer(fakeVersion);
    updater.autoDownload = false;
    return;
  }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('update-available', (i) => sendUpdate('downloading', { version: i.version }));
  updater.on('download-progress', (p) => sendUpdate('progress', { percent: Math.round(p.percent) }));
  updater.on('update-downloaded', (i) => sendUpdate('ready', { version: i.version }));
  updater.on('update-not-available', () => sendUpdate('none', { version: app.getVersion() }));
  updater.on('error', (e) => sendUpdate('error', { message: String(e?.message || e).split('\n')[0] }));
  const check = () => updater.checkForUpdates().catch(() => {});
  setTimeout(check, 8000);
  setInterval(check, 6 * 3600 * 1000);
}
ipcMain.handle('app-version', () => app.getVersion());
ipcMain.handle('update-check', async () => {
  if (!updater) return { state: 'dev', version: app.getVersion() };
  try { const r = await updater.checkForUpdates(); return { state: r?.isUpdateAvailable ? 'downloading' : 'none', version: r?.updateInfo?.version || app.getVersion() }; } catch (e) { return { state: 'error', message: String(e?.message || e).split('\n')[0] }; }
});
// appelé par l'interface une fois les documents enregistrés ou abandonnés
ipcMain.handle('update-install', () => { allowClose = true; updater?.quitAndInstall(false, true); });

function debounce(fn, ms) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// ---------- IPC
ipcMain.handle('get-pending-open', () => pendingOpen.splice(0));
ipcMain.handle('settings-get', () => readSettings());
ipcMain.handle('settings-set', (_e, patch) => { const s = { ...readSettings(), ...patch }; writeSettings(s); return s; });

ipcMain.handle('open-pdf-dialog', async (_e, opts = {}) => {
  const r = await dialog.showOpenDialog(win, {
    title: opts.title || 'Ouvrir un PDF',
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
    properties: ['openFile', 'multiSelections'],
  });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('open-image-dialog', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Insérer une image',
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
    properties: ['openFile'],
  });
  if (r.canceled) return null;
  const p = r.filePaths[0];
  return { name: path.basename(p), data: await fsp.readFile(p) };
});
ipcMain.handle('save-dialog', async (_e, defaultName) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Enregistrer le PDF',
    defaultPath: defaultName,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('read-file', async (_e, p) => {
  const data = await fsp.readFile(p);
  const st = await fsp.stat(p);
  return { data, name: path.basename(p), mtime: st.mtimeMs };
});
ipcMain.handle('write-file', async (_e, p, bytes) => {
  // écriture atomique : fichier temporaire puis renommage
  const tmp = p + '.stalis-tmp';
  await fsp.writeFile(tmp, Buffer.from(bytes));
  try {
    await fsp.rename(tmp, p);
  } catch (err) {
    // fichier verrouillé (ouvert ailleurs) : on tente une copie directe
    await fsp.copyFile(tmp, p);
    await fsp.unlink(tmp).catch(() => {});
  }
  return true;
});
ipcMain.handle('file-exists', (_e, p) => fs.existsSync(p));
ipcMain.handle('show-in-folder', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('confirm-dialog', async (_e, o) => {
  const r = await dialog.showMessageBox(win, {
    type: o.type || 'question',
    buttons: o.buttons,
    defaultId: o.defaultId ?? 0,
    cancelId: o.cancelId ?? o.buttons.length - 1,
    title: 'Stalis',
    message: o.message,
    detail: o.detail,
    noLink: true,
  });
  return r.response;
});

// ---------- récupération après plantage
const recDir = () => path.join(userDir(), 'recovery');
ipcMain.handle('recovery-write', async (_e, id, json, blobs) => {
  const d = path.join(recDir(), id);
  await fsp.mkdir(d, { recursive: true });
  for (const [name, bytes] of Object.entries(blobs || {})) {
    const f = path.join(d, name);
    if (!fs.existsSync(f)) await fsp.writeFile(f, Buffer.from(bytes));
  }
  await fsp.writeFile(path.join(d, 'state.json.tmp'), json);
  await fsp.rename(path.join(d, 'state.json.tmp'), path.join(d, 'state.json'));
  return true;
});
ipcMain.handle('recovery-clear', async (_e, id) => {
  await fsp.rm(path.join(recDir(), id), { recursive: true, force: true });
  return true;
});
ipcMain.handle('recovery-list', async () => {
  const out = [];
  if (!fs.existsSync(recDir())) return out;
  for (const id of await fsp.readdir(recDir())) {
    try {
      const json = await fsp.readFile(path.join(recDir(), id, 'state.json'), 'utf8');
      out.push({ id, json });
    } catch { await fsp.rm(path.join(recDir(), id), { recursive: true, force: true }); }
  }
  return out;
});
ipcMain.handle('recovery-blob', async (_e, id, name) => fsp.readFile(path.join(recDir(), id, name)));

app.whenReady().then(() => { serveRenderer(); createWindow(); setupUpdater(); });
app.on('window-all-closed', () => app.quit());
