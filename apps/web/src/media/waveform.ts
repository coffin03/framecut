/**
 * 音频波形缓存。
 *
 * 1. 用 `OfflineAudioContext.decodeAudioData` 解码素材里的音轨（MP4 / MOV 均可）；
 * 2. 按固定分辨率抽峰值（每秒 100 个 bin），时间线直接按缩放级别取样绘制；
 * 3. 峰值 JSON 写入 OPFS 缓存，二次打开工程不需要重新解码；
 * 4. 走后台任务队列执行，界面只订阅 `waveformRevision` 触发重绘。
 */
import { ref } from 'vue';
import { readMediaCache, writeMediaCache } from '../storage/desktop';
import { readOpfsFile } from './opfs';
import { enqueueTask } from './taskQueue';
import { resolveSourceUrl } from './videoSource';

export interface WaveformData {
  /** 每秒采样点数 */
  binsPerSecond: number;
  /** 归一化峰值 0~1 */
  peaks: Float32Array;
}

/** 每秒峰值数量：48px/s 下约 2 个峰值/像素，放大后也够用 */
export const BINS_PER_SECOND = 100;
const CACHE_VERSION = 1;

const memory = new Map<string, WaveformData>();
const inflight = new Map<string, Promise<void>>();
/** 确认没有音轨的素材，避免每次编辑都重新解码 */
const unavailable = new Set<string>();

/** 波形缓存更新计数，供 Canvas 重绘订阅 */
export const waveformRevision = ref(0);

let decodeContext: OfflineAudioContext | null = null;

function getDecodeContext(): OfflineAudioContext {
  if (!decodeContext) decodeContext = new OfflineAudioContext(2, 1, 48000);
  return decodeContext;
}

/** 用引用生成稳定的缓存文件名，避免文件名里的特殊字符 */
function cacheName(ref: string): string {
  let hash = 5381;
  for (let i = 0; i < ref.length; i++) hash = ((hash << 5) + hash + ref.charCodeAt(i)) >>> 0;
  return `wave-${hash.toString(36)}-${ref.length}.json`;
}

export function getWaveform(ref: string): WaveformData | null {
  return memory.get(ref) ?? null;
}

async function readSourceBytes(ref: string): Promise<ArrayBuffer> {
  if (ref.startsWith('opfs:')) return readOpfsFile(ref.slice('opfs:'.length));
  const response = await fetch(resolveSourceUrl(ref));
  if (!response.ok) throw new Error(`读取音轨失败（HTTP ${response.status}）`);
  return response.arrayBuffer();
}

async function readCache(ref: string): Promise<WaveformData | null> {
  try {
    const bytes = await readMediaCache(cacheName(ref));
    if (!bytes) return null;
    const stored = JSON.parse(new TextDecoder().decode(bytes)) as {
      version: number;
      binsPerSecond: number;
      peaks: number[];
    };
    if (stored.version !== CACHE_VERSION || !Array.isArray(stored.peaks)) return null;
    return {
      binsPerSecond: stored.binsPerSecond || BINS_PER_SECOND,
      // 缓存里存的是 0~1000 的整数，读回时还原成 0~1
      peaks: Float32Array.from(stored.peaks, (value) => Math.min(1, Math.max(0, value / 1000))),
    };
  } catch {
    return null;
  }
}

async function writeCache(ref: string, peaks: Float32Array): Promise<void> {
  try {
    const payload = JSON.stringify({
      version: CACHE_VERSION,
      binsPerSecond: BINS_PER_SECOND,
      // 量化到千分位，控制缓存体积
      peaks: Array.from(peaks, (value) => Math.round(Math.min(1, value) * 1000)),
    });
    await writeMediaCache(cacheName(ref), payload);
  } catch {
    // 缓存失败不影响本次使用
  }
}

/** 从已解码的 PCM 抽取峰值（每秒 100 个 bin，千分位量化） */
export function extractPeaks(audio: AudioBuffer): Float32Array {
  const binCount = Math.max(1, Math.ceil(audio.duration * BINS_PER_SECOND));
  const peaks = new Float32Array(binCount);
  const samplesPerBin = audio.length / binCount;

  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const data = audio.getChannelData(channel);
    for (let bin = 0; bin < binCount; bin++) {
      const start = Math.floor(bin * samplesPerBin);
      const end = Math.min(data.length, Math.floor((bin + 1) * samplesPerBin));
      let max = peaks[bin];
      for (let i = start; i < end; i++) {
        const value = Math.abs(data[i]);
        if (value > max) max = value;
      }
      peaks[bin] = max;
    }
  }

  // 千分位量化，和缓存精度保持一致
  for (let i = 0; i < peaks.length; i++) peaks[i] = Math.round(Math.min(1, peaks[i]) * 1000) / 1000;
  return peaks;
}

/** 解码音频字节并抽取峰值；没有音轨或解码失败时返回 null */
async function decodePeaks(bytes: ArrayBuffer): Promise<Float32Array | null> {
  let audio: AudioBuffer;
  try {
    audio = await getDecodeContext().decodeAudioData(bytes);
  } catch {
    return null;
  }
  return extractPeaks(audio);
}

/**
 * 导入纯音频时已经解码过一遍，直接把峰值放进内存并写缓存，
 * 时间线不用再解码第二次。
 */
export function primeWaveform(ref: string, peaks: Float32Array): void {
  if (peaks.length === 0) return;
  memory.set(ref, { binsPerSecond: BINS_PER_SECOND, peaks });
  unavailable.delete(ref);
  waveformRevision.value++;
  void writeCache(ref, peaks);
}

/**
 * 确保某个素材的波形已就绪（内存 -> OPFS 缓存 -> 解码）。
 * 同一引用只会执行一次；失败后不再重试，避免反复弹任务。
 */
export function ensureWaveform(ref: string, label: string): Promise<void> {
  if (memory.has(ref) || unavailable.has(ref)) return Promise.resolve();
  const pending = inflight.get(ref);
  if (pending) return pending;

  const task = (async () => {
    try {
      const cached = await readCache(ref);
      if (cached) {
        memory.set(ref, cached);
        waveformRevision.value++;
        return;
      }

      await enqueueTask(`分析波形 · ${label}`, async (report) => {
        report(0.08);
        const bytes = await readSourceBytes(ref);
        report(0.35);
        const peaks = await decodePeaks(bytes);
        if (!peaks) {
          unavailable.add(ref); // 没有音轨：静默结束，后续不再重试
          return;
        }
        report(0.9);
        memory.set(ref, { binsPerSecond: BINS_PER_SECOND, peaks });
        waveformRevision.value++;
        await writeCache(ref, peaks);
        report(1);
      });
    } catch {
      // 素材缺失 / 无音轨 / 解码失败：波形只影响观感，不弹错误
    } finally {
      inflight.delete(ref);
    }
  })();

  inflight.set(ref, task);
  return task;
}