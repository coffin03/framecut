/**
 * 快捷键：动作清单、按键归一化与本地持久化。
 * 绑定统一存成 "Ctrl+Shift+Z" 这种规范串，渲染时再翻译成显示标签。
 */

export type ShortcutGroup = 'timeline' | 'player' | 'basic';

export interface ShortcutAction {
  id: string;
  label: string;
  group: ShortcutGroup;
  /** 默认绑定，空串表示默认不绑定 */
  defaultBinding: string;
}

export interface ShortcutGroupMeta {
  id: ShortcutGroup;
  label: string;
}

export const SHORTCUT_GROUPS: ShortcutGroupMeta[] = [
  { id: 'timeline', label: '时间线' },
  { id: 'player', label: '播放器' },
  { id: 'basic', label: '基础' },
];

export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  { id: 'split', label: '分割片段', group: 'timeline', defaultBinding: 'Ctrl+B' },
  { id: 'delete', label: '删除片段', group: 'timeline', defaultBinding: 'Delete' },
  { id: 'ripple-delete', label: '波纹删除', group: 'timeline', defaultBinding: 'Shift+Delete' },
  { id: 'select-all', label: '全选片段', group: 'timeline', defaultBinding: 'Ctrl+A' },
  { id: 'copy', label: '复制片段', group: 'timeline', defaultBinding: 'Ctrl+C' },
  { id: 'paste', label: '粘贴片段', group: 'timeline', defaultBinding: 'Ctrl+V' },
  { id: 'duplicate', label: '再制一份', group: 'timeline', defaultBinding: 'Ctrl+D' },
  { id: 'zoom-in', label: '放大时间线', group: 'timeline', defaultBinding: 'Ctrl+=' },
  { id: 'zoom-out', label: '缩小时间线', group: 'timeline', defaultBinding: 'Ctrl+-' },
  { id: 'play-pause', label: '播放 / 暂停', group: 'player', defaultBinding: 'Space' },
  { id: 'prev-frame', label: '上一帧', group: 'player', defaultBinding: 'Left' },
  { id: 'next-frame', label: '下一帧', group: 'player', defaultBinding: 'Right' },
  { id: 'go-start', label: '跳到开头', group: 'player', defaultBinding: 'Home' },
  { id: 'go-end', label: '跳到结尾', group: 'player', defaultBinding: 'End' },
  { id: 'undo', label: '撤销', group: 'basic', defaultBinding: 'Ctrl+Z' },
  { id: 'redo', label: '重做', group: 'basic', defaultBinding: 'Ctrl+Y' },
];

export type BindingMap = Record<string, string>;

const STORAGE_KEY = 'framecut.shortcuts.v1';

/** 只含修饰键的按键不构成绑定 */
const IGNORED_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Unidentified']);

const KEY_ALIASES: Record<string, string> = {
  ' ': 'Space',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  Escape: 'Esc',
};

const DISPLAY_ALIASES: Record<string, string> = {
  Left: '←',
  Right: '→',
  Up: '↑',
  Down: '↓',
  Delete: 'Del',
  Escape: 'Esc',
  Esc: 'Esc',
  Space: 'Space',
  Backspace: 'Backspace',
};

export function defaultBindings(): BindingMap {
  const map: BindingMap = {};
  for (const action of SHORTCUT_ACTIONS) map[action.id] = action.defaultBinding;
  return map;
}

/** 读取本地配置：未知动作丢弃，缺失动作补默认值 */
export function loadBindings(): BindingMap {
  const map = defaultBindings();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return map;
    const saved = JSON.parse(raw) as Record<string, unknown>;
    for (const action of SHORTCUT_ACTIONS) {
      const value = saved[action.id];
      if (typeof value === 'string') map[action.id] = value;
    }
  } catch {
    // 配置损坏时回退到默认值
  }
  return map;
}

export function saveBindings(map: BindingMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 存储不可用时只在本次会话生效
  }
}

/** 把按键事件转成规范绑定串；只按了修饰键时返回 null */
export function eventToBinding(event: KeyboardEvent): string | null {
  if (IGNORED_KEYS.has(event.key)) return null;
  const key = KEY_ALIASES[event.key] ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key);
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

/** 绑定串转显示用按键片段，例如 Ctrl+Shift+Z -> ['Ctrl','Shift','Z'] */
export function bindingTokens(binding: string): string[] {
  if (!binding) return [];
  return binding.split('+').map((part) => DISPLAY_ALIASES[part] ?? part);
}