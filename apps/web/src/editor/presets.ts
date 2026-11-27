/**
 * 左侧「文本 / 贴纸 / 特效 / 转场」面板的预设数据。
 *
 * 预设只描述样式与参数，真正落到工程里的仍是标准的 Clip / TextStyle / Effect / Transition，
 * 因此预览、导出、工程文件读回都不需要额外分支。
 */
import {
  DEFAULT_TEXT_STYLE,
  STICKER_FONT,
  type Effect,
  type TextStyle,
  type TransitionType,
} from '@framecut/core';

export interface TextPreset {
  id: string;
  name: string;
  /** 面板里的示例文案 */
  sample: string;
  style: Partial<TextStyle>;
}

/** 可用字体：优先使用系统自带中文字体，缺失时自动回退到同类字族 */
export interface FontOption {
  id: string;
  name: string;
  stack: string;
}

export const FONT_OPTIONS: FontOption[] = [
  { id: 'yahei', name: '微软雅黑', stack: '"Microsoft YaHei", system-ui, sans-serif' },
  { id: 'heiti', name: '黑体', stack: 'SimHei, "Heiti SC", "Microsoft YaHei", sans-serif' },
  { id: 'dengxian', name: '等线', stack: 'DengXian, "Microsoft YaHei", sans-serif' },
  { id: 'songti', name: '宋体', stack: 'SimSun, "Songti SC", serif' },
  { id: 'kaiti', name: '楷体', stack: 'KaiTi, "Kaiti SC", STKaiti, serif' },
  { id: 'fangsong', name: '仿宋', stack: 'FangSong, "FangSong_GB2312", serif' },
  { id: 'youyuan', name: '幼圆', stack: 'YouYuan, "Microsoft YaHei", sans-serif' },
  { id: 'lishu', name: '隶书', stack: 'LiSu, "STLiti", serif' },
  { id: 'xingkai', name: '行楷', stack: 'STXingkai, "Xingkai SC", KaiTi, cursive' },
  { id: 'georgia', name: '衬线英文', stack: 'Georgia, "Times New Roman", serif' },
  { id: 'arial', name: '无衬线英文', stack: 'Arial, Helvetica, sans-serif' },
  { id: 'mono', name: '等宽', stack: 'Consolas, "Courier New", monospace' },
];

export const TEXT_PRESETS: TextPreset[] = [
  {
    id: 'default',
    name: '默认文本',
    sample: '新建文本',
    style: { content: '新建文本', fontSize: 96, bold: true, color: '#ffffff' },
  },
  {
    id: 'title',
    name: '大标题',
    sample: '大标题',
    style: {
      content: '大标题',
      fontSize: 160,
      bold: true,
      color: '#ffffff',
      strokeWidth: 6,
      strokeColor: '#0b0c10',
    },
  },
  {
    id: 'subtitle',
    name: '字幕',
    sample: '在这里输入字幕',
    style: {
      content: '在这里输入字幕',
      fontSize: 60,
      bold: false,
      color: '#ffffff',
      backgroundColor: 'rgba(0,0,0,0.5)',
    },
  },
  {
    id: 'fancy',
    name: '花字',
    sample: '花字标题',
    style: {
      content: '花字标题',
      fontSize: 140,
      bold: true,
      color: '#ffe08a',
      strokeWidth: 10,
      strokeColor: '#7c3aed',
    },
  },
  {
    id: 'minimal',
    name: '极简白',
    sample: 'Less is more',
    style: {
      content: 'Less is more',
      fontFamily: 'Arial, Helvetica, sans-serif',
      fontSize: 76,
      bold: false,
      color: '#f8fafc',
    },
  },
  {
    id: 'neon',
    name: '霓虹',
    sample: 'NEON 霓虹',
    style: {
      content: 'NEON 霓虹',
      fontSize: 140,
      bold: true,
      color: '#7cf9ff',
      strokeWidth: 9,
      strokeColor: '#0e7490',
    },
  },
  {
    id: 'gold',
    name: '鎏金',
    sample: '鎏金标题',
    style: {
      content: '鎏金标题',
      fontFamily: 'LiSu, "STLiti", serif',
      fontSize: 150,
      bold: true,
      color: '#ffd166',
      strokeWidth: 10,
      strokeColor: '#7a4b12',
    },
  },
  {
    id: 'variety',
    name: '综艺',
    sample: '爆款推荐',
    style: {
      content: '爆款推荐',
      fontFamily: 'SimHei, "Heiti SC", "Microsoft YaHei", sans-serif',
      fontSize: 160,
      bold: true,
      color: '#fff200',
      strokeWidth: 12,
      strokeColor: '#e11d48',
    },
  },
  {
    id: 'block',
    name: '黑底白字',
    sample: '重点信息',
    style: {
      content: '重点信息',
      fontSize: 84,
      bold: true,
      color: '#ffffff',
      backgroundColor: 'rgba(0,0,0,0.72)',
    },
  },
  {
    id: 'label',
    name: '标签',
    sample: '限时上新',
    style: {
      content: '限时上新',
      fontSize: 56,
      bold: true,
      color: '#ffffff',
      backgroundColor: '#e11d48',
    },
  },
  {
    id: 'handwritten',
    name: '手写',
    sample: '手写日记',
    style: {
      content: '手写日记',
      fontFamily: 'KaiTi, "Kaiti SC", STKaiti, serif',
      fontSize: 130,
      bold: false,
      color: '#fff8e7',
      strokeWidth: 6,
      strokeColor: '#7c3aed',
    },
  },
  {
    id: 'serif',
    name: '文艺',
    sample: '山间有风',
    style: {
      content: '山间有风',
      fontFamily: 'SimSun, "Songti SC", serif',
      fontSize: 110,
      bold: false,
      color: '#f5f3ef',
    },
  },
  {
    id: 'song-title',
    name: '宋体标题',
    sample: '东方美学',
    style: {
      content: '东方美学',
      fontFamily: 'SimSun, "Songti SC", serif',
      fontSize: 150,
      bold: true,
      color: '#ffffff',
      strokeWidth: 4,
      strokeColor: '#111827',
    },
  },
  {
    id: 'fangsong',
    name: '仿宋',
    sample: '一纸江南',
    style: {
      content: '一纸江南',
      fontFamily: 'FangSong, "FangSong_GB2312", serif',
      fontSize: 100,
      bold: false,
      color: '#f2f2f2',
    },
  },
  {
    id: 'round',
    name: '圆润',
    sample: '今天也要加油',
    style: {
      content: '今天也要加油',
      fontFamily: 'YouYuan, "Microsoft YaHei", sans-serif',
      fontSize: 120,
      bold: true,
      color: '#ffd1e8',
      strokeWidth: 6,
      strokeColor: '#be185d',
    },
  },
  {
    id: 'typewriter',
    name: '打字机',
    sample: 'Hello, World',
    style: {
      content: 'Hello, World',
      fontFamily: 'Consolas, "Courier New", monospace',
      fontSize: 88,
      bold: false,
      color: '#d7ffd9',
    },
  },
  {
    id: 'script',
    name: '行楷',
    sample: '行云流水',
    style: {
      content: '行云流水',
      fontFamily: 'STXingkai, "Xingkai SC", KaiTi, cursive',
      fontSize: 140,
      bold: false,
      color: '#ffe9b0',
    },
  },
  {
    id: 'english',
    name: '英文标题',
    sample: 'Frame Cut',
    style: {
      content: 'Frame Cut',
      fontFamily: 'Georgia, "Times New Roman", serif',
      fontSize: 130,
      bold: true,
      italic: true,
      color: '#ffffff',
    },
  },
  {
    id: 'news',
    name: '新闻',
    sample: '今日头条',
    style: {
      content: '今日头条',
      fontFamily: 'SimHei, "Heiti SC", "Microsoft YaHei", sans-serif',
      fontSize: 120,
      bold: true,
      color: '#ffffff',
      backgroundColor: '#b91c1c',
    },
  },
  {
    id: 'quote',
    name: '引用',
    sample: '— 每一帧都值得被记录',
    style: {
      content: '— 每一帧都值得被记录',
      fontFamily: 'KaiTi, "Kaiti SC", STKaiti, serif',
      fontSize: 82,
      bold: false,
      color: '#e5e7eb',
      align: 'left',
      backgroundColor: 'rgba(0,0,0,0.35)',
    },
  },
];

/** 贴纸面板：直接用 emoji 作为贴纸素材，导出时按系统彩色字形绘制 */
export const STICKERS = [
  '⭐', '✨', '🔥', '💖', '🎉', '😎', '👍', '🎬',
  '🎵', '💡', '🚀', '🌈', '🍀', '💯', '☀️', '🌙',
  '🎯', '📌', '😂', '🥰', '😭', '🐱', '🐶', '🍔',
];

/** 文本 / 贴纸拖入时间线用的自定义 MIME；内容是 { kind: 'text' | 'sticker', value } JSON */
export const TEXT_DRAG_MIME = 'application/x-framecut-text';

export const STICKER_STYLE: Partial<TextStyle> = {
  fontFamily: STICKER_FONT,
  fontSize: 220,
  bold: false,
  color: '#ffffff',
  backgroundColor: 'rgba(0,0,0,0)',
  preset: 'sticker',
};

export interface EffectPreset {
  id: string;
  name: string;
  description: string;
  effects: Effect[];
}

export const EFFECT_PRESETS: EffectPreset[] = [
  {
    id: 'warm',
    name: '暖阳',
    description: '提亮 + 加饱和',
    effects: [
      { type: 'brightness', value: 1.06 },
      { type: 'saturation', value: 1.25 },
      { type: 'contrast', value: 1.04 },
    ],
  },
  {
    id: 'cool',
    name: '冷调',
    description: '降低亮度、增强对比',
    effects: [
      { type: 'brightness', value: 0.97 },
      { type: 'saturation', value: 1.12 },
      { type: 'contrast', value: 1.08 },
    ],
  },
  {
    id: 'mono',
    name: '黑白',
    description: '去色 + 强调反差',
    effects: [
      { type: 'grayscale', value: 1 },
      { type: 'contrast', value: 1.12 },
    ],
  },
  {
    id: 'retro',
    name: '复古',
    description: '棕调 + 轻微降饱和',
    effects: [
      { type: 'sepia', value: 0.55 },
      { type: 'saturation', value: 0.86 },
      { type: 'contrast', value: 1.05 },
    ],
  },
  {
    id: 'cinema',
    name: '电影感',
    description: '高对比 + 压饱和',
    effects: [
      { type: 'contrast', value: 1.18 },
      { type: 'saturation', value: 0.9 },
      { type: 'brightness', value: 0.96 },
    ],
  },
  {
    id: 'soft',
    name: '柔光',
    description: '整体提亮，人物更柔',
    effects: [
      { type: 'brightness', value: 1.1 },
      { type: 'saturation', value: 1.04 },
      { type: 'contrast', value: 0.96 },
    ],
  },
  {
    id: 'punch',
    name: '高对比',
    description: '画面更硬朗',
    effects: [
      { type: 'contrast', value: 1.35 },
      { type: 'saturation', value: 1.15 },
    ],
  },
  {
    id: 'blur',
    name: '模糊',
    description: '柔化画面细节',
    effects: [{ type: 'blur', value: 8 }],
  },
];

/**
 * 把特效列表转成 CSS filter，用于面板缩略图模拟效果。
 * 映射与合成器 effectFilter 一致；模糊半径按缩略图尺寸放大，
 * 保证在几十像素的预览里也看得出模糊。
 */
export function effectPreviewFilter(effects: Effect[]): string {
  const parts: string[] = [];
  for (const effect of effects) {
    switch (effect.type) {
      case 'brightness':
        parts.push(`brightness(${effect.value})`);
        break;
      case 'saturation':
        parts.push(`saturate(${effect.value})`);
        break;
      case 'contrast':
        parts.push(`contrast(${effect.value})`);
        break;
      case 'grayscale':
        parts.push(`grayscale(${Math.min(1, Math.max(0, effect.value))})`);
        break;
      case 'sepia':
        parts.push(`sepia(${Math.min(1, Math.max(0, effect.value))})`);
        break;
      case 'blur':
        parts.push(`blur(${Math.max(1.5, effect.value / 4)}px)`);
        break;
      default:
        break;
    }
  }
  return parts.length > 0 ? parts.join(' ') : 'none';
}

export interface TransitionPreset {
  type: TransitionType;
  name: string;
  description: string;
}

export const TRANSITION_PRESETS: TransitionPreset[] = [
  { type: 'dissolve', name: '叠化', description: '两段画面柔和交融' },
  { type: 'slide', name: '滑动', description: '新画面从右侧推入' },
  { type: 'zoom', name: '缩放', description: '新画面放大进入' },
  { type: 'black', name: '渐显', description: '从黑场淡入新画面' },
];

export function findTextPreset(id: string): TextPreset | undefined {
  return TEXT_PRESETS.find((preset) => preset.id === id);
}

export function findFont(stack: string): FontOption | undefined {
  return FONT_OPTIONS.find((font) => font.stack === stack);
}

/** 字体显示名；工程里存的是完整字体栈，未收录时回退到栈首字体 */
export function fontName(stack: string): string {
  const option = findFont(stack);
  if (option) return option.name;
  return stack.split(',')[0].replace(/["']/g, '').trim() || '默认字体';
}

export function findEffectPreset(id: string): EffectPreset | undefined {
  return EFFECT_PRESETS.find((preset) => preset.id === id);
}

export function transitionName(type: TransitionType): string {
  return TRANSITION_PRESETS.find((preset) => preset.type === type)?.name ?? type;
}

/** 判断片段上的特效是否与某个预设一致（用于面板回显） */
export function sameEffects(a: Effect[], b: Effect[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((effect, index) => effect.type === b[index].type && effect.value === b[index].value);
}

/** 新文字的起始样式：文本预设 / 贴纸预设都从这里合并 */
export function textStyleFor(preset: Partial<TextStyle>): TextStyle {
  return { ...DEFAULT_TEXT_STYLE, ...preset };
}