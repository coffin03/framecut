/**
 * 桌面端存储适配层。
 *
 * 浏览器版仍然用 localStorage + OPFS；桌面版（Electron）把数据交给主进程，
 * 落盘到 %APPDATA%\FrameCut 下的 projects / assets / proxies / cache，
 * 具备原子写、备份与回收站，不再受 localStorage 配额和浏览器 origin 限制。
 *
 * 渲染层原有接口是同步的（首页草稿列表直接读），所以这里在启动时一次性
 * 把磁盘数据加载进内存缓存，之后读写都走缓存 + 防抖异步落盘。
 */
import type { Project } from '@framecut/core';
import type { LibraryAsset } from '../media/library';
import type { ProjectRecord } from '../projects/store';
import { deleteOpfsFile, hasOpfsFile, readOpfsBlob, readOpfsFile, saveOpfsFile } from '../media/opfs';

const bridge = typeof window !== 'undefined' ? window.framecut : undefined;
const api = bridge?.storage;
export const desktopStorageAvailable = Boolean(api?.available);

const MIGRATION_KEY = 'framecut.desktop.migrated.v1';
const LEGACY_PROJECTS_KEY = 'framecut.projects.v1';
const LEGACY_LIBRARY_KEY = 'framecut.library.m1';
const LEGACY_SINGLE_KEY = 'framecut.project.m1';
const LEGACY_ACTIVE_KEY = 'framecut.activeProject.v1';

let recordsCache: ProjectRecord[] | null = null;
let libraryCache: LibraryAsset[] | null = null;
let activeIdCache = '';
let settingsCache: { storageRoot?: string; activeProjectId?: string } = {};

/** 待落盘的草稿：同一草稿多次修改只保留最后一次 */
const pendingProjects = new Map<string, ProjectRecord>();
let pendingLibrary: LibraryAsset[] | null = null;
let flushTimer = 0;
let flushChain: Promise<void> = Promise.resolve();

/**
 * 跨 IPC 前把数据转成纯对象。
 * 渲染层传来的草稿 / 素材库可能夹带 Vue 响应式代理（从 records / library 里读出来的嵌套对象），
 * 代理无法被结构化克隆，直接发给主进程会报「An object could not be cloned」；
 * 主进程本来也是按 JSON 落盘，所以这里用 JSON 往返最省事也最保真。
 */
function toPlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/* ---------- 防抖落盘 ---------- */

function scheduleFlush(): void {
  if (!api) return;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => {
    flushTimer = 0;
    void flushDesktopStorage();
  }, 400);
}

/** 把所有待写数据立刻刷到磁盘；关窗前会被调用 */
export async function flushDesktopStorage(): Promise<void> {
  if (!api) return;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = 0;
  }

  const projects = Array.from(pendingProjects.values());
  pendingProjects.clear();
  const library = pendingLibrary;
  pendingLibrary = null;
  if (projects.length === 0 && !library) return;

  flushChain = flushChain.then(async () => {
    for (const record of projects) {
      try {
        await api.saveProject(toPlain(record));
      } catch (error) {
        // 单条失败不影响其他草稿，但要留痕，否则落盘失败完全无声
        console.warn('[FrameCut] 草稿落盘失败', record.id, error);
      }
    }
    if (library) {
      try {
        await api.saveLibrary(toPlain(library));
      } catch (error) {
        console.warn('[FrameCut] 素材库落盘失败', error);
      }
    }
  });
  await flushChain;
}

/* ---------- 草稿 ---------- */

export function desktopRecords(): ProjectRecord[] | null {
  return recordsCache;
}

export function desktopSaveRecord(record: ProjectRecord): ProjectRecord[] {
  const list = (recordsCache ?? []).slice();
  const index = list.findIndex((item) => item.id === record.id);
  if (index >= 0) list[index] = record;
  else list.unshift(record);
  recordsCache = list;
  pendingProjects.set(record.id, record);
  scheduleFlush();
  return list;
}

export function desktopRemoveRecord(id: string): ProjectRecord[] {
  recordsCache = (recordsCache ?? []).filter((item) => item.id !== id);
  // 删除前先把未落盘的修改撤掉，避免删除后又被写回来
  pendingProjects.delete(id);
  void api?.deleteProject(id);
  return recordsCache;
}

export function desktopActiveId(): string | null {
  return activeIdCache || null;
}

export function setDesktopActiveId(id: string): void {
  activeIdCache = id;
  settingsCache = { ...settingsCache, activeProjectId: id };
  void api?.saveSettings({ activeProjectId: id });
}

/* ---------- 素材库 ---------- */

export function desktopLibrary(): LibraryAsset[] | null {
  return libraryCache;
}

export function desktopSaveLibrary(assets: LibraryAsset[]): void {
  libraryCache = assets;
  pendingLibrary = assets;
  scheduleFlush();
}

/* ---------- 素材文件 ---------- */

/** 导入素材：桌面端复制进草稿根目录的 assets/，引用形如 fcasset:assets/xxx.mp4 */
export async function saveDesktopMedia(name: string, file: File): Promise<string> {
  if (!api || !bridge) throw new Error('桌面存储不可用');
  const sourcePath = bridge.getPathForFile(file);
  const result = sourcePath
    ? await api.importAsset({ name, sourcePath })
    : await api.importAsset({ name, data: await file.arrayBuffer() });
  if (!result.ok || !result.ref) throw new Error(result.error || '素材复制失败');
  return result.ref;
}

/** 缓存文件（胶片条 / 波形）：桌面端写到 cache/，浏览器写 OPFS */
export async function readDesktopCache(name: string): Promise<ArrayBuffer | null> {
  if (!api) return null;
  try {
    const data = await api.readCache(name);
    if (!data) return null;
    if (data instanceof Uint8Array) {
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    }
    return data as ArrayBuffer;
  } catch {
    return null;
  }
}

export async function writeDesktopCache(name: string, blob: Blob): Promise<void> {
  if (!api) return;
  try {
    await api.writeCache({ name, data: await blob.arrayBuffer() });
  } catch {
    /* 缓存写失败不影响编辑 */
  }
}

/* ---------- 引用工具 ---------- */

/** 胶片条 / 波形缓存：桌面端读 cache/，浏览器读 OPFS；缺文件返回 null */
export async function readMediaCache(name: string): Promise<ArrayBuffer | null> {
  if (desktopStorageAvailable) return readDesktopCache(name);
  try {
    return await readOpfsFile(name);
  } catch {
    return null;
  }
}

export async function writeMediaCache(name: string, text: string): Promise<void> {
  const blob = new Blob([text], { type: 'application/json' });
  if (desktopStorageAvailable) {
    await writeDesktopCache(name, blob);
    return;
  }
  try {
    await saveOpfsFile(name, blob);
  } catch {
    // 缓存失败不影响本次使用
  }
}

/** 素材引用是否存在：桌面端查磁盘，浏览器查 OPFS，内置资源默认存在 */
export async function mediaFileExists(ref: string): Promise<boolean> {
  if (ref.startsWith('fcasset:')) {
    if (!api) return false;
    try {
      return (await api.assetExists(ref)) === true;
    } catch {
      return false;
    }
  }
  if (ref.startsWith('opfs:')) return hasOpfsFile(ref.slice('opfs:'.length));
  return true;
}

/** 删除素材文件（会进回收站），不处理素材库元数据 */
export async function deleteMediaFile(ref: string | undefined): Promise<void> {
  if (!ref) return;
  if (ref.startsWith('fcasset:')) {
    try {
      await api?.deleteAsset(ref);
    } catch {
      /* 忽略 */
    }
    return;
  }
  if (ref.startsWith('opfs:')) await deleteOpfsFile(ref.slice('opfs:'.length));
}

/* ---------- 设置 / 存储位置 ---------- */

export async function desktopStoragePaths(): Promise<{
  root: string;
  projects: string;
  assets: string;
} | null> {
  if (!api) return null;
  try {
    const result = await api.paths();
    return result?.ok ? { root: result.root, projects: result.projects, assets: result.assets } : null;
  } catch {
    return null;
  }
}

export async function chooseDesktopStorageRoot(): Promise<string> {
  if (!api) return '';
  const result = await api.chooseRoot();
  return result?.ok && result.path ? result.path : '';
}

export async function setDesktopStorageRoot(root: string): Promise<void> {
  if (!api) return;
  settingsCache = { ...settingsCache, storageRoot: root };
  await api.saveSettings({ storageRoot: root });
}

export async function openDesktopStorageRoot(): Promise<void> {
  await api?.openRoot();
}

/* ---------- 启动加载与旧数据迁移 ---------- */

function parseRecords(rawProjects: string | null, rawSingle: string | null): ProjectRecord[] {
  try {
    const list = rawProjects ? (JSON.parse(rawProjects) as ProjectRecord[]) : [];
    if (Array.isArray(list) && list.length > 0) {
      return list.filter((record) => record && record.project);
    }
  } catch {
    /* 损坏时继续尝试旧版单工程 */
  }

  try {
    const legacy = rawSingle ? (JSON.parse(rawSingle) as Project) : null;
    if (legacy && legacy.version === 1) {
      const now = Date.now();
      return [
        {
          id: `draft-${legacy.id || now}`,
          name: legacy.name,
          createdAt: now,
          updatedAt: now,
          project: legacy,
        },
      ];
    }
  } catch {
    /* 忽略 */
  }
  return [];
}

function parseAssets(rawLibrary: string | null): LibraryAsset[] {
  try {
    const list = rawLibrary ? (JSON.parse(rawLibrary) as LibraryAsset[]) : [];
    return Array.isArray(list) ? list.filter((item) => item && item.id) : [];
  } catch {
    return [];
  }
}

/** 把 OPFS 里的字节搬进新目录，返回新引用 */
async function migrateOpfsFile(
  name: string,
  opfsName: string,
  dir: 'assets' | 'proxies',
): Promise<string | null> {
  if (!api) return null;
  try {
    const blob = await readOpfsBlob(opfsName);
    const data = await blob.arrayBuffer();
    if (!data.byteLength) return null;
    const result = await api.importAsset({ name, data, dir });
    return result?.ok && result.ref ? result.ref : null;
  } catch {
    return null;
  }
}

/** 旧数据只迁移一次；原始 localStorage 内容会作为备份写进 backups/ */
async function migrateLegacyStorage(): Promise<void> {
  if (!api) return;
  if (localStorage.getItem(MIGRATION_KEY) === '1') return;

  const rawProjects = localStorage.getItem(LEGACY_PROJECTS_KEY);
  const rawLibrary = localStorage.getItem(LEGACY_LIBRARY_KEY);
  const rawSingle = localStorage.getItem(LEGACY_SINGLE_KEY);
  const activeId = localStorage.getItem(LEGACY_ACTIVE_KEY) ?? '';

  const records = parseRecords(rawProjects, rawSingle);
  const assets = parseAssets(rawLibrary);
  if (records.length === 0 && assets.length === 0 && !rawProjects && !rawSingle && !rawLibrary) {
    // 全新安装，没有任何旧数据
    localStorage.setItem(MIGRATION_KEY, '1');
    return;
  }

  const refMap = new Map<string, string>();
  for (const asset of assets) {
    if (asset.ref?.startsWith('opfs:')) {
      const moved = await migrateOpfsFile(asset.name, asset.ref.slice('opfs:'.length), 'assets');
      if (moved) {
        refMap.set(asset.ref, moved);
        asset.ref = moved;
      }
    }
    if (asset.proxyRef?.startsWith('opfs:')) {
      const moved = await migrateOpfsFile(
        `${asset.id}-proxy.mp4`,
        asset.proxyRef.slice('opfs:'.length),
        'proxies',
      );
      if (moved) {
        refMap.set(asset.proxyRef, moved);
        asset.proxyRef = moved;
      }
    }
  }

  // 工程里引用的老引用同步换成新文件名，否则迁移后时间线全是丢素材
  const remapped =
    refMap.size === 0
      ? records
      : records.map((record) => {
          const copy = JSON.parse(JSON.stringify(record.project)) as Project;
          for (const track of copy.tracks ?? []) {
            for (const clip of track.clips ?? []) {
              const ref = clip.source?.ref;
              if (ref && refMap.has(ref)) clip.source.ref = refMap.get(ref) as string;
            }
          }
          return { ...record, project: copy };
        });

  const result = await api.migrate({
    records: remapped,
    library: assets,
    activeId: activeId || undefined,
    legacyRaw: {
      projects: rawProjects,
      library: rawLibrary,
      single: rawSingle,
      activeId,
      migratedAt: new Date().toISOString(),
    },
  });
  if (result?.ok) localStorage.setItem(MIGRATION_KEY, '1');
}

/** 启动时调用一次：先迁移旧数据，再把磁盘数据读进内存缓存 */
export async function initDesktopStorage(): Promise<void> {
  if (!api) return;

  try {
    await migrateLegacyStorage();
  } catch {
    /* 迁移失败不阻塞启动，下次再试 */
  }

  try {
    const [projects, assets, settings] = await Promise.all([
      api.listProjects(),
      api.loadLibrary(),
      api.getSettings(),
    ]);
    recordsCache = Array.isArray(projects) ? (projects as ProjectRecord[]) : [];
    libraryCache = Array.isArray(assets) ? (assets as LibraryAsset[]) : [];
    settingsCache = settings ?? {};
    activeIdCache = settings?.activeProjectId ?? '';
  } catch {
    recordsCache = [];
    libraryCache = [];
  }

  bridge?.onBeforeClose(async () => {
    await flushDesktopStorage();
    await bridge.confirmClose();
  });
}