/**
 * 工程草稿库：首页的草稿列表与工程持久化。
 *
 * 存储结构：
 * - `framecut.projects.v1`：草稿数组（含完整工程快照），首页列表直接读它；
 * - `framecut.activeProject.v1`：最近打开的草稿 id；
 * - 旧版单工程键 `framecut.project.m1` 会在首次读取时迁移成一条草稿。
 *
 * 工程快照本身很小（只有时间线数据，不含素材字节），所以多个草稿共用一个键足够。
 */
import { createId, totalDuration, type Project } from '@framecut/core';
import {
  desktopActiveId,
  desktopRecords,
  desktopRemoveRecord,
  desktopSaveRecord,
  desktopStorageAvailable,
  setDesktopActiveId,
} from '../storage/desktop';

const PROJECTS_KEY = 'framecut.projects.v1';
const ACTIVE_KEY = 'framecut.activeProject.v1';
const LEGACY_KEY = 'framecut.project.m1';

export interface ProjectRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  project: Project;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存储写满或被禁用时静默失败，不影响当前编辑
  }
}

/** 新建空白工程：一条视频轨 + 一条音频轨，和剪辑软件的空草稿一致 */
export function createBlankProject(name: string): Project {
  return {
    version: 1,
    id: createId('project'),
    name,
    width: 1920,
    height: 1080,
    fps: 30,
    background: '#000000',
    tracks: [
      { id: 'track-v1', kind: 'video', name: '主画面', muted: false, hidden: false, clips: [] },
      { id: 'track-a1', kind: 'audio', name: '音乐', muted: false, hidden: false, clips: [] },
    ],
  };
}

export function createRecord(project: Project): ProjectRecord {
  const now = Date.now();
  return { id: createId('draft'), name: project.name, createdAt: now, updatedAt: now, project };
}

/** 读取草稿列表：桌面端读磁盘缓存，浏览器读 localStorage 并迁移旧版单工程 */
export function loadRecords(): ProjectRecord[] {
  if (desktopStorageAvailable) {
    const cached = desktopRecords();
    if (cached) return cached;
  }

  const stored = readJson<ProjectRecord[]>(PROJECTS_KEY, []);
  if (Array.isArray(stored) && stored.length > 0) {
    return stored.filter((record) => record && record.project);
  }

  const legacy = readJson<Project | null>(LEGACY_KEY, null);
  if (legacy && legacy.version === 1) {
    const record = { ...createRecord(legacy), updatedAt: Date.now() };
    writeJson(PROJECTS_KEY, [record]);
    return [record];
  }
  return [];
}

/** 单条覆盖写；返回最新的草稿列表，方便组件直接替换 */
export function saveRecord(record: ProjectRecord): ProjectRecord[] {
  if (desktopStorageAvailable) return desktopSaveRecord(record);

  const records = readJson<ProjectRecord[]>(PROJECTS_KEY, []);
  const list = Array.isArray(records) ? records : [];
  const index = list.findIndex((item) => item.id === record.id);
  if (index >= 0) list[index] = record;
  else list.unshift(record);
  writeJson(PROJECTS_KEY, list);
  return list;
}

export function removeRecord(id: string): ProjectRecord[] {
  if (desktopStorageAvailable) return desktopRemoveRecord(id);

  const list = readJson<ProjectRecord[]>(PROJECTS_KEY, []).filter((item) => item.id !== id);
  writeJson(PROJECTS_KEY, list);
  return list;
}

export function getActiveId(): string | null {
  if (desktopStorageAvailable) return desktopActiveId();
  try {
    return localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

export function setActiveId(id: string): void {
  if (desktopStorageAvailable) {
    setDesktopActiveId(id);
    return;
  }
  try {
    localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    // 忽略
  }
}

/** 工程时长（秒） */
export function projectDuration(project: Project): number {
  return totalDuration(project);
}

/** 工程快照大小（字节），用于草稿列表的「大小」列 */
export function projectSize(project: Project): number {
  return new Blob([JSON.stringify(project)]).size;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 时间码：01:23 或 1:02:03 */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** 草稿列表的「最后修改时间」：今年显示 月/日 时:分，跨年显示 年/月/日 */
export function formatModified(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  if (date.getFullYear() !== now.getFullYear()) {
    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
  }
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 复制草稿：换掉工程 id，其余内容原样保留（素材引用本来就指向同一批文件） */
export function duplicateProject(project: Project, name: string): Project {
  const copy: Project = JSON.parse(JSON.stringify(project));
  copy.id = createId('project');
  copy.name = name;
  return copy;
}