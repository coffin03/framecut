import { fmtBytes, fmtMs, logTo, renderStats } from '../ui';

export function initDesktop(): void {
  const noticeEl = document.querySelector<HTMLElement>('#desktop-notice')!;
  const probeBtn = document.querySelector<HTMLButtonElement>('#desktop-probe')!;
  const renderBtn = document.querySelector<HTMLButtonElement>('#desktop-render')!;
  const statsEl = document.querySelector<HTMLElement>('#desktop-stats')!;
  const logEl = document.querySelector<HTMLElement>('#desktop-log')!;

  const bridge = window.framecut;
  if (!bridge) {
    noticeEl.textContent =
      '当前在普通浏览器中运行。执行 pnpm desktop 打开 Electron 窗口后，本页可以调用本地 FFmpeg。';
    probeBtn.disabled = true;
    renderBtn.disabled = true;
    return;
  }

  noticeEl.textContent = '已检测到 Electron 环境，可以调用本地 FFmpeg 进程。';

  probeBtn.addEventListener('click', async () => {
    probeBtn.disabled = true;
    logEl.innerHTML = '';
    renderStats(statsEl, [['状态', '检测中…']]);
    try {
      const result = await bridge.probeFfmpeg();
      if (!result.ok) throw new Error(result.error ?? '检测失败');
      renderStats(statsEl, [
        ['FFmpeg 路径', result.path ?? '—'],
        ['版本', result.version ?? '—'],
        ['H.264 编码器', (result.encoders ?? []).join('、') || '未找到'],
      ]);
      logTo(logEl, 'FFmpeg 可用', 'ok');
    } catch (error) {
      renderStats(statsEl, [['状态', '失败']]);
      logTo(logEl, (error as Error).message, 'err');
    } finally {
      probeBtn.disabled = false;
    }
  });

  renderBtn.addEventListener('click', async () => {
    renderBtn.disabled = true;
    logEl.innerHTML = '';
    renderStats(statsEl, [['状态', '渲染中…']]);
    try {
      const result = await bridge.renderTest({ width: 1920, height: 1080, fps: 30, duration: 5 });
      if (!result.ok) throw new Error(result.error ?? '渲染失败');
      renderStats(statsEl, [
        ['输出文件', result.output ?? '—'],
        ['文件大小', fmtBytes(result.size ?? 0)],
        ['渲染耗时', fmtMs(result.elapsedMs ?? 0)],
        ['实时倍率', `${(5 / ((result.elapsedMs ?? 1) / 1000)).toFixed(2)}×`],
      ]);
      logTo(logEl, 'FFmpeg 渲染完成', 'ok');
    } catch (error) {
      renderStats(statsEl, [['状态', '失败']]);
      logTo(logEl, (error as Error).message, 'err');
    } finally {
      renderBtn.disabled = false;
    }
  });
}