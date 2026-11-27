import MP4Box from 'mp4box';
import { fmtBytes, fmtMs, heapMB, logTo, renderStats } from '../ui';

const mp4box: any = MP4Box;
const DataStream: any = (mp4box as any).DataStream;

interface VideoTrackInfo {
  id: number;
  codec: string;
  timescale: number;
  nb_samples: number;
  duration: number;
  video: { width: number; height: number };
}

/**
 * mp4box 解析整个文件，返回 moov 中的视频轨信息。
 * 这一步只读元数据，不解码。
 */
function parseInfo(buffer: ArrayBuffer): VideoTrackInfo {
  const file = mp4box.createFile();
  let info: any = null;
  file.onReady = (i: any) => {
    info = i;
  };
  (buffer as any).fileStart = 0;
  file.appendBuffer(buffer);
  file.flush();
  if (!info) throw new Error('无法解析 MP4（可能不是 mp4/mov 或文件损坏）');
  const track = info.videoTracks?.[0];
  if (!track) throw new Error('文件里没有视频轨');
  return track as VideoTrackInfo;
}

/**
 * 从 stsd 里取出 avcC / hvcC / vpcC，WebCodecs 需要它作为 description。
 * 优先直接从原始文件切片（box 负载就是 description），避免依赖 mp4box 内部写法差异。
 */
function extractDescription(buffer: ArrayBuffer, trackId: number): Uint8Array | undefined {
  const file = mp4box.createFile();
  (buffer as any).fileStart = 0;
  file.appendBuffer(buffer);
  file.flush();
  const trak: any = file.getTrackById(trackId);
  const stsd = trak?.mdia?.minf?.stbl?.stsd ?? trak?.stsd;
  const entry = stsd?.entries?.[0];
  const box: any = entry?.avcC ?? entry?.hvcC ?? entry?.vpcC;
  if (!box) return undefined;

  const hdr = box.hdr_size ?? 8;
  if (typeof box.start === 'number' && typeof box.size === 'number') {
    const start = box.start + hdr;
    const end = box.start + box.size;
    if (end > start && end <= buffer.byteLength) {
      return new Uint8Array(buffer.slice(start, end));
    }
  }

  // 兜底：让 mp4box 自己序列化，再掐掉 8 字节 box header
  if (typeof box.write === 'function' && DataStream) {
    const stream = new DataStream(undefined, 0, DataStream.BIG_ENDIAN);
    box.write(stream);
    return new Uint8Array(stream.buffer.slice(hdr));
  }
  return undefined;
}

/**
 * 第二遍解析：把样本（samples）抽出来。
 * 使用流式 API，在 onReady 里注册抽取再 append，避免样本丢失。
 */
async function extractSamples(buffer: ArrayBuffer, trackId: number): Promise<any[]> {
  const file = mp4box.createFile();
  const samples: any[] = [];
  file.onReady = () => {
    file.setExtractionOptions(trackId, null, { nbSamples: 500 });
    file.start();
  };
  file.onSamples = (_id: number, _user: any, list: any[]) => {
    for (const s of list) samples.push(s);
  };
  (buffer as any).fileStart = 0;
  file.appendBuffer(buffer);
  file.flush();

  // 样本回调是异步的，等到数量稳定为止
  let previous = -1;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 25));
    if (samples.length > 0 && samples.length === previous) break;
    previous = samples.length;
  }
  return samples;
}

function chunkFromSample(sample: any): EncodedVideoChunk {
  return new EncodedVideoChunk({
    type: sample.is_sync ? 'key' : 'delta',
    timestamp: Math.round((sample.cts * 1e6) / sample.timescale),
    duration: Math.round((sample.duration * 1e6) / sample.timescale),
    data: sample.data,
  });
}

export function initDecode(): void {
  const fileInput = document.querySelector<HTMLInputElement>('#decode-file')!;
  const pickBtn = document.querySelector<HTMLButtonElement>('#decode-pick')!;
  const sampleBtn = document.querySelector<HTMLButtonElement>('#decode-sample')!;
  const sample4kBtn = document.querySelector<HTMLButtonElement>('#decode-sample-4k')!;
  const canvas = document.querySelector<HTMLCanvasElement>('#decode-canvas')!;
  const hint = document.querySelector<HTMLElement>('#decode-hint')!;
  const statsEl = document.querySelector<HTMLElement>('#decode-stats')!;
  const logEl = document.querySelector<HTMLElement>('#decode-log')!;

  let busy = false;

  async function loadSample(path: string): Promise<File> {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`读取示例失败：${path}（先执行 pnpm assets 生成素材）`);
    const blob = await res.blob();
    return new File([blob], path.split('/').pop() ?? 'sample.mp4', { type: 'video/mp4' });
  }

  async function run(file: File): Promise<void> {
    if (busy) return;
    busy = true;
    pickBtn.disabled = sampleBtn.disabled = sample4kBtn.disabled = true;
    logEl.innerHTML = '';
    statsEl.innerHTML = '';
    hint.style.display = 'none';
    renderStats(statsEl, [['状态', '读取文件…']]);

    try {
      logTo(logEl, `读取 ${file.name}（${fmtBytes(file.size)}）`);
      const buffer = await file.arrayBuffer();

      const t0 = performance.now();
      const track = parseInfo(buffer);
      const infoMs = performance.now() - t0;
      logTo(logEl, `解析成功：${track.codec} ${track.video.width}×${track.video.height}`);

      const samples = await extractSamples(buffer, track.id);
      logTo(logEl, `抽取样本 ${samples.length} 个 / 轨道共 ${track.nb_samples} 个`);
      if (samples.length === 0) throw new Error('没有抽到样本，可能是不支持的封装格式');

      const description = extractDescription(buffer, track.id);
      if (!description) logTo(logEl, '未取到 avcC，尝试直接配置解码器', 'err');

      const config: VideoDecoderConfig = {
        codec: track.codec,
        codedWidth: track.video.width,
        codedHeight: track.video.height,
        description,
      };

      const support = await VideoDecoder.isConfigSupported(config);
      if (!support.supported) throw new Error(`当前浏览器不支持解码 ${track.codec}`);

      canvas.width = track.video.width;
      canvas.height = track.video.height;
      const ctx = canvas.getContext('2d')!;

      // 只解码前 5 秒，避免 4K 长片把内存打满
      const maxFrames = Math.min(150, samples.length);
      let decoded = 0;
      let firstFrameMs = 0;
      let decodeError: Error | null = null;
      const decodeStart = performance.now();

      const decoder = new VideoDecoder({
        output: (frame) => {
          if (!firstFrameMs) firstFrameMs = performance.now() - decodeStart;
          ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
          frame.close();
          decoded++;
        },
        error: (e) => {
          decodeError = e as Error;
        },
      });
      decoder.configure(config);

      for (let i = 0; i < maxFrames; i++) {
        decoder.decode(chunkFromSample(samples[i]));
      }
      await decoder.flush();
      decoder.close();
      if (decodeError) throw decodeError;

      const decodeMs = performance.now() - decodeStart;
      const fps = decoded / (decodeMs / 1000);

      // 随机定位：从目标时间点之前最近的关键帧开始解码，测首帧延迟
      const targetSec = Math.min(3, (track.duration / track.timescale) * 0.6);
      const seekStart = performance.now();
      let seekFirstMs = 0;
      let seekFrames = 0;
      let seekDone: (() => void) | null = null;
      const seekFirst = new Promise<void>((resolve) => {
        seekDone = resolve;
      });
      const seekDecoder = new VideoDecoder({
        output: (frame) => {
          if (!seekFirstMs) seekFirstMs = performance.now() - seekStart;
          seekFrames++;
          frame.close();
          if (seekFrames >= 3) seekDone?.();
        },
        error: () => seekDone?.(),
      });
      seekDecoder.configure(config);
      let keyIndex = samples.findIndex(
        (s) => s.is_sync && s.cts / s.timescale >= targetSec,
      );
      if (keyIndex < 0) {
        for (let i = samples.length - 1; i >= 0; i--) {
          if (samples[i].is_sync) {
            keyIndex = i;
            break;
          }
        }
      }
      if (keyIndex < 0) keyIndex = 0;
      for (let i = keyIndex; i < Math.min(keyIndex + 90, samples.length); i++) {
        seekDecoder.decode(chunkFromSample(samples[i]));
      }
      await Promise.race([seekFirst, new Promise((r) => setTimeout(r, 2500))]);
      try {
        seekDecoder.close();
      } catch {
        /* 已关闭 */
      }

      const seekMs = performance.now() - seekStart;
      const mediaDuration = track.duration / track.timescale;

      renderStats(statsEl, [
        ['文件大小', fmtBytes(file.size)],
        ['编码', track.codec],
        ['分辨率', `${track.video.width} × ${track.video.height}`],
        ['时长', `${mediaDuration.toFixed(2)} s`],
        ['轨道样本数', track.nb_samples],
        ['解封装耗时', fmtMs(infoMs)],
        ['已解码帧数', decoded],
        ['解码总耗时', fmtMs(decodeMs)],
        ['解码帧率', `${fps.toFixed(1)} fps`],
        ['首帧耗时', fmtMs(firstFrameMs)],
        [`随机定位到 ${targetSec.toFixed(1)}s`, fmtMs(seekFirstMs || seekMs)],
        ['JS 堆占用', heapMB()],
      ]);

      logTo(logEl, `解码完成：${decoded} 帧，平均 ${fps.toFixed(1)} fps`, 'ok');
      logTo(logEl, `随机定位首帧 ${(seekFirstMs || seekMs).toFixed(0)} ms`, 'ok');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      renderStats(statsEl, [['状态', '失败']]);
      logTo(logEl, message, 'err');
    } finally {
      busy = false;
      pickBtn.disabled = sampleBtn.disabled = sample4kBtn.disabled = false;
    }
  }

  pickBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) void run(file);
    fileInput.value = '';
  });
  sampleBtn.addEventListener('click', async () => {
    try {
      void run(await loadSample('/generated/test-1080p.mp4'));
    } catch (error) {
      logTo(logEl, (error as Error).message, 'err');
    }
  });
  sample4kBtn.addEventListener('click', async () => {
    try {
      void run(await loadSample('/generated/test-4k.mp4'));
    } catch (error) {
      logTo(logEl, (error as Error).message, 'err');
    }
  });
}