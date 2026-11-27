/**
 * 工程导出：直接从工程 JSON 求值，逐帧合成后编码成 MP4。
 *
 * 管线与预览一致：
 * 1. `layersAt` 求出每帧图层，`VideoSource` 取到素材帧，`drawComposite` 合成；
 * 2. `VideoEncoder` 编 H.264，`AudioEncoder` 编 AAC，`mp4-muxer` 封装；
 * 3. 音频按时间线从素材音轨解码、混音，应用片段音量与淡入淡出。
 *
 * 导出是串行逐帧的，帧号 -> 时间 -> 图层 -> 编码，保证输出时间轴与工程完全对齐。
 */
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { layersAt, sampleKeyframes, totalDuration, type Project } from '@framecut/core';
import { readOpfsFile } from '../media/opfs';
import { VideoSource, resolveSourceUrl } from '../media/videoSource';
import { drawComposite } from '../preview/compositor';

const AVC_CANDIDATES = ['avc1.640033', 'avc1.640028', 'avc1.42001f'];
export const SAMPLE_RATE = 48000;
export const CHANNELS = 2;
const AUDIO_CHUNK_FRAMES = 1024;
/** 视频编码占进度的前 80%，音频占后 18%，封装占最后 2% */
const VIDEO_SHARE = 0.8;
const AUDIO_SHARE = 0.18;

export interface ExportProgress {
  /** 0 ~ 1 */
  progress: number;
  stage: 'video' | 'audio' | 'finalize';
  /** 已处理的视频帧数 */
  frame: number;
  frameCount: number;
}

export interface ExportResult {
  blob: Blob;
  width: number;
  height: number;
  duration: number;
  frameCount: number;
  codec: string;
  hasAudio: boolean;
}

export interface ExportOptions {
  onProgress?: (progress: ExportProgress) => void;
  /** 输出高度；不给则用工程分辨率，指定时等比缩放（宽度按工程宽高比换算） */
  height?: number;
  /** 视频码率（bps）；不给则按分辨率自动计算 */
  bitrate?: number;
  /** 输出帧率；不给则跟随工程 */
  fps?: number;
  /** 取消信号：长循环里检查，取消时尽快退出 */
  signal?: AbortSignal;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('导出已取消', 'AbortError');
}

/**
 * 把工程等比缩放到目标高度。
 * 变换的 x / y 与关键帧坐标都是绝对像素，必须一起缩放；
 * 字号、模糊半径等由合成器按 height / 1080 自动换算，无需处理。
 */
export function scaleProjectToHeight(project: Project, targetHeight: number): Project {
  if (!targetHeight || targetHeight === project.height) return project;
  const ratio = targetHeight / project.height;
  const height = Math.max(2, Math.round(targetHeight / 2) * 2);
  const width = Math.max(2, Math.round((project.width * ratio) / 2) * 2);
  const tracks = project.tracks.map((track) => ({
    ...track,
    clips: track.clips.map((clip) => ({
      ...clip,
      transform: {
        ...clip.transform,
        x: clip.transform.x * ratio,
        y: clip.transform.y * ratio,
      },
      keyframes: clip.keyframes.map((keyframe) =>
        keyframe.property === 'x' || keyframe.property === 'y'
          ? { ...keyframe, value: keyframe.value * ratio }
          : keyframe,
      ),
    })),
  }));
  return { ...project, width, height, tracks };
}

async function pickVideoConfig(
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<VideoEncoderConfig> {
  for (const codec of AVC_CANDIDATES) {
    const config: VideoEncoderConfig = {
      codec,
      width,
      height,
      framerate: fps,
      bitrate,
      latencyMode: 'quality',
    };
    const support = await VideoEncoder.isConfigSupported(config);
    if (support.supported) return config;
  }
  throw new Error('当前浏览器没有可用的 H.264 编码器');
}

/** 读取素材原始字节：opfs: 从浏览器存储读，其余走 fetch */
async function readSourceBytes(ref: string): Promise<ArrayBuffer> {
  if (ref.startsWith('opfs:')) return readOpfsFile(ref.slice('opfs:'.length));
  const response = await fetch(resolveSourceUrl(ref));
  if (!response.ok) throw new Error(`读取素材失败（HTTP ${response.status}）`);
  return response.arrayBuffer();
}

interface AudioClipSource {
  ref: string;
  buffer: AudioBuffer;
}

/**
 * 把时间线上所有带音频的片段混成一条 48kHz 立体声 PCM。
 * 单个素材解码失败（没有音轨等）时跳过对应片段，不影响视频导出。
 */
export async function mixAudio(
  project: Project,
  duration: number,
  report: (progress: number) => void,
  signal?: AbortSignal,
): Promise<{ left: Float32Array; right: Float32Array } | null> {
  const clips: { clip: Project['tracks'][number]['clips'][number]; trackMuted: boolean }[] = [];
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.source.kind === 'image' || clip.source.kind === 'text') continue;
      if (track.muted || clip.volume <= 0) continue;
      clips.push({ clip, trackMuted: track.muted });
    }
  }
  if (clips.length === 0) return null;

  const decodeContext = new OfflineAudioContext(CHANNELS, 1, SAMPLE_RATE);
  const decoded = new Map<string, AudioBuffer | null>();
  const sources = new Map<string, AudioClipSource>();

  for (let i = 0; i < clips.length; i++) {
    throwIfAborted(signal);
    const ref = clips[i].clip.source.ref;
    if (!decoded.has(ref)) {
      let buffer: AudioBuffer | null = null;
      try {
        buffer = await decodeContext.decodeAudioData(await readSourceBytes(ref));
      } catch {
        buffer = null;
      }
      decoded.set(ref, buffer);
    }
    const buffer = decoded.get(ref);
    if (buffer) sources.set(ref, { ref, buffer });
    report(((i + 1) / clips.length) * 0.4);
  }

  if (sources.size === 0) return null;

  const totalFrames = Math.max(1, Math.ceil(duration * SAMPLE_RATE));
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);

  const usable = clips.filter(({ clip }) => sources.has(clip.source.ref));
  for (let index = 0; index < usable.length; index++) {
    throwIfAborted(signal);
    const { clip } = usable[index];
    const source = sources.get(clip.source.ref)!;
    const buffer = source.buffer;
    const startFrame = Math.max(0, Math.round(clip.start * SAMPLE_RATE));
    const endFrame = Math.min(totalFrames, Math.round((clip.start + clip.duration) * SAMPLE_RATE));
    const clipEnd = clip.start + clip.duration;
    const rate = buffer.sampleRate;
    const leftChannel = buffer.getChannelData(0);
    const rightChannel = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : leftChannel;
    // 音量关键帧：每 VOLUME_STEP 个采样点求值一次、中间线性过渡，避免逐采样点筛选关键帧
    const hasVolumeKeys = clip.keyframes.some((keyframe) => keyframe.property === 'volume');
    const VOLUME_STEP = 256;
    let volumeA = clip.volume;
    let volumeB = clip.volume;

    for (let frame = startFrame; frame < endFrame; frame++) {
      const time = frame / SAMPLE_RATE;
      // 与视频一致：局部时间 = 片段内进度 × 倍速 + 入点
      const local = (time - clip.start) * clip.speed + clip.in;
      const position = local * rate;
      if (position < 0 || position >= buffer.length - 1) continue;
      const base = Math.floor(position);
      const frac = position - base;

      let volume = clip.volume;
      if (hasVolumeKeys) {
        const offset = frame - startFrame;
        if (offset % VOLUME_STEP === 0) {
          volumeA = sampleKeyframes(clip, 'volume', time - clip.start) ?? clip.volume;
          volumeB =
            sampleKeyframes(clip, 'volume', time - clip.start + VOLUME_STEP / SAMPLE_RATE) ?? clip.volume;
        }
        volume = volumeA + (volumeB - volumeA) * ((offset % VOLUME_STEP) / VOLUME_STEP);
      }
      let gain = volume;
      if (clip.fadeIn > 0) gain *= Math.min(1, (time - clip.start) / clip.fadeIn);
      if (clip.fadeOut > 0) gain *= Math.min(1, (clipEnd - time) / clip.fadeOut);

      const l = leftChannel[base] + (leftChannel[base + 1] - leftChannel[base]) * frac;
      const r = rightChannel[base] + (rightChannel[base + 1] - rightChannel[base]) * frac;
      left[frame] += l * gain;
      right[frame] += r * gain;
    }
    report(0.4 + ((index + 1) / usable.length) * 0.5);
  }

  // 多轨叠加可能超过 0dB，做一次软削波避免爆音
  for (let i = 0; i < totalFrames; i++) {
    left[i] = Math.max(-1, Math.min(1, left[i]));
    right[i] = Math.max(-1, Math.min(1, right[i]));
  }
  report(1);
  return { left, right };
}

export async function exportProjectToMp4(
  project: Project,
  options: ExportOptions = {},
): Promise<ExportResult> {
  const report = options.onProgress ?? (() => undefined);
  const duration = totalDuration(project);
  if (duration <= 0) throw new Error('工程里没有可导出的片段');
  if (typeof VideoEncoder === 'undefined') {
    throw new Error('当前浏览器不支持 WebCodecs 编码，请使用 Chrome / Edge');
  }
  throwIfAborted(options.signal);

  // 输出分辨率可以低于工程分辨率：等比缩放整条时间线后再合成
  const output = options.height ? scaleProjectToHeight(project, options.height) : project;
  const { width, height } = output;
  // 帧率可以低于工程帧率：按输出帧率采样时间线，关键帧仍然按时间求值
  const fps = options.fps ?? output.fps;
  const frameCount = Math.max(1, Math.round(duration * fps));
  const bitrate =
    options.bitrate ??
    Math.min(24_000_000, Math.max(2_000_000, Math.round(width * height * fps * 0.12)));
  const videoConfig = await pickVideoConfig(width, height, fps, bitrate);

  let audioConfig: AudioEncoderConfig | null = {
    codec: 'mp4a.40.2',
    sampleRate: SAMPLE_RATE,
    numberOfChannels: CHANNELS,
    bitrate: 128000,
  };
  if (typeof AudioEncoder === 'undefined') {
    audioConfig = null;
  } else {
    const support = await AudioEncoder.isConfigSupported(audioConfig);
    if (!support.supported) audioConfig = null;
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width, height },
    audio: audioConfig
      ? { codec: 'aac', numberOfChannels: CHANNELS, sampleRate: SAMPLE_RATE }
      : undefined,
    fastStart: 'in-memory',
  });

  let encodeError: Error | null = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (error) => {
      encodeError = error as Error;
    },
  });
  videoEncoder.configure(videoConfig);

  const canvas: OffscreenCanvas | HTMLCanvasElement =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement('canvas'), { width, height });

  const sources = new Map<string, VideoSource>();
  const getSource = (ref: string): VideoSource => {
    let source = sources.get(ref);
    if (!source) {
      source = new VideoSource(resolveSourceUrl(ref));
      sources.set(ref, source);
    }
    return source;
  };

  const keyInterval = Math.max(1, Math.round(fps));
  try {
    for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
      throwIfAborted(options.signal);
      const time = frameIndex / fps;
      const layers = layersAt(output, time);
      const frames = await Promise.all(
        layers.map(async (layer) => {
          // 文字 / 贴纸由合成器现场绘制，不需要素材帧
          if (layer.clip.text) return null;
          try {
            return await getSource(layer.clip.source.ref).frameAt(layer.sourceTime);
          } catch {
            return null;
          }
        }),
      );

      drawComposite(canvas, output, layers, frames);
      const frame = new VideoFrame(canvas, {
        timestamp: Math.round((frameIndex * 1e6) / fps),
        duration: Math.round(1e6 / fps),
      });
      videoEncoder.encode(frame, { keyFrame: frameIndex % keyInterval === 0 });
      frame.close();

      // 编码队列过长时让出主线程，避免一次性堆积导致内存暴涨
      if (videoEncoder.encodeQueueSize > 6) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      report({
        progress: VIDEO_SHARE * ((frameIndex + 1) / frameCount),
        stage: 'video',
        frame: frameIndex + 1,
        frameCount,
      });
      if (encodeError) throw encodeError;
    }

    await videoEncoder.flush();
    if (encodeError) throw encodeError;

    let hasAudio = false;
    if (audioConfig) {
      const mixed = await mixAudio(
        output,
        duration,
        (progress) => {
          report({
            progress: VIDEO_SHARE + progress * 0.4 * AUDIO_SHARE,
            stage: 'audio',
            frame: frameCount,
            frameCount,
          });
        },
        options.signal,
      );

      if (mixed) {
        hasAudio = true;
        let audioError: Error | null = null;
        const audioEncoder = new AudioEncoder({
          output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
          error: (error) => {
            audioError = error as Error;
          },
        });
        audioEncoder.configure(audioConfig);

        const total = mixed.left.length;
        for (let offset = 0; offset < total; offset += AUDIO_CHUNK_FRAMES) {
          throwIfAborted(options.signal);
          const frames = Math.min(AUDIO_CHUNK_FRAMES, total - offset);
          // f32-planar：先左声道再右声道
          const data = new Float32Array(frames * CHANNELS);
          data.set(mixed.left.subarray(offset, offset + frames), 0);
          data.set(mixed.right.subarray(offset, offset + frames), frames);
          const audioData = new AudioData({
            format: 'f32-planar',
            sampleRate: SAMPLE_RATE,
            numberOfFrames: frames,
            numberOfChannels: CHANNELS,
            timestamp: Math.round((offset * 1e6) / SAMPLE_RATE),
            data,
          });
          audioEncoder.encode(audioData);
          audioData.close();
          if (audioError) throw audioError;
          report({
            progress:
              VIDEO_SHARE + AUDIO_SHARE * 0.4 + AUDIO_SHARE * 0.6 * ((offset + frames) / total),
            stage: 'audio',
            frame: frameCount,
            frameCount,
          });
        }
        await audioEncoder.flush();
        if (audioError) throw audioError;
      }
    }

    muxer.finalize();
    report({ progress: 1, stage: 'finalize', frame: frameCount, frameCount });
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    return {
      blob,
      width,
      height,
      duration,
      frameCount,
      codec: videoConfig.codec,
      hasAudio,
    };
  } finally {
    for (const source of sources.values()) source.dispose();
    // 取消 / 异常时关闭编码器，避免硬件编码会话泄漏
    if (videoEncoder.state !== 'closed') videoEncoder.close();
  }
}