import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { fmtBytes, fmtMs, logTo, renderStats } from '../ui';

const AVC_CANDIDATES = ['avc1.640033', 'avc1.640028', 'avc1.42001f'];
const SAMPLE_RATE = 48000;
const CHANNELS = 2;

async function pickVideoConfig(width: number, height: number, fps: number, bitrate: number): Promise<VideoEncoderConfig> {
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

function drawFrame(ctx: OffscreenCanvasRenderingContext2D, frameIndex: number, width: number, height: number, duration: number): void {
  const t = frameIndex / 30;
  const progress = Math.min(1, t / duration);

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, '#0b1f3a');
  grad.addColorStop(1, '#0f6b4f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // 扫过的色块，用来肉眼检查是否掉帧、是否卡在同一帧
  const x = progress * (width + 300) - 300;
  ctx.fillStyle = 'rgba(15, 220, 120, 0.85)';
  ctx.fillRect(x, height * 0.55, 300, height * 0.18);

  ctx.strokeStyle = 'rgba(255,255,255,0.2)';
  ctx.lineWidth = 2;
  for (let gx = 0; gx <= width; gx += width / 12) {
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, height);
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(255,255,255,0.95)';
  ctx.font = `bold ${Math.round(height * 0.09)}px system-ui, "PingFang SC", sans-serif`;
  ctx.fillText('FrameCut M0', width * 0.07, height * 0.2);
  ctx.font = `${Math.round(height * 0.045)}px "JetBrains Mono", Consolas, monospace`;
  ctx.fillText(`frame ${frameIndex} · ${t.toFixed(2)}s`, width * 0.07, height * 0.28);
}

export function initExport(): void {
  const runBtn = document.querySelector<HTMLButtonElement>('#export-run')!;
  const sizeEl = document.querySelector<HTMLSelectElement>('#export-size')!;
  const durationEl = document.querySelector<HTMLInputElement>('#export-duration')!;
  const fpsEl = document.querySelector<HTMLInputElement>('#export-fps')!;
  const bitrateEl = document.querySelector<HTMLInputElement>('#export-bitrate')!;
  const barEl = document.querySelector<HTMLElement>('#export-bar')!;
  const host = document.querySelector<HTMLElement>('#export-host')!;
  const statsEl = document.querySelector<HTMLElement>('#export-stats')!;
  const downloadEl = document.querySelector<HTMLElement>('#export-download')!;
  const logEl = document.querySelector<HTMLElement>('#export-log')!;
  let busy = false;

  runBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    runBtn.disabled = true;
    logEl.innerHTML = '';
    statsEl.innerHTML = '';
    downloadEl.innerHTML = '';
    host.innerHTML = '<div class="stage-hint">正在导出…</div>';
    barEl.style.width = '0%';

    const [width, height] = sizeEl.value.split('x').map(Number);
    const duration = Number(durationEl.value);
    const fps = Number(fpsEl.value);
    const bitrate = Number(bitrateEl.value) * 1e6;
    const frameCount = Math.round(duration * fps);

    try {
      if (typeof VideoEncoder === 'undefined') throw new Error('当前环境没有 WebCodecs，请用 Chrome/Edge 打开');
      renderStats(statsEl, [['状态', '检测编码器…']]);

      const videoConfig = await pickVideoConfig(width, height, fps, bitrate);
      logTo(logEl, `视频编码器：${videoConfig.codec} ${width}×${height}@${fps}`);

      let audioConfig: AudioEncoderConfig | null = {
        codec: 'mp4a.40.2',
        sampleRate: SAMPLE_RATE,
        numberOfChannels: CHANNELS,
        bitrate: 128000,
      };
      if (typeof AudioEncoder === 'undefined') {
        audioConfig = null;
        logTo(logEl, '没有 AudioEncoder，仅导出视频轨', 'err');
      } else {
        const support = await AudioEncoder.isConfigSupported(audioConfig);
        if (!support.supported) {
          audioConfig = null;
          logTo(logEl, '当前浏览器不支持 AAC 编码，仅导出视频轨', 'err');
        }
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
        error: (e) => {
          encodeError = e as Error;
        },
      });
      videoEncoder.configure(videoConfig);

      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d')!;

      const started = performance.now();
      for (let i = 0; i < frameCount; i++) {
        drawFrame(ctx, i, width, height, duration);
        const frame = new VideoFrame(canvas, {
          timestamp: Math.round((i * 1e6) / fps),
          duration: Math.round(1e6 / fps),
        });
        videoEncoder.encode(frame, { keyFrame: i % fps === 0 });
        frame.close();

        if (videoEncoder.encodeQueueSize > 6) {
          await new Promise((r) => setTimeout(r, 0));
        }
        if (i % Math.max(1, Math.round(frameCount / 50)) === 0) {
          barEl.style.width = `${((i / frameCount) * 80).toFixed(1)}%`;
        }
      }
      const videoDone = performance.now();
      await videoEncoder.flush();
      if (encodeError) throw encodeError;
      logTo(logEl, `视频轨完成：${fmtMs(performance.now() - videoDone)}`);

      if (audioConfig) {
        const audioEncoder = new AudioEncoder({
          output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
          error: (e) => {
            encodeError = e as Error;
          },
        });
        audioEncoder.configure(audioConfig);
        const totalFrames = Math.round(duration * SAMPLE_RATE);
        const chunkFrames = 1024;
        for (let offset = 0; offset < totalFrames; offset += chunkFrames) {
          const frames = Math.min(chunkFrames, totalFrames - offset);
          // f32-planar：先左声道再右声道
          const data = new Float32Array(frames * CHANNELS);
          for (let i = 0; i < frames; i++) {
            const t = (offset + i) / SAMPLE_RATE;
            const left = Math.sin(2 * Math.PI * 440 * t) * 0.18;
            const right = Math.sin(2 * Math.PI * 660 * t) * 0.18;
            data[i] = left;
            data[frames + i] = right;
          }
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
          if (offset % (chunkFrames * 50) === 0) {
            barEl.style.width = `${80 + (offset / totalFrames) * 18}%`;
          }
        }
        await audioEncoder.flush();
        if (encodeError) throw encodeError;
        logTo(logEl, '音频轨完成（440Hz 左 / 660Hz 右）');
      }

      muxer.finalize();
      const elapsed = performance.now() - started;
      const buffer = target.buffer;
      const blob = new Blob([buffer], { type: 'video/mp4' });
      const url = URL.createObjectURL(blob);

      barEl.style.width = '100%';
      host.innerHTML = '';
      const video = document.createElement('video');
      video.src = url;
      video.controls = true;
      video.loop = true;
      video.muted = true;
      host.appendChild(video);

      downloadEl.innerHTML = `<a href="${url}" download="framecut-m0-${width}x${height}.mp4">下载 ${width}×${height} MP4（${fmtBytes(blob.size)}）</a>`;

      renderStats(statsEl, [
        ['分辨率', `${width} × ${height}`],
        ['时长 / 帧数', `${duration}s / ${frameCount}`],
        ['视频编码器', videoConfig.codec],
        ['音频编码器', audioConfig ? 'AAC 48kHz 双声道' : '未启用'],
        ['输出文件', fmtBytes(blob.size)],
        ['总耗时', fmtMs(elapsed)],
        ['实时倍率', `${(duration / (elapsed / 1000)).toFixed(2)}×`],
        ['编码帧率', `${(frameCount / (elapsed / 1000)).toFixed(1)} fps`],
      ]);
      logTo(logEl, `导出完成：${fmtBytes(blob.size)}，${fmtMs(elapsed)}`, 'ok');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      renderStats(statsEl, [['状态', '失败']]);
      logTo(logEl, message, 'err');
      host.innerHTML = '<div class="stage-hint">导出失败，看下方日志</div>';
      barEl.style.width = '0%';
    } finally {
      busy = false;
      runBtn.disabled = false;
    }
  });
}