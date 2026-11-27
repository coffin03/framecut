/**
 * 桌面端导出：渲染进程逐帧合成后把 RGBA 交给 Electron 主进程，
 * 由主进程用 FFmpeg 编码并封装，音轨先混成 WAV 一起交给 FFmpeg。
 *
 * 与 Web 导出共用 layersAt / drawComposite / mixAudio，
 * 区别只是把 VideoEncoder/AudioEncoder + mp4-muxer 换成了本机 FFmpeg。
 */
import { layersAt, totalDuration, type Project } from '@framecut/core';
import { VideoSource, resolveSourceUrl } from '../media/videoSource';
import { drawComposite } from '../preview/compositor';
import { CHANNELS, SAMPLE_RATE, mixAudio, scaleProjectToHeight, type ExportOptions, type ExportProgress } from './exporter';

/** 桌面端导出参数：在 Web 导出参数之上加了编码 / 目录 / 文件名 / 是否单独出音频 */
export interface DesktopExportOptions extends ExportOptions {
  /** 视频编码，默认 H.264 */
  codec?: 'h264' | 'h265';
  /** 输出目录；不给则用系统下载目录 */
  directory?: string;
  /** 输出文件名（不含扩展名）；不给则用工程名 */
  fileName?: string;
  /** 是否导出视频；关掉就只导出音频文件 */
  video?: boolean;
  /** 是否把混好的音轨另存为 MP3 */
  audioFile?: boolean;
  /** 封面图（JPEG dataURL），桌面端会作为附加封面流写进 MP4 */
  cover?: string;
}

export interface DesktopExportResult {
  output: string;
  size: number;
  elapsedMs: number;
  width: number;
  height: number;
  hasAudio: boolean;
  /** 另存的 MP3 路径（勾选了音频导出且工程有声音时才有） */
  audioOutput?: string;
}

export function hasDesktopBridge(): boolean {
  return typeof window !== 'undefined' && window.framecut?.isElectron === true;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

/** 把混好的双声道 Float32 PCM 编成 16bit WAV，交给 FFmpeg 当第二路输入 */
function encodeWav(left: Float32Array, right: Float32Array): ArrayBuffer {
  const frames = Math.min(left.length, right.length);
  const dataBytes = frames * CHANNELS * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, CHANNELS, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * CHANNELS * 2, true);
  view.setUint16(32, CHANNELS * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    view.setInt16(offset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    offset += 4;
  }
  return buffer;
}

export async function exportProjectWithDesktop(
  project: Project,
  options: DesktopExportOptions = {},
): Promise<DesktopExportResult> {
  const bridge = window.framecut;
  if (!bridge) throw new Error('未检测到 Electron 桌面环境');
  const report = options.onProgress ?? (() => undefined);

  const duration = totalDuration(project);
  if (duration <= 0) throw new Error('工程里没有可导出的片段');
  if (options.signal?.aborted) throw new DOMException('导出已取消', 'AbortError');

  // 输出分辨率可以低于工程分辨率：等比缩放后再交给 FFmpeg；帧率同样可以单独指定
  const output = options.height ? scaleProjectToHeight(project, options.height) : project;
  const { width, height } = output;
  const fps = options.fps ?? output.fps;
  const frameCount = Math.max(1, Math.round(duration * fps));
  const wantVideo = options.video !== false;

  const prepared = await bridge.exportPrepare({
    width,
    height,
    fps,
    // 输出时长按帧数反算：主进程用它给 FFmpeg -t 收尾（-shortest 会被封面单帧截断）
    duration: frameCount / fps,
    name: project.name,
    directory: options.directory,
    fileName: options.fileName,
    codec: options.codec,
    bitrate: options.bitrate,
    cover: options.cover,
  });
  if (!prepared.ok || !prepared.id) throw new Error(prepared.error || '无法创建桌面导出任务');
  const id = prepared.id;

  const sources = new Map<string, VideoSource>();
  const getSource = (ref: string): VideoSource => {
    let source = sources.get(ref);
    if (!source) {
      source = new VideoSource(resolveSourceUrl(ref));
      sources.set(ref, source);
    }
    return source;
  };

  try {
    let hasAudio = false;
    const mixed = await mixAudio(
      output,
      duration,
      (progress) => report({ progress: progress * 0.08, stage: 'audio', frame: 0, frameCount }),
      options.signal,
    );
    if (mixed) {
      const audioResult = await bridge.exportAudio({ id, wav: encodeWav(mixed.left, mixed.right) });
      if (!audioResult.ok) throw new Error(audioResult.error || '音频写入失败');
      hasAudio = true;
    }

    // 只要音频：混音结果直接交给主进程转成 MP3，不用再逐帧合成
    if (!wantVideo) {
      if (!hasAudio) throw new Error('工程里没有可导出的音频');
      const audioResult = await bridge.exportAudioFile(id);
      if (!audioResult.ok || !audioResult.output) throw new Error(audioResult.error || '生成音频文件失败');
      await bridge.exportCancel(id).catch(() => undefined);
      report({ progress: 1, stage: 'finalize', frame: 0, frameCount: 0 });
      return {
        output: audioResult.output,
        size: audioResult.size ?? 0,
        elapsedMs: 0,
        width: 0,
        height: 0,
        hasAudio: true,
      };
    }

    const startResult = await bridge.exportStart({ id, hasAudio });
    if (!startResult.ok) throw new Error(startResult.error || 'FFmpeg 启动失败');

    const canvas: OffscreenCanvas | HTMLCanvasElement =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(width, height)
        : Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error('无法创建合成画布');

    for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
      if (options.signal?.aborted) throw new DOMException('导出已取消', 'AbortError');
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

      const image = ctx.getImageData(0, 0, width, height);
      const written = await bridge.exportFrame({ id, data: image.data.buffer as ArrayBuffer });
      if (!written.ok) throw new Error(written.error || '写入帧失败');

      const progress: ExportProgress = {
        progress: 0.08 + 0.9 * ((frameIndex + 1) / frameCount),
        stage: 'video',
        frame: frameIndex + 1,
        frameCount,
      };
      report(progress);
    }

    // 勾选了音频导出：趁会话还在，把混好的音轨另存成 MP3（必须在 exportEnd 之前，结束会清掉临时目录）
    let audioOutput: string | undefined;
    if (options.audioFile && hasAudio) {
      const audioResult = await bridge.exportAudioFile(id);
      if (!audioResult.ok || !audioResult.output) throw new Error(audioResult.error || '生成音频文件失败');
      audioOutput = audioResult.output;
    }

    const result = await bridge.exportEnd(id);
    if (!result.ok) throw new Error(result.error || 'FFmpeg 导出失败');
    report({ progress: 1, stage: 'finalize', frame: frameCount, frameCount });
    return {
      output: result.output ?? '',
      size: result.size ?? 0,
      elapsedMs: result.elapsedMs ?? 0,
      width,
      height,
      hasAudio,
      audioOutput,
    };
  } catch (error) {
    await bridge.exportCancel(id).catch(() => undefined);
    throw error;
  } finally {
    for (const source of sources.values()) source.dispose();
  }
}