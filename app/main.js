const { app, BrowserWindow, ipcMain, dialog, safeStorage, shell } = require('electron');
const path = require('path');
const fs = require('node:fs/promises');
const { PassThrough } = require('node:stream');
const { pathToFileURL } = require('node:url');
const ffmpeg = require('fluent-ffmpeg');
const { getSettings, saveSettings, getStats, saveStats } = require('./services/store');
const { runCleanup } = require('./services/cleanup');
const { isImageBanner, isSupportedBanner, resolveDisplayDimensions, BANNER_CHROMA_FILTER } = require('./services/banner-utils');
const { probeMedia, findVideoStream } = require('./services/media-info');
const { runFfmpegCommand } = require('./services/cancellation');

const mainPage = path.join(__dirname, 'renderer', 'index.html');
const mainPageUrl = pathToFileURL(mainPage).href;
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi']);
const mediaShutdown = new AbortController();
let mainWindow = null;
let startupCleanup = Promise.resolve();
let stopProcessing;
let stopTikTok;
let quitting = false;
let shutdownComplete = false;

function isMainFrame(event) {
  if (quitting || !mainWindow || mainWindow.isDestroyed()) return false;
  const contents = mainWindow.webContents;
  const frame = event.senderFrame;
  return Boolean(event.sender === contents && frame && frame === contents.mainFrame
    && frame.url.split('#')[0] === mainPageUrl);
}

async function buildBannerThumbnail(filePath, chromaKey = false) {
  const scale = 'scale=360:640:force_original_aspect_ratio=decrease:force_divisible_by=2';
  const stream = new PassThrough();
  const chunks = [];
  stream.on('data', chunk => chunks.push(chunk));
  const cmd = ffmpeg(filePath, { timeout: 30 })
    .outputOptions(['-map', '0:V:0', '-frames:v', '1', '-vf', chromaKey ? `${BANNER_CHROMA_FILTER},${scale}` : scale])
    .videoCodec('png')
    .format('image2pipe')
    .output(stream);
  try {
    await runFfmpegCommand(cmd, { signal: mediaShutdown.signal });
    return chunks.length ? `data:image/png;base64,${Buffer.concat(chunks).toString('base64')}` : null;
  } catch {
    return null;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    icon: path.join(__dirname, 'icon.png'),
    width: 900,
    height: 700,
    minWidth: 800,
    minHeight: 600,
    frame: false,
    backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if ((event.url ?? url)?.split('#')[0] !== mainPageUrl) event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  mainWindow.on('close', event => {
    if (shutdownComplete) return;
    event.preventDefault();
    app.quit();
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  return mainWindow.loadFile(mainPage).catch(error => {
    // Reloading the app window can supersede its first navigation.
    if (!quitting && error.code !== 'ERR_ABORTED') throw error;
  });
}

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (!mainWindow || quitting) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(() => {
    const workspaceDirectory = path.join(app.getPath('userData'), 'processing-temp');
    startupCleanup = runCleanup(workspaceDirectory);
    const tiktok = require('./services/tiktok-ipc').register({
      app, ipcMain, safeStorage, shell, getWindow: () => mainWindow, isMainFrame
    });
    stopTikTok = tiktok.stop;
    const processing = require('./services/process-handler').register({
      onGenerated: tiktok.addGenerated, startupCleanup, workspaceDirectory, isMainFrame
    });
    stopProcessing = processing.stop;
    return createWindow();
  }).catch(error => {
    console.error('[ShotShorts] Startup failed:', error);
    dialog.showErrorBox('ShotShorts', 'The application could not start. See the startup log for details.');
    app.quit();
  });
}

app.on('window-all-closed', () => app.quit());

app.on('before-quit', (event) => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  mediaShutdown.abort();
  void (async () => {
    try {
      const results = await Promise.allSettled([stopProcessing?.(), stopTikTok?.()]);
      for (const result of results) {
        if (result.status === 'rejected') console.error('[ShotShorts] Shutdown failed:', result.reason);
      }
      await startupCleanup;
    } catch (error) {
      console.error('[ShotShorts] Shutdown failed:', error);
    } finally {
      shutdownComplete = true;
      app.quit();
    }
  })();
});

function handle(channel, listener) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isMainFrame(event)) throw new Error('Invalid IPC sender');
    return listener(...args);
  });
}

handle('settings:get', () => getSettings());
handle('settings:save', settings => saveSettings(settings));

handle('stats:get', () => getStats());
handle('stats:save', stats => saveStats(stats));

ipcMain.on('window:minimize', event => {
  if (isMainFrame(event)) mainWindow.minimize();
});
ipcMain.on('window:maximize', event => {
  if (!isMainFrame(event)) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipcMain.on('window:close', event => {
  if (isMainFrame(event)) app.quit();
});

handle('dialog:openFile', async filters => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: filters || [{ name: 'Video Files', extensions: ['mp4', 'mkv', 'avi', 'mov', 'webm'] }]
  });
  return result.canceled ? null : result.filePaths[0];
});

handle('dialog:openFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});

handle('dialog:selectOutputFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory']
  });
  return result.canceled ? null : result.filePaths[0];
});

handle('media:satisfyingPreview', async (filePath, folderMode) => {
  const isVideo = name => VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase());
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return null;
  try {
    if (folderMode) {
      let firstVideo;
      const directory = await fs.opendir(filePath);
      for await (const entry of directory) {
        if (entry.isFile() && isVideo(entry.name) && (!firstVideo || entry.name < firstVideo)) {
          firstVideo = entry.name;
        }
      }
      return firstVideo ? pathToFileURL(path.join(filePath, firstVideo)).href : null;
    }
    return isVideo(filePath) && (await fs.stat(filePath)).isFile() ? pathToFileURL(filePath).href : null;
  } catch {
    return null;
  }
});

handle('media:probe', async (filePath, options) => {
  try {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !(await fs.stat(filePath).catch(() => null))?.isFile()) {
      return { success: false, error: 'File not found' };
    }
    if (!isSupportedBanner(filePath)) return { success: false, error: 'Unsupported banner format' };
    const data = await probeMedia(filePath, mediaShutdown.signal);
    const dims = resolveDisplayDimensions(findVideoStream(data));
    if (!dims.width || !dims.height) return { success: false, error: 'No readable video stream' };
    const isImage = isImageBanner(filePath);
    const thumbnail = await buildBannerThumbnail(filePath, options?.chromaKey === true);
    return { success: true, width: dims.width, height: dims.height, isImage, thumbnail };
  } catch (err) {
    return { success: false, error: err.message || 'Probe failed' };
  }
});
