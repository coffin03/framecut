/**
 * 单个素材源（MP4）的取帧器。
 *
 * 设计要点：
 * 1. 一个素材只解封装一次，解码器按需创建、从关键帧起按解码顺序“只进不退”；
 * 2. 取帧按展示时间戳精确命中：播放头落在哪一帧的展示区间就返回哪一帧，不拿旧帧顶替；
 * 3. 硬件解码器会先把若干帧压在参考缓冲里，喂够数量才开始逐帧输出（流水线深度，
 *    随素材编码参数变化，实测 480p 带 B 帧的文件要喂满 12 个 chunk 才出第一帧），
 *    所以喂入量按学到的深度动态给，等不到目标帧时再小步续喂；
 * 4. 每个 GOP 末尾被解码器压住的那一串帧，要等下一个关键帧喂进去才一次性全部吐出，
 *    帧缓存必须装得下“深度 + 几帧”，否则紧接着要播的帧会被挤掉、只能从关键帧重解；
 * 5. 硬件解码器的输出缓冲很小（实测存着 12 个解码出来的 VideoFrame，解码就彻底停住），
 *    所以每帧吐出来后立刻转成 ImageBitmap 并关闭原帧，缓存里只留位图；
 * 6. 已经输出又被缓存淘汰的帧无法回退，只能从关键帧重解。
 */
import { parseMp4Video, type Mp4Sample } from './mp4';
import { readOpfsFile } from './opfs';

/**
 * 解码器流水线深度的初始猜测，真实值在解码过程中学习（见 onFrame）。
 * 深度 = 解码器“压住不吐”的帧数：要拿到本次解码会话内第 n 个输出（从 0 数），
 * 需要喂入 n + 深度 + 1 个 chunk。
 */
const INITIAL_PIPELINE_DEPTH = 2;
/** 流水线深度上限保护 */
const MAX_PIPELINE_DEPTH = 32;
/** 等不到目标帧时续喂的间隔：每轮只喂一个 chunk，避免一次吐出一串帧 */
const REFILL_INTERVAL_MS = 6;
/** 目标帧离已喂入的位置超过这个帧数时，改从关键帧重解，不为赶路白解一大段 */
const MAX_JUMP_SAMPLES = 30;
/** 帧缓存至少保留的帧数 */
const CACHE_LIMIT_MIN = 6;
/** 帧缓存比流水线深度多留的帧数（GOP 末尾的突发输出约等于深度 + 1 帧） */
const CACHE_MARGIN = 4;
/** 帧缓存的像素预算（约 256MB RGBA）：分辨率越高，可缓存的帧数越少 */
const CACHE_PIXEL_BUDGET = 64_000_000;
/** 等帧超时：短于它可以让偶发的解码器停顿只掉一两帧，而不是把画面冻住 */
const WAIT_TIMEOUT_MS = 300;
/** 比等待目标早超过这个时长的帧直接丢弃、不转位图：正向播放不会再回头要它们 */
const SKIP_BEHIND_US = 500_000;

/** 交给渲染层的一帧：位图已经脱离解码器缓冲，由 VideoSource 托管，渲染层不要长期持有 */
export interface DecodedFrame {
  image: ImageBitmap;
  /** 素材内的展示时间戳（微秒） */
  timestamp: number;
}

interface Waiter {
  /** 等待的目标帧时间戳 */
  frameTs: number;
  finish: () => void;
}

/**
 * 把工程里的素材引用解析成浏览器可访问的 URL。
 * - 桌面端导入素材是 `fcasset:assets/x.mp4`，走主进程注册的 framecut-media 协议；
 * - Web 端的 Vite publicDir 指向仓库根 assets/，因此 `assets/generated/x.mp4` 对应 `/generated/x.mp4`；
 * - 导入素材使用 `opfs:xxx` 引用，由 VideoSource 自己从 OPFS 读取，这里原样透传。
 */
export function resolveSourceUrl(ref: string): string {
  if (/^(https?:|blob:|data:|opfs:)/i.test(ref)) return ref;
  if (ref.startsWith('fcasset:')) {
    const encoded = ref
      .slice('fcasset:'.length)
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return `framecut-media://local/${encoded}`;
  }
  const normalized = ref.replace(/\\/g, '/').replace(/^\.?\//, '');
  if (normalized.startsWith('assets/')) return `/${normalized.slice('assets/'.length)}`;
  return `/${normalized}`;
}

export class VideoSource {
  readonly ref: string;
  status: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  error = '';
  info: { width: number; height: number; codec: string } | null = null;
  durationSec = 0;

  private samples: Mp4Sample[] = [];
  /** 按显示时间排序后的解码序号 */
  private presentation: number[] = [];
  private config: VideoDecoderConfig | null = null;
  private decoder: VideoDecoder | null = null;
  /** 微秒时间戳 -> 已解码帧（按输出顺序插入） */
  private cache = new Map<number, DecodedFrame>();
  /** 最近一次返回给渲染层的帧，回收缓存时跳过 */
  private pinnedUs = -1;
  /** 当前解码会话起始关键帧的下标（解码序）与位置（展示序） */
  private keyIndex = -1;
  private keyPos = 0;
  /** 已经喂给解码器的最后一个样本下标 */
  private fedIndex = -1;
  /** 当前会话已输出的帧数、已输出帧的最大时间戳、上一次输出时已喂入的 chunk 数 */
  private outputCount = 0;
  private outputMaxTs = -1;
  private fedAtLastOutput = 0;
  /** 学到的解码器流水线深度 */
  private pipelineDepth = INITIAL_PIPELINE_DEPTH;
  private cacheLimit = CACHE_LIMIT_MIN;
  private flushing = false;
  /** 正在转位图的帧时间戳 */
  private converting = new Set<number>();
  /** 解码会话代号：复位后旧会话迟到的位图直接丢弃 */
  private generation = 0;
  private waiter: Waiter | null = null;
  /** 串行化解码请求，避免并发操作同一个解码器 */
  private queue: Promise<unknown> = Promise.resolve();
  private loadPromise: Promise<void> | null = null;

  constructor(ref: string) {
    this.ref = ref;
  }

  /** 读取素材字节：opfs: 引用从 OPFS 读，其余用 fetch */
  private async readBytes(): Promise<ArrayBuffer> {
    if (this.ref.startsWith('opfs:')) {
      try {
        return await readOpfsFile(this.ref.slice('opfs:'.length));
      } catch {
        throw new Error(`素材文件已丢失：${this.ref}（可能清理过浏览器数据）`);
      }
    }
    const response = await fetch(this.ref);
    if (!response.ok) throw new Error(`素材读取失败：${this.ref}（HTTP ${response.status}）`);
    return response.arrayBuffer();
  }

  async load(): Promise<void> {
    if (!this.loadPromise) this.loadPromise = this.doLoad();
    return this.loadPromise;
  }

  private async doLoad(): Promise<void> {
    this.status = 'loading';
    try {
      const buffer = await this.readBytes();
      const track = await parseMp4Video(buffer);

      if (typeof VideoDecoder === 'undefined') {
        throw new Error('当前浏览器不支持 WebCodecs 的 VideoDecoder，请使用 Chrome/Edge');
      }

      const config: VideoDecoderConfig = {
        codec: track.codec,
        codedWidth: track.width,
        codedHeight: track.height,
        description: track.description,
      };
      const support = await VideoDecoder.isConfigSupported(config);
      if (!support.supported) throw new Error(`浏览器不支持解码 ${track.codec}`);

      this.samples = track.samples;
      this.presentation = track.samples
        .map((_, index) => index)
        .sort((a, b) => track.samples[a].timestamp - track.samples[b].timestamp);
      this.config = config;
      this.durationSec = track.duration;
      this.info = { width: track.width, height: track.height, codec: track.codec };
      this.updateCacheLimit();
      this.status = 'ready';
    } catch (error) {
      this.status = 'error';
      this.error = error instanceof Error ? error.message : String(error);
    }
  }

  /**
   * 取素材内 timeSec 时刻对应的帧（按展示时间戳精确命中）。
   * 返回的帧由本对象托管，渲染层应立即绘制，不要长期持有。
   */
  async frameAt(timeSec: number): Promise<DecodedFrame | null> {
    if (this.status === 'idle' || this.status === 'loading') await this.load();
    if (this.status !== 'ready') return null;

    const maxUs = Math.max(0, Math.round(this.durationSec * 1e6) - 1);
    const targetUs = Math.max(0, Math.min(maxUs, Math.round(timeSec * 1e6)));
    const pos = this.presentationPosition(targetUs);
    if (pos < 0) return null;
    const frameTs = this.samples[this.presentation[pos]].timestamp;

    const cached = this.cache.get(frameTs);
    if (cached) {
      this.pinnedUs = frameTs;
      return cached;
    }

    const run = this.queue.then(() => this.decodeTo(frameTs, pos));
    this.queue = run.catch(() => undefined);
    await run;

    const frame = this.cache.get(frameTs) ?? this.nearest(frameTs);
    if (frame) this.pinnedUs = frame.timestamp;
    return frame;
  }

  /** 解码出展示序第 pos 帧的时间戳 frameTs：必要时复位解码器并从关键帧重解 */
  private async decodeTo(frameTs: number, pos: number): Promise<void> {
    if (!this.config || this.samples.length === 0) return;
    // 排队期间目标帧可能已经被上一次等待带出来
    if (this.cache.has(frameTs)) return;

    const decodeIndex = this.presentation[pos];
    const keyIndex = this.keyframeBefore(decodeIndex);
    const decoder = this.decoder;
    const usable = decoder !== null && decoder.state === 'configured';
    // 目标帧还没输出过（还在解码器里或还没喂）→ 接着往前喂就能拿到；
    // 已经输出又被缓存淘汰的帧无法回退，只能从关键帧重解（转位图中的帧不算淘汰）；
    // 目标离已喂位置太远时不白解中间一大段，同样从关键帧重解
    const behind = frameTs <= this.outputMaxTs && !this.converting.has(frameTs);
    const tooFar = decodeIndex - this.fedIndex > MAX_JUMP_SAMPLES;
    if (!usable || behind || tooFar) this.resetDecoder(keyIndex);
    if (!this.decoder) return;

    // 目标是本会话的第 rank 个输出，喂够 rank + 深度 + 1 个 chunk 它才会出来
    const rank = pos - this.keyPos;
    this.feedCount(rank + this.pipelineDepth + 1);
    await this.waitFor(frameTs);
  }

  /** 让当前会话喂入的 chunk 数达到 count（不超过素材末尾） */
  private feedCount(count: number): void {
    const decoder = this.decoder;
    if (!decoder || decoder.state !== 'configured') return;
    const lastIndex = Math.min(this.keyIndex + count, this.samples.length) - 1;
    while (this.fedIndex < lastIndex) {
      this.fedIndex++;
      decoder.decode(this.toChunk(this.samples[this.fedIndex]));
    }
  }

  private resetDecoder(keyIndex: number): void {
    // 先换会话代号：旧会话迟到的位图一律丢弃
    this.generation++;
    try {
      this.decoder?.close();
    } catch {
      // 解码器可能已经关闭
    }
    this.decoder = null;
    if (!this.config) return;
    // 旧会话的帧很可能已经不在目标附近，清掉并释放解码器缓冲
    this.clearCache();

    const decoder = new VideoDecoder({
      output: (frame) => this.onFrame(decoder, frame),
      error: (event) => {
        this.error = event.message;
        this.resolveWaiter();
      },
    });
    decoder.configure(this.config);
    this.decoder = decoder;
    this.keyIndex = keyIndex;
    this.keyPos = this.presentationPosition(this.samples[keyIndex].timestamp);
    this.fedIndex = keyIndex - 1;
    this.outputCount = 0;
    this.outputMaxTs = -1;
    this.fedAtLastOutput = 0;
    this.flushing = false;
  }

  private toChunk(sample: Mp4Sample): EncodedVideoChunk {
    return new EncodedVideoChunk({
      type: sample.isKey ? 'key' : 'delta',
      timestamp: sample.timestamp,
      duration: sample.duration,
      data: sample.data,
    });
  }

  private onFrame(decoder: VideoDecoder, frame: VideoFrame): void {
    // 复位后旧解码器迟到的输出直接丢掉
    if (decoder !== this.decoder) {
      frame.close();
      return;
    }
    const fed = this.fedIndex - this.keyIndex + 1;
    // 只在“刚喂 1 个 chunk、解码器没有积压”时量深度：这个 chunk 逼出的这一帧是第 outputCount 个输出，
    // 解码器此时还压着 fed - outputCount - 1 帧。突发喂入后解码器还没消化完，量出来会虚高。
    if (fed - this.fedAtLastOutput === 1 && decoder.decodeQueueSize === 0) {
      const depth = fed - this.outputCount - 1;
      if (depth > this.pipelineDepth) {
        this.pipelineDepth = Math.min(depth, MAX_PIPELINE_DEPTH);
        this.updateCacheLimit();
      }
    }
    this.fedAtLastOutput = fed;
    this.outputCount++;
    const ts = frame.timestamp;
    if (ts > this.outputMaxTs) this.outputMaxTs = ts;

    // 比等待目标早很久的帧，正向播放不会再回头要：不占位图，直接释放
    if (this.waiter && ts < this.waiter.frameTs - SKIP_BEHIND_US) {
      frame.close();
      return;
    }
    // 解码器输出缓冲很小：立刻转成位图并关闭原帧
    const generation = this.generation;
    this.converting.add(ts);
    const pending = createImageBitmap(frame);
    frame.close();
    pending.then(
      (bitmap) => this.storeFrame(ts, bitmap, generation),
      () => {
        this.converting.delete(ts);
        if (this.waiter?.frameTs === ts) this.resolveWaiter();
      },
    );
  }

  private storeFrame(ts: number, bitmap: ImageBitmap, generation: number): void {
    if (generation !== this.generation) {
      bitmap.close();
      return;
    }
    this.converting.delete(ts);
    this.cache.set(ts, { image: bitmap, timestamp: ts });
    this.trimCache();
    // 输出按展示顺序进行：时间戳到达目标就结束等待；先钉住，防止后续输出把它挤出缓存。
    // 目标自己还在转位图时先不结束，免得拿到别的帧
    if (this.waiter && ts >= this.waiter.frameTs && !this.converting.has(this.waiter.frameTs)) {
      this.pinnedUs = ts;
      this.resolveWaiter();
    }
  }

  private waitFor(frameTs: number): Promise<void> {
    if (this.cache.has(frameTs)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      let timer = 0;
      let refill = 0;
      const finish = (): void => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        window.clearInterval(refill);
        if (this.waiter?.finish === finish) this.waiter = null;
        resolve();
      };
      timer = window.setTimeout(finish, WAIT_TIMEOUT_MS);
      // 解码器压着目标帧没吐：小步续喂，喂到它吐为止
      refill = window.setInterval(() => this.refill(), REFILL_INTERVAL_MS);
      this.waiter = { frameTs, finish };
    });
  }

  /** 等待期间的续喂：解码器没有积压时每次多喂一个 chunk */
  private refill(): void {
    const decoder = this.decoder;
    if (!decoder || decoder.state !== 'configured' || decoder.decodeQueueSize > 0) return;
    if (this.fedIndex >= this.samples.length - 1) {
      // 素材末尾没有更多 chunk 可喂：flush 让解码器把压着的尾帧全部吐出来
      if (!this.flushing) {
        this.flushing = true;
        decoder
          .flush()
          .catch(() => undefined)
          .finally(() => {
            this.flushing = false;
          });
      }
      return;
    }
    this.feedCount(this.fedIndex - this.keyIndex + 2);
  }

  private resolveWaiter(): void {
    this.waiter?.finish();
  }

  /** 目标时间点对应的展示序号（最后一个 timestamp <= 目标） */
  private presentationPosition(targetUs: number): number {
    let lo = 0;
    let hi = this.presentation.length - 1;
    if (hi < 0) return -1;
    if (this.samples[this.presentation[0]].timestamp > targetUs) return 0;

    let answer = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.samples[this.presentation[mid]].timestamp <= targetUs) {
        answer = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return answer;
  }

  /** 在解码顺序上向前找最近的关键帧 */
  private keyframeBefore(decodeIndex: number): number {
    for (let i = Math.min(decodeIndex, this.samples.length - 1); i >= 0; i--) {
      if (this.samples[i].isKey) return i;
    }
    return 0;
  }

  /** 目标之前最近的一帧（解不出精确帧时的兜底） */
  private nearest(frameTs: number): DecodedFrame | null {
    let best: DecodedFrame | null = null;
    let bestTs = -1;
    let minFrame: DecodedFrame | null = null;
    let minTs = -1;
    for (const frame of this.cache.values()) {
      if (frame.timestamp <= frameTs && frame.timestamp > bestTs) {
        bestTs = frame.timestamp;
        best = frame;
      }
      if (minTs < 0 || frame.timestamp < minTs) {
        minTs = frame.timestamp;
        minFrame = frame;
      }
    }
    return best ?? minFrame;
  }

  /** 缓存上限：装得下一个 GOP 末尾的突发输出，同时受像素预算约束 */
  private updateCacheLimit(): void {
    const pixels = this.info ? this.info.width * this.info.height : 0;
    const budget = pixels > 0 ? Math.max(CACHE_LIMIT_MIN, Math.floor(CACHE_PIXEL_BUDGET / pixels)) : CACHE_LIMIT_MIN;
    this.cacheLimit = Math.min(Math.max(this.pipelineDepth + CACHE_MARGIN, CACHE_LIMIT_MIN), budget);
  }

  private trimCache(): void {
    if (this.cache.size <= this.cacheLimit) return;
    // 按插入（输出）顺序淘汰最旧的帧。
    // 不能按时间戳排序：向后跳转后，缓存里的旧帧时间戳更大，会把刚解码的新帧误删。
    for (const [key, frame] of this.cache) {
      if (this.cache.size <= this.cacheLimit) break;
      if (key === this.pinnedUs) continue;
      this.cache.delete(key);
      frame.image.close();
    }
  }

  /** 关闭并清空缓存（复位解码器时，旧 GOP 的帧已经没有复用价值） */
  private clearCache(): void {
    for (const frame of this.cache.values()) frame.image.close();
    this.cache.clear();
    this.pinnedUs = -1;
  }

  dispose(): void {
    this.generation++;
    try {
      this.decoder?.close();
    } catch {
      // 忽略
    }
    this.decoder = null;
    this.clearCache();
    this.waiter = null;
  }
}
