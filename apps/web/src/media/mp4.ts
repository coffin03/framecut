/**
 * MP4 解封装：用 mp4box.js 抽出视频轨的样本与解码配置。
 *
 * 与 apps/web-spike 的验证实现保持一致：
 * 1. avcC/hvcC 直接从原始文件切片，避免依赖 mp4box 内部的序列化差异；
 * 2. 样本按解码顺序返回（含 B 帧时展示顺序可能与解码顺序不同）；
 * 3. 时间戳统一转成以首个样本为 0 的微秒数，方便和 WebCodecs 对齐。
 */
import MP4Box from 'mp4box';

const mp4box: any = MP4Box as unknown;

export interface Mp4Sample {
  /** 显示时间戳（微秒，已归零） */
  timestamp: number;
  /** 帧时长（微秒） */
  duration: number;
  /** 是否为关键帧 */
  isKey: boolean;
  /** 压缩数据 */
  data: Uint8Array;
}

export interface Mp4VideoTrack {
  codec: string;
  width: number;
  height: number;
  /** 素材时长（秒） */
  duration: number;
  /** 解码顺序的样本列表 */
  samples: Mp4Sample[];
  description?: Uint8Array;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 从 stsd 里取出 avcC / hvcC / vpcC，WebCodecs 需要它作为 description。
 * 优先直接从原始文件切片（box 负载就是 description）。
 */
function extractDescription(buffer: ArrayBuffer, trackId: number): Uint8Array | undefined {
  const file = mp4box.createFile();
  (buffer as any).fileStart = 0;
  file.appendBuffer(buffer);
  file.flush();
  const trak: any = file.getTrackById(trackId);
  const stsd = trak?.mdia?.minf?.stbl?.stsd ?? trak?.stsd;
  const box: any = stsd?.entries?.[0]?.avcC ?? stsd?.entries?.[0]?.hvcC ?? stsd?.entries?.[0]?.vpcC;
  if (!box) return undefined;

  const hdr = box.hdr_size ?? 8;
  if (typeof box.start === 'number' && typeof box.size === 'number') {
    const start = box.start + hdr;
    const end = box.start + box.size;
    if (end > start && end <= buffer.byteLength) {
      return new Uint8Array(buffer.slice(start, end));
    }
  }

  // 兜底：让 mp4box 自己序列化，再掐掉 box header
  const DataStream: any = mp4box.DataStream;
  if (typeof box.write === 'function' && DataStream) {
    const stream = new DataStream(undefined, 0, DataStream.BIG_ENDIAN);
    box.write(stream);
    return new Uint8Array(stream.buffer.slice(hdr));
  }
  return undefined;
}

/** 解析整个 MP4，返回首个视频轨的信息与全部样本 */
export async function parseMp4Video(buffer: ArrayBuffer): Promise<Mp4VideoTrack> {
  const file = mp4box.createFile();
  const rawSamples: any[] = [];
  let info: any = null;

  file.onReady = (i: any) => {
    info = i;
    const track = i.videoTracks?.[0];
    if (!track) return;
    // 关键：必须在 ready 之后再 append，样本才不会丢
    file.setExtractionOptions(track.id, null, { nbSamples: 500 });
    file.start();
  };
  file.onSamples = (_id: number, _user: any, list: any[]) => {
    for (const sample of list) rawSamples.push(sample);
  };

  (buffer as any).fileStart = 0;
  file.appendBuffer(buffer);
  file.flush();

  if (!info) throw new Error('无法解析 MP4（可能不是 mp4/mov 或文件损坏）');
  const track = info.videoTracks?.[0];
  if (!track) throw new Error('文件里没有视频轨');

  // 样本回调是异步的，等到数量稳定（或达到轨道总数）为止
  let previous = -1;
  for (let i = 0; i < 80; i++) {
    if (rawSamples.length >= track.nb_samples) break;
    await sleep(20);
    if (rawSamples.length > 0 && rawSamples.length === previous) break;
    previous = rawSamples.length;
  }
  if (rawSamples.length === 0) throw new Error('没有抽到样本，可能是不支持的封装格式');

  const timescale = track.timescale || 1;
  const baseCts = rawSamples[0].cts;
  const samples: Mp4Sample[] = rawSamples.map((s) => {
    // 以样本自带的 timescale 为准，避免和轨道 timescale 不一致时时间戳错位
    const scale = s.timescale || timescale;
    return {
      timestamp: Math.round(((s.cts - baseCts) * 1e6) / scale),
      duration: Math.round((s.duration * 1e6) / scale),
      isKey: Boolean(s.is_sync),
      data: new Uint8Array(s.data),
    };
  });

  const last = samples[samples.length - 1];
  const mediaDuration = last ? (last.timestamp + last.duration) / 1e6 : track.duration / timescale;

  return {
    codec: track.codec,
    width: track.video?.width ?? track.track_width ?? 0,
    height: track.video?.height ?? track.track_height ?? 0,
    duration: mediaDuration,
    samples,
    description: extractDescription(buffer, track.id),
  };
}