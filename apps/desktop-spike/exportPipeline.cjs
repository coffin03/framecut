/**
 * 桌面端 FFmpeg 导出管线。
 *
 * 渲染进程负责合成画面与混音，这里只做两件事：
 * 1. 把逐帧 RGBA 通过 stdin 喂给 ffmpeg；
 * 2. 把渲染进程混好的 WAV 作为第二路输入，和画面封装成 MP4。
 *
 * 这样时间线求值仍然只有一套实现（packages/core + 渲染进程的合成器），
 * 主进程不需要理解工程结构。
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

/**
 * 生成 ffmpeg 参数。
 * - codec：h264 → libx264（veryfast / crf 20），h265 → libx265（fast / crf 24，打 hvc1 标签方便苹果设备播放）；
 * - bitrate（bps）：给了就按目标码率编码，否则走 CRF 质量模式；
 * - coverPath：封面图（JPEG / PNG），作为附加视频流以 attached_pic 写入 MP4，供播放器显示封面；
 * - duration（秒）：输出收尾时长，用 -t 精确截断；不能用 -shortest，封面是单帧输入会把整段视频截断成一帧。
 */
function buildArgs({ width, height, fps, duration = 0, audioPath, coverPath, output, codec = 'h264', bitrate = 0 }) {
  // 输入流下标：0 = 逐帧 RGBA，音频与封面按是否提供依次排
  const coverIndex = coverPath ? (audioPath ? 2 : 1) : 0;
  // 封面在输出视频流里的下标（主视频恒为 v:0，封面恒为 v:1）
  const coverOut = 1;
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-s',
    `${width}x${height}`,
    '-r',
    String(fps),
    '-i',
    'pipe:0',
  ];
  if (audioPath) args.push('-i', audioPath);
  if (coverPath) args.push('-i', coverPath);
  args.push('-map', '0:v:0');
  if (audioPath) args.push('-map', '1:a:0');
  if (coverPath) args.push('-map', `${coverIndex}:v:0`);
  if (codec === 'h265') {
    args.push('-c:v:0', 'libx265', '-preset', 'fast', '-tag:v:0', 'hvc1');
    if (bitrate > 0) args.push('-b:v:0', String(bitrate), '-maxrate:0', String(Math.round(bitrate * 1.5)), '-bufsize:0', String(bitrate * 2));
    else args.push('-crf:0', '24');
  } else {
    args.push('-c:v:0', 'libx264', '-preset', 'veryfast');
    if (bitrate > 0) args.push('-b:v:0', String(bitrate), '-maxrate:0', String(Math.round(bitrate * 1.5)), '-bufsize:0', String(bitrate * 2));
    else args.push('-crf:0', '20');
  }
  // 封面流已是编码好的图片，直接拷贝不重编码
  if (coverPath) args.push(`-c:v:${coverOut}`, 'copy', `-disposition:v:${coverOut}`, 'attached_pic');
  args.push('-pix_fmt:0', 'yuv420p');
  if (audioPath) args.push('-c:a', 'aac', '-b:a', '128k');
  // 收尾时长：-t 到时间线时长，音频比视频长时在这里截断（替代 -shortest）
  if (duration > 0) args.push('-t', String(Math.round(duration * 1000) / 1000));
  args.push('-movflags', '+faststart', output);
  return args;
}

/**
 * 创建一次导出会话。调用方按 prepare -> writeFrame* -> finish 的顺序使用。
 * writeFrame 返回 Promise，FFmpeg 管道写满时会等待 drain，避免内存堆积。
 */
function createExportSession(options, ffmpegPath) {
  const { width, height, fps, output, audioPath } = options;
  const expectedFrameBytes = width * height * 4;
  const started = Date.now();

  const child = spawn(ffmpegPath, buildArgs(options), {
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'pipe'],
  });

  let stderr = '';
  let spawnError = null;
  let finished = false;

  child.stderr.on('data', (data) => {
    stderr += data.toString();
    // 只保留末尾，避免长时间导出把整段日志堆在内存里
    if (stderr.length > 8000) stderr = stderr.slice(-8000);
  });
  child.on('error', (error) => {
    spawnError = error;
  });

  const closed = new Promise((resolve) => {
    child.on('close', (code) => {
      finished = true;
      resolve(code);
    });
  });

  function ensureAlive() {
    if (spawnError) throw spawnError;
    if (finished) throw new Error(stderr.slice(-600) || 'FFmpeg 已退出');
  }

  return {
    output,
    writeFrame(buffer) {
      try {
        ensureAlive();
      } catch (error) {
        return Promise.reject(error);
      }
      if (!buffer || buffer.byteLength !== expectedFrameBytes) {
        return Promise.reject(
          new Error(`帧数据大小不符：期望 ${expectedFrameBytes} 字节，实际 ${buffer?.byteLength ?? 0}`),
        );
      }
      return new Promise((resolve, reject) => {
        const ok = child.stdin.write(Buffer.from(buffer), (error) => {
          if (error) reject(error);
        });
        if (ok) resolve();
        else child.stdin.once('drain', resolve);
      });
    },
    async finish() {
      if (!finished) child.stdin.end();
      const code = await closed;
      if (spawnError) throw spawnError;
      if (code !== 0) throw new Error(stderr.slice(-600) || `FFmpeg 退出码 ${code}`);
      const stat = fs.statSync(output);
      return { output, size: stat.size, elapsedMs: Date.now() - started };
    },
    cancel() {
      if (!finished) {
        child.kill();
        try {
          child.stdin.destroy();
        } catch {
          /* 已经结束 */
        }
      }
      if (audioPath) {
        try {
          fs.rmSync(path.dirname(audioPath), { recursive: true, force: true });
        } catch {
          /* 清理失败不影响结果 */
        }
      }
    },
  };
}

module.exports = { createExportSession, buildArgs };