// Electron shell for macOS, Windows and Linux. Serves the Vite build from an app:// origin so
// fetch/WASM work like on the web, adds native menus, Save dialogs and "Open with" for .stl files.
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const DIST = path.join(__dirname, '..', 'dist');
const SMOKE = process.argv.includes('--smoke-test');
const isMac = process.platform === 'darwin';
// the smoke test gets a fresh throwaway profile, so it neither sees nor overwrites the saved project
if (SMOKE) {
  const profile = path.join(require('node:os').tmpdir(), 'stl-editor-smoke');
  require('node:fs').rmSync(profile, { recursive: true, force: true });
  app.setPath('userData', profile);
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

let win = null;
const pendingFiles = [];

function stlArgs(argv) {
  return argv.filter((a) => /\.stl$/i.test(a) && !a.startsWith('-'));
}

async function sendFile(filePath) {
  const data = await fs.readFile(filePath);
  const payload = { name: path.basename(filePath), data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) };
  if (win && !win.webContents.isLoading()) win.webContents.send('open-file', payload);
  else pendingFiles.push(payload);
}

function menu(id) {
  return () => win?.webContents.send('menu', id);
}

function buildMenu() {
  const mod = 'CmdOrCtrl';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open STL…', accelerator: `${mod}+O`, click: openDialog },
        { label: 'Export STL…', accelerator: `${mod}+S`, click: menu('export') },
        { type: 'separator' },
        { label: 'Preferences…', accelerator: `${mod}+,`, click: menu('settings') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        // Undo/redo go to the editor unless a text field has focus
        { label: 'Undo', accelerator: `${mod}+Z`, click: () => editOrMenu('undo', 'undo') },
        { label: 'Redo', accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y', click: () => editOrMenu('redo', 'redo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { label: 'Select All', accelerator: `${mod}+A`, click: () => editOrMenu('selectAll', 'select-all') },
        { label: 'Duplicate', accelerator: `${mod}+D`, click: menu('duplicate') },
        { type: 'separator' },
        { label: 'Parameters…', accelerator: 'P', registerAccelerator: false, click: menu('parameters') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Fit to View', accelerator: 'F', registerAccelerator: false, click: menu('fit') },
        { label: 'Orthographic', accelerator: 'O', registerAccelerator: false, click: menu('ortho') },
        { type: 'separator' },
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function editOrMenu(role, id) {
  if (!win) return;
  const inField = await win.webContents.executeJavaScript(
    "!!document.activeElement && document.activeElement.matches('input, textarea, select')",
  );
  if (inField) win.webContents[role]();
  else win.webContents.send('menu', id);
}

async function openDialog() {
  if (!win) return;
  const res = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'STL models', extensions: ['stl'] }],
  });
  for (const f of res.filePaths) await sendFile(f);
}

const FILE_TYPES = { stl: 'STL model', csv: 'CSV table' };

// Save a file where the user picks, and its companions (e.g. ".params.csv") next to it, named after it.
ipcMain.handle('save-file', async (_e, { name, data, companions = [] }) => {
  const ext = path.extname(name).slice(1).toLowerCase();
  const res = await dialog.showSaveDialog(win, {
    defaultPath: name,
    filters: [{ name: FILE_TYPES[ext] ?? 'STL model', extensions: [FILE_TYPES[ext] ? ext : 'stl'] }],
  });
  if (res.canceled || !res.filePath) return null;
  await fs.writeFile(res.filePath, typeof data === 'string' ? data : Buffer.from(data));
  const stem = res.filePath.slice(0, res.filePath.length - path.extname(res.filePath).length);
  for (const c of companions) {
    if (!/^\.[\w.-]+$/.test(c.suffix)) continue; // a suffix, never a path
    await fs.writeFile(stem + c.suffix, c.data);
  }
  return path.basename(res.filePath);
});

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 360,
    minHeight: 480,
    show: !SMOKE,
    backgroundColor: '#15191f',
    title: 'Precision STL Editor',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadURL('app://editor/index.html');
  win.webContents.on('did-finish-load', () => {
    while (pendingFiles.length) win.webContents.send('open-file', pendingFiles.shift());
  });
  // external links open in the system browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // the window never leaves the app: a remote page here would get the desktop bridge
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://editor/')) e.preventDefault();
  });
  win.on('closed', () => { win = null; });
  if (SMOKE) runSmokeTest();
}

async function runSmokeTest() {
  const fail = (msg) => { console.error(`SMOKE FAIL: ${msg}`); app.exit(1); };
  const timer = setTimeout(() => fail('timed out'), 20000);
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') console.error(`[renderer] ${e.message}`);
  });
  win.webContents.once('did-finish-load', async () => {
    try {
      for (let i = 0; i < 50; i++) {
        if (await win.webContents.executeJavaScript('window.__stlEditorReady === true')) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      // exercise the WASM kernel through the real UI command
      const result = await win.webContents.executeJavaScript(`(async () => {
        stlActions.get('box').run();
        for (let i = 0; i < 50 && !document.querySelector('.cmd-actions .primary'); i++) await new Promise(r => setTimeout(r, 100));
        document.querySelector('.cmd-actions .primary').click();
        await new Promise(r => setTimeout(r, 300));
        const b = stlEditor.doc.bodies[0];
        return { bodies: stlEditor.doc.bodies.length, volume: b && stlEditor.doc.measure(b).volume, desktop: !!window.desktop };
      })()`);
      clearTimeout(timer);
      if (result.bodies !== 1 || Math.abs(result.volume - 8000) > 1e-3 || !result.desktop) return fail(JSON.stringify(result));
      console.log(`SMOKE OK ${JSON.stringify(result)}`);
      app.exit(0);
    } catch (err) {
      fail(err.message);
    }
  });
}

// One window; a second launch (e.g. double-clicking an .stl) forwards its file to the first.
if (!SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    for (const f of stlArgs(argv)) sendFile(f);
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.on('open-file', (e, filePath) => { // macOS Finder "Open With"
    e.preventDefault();
    sendFile(filePath);
  });
  app.whenReady().then(() => {
    protocol.handle('app', (req) => {
      const { pathname } = new URL(req.url);
      const file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
      if (!file.startsWith(DIST + path.sep)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    buildMenu();
    createWindow();
    for (const f of stlArgs(process.argv.slice(1))) sendFile(f);
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('window-all-closed', () => { if (!isMac) app.quit(); });
}
