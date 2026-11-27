import { Application, Sprite, Texture } from 'pixi.js';
import { fmtMs, heapMB, logTo, renderStats } from '../ui';

const WIDTH = 1920;
const HEIGHT = 1080;

let currentApp: Application | null = null;

function destroyCurrent(): void {
  if (!currentApp) return;
  try {
    currentApp.ticker.stop();
    currentApp.destroy({ removeView: true }, { children: true });
  } catch {
    try {
      currentApp.destroy(true as any);
    } catch {
      /* 忽略销毁异常 */
    }
  }
  currentApp = null;
}

/** 生成一张 1080p 的程序化图层，避免压测依赖外部素材 */
function makeLayerTexture(from: string, to: string, label: string): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  grad.addColorStop(0, from);
  grad.addColorStop(1, to);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 2;
  for (let x = 0; x <= WIDTH; x += 160) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, HEIGHT);
    ctx.stroke();
  }
  for (let y = 0; y <= HEIGHT; y += 120) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(WIDTH, y);
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.font = 'bold 110px system-ui, "PingFang SC", sans-serif';
  ctx.fillText(label, 120, 200);

  return Texture.from(canvas);
}

function gpuName(app: Application): string {
  const gl = (app.renderer as any)?.gl as WebGL2RenderingContext | undefined;
  if (!gl) return '未知';
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  if (!ext) return '已被浏览器隐藏';
  return String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
}

export function initCompose(): void {
  const runBtn = document.querySelector<HTMLButtonElement>('#compose-run')!;
  const host = document.querySelector<HTMLElement>('#compose-host')!;
  const statsEl = document.querySelector<HTMLElement>('#compose-stats')!;
  const logEl = document.querySelector<HTMLElement>('#compose-log')!;
  let busy = false;

  runBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    runBtn.disabled = true;
    logEl.innerHTML = '';
    statsEl.innerHTML = '';
    renderStats(statsEl, [['状态', '初始化 WebGL…']]);

    try {
      destroyCurrent();
      host.innerHTML = '';
      const canvas = document.createElement('canvas');
      host.appendChild(canvas);

      const app = new Application();
      await app.init({
        canvas,
        width: WIDTH,
        height: HEIGHT,
        background: '#0b0b0d',
        antialias: false,
        autoDensity: false,
        preference: 'webgl',
      });
      currentApp = app;
      logTo(logEl, 'PixiJS 初始化完成');

      const base = new Sprite(makeLayerTexture('#0b1f3a', '#0f6b4f', 'LAYER 1 · 主画面'));
      base.width = WIDTH;
      base.height = HEIGHT;

      const pip = new Sprite(makeLayerTexture('#3a1030', '#b03050', 'LAYER 2 · 画中画'));
      pip.width = WIDTH * 0.38;
      pip.height = HEIGHT * 0.38;
      pip.anchor.set(0.5);
      pip.blendMode = 'screen';
      pip.alpha = 0.95;

      const overlay = new Sprite(makeLayerTexture('#101010', '#2d6cdf', 'LAYER 3 · 叠加'));
      overlay.width = WIDTH;
      overlay.height = HEIGHT;
      overlay.blendMode = 'add';
      overlay.alpha = 0.3;

      app.stage.addChild(base, pip, overlay);

      let frames = 0;
      let last = performance.now();
      let worst = 0;
      let sampled = 0;
      const startedAt = performance.now();

      app.ticker.add(() => {
        const now = performance.now();
        const t = now / 1000;
        pip.x = WIDTH / 2 + Math.cos(t * 0.9) * WIDTH * 0.22;
        pip.y = HEIGHT / 2 + Math.sin(t * 0.7) * HEIGHT * 0.2;
        pip.rotation = Math.sin(t * 0.6) * 0.35;
        overlay.alpha = 0.22 + Math.sin(t * 1.6) * 0.12;
        base.scale.set(1.02 + Math.sin(t * 0.5) * 0.02);

        // 跳过前 500ms 预热，避免首帧编译着色器拉低数据
        if (now - startedAt > 500) {
          const delta = now - last;
          if (delta > worst) worst = delta;
          sampled++;
        }
        last = now;
        frames++;
      });

      logTo(logEl, '开始 6 秒压测…');
      await new Promise((resolve) => setTimeout(resolve, 6000));

      const elapsed = performance.now() - startedAt;
      const fps = frames / (elapsed / 1000);
      const worstFps = worst > 0 ? 1000 / worst : 0;

      renderStats(statsEl, [
        ['渲染分辨率', `${WIDTH} × ${HEIGHT}`],
        ['图层数', 3],
        ['渲染后端', (app.renderer as any)?.name ?? 'webgl'],
        ['GPU', gpuName(app)],
        ['平均帧率', `${fps.toFixed(1)} fps`],
        ['采样帧数', sampled],
        ['最差帧耗时', fmtMs(worst)],
        ['最低瞬时帧率', `${worstFps.toFixed(1)} fps`],
        ['JS 堆占用', heapMB()],
      ]);
      logTo(logEl, `压测完成，平均 ${fps.toFixed(1)} fps`, 'ok');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      renderStats(statsEl, [['状态', '失败']]);
      logTo(logEl, message, 'err');
    } finally {
      busy = false;
      runBtn.disabled = false;
    }
  });
}