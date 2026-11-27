/**
 * 工程文件读写。
 *
 * 导出：直接序列化 Project（时间线是唯一事实）。
 * 导入：手写 JSON 可能缺字段或类型不对，这里做一层校验 + 默认值填充，
 * 保证进入时间线后的数据一定完整；结构不合法时抛出中文错误交给界面提示。
 */
import {
  createId,
  DEFAULT_TEXT_STYLE,
  MAX_SPEED,
  MIN_SPEED,
  type BlendMode,
  type Clip,
  type Effect,
  type Keyframe,
  type MediaSource,
  type Project,
  type TextStyle,
  type Track,
  type Transition,
} from '@framecut/core';

const BLEND_MODES: BlendMode[] = ['normal', 'multiply', 'screen', 'add', 'overlay'];
const EFFECT_TYPES: Effect['type'][] = [
  'lut',
  'blur',
  'brightness',
  'saturation',
  'contrast',
  'grayscale',
  'sepia',
];
const TRANSITION_TYPES: Transition['type'][] = ['dissolve', 'slide', 'zoom', 'black'];
const KEYFRAME_PROPERTIES: Keyframe['property'][] = ['x', 'y', 'scale', 'rotation', 'opacity', 'volume'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function number(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeSource(value: unknown, label: string): MediaSource {
  if (!isRecord(value) || typeof value.ref !== 'string') {
    throw new Error(`${label}缺少素材引用（source.ref）`);
  }
  const kind =
    value.kind === 'audio' || value.kind === 'image' || value.kind === 'text' ? value.kind : 'video';
  // 文字 / 贴纸没有素材文件，允许 ref 为空
  if (kind !== 'text' && value.ref.length === 0) {
    throw new Error(`${label}缺少素材引用（source.ref）`);
  }
  const source: MediaSource = {
    id: text(value.id, createId('source')),
    kind,
    name: text(value.name, kind === 'text' ? '文字' : value.ref.split('/').pop() || '素材'),
    ref: value.ref,
    duration: Math.max(0, number(value.duration, 0)),
  };
  if (typeof value.width === 'number' && value.width > 0) source.width = value.width;
  if (typeof value.height === 'number' && value.height > 0) source.height = value.height;
  return source;
}

function normalizeTextStyle(value: unknown): TextStyle | undefined {
  if (!isRecord(value)) return undefined;
  const align = value.align === 'left' || value.align === 'right' ? value.align : 'center';
  return {
    content: typeof value.content === 'string' ? value.content : DEFAULT_TEXT_STYLE.content,
    fontFamily: text(value.fontFamily, DEFAULT_TEXT_STYLE.fontFamily),
    fontSize: clamp(number(value.fontSize, DEFAULT_TEXT_STYLE.fontSize), 8, 600),
    color: text(value.color, DEFAULT_TEXT_STYLE.color),
    backgroundColor: text(value.backgroundColor, DEFAULT_TEXT_STYLE.backgroundColor),
    bold: value.bold === true,
    italic: value.italic === true,
    align,
    strokeColor: text(value.strokeColor, DEFAULT_TEXT_STYLE.strokeColor),
    strokeWidth: clamp(number(value.strokeWidth, 0), 0, 40),
    preset: value.preset === 'sticker' ? 'sticker' : 'text',
    ...(typeof value.stickerId === 'string' ? { stickerId: value.stickerId } : {}),
  };
}

function normalizeTransition(value: unknown): Transition | undefined {
  if (!isRecord(value)) return undefined;
  const type = TRANSITION_TYPES.find((candidate) => candidate === value.type);
  if (!type) return undefined;
  return { type, duration: clamp(number(value.duration, 0.6), 0.1, 3) };
}

function normalizeEffects(value: unknown): Effect[] {
  if (!Array.isArray(value)) return [];
  const effects: Effect[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const type = EFFECT_TYPES.find((candidate) => candidate === item.type);
    if (type) effects.push({ type, value: number(item.value, 0) });
  }
  return effects;
}

function normalizeKeyframes(value: unknown): Keyframe[] {
  if (!Array.isArray(value)) return [];
  const keyframes: Keyframe[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const property = KEYFRAME_PROPERTIES.find((candidate) => candidate === item.property);
    if (!property) continue;
    keyframes.push({
      time: Math.max(0, number(item.time, 0)),
      property,
      value: number(item.value, 0),
      easing: item.easing === 'easeInOut' ? 'easeInOut' : 'linear',
    });
  }
  return keyframes;
}

function normalizeClip(value: unknown, label: string): Clip {
  if (!isRecord(value)) throw new Error(`${label}格式不正确`);
  const source = normalizeSource(value.source, label);
  const transform = isRecord(value.transform) ? value.transform : {};
  const clip: Clip = {
    id: text(value.id, createId('clip')),
    source,
    start: Math.max(0, number(value.start, 0)),
    in: Math.max(0, number(value.in, 0)),
    duration: Math.max(0, number(value.duration, 0)),
    speed: Math.min(MAX_SPEED, Math.max(MIN_SPEED, number(value.speed, 1))),
    transform: {
      x: number(transform.x, 0),
      y: number(transform.y, 0),
      scale: number(transform.scale, 1),
      rotation: number(transform.rotation, 0),
    },
    opacity: clamp(number(value.opacity, 1), 0, 1),
    blendMode: BLEND_MODES.find((mode) => mode === value.blendMode) ?? 'normal',
    volume: clamp(number(value.volume, 1), 0, 1),
    fadeIn: Math.max(0, number(value.fadeIn, 0)),
    fadeOut: Math.max(0, number(value.fadeOut, 0)),
    effects: normalizeEffects(value.effects),
    keyframes: normalizeKeyframes(value.keyframes),
  };
  const style = normalizeTextStyle(value.text);
  if (style) clip.text = style;
  const transition = normalizeTransition(value.transition);
  if (transition) clip.transition = transition;
  return clip;
}

function normalizeTrack(value: unknown, index: number): Track {
  const label = `第 ${index + 1} 条轨道`;
  if (!isRecord(value) || (value.kind !== 'video' && value.kind !== 'audio')) {
    throw new Error(`${label}缺少正确的 kind`);
  }
  if (!Array.isArray(value.clips)) throw new Error(`${label}缺少片段列表`);
  return {
    id: text(value.id, createId('track')),
    kind: value.kind,
    name: text(value.name, value.kind === 'audio' ? '音频' : '视频'),
    muted: value.muted === true,
    hidden: value.hidden === true,
    clips: value.clips.map((clip, clipIndex) =>
      normalizeClip(clip, `${label}的第 ${clipIndex + 1} 个片段`),
    ),
  };
}

/** 解析并校验导入的工程文件；失败时抛出可直接展示的中文错误 */
export function parseProjectFile(raw: string): Project {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('文件不是有效的 JSON');
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.tracks)) {
    throw new Error('不是 FrameCut 工程文件（需要 version: 1）');
  }
  return {
    version: 1,
    id: text(parsed.id, createId('project')),
    name: text(parsed.name, '导入工程'),
    width: Math.max(1, Math.round(number(parsed.width, 1920))),
    height: Math.max(1, Math.round(number(parsed.height, 1080))),
    fps: Math.max(1, number(parsed.fps, 30)),
    background: text(parsed.background, '#000000'),
    tracks: parsed.tracks.map(normalizeTrack),
  };
}

export function serializeProject(project: Project): string {
  return JSON.stringify(project, null, 2);
}

/** 导出文件名：工程名 + 日期，去掉文件名非法字符 */
export function projectFileName(project: Project): string {
  const date = new Date().toISOString().slice(0, 10);
  const base = project.name.replace(/[\\/:*?"<>|]/g, '-').trim() || 'framecut';
  return `${base}-${date}.framecut.json`;
}