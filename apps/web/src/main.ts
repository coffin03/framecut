import { createApp } from 'vue';
import App from './App.vue';
import './styles.css';
import { initDesktopStorage } from './storage/desktop';

// 桌面端先把磁盘上的草稿 / 素材读进缓存，再挂载应用；
// 浏览器模式这里是空操作，保持原有的 localStorage + OPFS 行为。
await initDesktopStorage();

createApp(App).mount('#app');

// 滚动时给滚动容器加一段时间的标记，让细滚动条滑块只在需要时显现
const scrollTimers = new WeakMap<EventTarget, number>();
document.addEventListener(
  'scroll',
  (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    target.classList.add('is-scrolling');
    const timer = scrollTimers.get(target);
    if (timer) window.clearTimeout(timer);
    scrollTimers.set(
      target,
      window.setTimeout(() => {
        target.classList.remove('is-scrolling');
        scrollTimers.delete(target);
      }, 700),
    );
  },
  true,
);