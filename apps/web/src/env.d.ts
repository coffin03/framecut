/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}

// mp4box 没有随包提供类型声明，这里给出最小可用声明
declare module 'mp4box' {
  const MP4Box: any;
  export default MP4Box;
}

interface FramecutDesktopExportResult {
  ok: boolean;
  output?: string;
  size?: number;
  elapsedMs?: number;
  error?: string;
}

/** 桌面端存储桥：草稿 / 素材 / 缓存都落在 %APPDATA%\FrameCut 下 */
interface FramecutStorageAsset {
  ok: boolean;
  ref?: string;
  size?: number;
  error?: string;
}

interface FramecutStorageBridge {
  available: true;
  paths: () => Promise<{
    ok: boolean;
    root: string;
    projects: string;
    assets: string;
    proxies: string;
    cache: string;
    backups: string;
  }>;
  listProjects: () => Promise<unknown[]>;
  saveProject: (record: unknown) => Promise<{ ok: boolean; error?: string }>;
  deleteProject: (id: string) => Promise<{ ok: boolean; error?: string }>;
  loadLibrary: () => Promise<unknown[]>;
  saveLibrary: (assets: unknown[]) => Promise<{ ok: boolean; error?: string }>;
  getSettings: () => Promise<{ storageRoot?: string; activeProjectId?: string }>;
  saveSettings: (patch: Record<string, unknown>) => Promise<Record<string, unknown>>;
  chooseRoot: () => Promise<{ ok: boolean; path?: string; error?: string }>;
  openRoot: () => Promise<{ ok: boolean; error?: string }>;
  importAsset: (payload: {
    name: string;
    sourcePath?: string;
    data?: ArrayBuffer;
    dir?: 'assets' | 'proxies';
  }) => Promise<FramecutStorageAsset>;
  deleteAsset: (ref: string) => Promise<{ ok: boolean; error?: string }>;
  assetExists: (ref: string) => Promise<boolean>;
  readCache: (name: string) => Promise<Uint8Array | null>;
  writeCache: (payload: { name: string; data: ArrayBuffer }) => Promise<{ ok: boolean; error?: string }>;
  migrate: (payload: {
    records: unknown[];
    library: unknown[];
    legacyRaw?: Record<string, unknown>;
    activeId?: string;
  }) => Promise<{ ok: boolean; projects?: number; assets?: number; error?: string }>;
}

/** 无边框窗口的自绘标题栏桥：最小化 / 最大化 / 关闭与最大化状态 */
interface FramecutWindowBridge {
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
  getState: () => Promise<{ maximized: boolean }>;
  onStateChange: (callback: (state: { maximized: boolean }) => void) => void;
}

/** Electron preload 注入的桌面桥；浏览器里不存在 */
interface FramecutDesktopBridge {
  isElectron: true;
  probeFfmpeg: () => Promise<{
    ok: boolean;
    path?: string;
    version?: string;
    encoders?: string[];
    error?: string;
  }>;
  renderTest: (options?: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  /** 把 File 还原成磁盘绝对路径，用于桌面端读取原片 / 生成代理 */
  getPathForFile: (file: File) => string;
  /** 用本机 FFmpeg 生成 720p 代理；桌面端直接写进 proxies/，返回引用 */
  makeProxy: (payload: { path: string; maxHeight?: number; id?: string }) => Promise<{
    ok: boolean;
    ref?: string;
    data?: Uint8Array;
    size?: number;
    elapsedMs?: number;
    error?: string;
  }>;
  storage: FramecutStorageBridge;
  /** 设置弹窗「关于」：应用版本与平台；downloads 是系统下载目录（导出默认落到这里） */
  appInfo: () => Promise<{ version: string; platform: string; downloads?: string }>;
  /** 无边框窗口控制（桌面端自绘标题栏用） */
  window: FramecutWindowBridge;
  /** 关窗前刷盘回调 */
  onBeforeClose: (callback: () => void | Promise<void>) => void;
  confirmClose: () => Promise<boolean>;
  /** 导出弹层「导出至」：弹原生目录选择框，取消返回 ok=false */
  chooseExportDir: () => Promise<{ ok: boolean; path?: string; error?: string }>;
  exportPrepare: (options: {
    width: number;
    height: number;
    fps: number;
    name: string;
    /** 输出目录；不给则用系统下载目录 */
    directory?: string;
    /** 输出文件名（不含扩展名）；不给则用工程名 */
    fileName?: string;
    codec?: 'h264' | 'h265';
    /** 视频码率（bps）；不给则按 CRF 质量模式编码 */
    bitrate?: number;
    /** 输出时长（秒）；FFmpeg 按它用 -t 收尾，避免 -shortest 被封面单帧截断 */
    duration?: number;
    /** 封面图（JPEG dataURL）；给了就作为附加封面流写进 MP4 */
    cover?: string;
  }) => Promise<{ ok: boolean; id?: string; output?: string; error?: string }>;
  exportAudio: (payload: { id: string; wav: ArrayBuffer }) => Promise<{ ok: boolean; error?: string }>;
  exportStart: (payload: {
    id: string;
    hasAudio: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  exportFrame: (payload: {
    id: string;
    data: ArrayBuffer;
  }) => Promise<{ ok: boolean; error?: string }>;
  exportEnd: (id: string) => Promise<FramecutDesktopExportResult>;
  exportCancel: (id: string) => Promise<void>;
  /** 把本次导出已混好的音轨另存为 MP3（与视频输出同目录、同主文件名） */
  exportAudioFile: (id: string) => Promise<{ ok: boolean; output?: string; size?: number; error?: string }>;
}

interface Window {
  framecut?: FramecutDesktopBridge;
}