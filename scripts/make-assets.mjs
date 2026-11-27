import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';

const outDir = path.resolve('assets/generated');
mkdirSync(outDir, { recursive: true });

if (!ffmpegPath) {
  console.error('没有找到 ffmpeg-static，请先执行 pnpm install');
  process.exit(1);
}

function render(name, args) {
  const out = path.join(outDir, name);
  const started = Date.now();
  console.log(`→ 生成 ${name}`);
  execFileSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', ...args, out], {
    stdio: 'inherit',
  });
  const size = statSync(out).size;
  console.log(`  完成：${(size / 1024 / 1024).toFixed(1)} MB，耗时 ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

render('test-1080p.mp4', [
  '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
  '-t', '10',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '128k',
  '-shortest', '-movflags', '+faststart',
]);

render('test-4k.mp4', [
  '-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=30',
  '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000',
  '-t', '5',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '128k',
  '-shortest', '-movflags', '+faststart',
]);

render('music.mp4', [
  '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000',
  '-t', '10',
  '-c:a', 'aac', '-b:a', '128k',
]);

console.log('全部素材已生成到 assets/generated/');