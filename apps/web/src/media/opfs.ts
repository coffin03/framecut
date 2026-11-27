/**
 * OPFS（Origin Private File System）读写封装。
 *
 * Web 端导入的本地素材会按原始字节写入 OPFS，工程和素材库里只保存
 * `opfs:<文件名>` 引用，刷新页面后仍能读回，不需要用户重新选择文件。
 * 桌面端会换成真实路径，因此这里的接口只服务于 Web。
 */

/** OPFS 中的素材目录名 */
const MEDIA_DIR = 'framecut-media';

export function isOpfsSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
}

async function mediaDir(create: boolean): Promise<FileSystemDirectoryHandle> {
  if (!isOpfsSupported()) {
    throw new Error('当前浏览器不支持 OPFS，无法持久化素材，请使用 Chrome / Edge');
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(MEDIA_DIR, { create });
}

/** 写入一个素材文件，返回工程内使用的引用 */
export async function saveOpfsFile(name: string, blob: Blob): Promise<string> {
  const dir = await mediaDir(true);
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(blob);
  } finally {
    await writable.close();
  }
  return `opfs:${name}`;
}

/** 读取素材字节；文件不存在时抛出带文件名的错误 */
export async function readOpfsFile(name: string): Promise<ArrayBuffer> {
  const dir = await mediaDir(false);
  const handle = await dir.getFileHandle(name);
  const file = await handle.getFile();
  return file.arrayBuffer();
}

/** 以 Blob 形式读取素材，供 <audio> / <video> 直接播放，避免整块复制进内存 */
export async function readOpfsBlob(name: string): Promise<Blob> {
  const dir = await mediaDir(false);
  const handle = await dir.getFileHandle(name);
  return handle.getFile();
}

/** 判断素材文件是否还在 OPFS 里；用于素材丢失检测 */
export async function hasOpfsFile(name: string): Promise<boolean> {
  try {
    const dir = await mediaDir(false);
    await dir.getFileHandle(name);
    return true;
  } catch {
    return false;
  }
}

/** 删除素材文件（文件不存在时静默忽略） */
export async function deleteOpfsFile(name: string): Promise<void> {
  try {
    const dir = await mediaDir(false);
    await dir.removeEntry(name);
  } catch {
    // 素材可能已被清理，删除失败不影响界面
  }
}