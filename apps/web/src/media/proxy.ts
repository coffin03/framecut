/**
 * 720p 编辑代理。
 *
 * 桌面端（Electron + FFmpeg）导入高清视频时，除了保留原片，还会额外生成一份
 * 720p H.264 代理：预览与时间线胶片条读代理，导出始终读原片，兼顾流畅度与画质。
 * 浏览器里没有 FFmpeg，相关接口直接跳过，所有逻辑回落到原片。
 */
import { ref } from 'vue';
import { saveOpfsFile } from './opfs';
import { mediaFileExists } from '../storage/desktop';

/** 代理高度上限；原片不高于它时不生成代理 */
export const PROXY_MAX_HEIGHT = 720;

/** 原片引用 -> 代理引用 */
const proxies = new Map<string, string>();

/**
 * 映射变化计数。
 * 映射是异步恢复的（刷新后要先校验 OPFS），预览可能已经按原片建好数据源，
 * 订阅它就能在建好代理后重建，避免高清素材整个会话都走原片。
 */
export const proxyRevision = ref(0);

/** 预览 / 胶片条应该读取的引用：有代理时用代理 */
export function playbackRef(ref: string): string {
  return proxies.get(ref) ?? ref;
}

export function registerProxy(originalRef: string, proxyRef: string): void {
  proxies.set(originalRef, proxyRef);
  proxyRevision.value++;
}

export function unregisterProxy(originalRef: string): void {
  if (proxies.delete(originalRef)) proxyRevision.value++;
}

/**
 * 调用主进程 FFmpeg 生成 720p 代理。
 * 桌面端由主进程直接写进 proxies/ 并返回引用；浏览器端没有 FFmpeg，直接跳过。
 * 任何失败都返回 null：导入仍然成功，只是预览继续用原片。
 */
export async function createProxyForFile(file: File, id: string): Promise<string | null> {
  const bridge = window.framecut;
  if (!bridge?.makeProxy || !bridge?.getPathForFile) return null;

  // file:// 读不到原路径时（例如内存里构造的 File）直接跳过
  const filePath = bridge.getPathForFile(file);
  if (!filePath) return null;

  const result = await bridge.makeProxy({ path: filePath, maxHeight: PROXY_MAX_HEIGHT, id });
  if (!result.ok) return null;
  // 新版主进程直接落盘到 proxies/，只回一个引用
  if (result.ref) return result.ref;
  if (!result.data || result.data.byteLength === 0) return null;

  const blob = new Blob([new Uint8Array(result.data)], { type: 'video/mp4' });
  return saveOpfsFile(`${id}-proxy.mp4`, blob);
}

/** 刷新页面后恢复「原片 -> 代理」映射；代理文件被清理时自动忽略 */
export async function restoreProxies(
  assets: { ref: string; proxyRef?: string }[],
): Promise<void> {
  let restored = 0;
  for (const asset of assets) {
    if (!asset.proxyRef) continue;
    if (!(await mediaFileExists(asset.proxyRef))) continue;
    proxies.set(asset.ref, asset.proxyRef);
    restored++;
  }
  // 一次性通知预览重建，避免逐个素材触发多轮重解
  if (restored > 0) proxyRevision.value++;
}