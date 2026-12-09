'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const media = require('./media');

// Lets automated tests run against a throwaway profile.
if (process.env.MUSICTRAINER_USER_DATA) app.setPath('userData', process.env.MUSICTRAINER_USER_DATA);

const isMac = process.platform === 'darwin';
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const STRETCH_MODULE = path.join(__dirname, '..', '..', 'node_modules', 'signalsmith-stretch', 'SignalsmithStretch.mjs');
const TMP_DIR = path.join(app.getPath('temp'), 'MusicTrainer-pcm');
const DECODE_CHUNK_FRAMES = 1 << 18;

const MEDIA_EXTENSIONS = [
  'mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wma', 'aiff', 'aif', 'aifc', 'ape', 'wv', 'caf',
  'ac3', 'eac3', 'dts', 'amr', 'mka', 'mp2', 'mpc', 'tta', 'tak', 'dsf', 'dff', 'au', 'ra', 'spx', 'weba',
  'mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'mpg', 'mpeg', 'ts', '3gp', 'ogv',
];

const MENU_TEXT = {
  zh: {
    file: '文件', open: '打开…', export: '导出音频…', quit: '退出',
    view: '视图', fullscreen: '切换全屏', devtools: '开发者工具',
    help: '帮助', shortcuts: '快捷键',
    media: '音频 / 视频', all: '所有文件', audioOut: '音频',
  },
  en: {
    file: 'File', open: 'Open…', export: 'Export Audio…', quit: 'Quit',
    view: 'View', fullscreen: 'Toggle Full Screen', devtools: 'Developer Tools',
    help: 'Help', shortcuts: 'Keyboard Shortcuts',
    media: 'Audio / Video', all: 'All Files', audioOut: 'Audio',
  },
};

/** @type {BrowserWindow | null} */
let win = null;
let language = 'en';
let rendererReady = false;
let pendingOpenFile = null;

/** id -> { tmpPath, job } for every decoded file the UI still holds. */
const medias = new Map();
/** id -> encoder */
const exports_ = new Map();
let exportSeq = 0;

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function registerAppProtocol() {
  protocol.handle('app', async (request) => {
    let pathname = decodeURIComponent(new URL(request.url).pathname);
    if (pathname === '/') pathname = '/index.html';
    let file;
    if (pathname === '/vendor/signalsmith-stretch.mjs') {
      file = STRETCH_MODULE;
    } else {
      file = path.normalize(path.join(RENDERER_DIR, pathname));
      if (!file.startsWith(RENDERER_DIR + path.sep)) return new Response('Forbidden', { status: 403 });
    }
    try {
      const data = await fsp.readFile(file);
      return new Response(data, {
        headers: {
          'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
          'cache-control': 'no-cache',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function fileFromArgv(argv, cwd) {
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-')) continue;
    const candidate = path.resolve(cwd, arg);
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // not a path
    }
  }
  return null;
}

function sendCommand(command, arg) {
  if (win && !win.isDestroyed()) win.webContents.send('app:command', command, arg);
}

function openExternalFile(file) {
  if (!file) return;
  if (rendererReady) sendCommand('open-file', file);
  else pendingOpenFile = file;
}

function buildMenu() {
  const t = MENU_TEXT[language];
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: t.file,
      submenu: [
        { label: t.open, accelerator: 'CmdOrCtrl+O', click: () => sendCommand('open') },
        { label: t.export, accelerator: 'CmdOrCtrl+E', click: () => sendCommand('export') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit', label: t.quit },
      ],
    },
    {
      label: t.view,
      submenu: [
        { role: 'togglefullscreen', label: t.fullscreen },
        { role: 'toggleDevTools', label: t.devtools },
      ],
    },
    {
      label: t.help,
      submenu: [{ label: t.shortcuts, accelerator: 'F1', click: () => sendCommand('help') }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  rendererReady = false;
  win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 980,
    minHeight: 640,
    show: false,
    backgroundColor: '#131518',
    autoHideMenuBar: true,
    title: 'MusicTrainer',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Keep position tracking and loop logic alive while minimised.
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    win = null;
  });
  // The UI is a single local page: never navigate away or open child windows.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadURL('app://musictrainer/index.html');
}

// ---- media lifecycle -------------------------------------------------------

function tmpPathFor(id) {
  return path.join(TMP_DIR, `${id}.f32`);
}

async function closeMedia(id) {
  const entry = medias.get(id);
  if (!entry) return;
  medias.delete(id);
  if (entry.job) entry.job.cancel(); // the cancelled job removes its own temp file
  else await fsp.rm(entry.tmpPath, { force: true }).catch(() => {});
}

function wipeTmpDir() {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    // files may still be held open by a dying ffmpeg; the next launch retries
  }
}

function registerIpc() {
  ipcMain.handle('app:ready', () => {
    rendererReady = true;
    const openFile = pendingOpenFile;
    pendingOpenFile = null;
    return { locale: app.getLocale(), openFile };
  });

  ipcMain.on('ui:language', (_e, lang) => {
    language = lang === 'zh' ? 'zh' : 'en';
    buildMenu();
  });

  ipcMain.handle('dialog:open', async () => {
    const t = MENU_TEXT[language];
    const result = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [
        { name: t.media, extensions: MEDIA_EXTENSIONS },
        { name: t.all, extensions: ['*'] },
      ],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('dialog:save', async (_e, defaultName) => {
    const result = await dialog.showSaveDialog(win, {
      defaultPath: typeof defaultName === 'string' ? defaultName : undefined,
      filters: [
        { name: 'WAV', extensions: ['wav'] },
        { name: 'MP3', extensions: ['mp3'] },
        { name: 'FLAC', extensions: ['flac'] },
        { name: 'AAC (M4A)', extensions: ['m4a'] },
        { name: 'Ogg Vorbis', extensions: ['ogg'] },
        { name: 'Opus', extensions: ['opus'] },
      ],
    });
    return result.canceled ? null : result.filePath;
  });

  ipcMain.on('shell:reveal', (_e, file) => {
    if (typeof file === 'string') shell.showItemInFolder(file);
  });

  ipcMain.handle('media:open', async (event, opts) => {
    const { id, path: file, sampleRate } = opts || {};
    if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) throw new Error('bad media id');
    if (typeof file !== 'string') throw new Error('bad path');
    if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) throw new Error('bad sample rate');

    const info = await media.probe(file);
    await fsp.mkdir(TMP_DIR, { recursive: true });

    const sender = event.sender;
    const send = (msg) => {
      if (!sender.isDestroyed() && medias.has(id)) sender.send('media:event', { id, ...msg });
    };
    const entry = { tmpPath: tmpPathFor(id), job: null };
    medias.set(id, entry);
    entry.job = media.startDecode({
      file,
      sampleRate,
      tmpPath: entry.tmpPath,
      chunkFrames: DECODE_CHUNK_FRAMES,
      onChunk: (data, frames) => send({ type: 'chunk', data, frames }),
      onDone: ({ frames, warning }) => {
        entry.job = null;
        send({ type: 'done', frames, warning });
      },
      onError: (err) => {
        entry.job = null;
        send({ type: 'error', message: err.message });
        closeMedia(id);
      },
    });
    return info;
  });

  ipcMain.handle('media:close', (_e, id) => closeMedia(id));

  ipcMain.handle('media:read', async (_e, id, frameStart, frameCount) => {
    const entry = medias.get(id);
    if (!entry) throw new Error('media is not open');
    if (!Number.isInteger(frameStart) || !Number.isInteger(frameCount) || frameStart < 0 || frameCount < 0) {
      throw new Error('bad range');
    }
    return media.readPcm(entry.tmpPath, frameStart, Math.min(frameCount, 1 << 22));
  });

  ipcMain.handle('export:begin', (_e, opts) => {
    const { path: outPath, sampleRate } = opts || {};
    if (typeof outPath !== 'string' || !Number.isInteger(sampleRate)) throw new Error('bad export options');
    const id = ++exportSeq;
    exports_.set(id, media.startEncode({ outPath, sampleRate }));
    return id;
  });
  ipcMain.handle('export:write', (_e, id, chunk) => {
    const job = exports_.get(id);
    if (!job) throw new Error('export is not running');
    return job.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  });
  ipcMain.handle('export:end', async (_e, id) => {
    const job = exports_.get(id);
    if (!job) throw new Error('export is not running');
    exports_.delete(id);
    await job.end();
  });
  ipcMain.handle('export:abort', async (_e, id) => {
    const job = exports_.get(id);
    exports_.delete(id);
    if (job) await job.abort();
  });
}

// ---- app lifecycle ---------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    openExternalFile(fileFromArgv(argv, cwd));
  });

  // macOS: files dropped on the dock icon / "Open With".
  app.on('open-file', (e, file) => {
    e.preventDefault();
    openExternalFile(file);
    if (app.isReady() && !win) createWindow();
  });

  app.whenReady().then(() => {
    language = app.getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en';
    wipeTmpDir(); // leftovers from a crashed session
    registerAppProtocol();
    registerIpc();
    buildMenu();
    pendingOpenFile = pendingOpenFile || fileFromArgv(process.argv, process.cwd());
    createWindow();
    app.on('activate', () => {
      if (!win) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    for (const id of [...medias.keys()]) closeMedia(id);
    for (const job of exports_.values()) job.abort();
    exports_.clear();
    if (!isMac) app.quit();
  });

  app.on('quit', wipeTmpDir);
}
