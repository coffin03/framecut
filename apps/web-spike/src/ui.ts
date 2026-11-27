export type StatEntry = [label: string, value: string | number];

export function renderStats(el: HTMLElement, entries: StatEntry[]): void {
  el.innerHTML = entries
    .map(
      ([k, v]) =>
        `<div class="stat"><span class="k">${k}</span><span class="v">${String(v)}</span></div>`,
    )
    .join('');
}

export function logTo(el: HTMLElement, message: string, level: 'info' | 'ok' | 'err' = 'info'): void {
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const cls = level === 'info' ? '' : ` class="${level}"`;
  el.innerHTML += `<div${cls}>[${time}] ${message}</div>`;
  el.scrollTop = el.scrollHeight;
}

export function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[i]}`;
}

export function fmtMs(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(0)} ms`;
}

export function heapMB(): string {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? `${(memory.usedJSHeapSize / 1024 / 1024).toFixed(0)} MB` : '不支持';
}