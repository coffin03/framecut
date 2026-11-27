/**
 * 桌面端本地存储。
 *
 * 目录结构（默认根目录 = %APPDATA%\FrameCut，可在设置里改到其他盘）：
 *   projects/<草稿 id>/project.json   单条草稿，含完整工程快照
 *   assets/                           导入的素材原片（复制进来，不依赖原始位置）
 *   proxies/                          720p 编辑代理
 *   cache/                            胶片条 / 波形等可再生成的缓存
 *   backups/                          旧版数据备份、删除草稿的回收站
 *   settings.json                     全局设置（根目录、最近打开的草稿）
 *   library.json                      素材库元数据
 *
 * 写入策略：所有 JSON 都按「临时文件 -> 备份旧文件 -> 原子改名」落盘，
 * 断电或崩溃时最坏只会丢掉最后一次自动保存，不会留下半截文件。
 */
const { app, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const SCHEMA_VERSION = 1;

const state = {
  /** 全局设置；storageRoot 为空表示使用默认的 userData 目录 */
  settings: { schemaVersion: SCHEMA_VERSION, storageRoot: '', activeProjectId: '' },
};

/* ---------- 基础工具 ---------- */

function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function roots() {
  const root = state.settings.storageRoot || app.getPath('userData');
  return {
    root,
    projects: path.join(root, 'projects'),
    assets: path.join(root, 'assets'),
    proxies: path.join(root, 'proxies'),
    cache: path.join(root, 'cache'),
    backups: path.join(root, 'backups'),
  };
}

function ensureDirs() {
  const dirs = roots();
  for (const key of ['root', 'projects', 'assets', 'proxies', 'cache', 'backups']) {
    fs.mkdirSync(dirs[key], { recursive: true });
  }
}

/** 工程名 / 文件名可能带非法字符，落盘前统一替换 */
function safeSegment(name, fallback = 'file') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/** 原子写 JSON：先写 .tmp，再备份旧文件，最后改名覆盖 */
function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  if (fs.existsSync(file)) {
    try {
      fs.copyFileSync(file, `${file}.bak`);
    } catch {
      /* 备份失败不影响主写入 */
    }
  }
  fs.renameSync(tmp, file);
}

/** 同目录内取一个不冲突的文件名：xxx.mp4 -> xxx-2.mp4 */
function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length) || 'file';
  let target = path.join(dir, `${base}${ext}`);
  for (let index = 2; fs.existsSync(target); index += 1) {
    target = path.join(dir, `${base}-${index}${ext}`);
  }
  return target;
}

/** fcasset:assets/xxx -> 绝对路径；非法引用返回 null */
function refToPath(ref) {
  const raw = String(ref || '');
  if (!raw.startsWith('fcasset:')) return null;
  const rel = raw.slice('fcasset:'.length).replace(/\\/g, '/');
  const root = roots().root;
  const full = path.resolve(root, rel);
  const rootWithSep = path.resolve(root) + path.sep;
  if (full !== path.resolve(root) && !full.startsWith(rootWithSep)) return null;
  return full;
}

/* ---------- 设置 ---------- */

function loadSettings() {
  const stored = readJson(settingsFile(), null);
  if (stored && typeof stored === 'object') state.settings = { ...state.settings, ...stored };
  state.settings.schemaVersion = SCHEMA_VERSION;

  // 自定义根目录可能被删除 / 拔盘：不可用时回落到默认目录
  if (state.settings.storageRoot) {
    try {
      fs.mkdirSync(state.settings.storageRoot, { recursive: true });
    } catch {
      state.settings.storageRoot = '';
      try {
        atomicWriteJson(settingsFile(), state.settings);
      } catch {
        /* 忽略 */
      }
    }
  }
  ensureDirs();
  // 首次启动就把默认设置落盘，方便用户直接看到并备份这个目录
  if (!fs.existsSync(settingsFile())) atomicWriteJson(settingsFile(), state.settings);
  return state.settings;
}

function saveSettings(patch) {
  state.settings = {
    ...state.settings,
    ...(patch ?? {}),
    schemaVersion: SCHEMA_VERSION,
    updatedAt: Date.now(),
  };
  atomicWriteJson(settingsFile(), state.settings);
  ensureDirs();
  return state.settings;
}

/* ---------- 草稿 ---------- */

function listProjects() {
  const dir = roots().projects;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const records = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const payload = readJson(path.join(dir, entry.name, 'project.json'), null);
    if (!payload) continue;
    // 兼容早期直接写 record 的格式
    const record = payload.record ?? payload;
    if (!record || typeof record.id !== 'string' || !record.project) continue;
    records.push(record);
  }
  records.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  return records;
}

function saveProject(record) {
  if (!record || typeof record.id !== 'string' || !record.project) {
    throw new Error('草稿数据无效');
  }
  const dir = path.join(roots().projects, safeSegment(record.id, 'project'));
  atomicWriteJson(path.join(dir, 'project.json'), { schemaVersion: SCHEMA_VERSION, record });
  return { ok: true };
}

/** 删除草稿不直接抹掉磁盘数据，先移到 backups/deleted-projects 方便找回 */
function deleteProject(id) {
  const dir = path.join(roots().projects, safeSegment(id, 'project'));
  if (!fs.existsSync(dir)) return { ok: true };
  const trash = path.join(roots().backups, 'deleted-projects', `${stamp()}-${safeSegment(id, 'project')}`);
  try {
    fs.mkdirSync(path.dirname(trash), { recursive: true });
    fs.renameSync(dir, trash);
  } catch {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { ok: true };
}

/* ---------- 素材库 ---------- */

function libraryFile() {
  return path.join(roots().root, 'library.json');
}

function loadLibrary() {
  const payload = readJson(libraryFile(), null);
  if (!payload) return [];
  const list = Array.isArray(payload) ? payload : payload.assets;
  return Array.isArray(list) ? list.filter((item) => item && typeof item.id === 'string') : [];
}

function saveLibrary(assets) {
  const list = Array.isArray(assets) ? assets : [];
  atomicWriteJson(libraryFile(), { schemaVersion: SCHEMA_VERSION, assets: list });
  return { ok: true };
}

/* ---------- 素材文件 ---------- */

/**
 * 导入素材：优先直接复制原文件（保留画质，速度最快），
 * 没有真实路径时（例如迁移 OPFS 里的字节）才走字节写入。
 */
function importAsset(payload) {
  const name = safeSegment(payload?.name, 'media');
  const bucket = payload?.dir === 'proxies' ? 'proxies' : 'assets';
  const dir = roots()[bucket];
  fs.mkdirSync(dir, { recursive: true });

  const target = uniquePath(dir, name);
  if (payload?.sourcePath) {
    const source = String(payload.sourcePath);
    if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
      throw new Error('素材文件不存在（可能已被移动或删除）');
    }
    fs.copyFileSync(source, target);
  } else if (payload?.data) {
    fs.writeFileSync(target, Buffer.from(payload.data));
  } else {
    throw new Error('没有可写入的素材内容');
  }

  return {
    ok: true,
    ref: `fcasset:${bucket}/${path.basename(target)}`,
    size: fs.statSync(target).size,
  };
}

function deleteAsset(ref) {
  const file = refToPath(ref);
  if (!file || !fs.existsSync(file)) return { ok: true };
  // 与草稿一致，删素材也先进回收站
  const trashDir = path.join(roots().backups, 'deleted-assets');
  fs.mkdirSync(trashDir, { recursive: true });
  try {
    fs.renameSync(file, path.join(trashDir, `${stamp()}-${path.basename(file)}`));
  } catch {
    fs.rmSync(file, { force: true });
  }
  return { ok: true };
}

function assetExists(ref) {
  const file = refToPath(ref);
  return Boolean(file && fs.existsSync(file) && fs.statSync(file).isFile());
}

/* ---------- 缓存（胶片条 / 波形） ---------- */

function cacheTarget(name) {
  const clean = safeSegment(name, '');
  if (!clean) throw new Error('缓存文件名无效');
  return path.join(roots().cache, clean);
}

function readCache(name) {
  const file = cacheTarget(name);
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

function writeCache(payload) {
  const file = cacheTarget(payload?.name);
  if (!payload?.data) throw new Error('缓存内容为空');
  fs.writeFileSync(file, Buffer.from(payload.data));
  return { ok: true };
}

/* ---------- 旧版数据迁移 ---------- */

/**
 * 把渲染进程 localStorage / OPFS 里的旧数据搬进新目录。
 * 渲染进程已经完成字节搬运与引用改写，这里只负责落盘与备份原始 JSON。
 */
function migrate(payload) {
  const dirs = roots();
  const raw = payload?.legacyRaw;
  if (raw && typeof raw === 'object') {
    try {
      atomicWriteJson(path.join(dirs.backups, `legacy-localStorage-${stamp()}.json`), raw);
    } catch {
      /* 备份失败不影响迁移 */
    }
  }

  let projects = 0;
  for (const record of Array.isArray(payload?.records) ? payload.records : []) {
    if (!record || typeof record.id !== 'string' || !record.project) continue;
    const file = path.join(dirs.projects, safeSegment(record.id, 'project'), 'project.json');
    if (fs.existsSync(file)) continue;
    atomicWriteJson(file, { schemaVersion: SCHEMA_VERSION, record });
    projects += 1;
  }

  const assets = loadLibrary();
  const known = new Set(assets.map((item) => item.id));
  let library = 0;
  for (const asset of Array.isArray(payload?.library) ? payload.library : []) {
    if (!asset || typeof asset.id !== 'string' || known.has(asset.id)) continue;
    assets.push(asset);
    known.add(asset.id);
    library += 1;
  }
  if (library > 0) saveLibrary(assets);

  if (payload?.activeId) saveSettings({ activeProjectId: String(payload.activeId) });

  return { ok: true, projects, assets: library };
}

/* ---------- 媒体协议 / 系统对话框 ---------- */

/** 解析 framecut-media://local/assets/x.mp4 -> 磁盘路径；限制在存储根目录内 */
function resolveMediaPath(pathname) {
  const decoded = decodeURIComponent(String(pathname || '')).replace(/^\/+/, '');
  const root = roots().root;
  const full = path.resolve(root, decoded);
  const rootWithSep = path.resolve(root) + path.sep;
  if (full !== path.resolve(root) && !full.startsWith(rootWithSep)) return null;
  return full;
}

/** 素材文件按扩展名给出 Content-Type，媒体元素本身按内容识别格式 */
const CONTENT_TYPES = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
};

/**
 * 把磁盘文件按 HTTP 字节范围语义回给渲染进程。
 *
 * Chromium 的媒体管线只有在「响应带 Content-Length / Accept-Ranges，带 Range 的请求回 206 + Content-Range」时
 * 才把资源当成可定位（seekable）的文件；否则当成直播流，<audio>.currentTime 的 seek 会被钳回 0，
 * 表现为手动调节时间点后声音丢失。net.fetch(file://) 经自定义协议转发时不带这些响应头，所以这里自己读文件。
 */
function fileResponse(file, request) {
  const size = fs.statSync(file).size;
  const headers = {
    'Content-Type': CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
  };
  let start = 0;
  let end = Math.max(0, size - 1);
  let status = 200;

  const range = request.headers.get('range');
  const match = range ? /^bytes=(\d*)-(\d*)$/i.exec(range.trim()) : null;
  if (match && (match[1] || match[2])) {
    // bytes=开头-结尾 / bytes=开头- / bytes=-末尾字节数
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = String(size ? end - start + 1 : 0);
  if (request.method === 'HEAD') return new Response(null, { status, headers });

  const stream = fs.createReadStream(file, { start, end });
  const body = new ReadableStream(
    {
      start(controller) {
        stream.on('data', (chunk) => {
          try {
            controller.enqueue(chunk);
          } catch {
            // 响应已被取消：关掉文件流即可
            stream.destroy();
            return;
          }
          // 渲染进程读得慢时先停下，避免整段文件堆进内存
          if ((controller.desiredSize ?? 1) <= 0) stream.pause();
        });
        stream.on('end', () => controller.close());
        stream.on('error', (error) => controller.error(error));
      },
      pull() {
        stream.resume();
      },
      cancel() {
        stream.destroy();
      },
    },
    { highWaterMark: 4 },
  );
  return new Response(body, { status, headers });
}

function registerProtocols({ protocol, net, pathToFileURL, webDist }) {
  protocol.handle('framecut-media', async (request) => {
    try {
      const url = new URL(request.url);
      const file = resolveMediaPath(url.pathname);
      if (!file || !fs.existsSync(file)) return new Response('Not found', { status: 404 });
      return fileResponse(file, request);
    } catch {
      return new Response('Bad request', { status: 400 });
    }
  });

  // 打包后不再依赖本地 dev server，直接用 app:// 加载前端产物
  protocol.handle('app', async (request) => {
    try {
      const url = new URL(request.url);
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/' || rel === '') rel = '/index.html';
      const file = path.join(webDist, rel);
      if (!file.startsWith(path.resolve(webDist))) return new Response('Forbidden', { status: 403 });
      if (!fs.existsSync(file)) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(file).toString());
    } catch {
      return new Response('Bad request', { status: 400 });
    }
  });
}

async function chooseRoot(parentWindow) {
  const result = await dialog.showOpenDialog(parentWindow ?? undefined, {
    title: '选择草稿存储目录',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return { ok: false };
  return { ok: true, path: result.filePaths[0] };
}

async function openRoot() {
  const dirs = roots();
  const error = await shell.openPath(dirs.root);
  return { ok: !error, error: error || undefined };
}

/* ---------- IPC ---------- */

function registerIpc(ipcMain, getWindow) {
  const handle = (channel, fn) => {
    ipcMain.handle(channel, async (event, payload) => {
      try {
        return await fn(payload, event);
      } catch (error) {
        return { ok: false, error: error?.message ?? String(error) };
      }
    });
  };

  handle('storage:paths', () => ({ ok: true, ...roots(), settings: state.settings }));
  handle('storage:list-projects', () => listProjects());
  handle('storage:save-project', (record) => saveProject(record));
  handle('storage:delete-project', (id) => deleteProject(id));
  handle('storage:load-library', () => loadLibrary());
  handle('storage:save-library', (assets) => saveLibrary(assets));
  handle('storage:get-settings', () => state.settings);
  handle('storage:save-settings', (patch) => saveSettings(patch));
  handle('storage:choose-root', () => chooseRoot(getWindow()));
  handle('storage:open-root', () => openRoot());
  handle('storage:import-asset', (payload) => importAsset(payload));
  handle('storage:delete-asset', (ref) => deleteAsset(ref));
  handle('storage:asset-exists', (ref) => assetExists(ref));
  handle('storage:read-cache', (name) => readCache(name));
  handle('storage:write-cache', (payload) => writeCache(payload));
  handle('storage:migrate', (payload) => migrate(payload));
}

/** 代理输出位置：由主进程直接写进 proxies/，避免大文件穿过 IPC */
function proxyTarget(id) {
  const dir = roots().proxies;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${safeSegment(id, 'proxy')}-proxy.mp4`);
  return { file, ref: `fcasset:proxies/${path.basename(file)}` };
}

module.exports = {
  loadSettings,
  saveSettings,
  roots,
  ensureDirs,
  registerProtocols,
  registerIpc,
  proxyTarget,
  resolveMediaPath,
  listProjects,
  saveProject,
  deleteProject,
  loadLibrary,
  saveLibrary,
  importAsset,
  deleteAsset,
  assetExists,
  readCache,
  writeCache,
  migrate,
};