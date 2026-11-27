const { app, BrowserWindow, ipcMain, protocol, net, Menu, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { createExportSession } = require('./exportPipeline.cjs');

// userData 目录名固定为 FrameCut，保证 %APPDATA%\FrameCut 下就是草稿根目录
app.setName('FrameCut');
app.setAppUserModelId('com.framecut.app');
// Chromium 自己的缓存 / Local Storage 收进 chromium 子目录，避免和草稿、素材混在一起
app.setPath('sessionData', path.join(app.getPath('userData'), 'chromium'));

const storage = require('./storage.cjs');

const DEV_URL = process.env.FRAMECUT_DEV_URL || 'http://localhost:5174';
// 界面自带完整操作入口，去掉顶部原生菜单栏（File/Edit/View/...）
Menu.setApplicationMenu(null);

const WINDOW_ICON = path.join(__dirname, 'build', 'icon.ico');
// FRAMECUT_USE_DIST=1 可在不打安装包的情况下验证「打包后加载 dist」的路径
const USE_DIST = app.isPackaged || process.env.FRAMECUT_USE_DIST === '1';
const WEB_DIST = app.isPackaged
  ? path.join(process.resourcesPath, 'web')
  : path.join(__dirname, '..', 'web', 'dist');

// 自定义协议必须在 app ready 之前注册权限
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'framecut-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true },
  },
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

function resolveFfmpeg() {
  if (process.env.FRAMECUT_FFMPEG) return process.env.FRAMECUT_FFMPEG;
  try {
    const bundled = require('ffmpeg-static');
    // 打包后 ffmpeg 位于 asarUnpack 目录，asar 内的路径无法直接 spawn
    if (bundled) return bundled.replace('app.asar', 'app.asar.unpacked');
  } catch {
    /* 没装 ffmpeg-static 时回退到 PATH */
  }
  return 'ffmpeg';
}

const FFMPEG = resolveFfmpeg();

function runFfmpeg(args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    child.on('error', reject);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('FFmpeg 执行超时'));
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#0e0f12',
    title: 'FrameCut',
    // 和剪映一样去掉系统标题栏，顶部由渲染层自绘（品牌 + 拖拽区 + 窗口按钮）
    frame: false,
    autoHideMenuBar: true,
    icon: fs.existsSync(WINDOW_ICON) ? WINDOW_ICON : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.__allowClose = false;

  // 自绘标题栏需要知道当前是否最大化，用来切换「最大化 / 还原」按钮
  const sendWindowState = () => {
    if (win.isDestroyed()) return;
    win.webContents.send('framecut:window-state', { maximized: win.isMaximized() });
  };
  win.on('maximize', sendWindowState);
  win.on('unmaximize', sendWindowState);

  // 关窗前先让渲染进程把待写入的草稿刷盘，避免最后几百毫秒的编辑丢失
  win.on('close', (event) => {
    if (win.__allowClose) return;
    event.preventDefault();
    win.webContents.send('framecut:before-close');
    // 渲染进程无响应时兜底，最多等 3 秒
    setTimeout(() => {
      win.__allowClose = true;
      if (!win.isDestroyed()) win.close();
    }, 3000);
  });

  if (USE_DIST) win.loadURL('app://framecut/index.html');
  else win.loadURL(DEV_URL);
}

ipcMain.handle('ffmpeg:probe', async () => {
  try {
    const info = await runFfmpeg(['-hide_banner', '-version'], 15000);
    if (info.code !== 0) throw new Error(info.stderr.slice(-400) || 'FFmpeg 返回非零退出码');
    const version = info.stdout.split('\n')[0]?.trim() ?? '';

    const encodersResult = await runFfmpeg(['-hide_banner', '-encoders'], 15000);
    const encoders = encodersResult.stdout
      .split('\n')
      .filter((line) => /h264|hevc|nvenc|qsv|amf/i.test(line) && line.includes('V'))
      .map((line) => line.trim().split(/\s+/)[1])
      .filter(Boolean)
      .filter((name, index, list) => list.indexOf(name) === index)
      .slice(0, 12);

    return { ok: true, path: FFMPEG, version, encoders };
  } catch (error) {
    return { ok: false, error: `无法调用 FFmpeg（${FFMPEG}）：${error.message}` };
  }
});

ipcMain.handle('ffmpeg:render-test', async (_event, options) => {
  const { width = 1920, height = 1080, fps = 30, duration = 5 } = options ?? {};
  const output = path.join(app.getPath('temp'), `framecut-m0-${Date.now()}.mp4`);
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${width}x${height}:rate=${fps}`,
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000',
    '-t',
    String(duration),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    output,
  ];

  const started = Date.now();
  try {
    const result = await runFfmpeg(args);
    if (result.code !== 0) throw new Error(result.stderr.slice(-600) || 'FFmpeg 渲染失败');
    const stat = fs.statSync(output);
    return {
      ok: true,
      output,
      elapsedMs: Date.now() - started,
      size: stat.size,
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

/* ---------- 720p 编辑代理：预览读代理，导出仍读原片 ---------- */

ipcMain.handle('ffmpeg:make-proxy', async (_event, payload) => {
  const started = Date.now();
  let target = null;
  try {
    const source = String(payload?.path ?? '');
    const maxHeight = Math.min(1080, Math.max(240, Math.round(Number(payload?.maxHeight) || 720)));
    if (!source || !fs.existsSync(source) || !fs.statSync(source).isFile()) {
      throw new Error('素材文件不存在（可能已被移动或删除）');
    }

    // 代理直接写进草稿根目录的 proxies/，渲染进程只拿引用，不搬大文件
    target = storage.proxyTarget(payload?.id);
    const args = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      source,
      // 只缩画面、不带音轨：预览只需要画面帧，代理体积尽量小
      '-vf',
      `scale=-2:${maxHeight}`,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-an',
      '-movflags',
      '+faststart',
      target.file,
    ];

    const result = await runFfmpeg(args, 600000);
    if (result.code !== 0) throw new Error(result.stderr.slice(-600) || 'FFmpeg 生成代理失败');
    const size = fs.statSync(target.file).size;
    return { ok: true, ref: target.ref, size, elapsedMs: Date.now() - started };
  } catch (error) {
    if (target) fs.rmSync(target.file, { force: true });
    return { ok: false, error: error.message };
  }
});

/* ---------- 正式应用的导出：渲染进程合成，主进程调用 FFmpeg 封装 ---------- */

/** 工程名可能带非法文件名字符，落盘前统一替换 */
function safeFileName(name) {
  const cleaned = String(name || 'framecut')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim()
    .slice(0, 80);
  return cleaned || 'framecut';
}

/**
 * 输出文件路径：目录 + 主文件名 + 扩展名，重名时追加 -2、-3。
 * 目录不给就用系统下载目录；主文件名可能是空串（仅导出音频时也沿用视频的主文件名）。
 */
function nextOutputPath(directory, base, ext = 'mp4') {
  const dir = directory ? path.resolve(String(directory)) : app.getPath('downloads');
  fs.mkdirSync(dir, { recursive: true });
  const name = safeFileName(base);
  let output = path.join(dir, `${name}.${ext}`);
  for (let index = 2; fs.existsSync(output); index += 1) {
    output = path.join(dir, `${name}-${index}.${ext}`);
  }
  return output;
}

const exportSessions = new Map();
let exportSeq = 0;

function sessionOf(id) {
  const session = exportSessions.get(id);
  if (!session) throw new Error('导出会话不存在或已结束');
  return session;
}

ipcMain.handle('framecut:export-prepare', async (_event, options) => {
  try {
    const width = Math.round(Number(options?.width));
    const height = Math.round(Number(options?.height));
    const fps = Number(options?.fps);
    if (!(width > 0 && height > 0 && width <= 8192 && height <= 8192)) {
      throw new Error('工程分辨率无效');
    }
    if (width % 2 || height % 2) throw new Error('H.264 需要偶数分辨率');
    if (!(fps > 0 && fps <= 120)) throw new Error('帧率无效');
    // 输出时长（秒）：FFmpeg 用 -t 按它收尾，替代会被封面单帧截断的 -shortest
    const duration = Number(options?.duration) || 0;
    if (duration && !(duration > 0 && duration <= 24 * 3600)) throw new Error('导出时长无效');
    const codec = options?.codec === 'h265' ? 'h265' : 'h264';
    const bitrate = Number(options?.bitrate) || 0;
    if (bitrate && !(bitrate >= 200_000 && bitrate <= 200_000_000)) throw new Error('码率无效');
    const directory = options?.directory ? String(options.directory) : '';
    if (directory && !fs.existsSync(directory)) throw new Error('导出目录不存在');

    const id = `export-${Date.now()}-${(exportSeq += 1)}`;
    const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'framecut-export-'));

    // 封面：渲染进程传 JPEG / PNG / WebP dataURL，落成会话临时目录里的文件交给 FFmpeg 当附加封面流
    let coverPath = null;
    const cover = typeof options?.cover === 'string' ? options.cover : '';
    if (cover) {
      const match = /^data:image\/(jpeg|png|webp);base64,([\s\S]+)$/i.exec(cover);
      if (!match) throw new Error('封面图片格式不支持');
      const buffer = Buffer.from(match[2], 'base64');
      if (!buffer.length) throw new Error('封面图片为空');
      if (buffer.length > 8 * 1024 * 1024) throw new Error('封面图片不能超过 8 MB');
      const ext = match[1].toLowerCase() === 'png' ? 'png' : match[1].toLowerCase() === 'webp' ? 'webp' : 'jpg';
      coverPath = path.join(dir, `cover.${ext}`);
      fs.writeFileSync(coverPath, buffer);
    }

    const output = nextOutputPath(directory, options?.fileName || options?.name);
    exportSessions.set(id, {
      id,
      width,
      height,
      fps,
      duration,
      codec,
      bitrate,
      dir,
      output,
      audioPath: null,
      coverPath,
      pipeline: null,
    });
    return { ok: true, id, output };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

/** 导出弹层「导出至」文件夹按钮：弹原生目录选择框，默认定位到下载目录 */
ipcMain.handle('framecut:export-choose-dir', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const picked = await dialog.showOpenDialog(win, {
    title: '选择导出目录',
    defaultPath: app.getPath('downloads'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (picked.canceled || !picked.filePaths.length) return { ok: false };
  return { ok: true, path: picked.filePaths[0] };
});

ipcMain.handle('framecut:export-audio', async (_event, payload) => {
  try {
    const session = sessionOf(payload?.id);
    const wav = payload?.wav;
    if (!wav || wav.byteLength === 0) throw new Error('音频数据为空');
    const audioPath = path.join(session.dir, 'audio.wav');
    fs.writeFileSync(audioPath, Buffer.from(wav));
    session.audioPath = audioPath;
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('framecut:export-start', async (_event, payload) => {
  try {
    const session = sessionOf(payload?.id);
    if (payload?.hasAudio && !session.audioPath) throw new Error('音频尚未准备好');
    session.pipeline = createExportSession(
      {
        width: session.width,
        height: session.height,
        fps: session.fps,
        duration: session.duration,
        codec: session.codec,
        bitrate: session.bitrate,
        audioPath: payload?.hasAudio ? session.audioPath : null,
        coverPath: session.coverPath,
        output: session.output,
      },
      FFMPEG,
    );
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

/**
 * 把本次导出已混好的音轨另存成 MP3，与视频输出同目录、同主文件名。
 * 可以在视频导出前（仅导出音频）或导出过程中（视频 + 音频文件）调用。
 */
ipcMain.handle('framecut:export-audio-file', async (_event, id) => {
  try {
    const session = sessionOf(id);
    if (!session.audioPath) throw new Error('工程里没有可导出的音频');
    const output = nextOutputPath(path.dirname(session.output), path.basename(session.output, '.mp4'), 'mp3');
    const result = await runFfmpeg(['-y', '-i', session.audioPath, '-c:a', 'libmp3lame', '-b:a', '192k', output]);
    if (result.code !== 0) throw new Error(result.stderr.slice(-600) || 'FFmpeg 生成 MP3 失败');
    return { ok: true, output, size: fs.statSync(output).size };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('framecut:export-frame', async (_event, payload) => {
  try {
    const session = sessionOf(payload?.id);
    if (!session.pipeline) throw new Error('导出尚未开始');
    await session.pipeline.writeFrame(payload.data);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('framecut:export-end', async (_event, id) => {
  const session = exportSessions.get(id);
  if (!session) return { ok: false, error: '导出会话不存在或已结束' };
  try {
    if (!session.pipeline) throw new Error('导出尚未开始');
    const result = await session.pipeline.finish();
    return { ok: true, ...result, width: session.width, height: session.height };
  } catch (error) {
    return { ok: false, error: error.message };
  } finally {
    exportSessions.delete(id);
    fs.rmSync(session.dir, { recursive: true, force: true });
  }
});

ipcMain.handle('framecut:export-cancel', async (_event, id) => {
  const session = exportSessions.get(id);
  if (!session) return;
  session.pipeline?.cancel();
  exportSessions.delete(id);
  fs.rmSync(session.dir, { recursive: true, force: true });
});

/** 自绘标题栏的窗口按钮：最小化 / 最大化切换 / 关闭（关闭仍走刷盘流程） */
ipcMain.on('framecut:window-control', (event, action) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  if (action === 'minimize') win.minimize();
  else if (action === 'toggle-maximize') {
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  } else if (action === 'close') win.close();
});

ipcMain.handle('framecut:window-state', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return { maximized: Boolean(win?.isMaximized()) };
});

/** 设置弹窗的「关于」信息；downloads 给导出弹层显示默认导出目录 */
ipcMain.handle('framecut:app-info', () => ({
  version: app.getVersion(),
  platform: process.platform,
  downloads: app.getPath('downloads'),
}));

/** 渲染进程完成刷盘后通知主进程：可以真正关窗了 */
ipcMain.handle('framecut:ready-to-close', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) {
    win.__allowClose = true;
    win.close();
  }
  return true;
});

app.whenReady().then(() => {
  // 先读设置确定存储根目录，再注册协议与 IPC，最后开窗
  storage.loadSettings();
  storage.registerProtocols({ protocol, net, pathToFileURL, webDist: WEB_DIST });
  storage.registerIpc(
    ipcMain,
    () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null,
  );
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});