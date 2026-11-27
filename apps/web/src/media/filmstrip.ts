/**
 * 视频轨胶片条。
 *
 * 1. 用 VideoSource 在素材时长内均匀取 8 帧，缩到 160px 宽存成 JPEG；
 * 2. 结果按引用写入 OPFS 缓存（film-*.json），二次打开不用重新解码；
 * 3. 走后台任务队列生成，界面订阅 `filmstripRevision` 触发重绘；
 * 4. 缓存帧转成 Image 对象后，绘制时直接 drawImage，不重复解析 data URL。
 */
import { ref } from 'vue';
import { playbackRef } from './proxy';
import { readMediaCache, writeMediaCache } from '../storage/desktop';
import { enqueueTask } from './taskQueue';
import { VideoSource, resolveSourceUrl } from './videoSource';

/** 每个素材抽帧数量：8 帧足够铺满常见缩放级别 */
const FRAME_COUNT = 8;
const FRAME_WIDTH = 160;
const JPEG_QUALITY = 0.6;
const CACHE_VERSION = 1;

/** 引用 -> 已解码的帧图；存在即表示该素材胶片条就绪 */
const images = new Map<string, HTMLImageElement[]>();
const inflight = new Map<string, Promise<void>>();
/** 确认取不到画面的素材，避免每次编辑都重新解码 */
const unavailable = new Set<string>();

/** 胶片条缓存更新计数，供 Canvas 重绘订阅 */
export const filmstripRevision = ref(0);

function cacheName(ref: string): string {
  let hash = 5381;
  for (let i = 0; i < ref.length; i++) hash = ((hash << 5) + hash + ref.charCodeAt(i)) >>> 0;
  return `film-${hash.toString(36)}-${ref.length}.json`;
}

/** 把 data URL 转成 Image；加载完成后再触发一次重绘 */
function buildImages(ref: string, urls: string[]): void {
  const list = urls.map((url) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      filmstripRevision.value++;
    };
    image.src = url;
    return image;
  });
  images.set(ref, list);
}

export function getFilmstrip(ref: string): HTMLImageElement[] | null {
  return images.get(ref) ?? null;
}

async function readCache(ref: string): Promise<string[] | null> {
  try {
    const bytes = await readMediaCache(cacheName(ref));
    if (!bytes) return null;
    const stored = JSON.parse(new TextDecoder().decode(bytes)) as {
      version: number;
      frames: string[];
    };
    if (stored.version !== CACHE_VERSION || !Array.isArray(stored.frames)) return null;
    return stored.frames;
  } catch {
    return null;
  }
}

async function writeCache(ref: string, frames: string[]): Promise<void> {
  try {
    const payload = JSON.stringify({ version: CACHE_VERSION, frames });
    await writeMediaCache(cacheName(ref), payload);
  } catch {
    // 缓存失败不影响本次使用
  }
}

/** 均匀取帧并压成 JPEG；取不到画面的时间点直接跳过 */
async function captureFrames(
  source: VideoSource,
  duration: number,
  onProgress: (progress: number) => void,
): Promise<string[]> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  const urls: string[] = [];
  for (let i = 0; i < FRAME_COUNT; i++) {
    const time = duration * ((i + 0.5) / FRAME_COUNT);
    const frame = await source.frameAt(time);
    if (frame) {
      const sourceWidth = frame.image.width || 16;
      const sourceHeight = frame.image.height || 9;
      canvas.width = FRAME_WIDTH;
      canvas.height = Math.max(1, Math.round((FRAME_WIDTH * sourceHeight) / sourceWidth));
      ctx.drawImage(frame.image, 0, 0, canvas.width, canvas.height);
      urls.push(canvas.toDataURL('image/jpeg', JPEG_QUALITY));
    }
    onProgress((i + 1) / FRAME_COUNT);
  }
  return urls;
}

/**
 * 确保某个素材的胶片条已就绪（内存 -> OPFS 缓存 -> 解码取帧）。
 * 同一引用只会执行一次；确认无画面后不再重试。
 */
export function ensureFilmstrip(ref: string, label: string): Promise<void> {
  if (images.has(ref) || unavailable.has(ref)) return Promise.resolve();
  const pending = inflight.get(ref);
  if (pending) return pending;

  const task = (async () => {
    try {
      const cached = await readCache(ref);
      if (cached) {
        // 空数组是之前生成的失败标记，避免每次刷新重复入队
        if (cached.length === 0) {
          unavailable.add(ref);
          return;
        }
        buildImages(ref, cached);
        filmstripRevision.value++;
        return;
      }

      await enqueueTask(`生成胶片条 · ${label}`, async (report) => {
        report(0.05);
        const source = new VideoSource(resolveSourceUrl(playbackRef(ref)));
        try {
          await source.load();
          if (source.status !== 'ready') {
            unavailable.add(ref);
            await writeCache(ref, []);
            throw new Error(source.error || '素材无法解码');
          }
          const urls = await captureFrames(source, source.durationSec, (progress) => {
            report(0.05 + progress * 0.85);
          });
          if (urls.length === 0) {
            unavailable.add(ref);
            await writeCache(ref, []);
            throw new Error('没有取到可用画面');
          }
          buildImages(ref, urls);
          filmstripRevision.value++;
          await writeCache(ref, urls);
          report(1);
        } finally {
          source.dispose();
        }
      });
    } catch {
      // 素材缺失或解码失败：保留纯色片段，不弹错误
    } finally {
      inflight.delete(ref);
    }
  })();

  inflight.set(ref, task);
  return task;
}