import './styles.css';
import { initCompose } from './spikes/compose';
import { initDecode } from './spikes/decode';
import { initDesktop } from './spikes/desktop';
import { initExport } from './spikes/export';

function initTabs(): void {
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'));
  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      const target = tab.dataset.panel;
      for (const other of tabs) other.classList.toggle('active', other === tab);
      for (const panel of document.querySelectorAll<HTMLElement>('.panel')) {
        panel.classList.toggle('active', panel.id === `panel-${target}`);
      }
    });
  }
}

function initEnvBadge(): void {
  const badge = document.querySelector<HTMLElement>('#env-badge')!;
  const hasWebCodecs = typeof VideoDecoder !== 'undefined' && typeof VideoEncoder !== 'undefined';
  const hasWebGL = (() => {
    try {
      const canvas = document.createElement('canvas');
      return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
    } catch {
      return false;
    }
  })();
  const mode = window.framecut?.isElectron ? 'Electron' : '浏览器';
  badge.textContent = `${mode} · WebCodecs ${hasWebCodecs ? '可用' : '不可用'} · WebGL ${hasWebGL ? '可用' : '不可用'}`;
  badge.style.color = hasWebCodecs && hasWebGL ? 'var(--accent)' : 'var(--danger)';
}

initTabs();
initEnvBadge();
initDecode();
initCompose();
initExport();
initDesktop();