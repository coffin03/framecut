/**
 * 时间线编辑操作。
 *
 * 约束：
 * 1. 全部是纯函数，传入的 Project 不会被修改，方便做撤销/重做；
 * 2. 时间单位统一为秒，只有需要帧对齐时才用 snapToFrame；
 * 3. 同一轨道内的片段不允许重叠，冲突时吸附到最近的合法位置。
 */
import {
  clipEnd,
  sampleKeyframes,
  type Clip,
  type Keyframe,
  type MediaSource,
  type Project,
  type TextStyle,
  type Track,
} from './timeline';

/** 片段最短时长，避免裁剪成 0 长度导致求值异常 */
export const MIN_CLIP_DURATION = 0.05;
/** 倍速取值范围：属性面板、工程导入与预览音频 playbackRate 共用同一范围 */
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;

/** 文字 / 贴纸的专用轨道 id：普通画面素材不能进，文字片段也不能出去 */
export const TEXT_TRACK_ID = 'track-text';

/** 是否为文字 / 贴纸片段（没有素材文件，画面由合成器按 clip.text 绘制） */
export function isTextClip(clip: Clip): boolean {
  return !!clip.text || clip.source.kind === 'text';
}

export function microsToSeconds(us: number): number {
  return us / 1_000_000;
}

export function secondsToMicros(seconds: number): number {
  return Math.round(seconds * 1_000_000);
}

export function secondsToFrames(seconds: number, fps: number): number {
  return Math.round(seconds * fps);
}

export function framesToSeconds(frames: number, fps: number): number {
  return frames / fps;
}

/** 把秒吸附到最近的帧边界 */
export function snapToFrame(seconds: number, fps: number): number {
  return Math.round(seconds * fps) / fps;
}

let idSeq = 0;

/** 生成片段/轨道等对象的唯一 id（浏览器与 Node 都能用） */
export function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${(++idSeq).toString(36)}`;
}

export interface ClipLocation {
  trackIndex: number;
  clipIndex: number;
  track: Track;
  clip: Clip;
}

export function findClip(project: Project, clipId: string): ClipLocation | null {
  for (let trackIndex = 0; trackIndex < project.tracks.length; trackIndex++) {
    const track = project.tracks[trackIndex];
    const clipIndex = track.clips.findIndex((c) => c.id === clipId);
    if (clipIndex >= 0) return { trackIndex, clipIndex, track, clip: track.clips[clipIndex] };
  }
  return null;
}

/** 轨道上最后一个片段的结束时间 */
export function trackEnd(track: Track): number {
  let end = 0;
  for (const clip of track.clips) end = Math.max(end, clipEnd(clip));
  return end;
}

/** 片段应落在的轨道类型：音频素材只能进音频轨，视频 / 图片 / 文字 / 贴纸进视频轨 */
export function clipTrackKind(clip: Clip): 'video' | 'audio' {
  return clip.source.kind === 'audio' ? 'audio' : 'video';
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function sortClips(clips: Clip[]): Clip[] {
  return [...clips].sort((a, b) => a.start - b.start);
}

function replaceClips(project: Project, trackIndex: number, clips: Clip[]): Project {
  const tracks = project.tracks.map((track, i) =>
    i === trackIndex ? { ...track, clips: sortClips(clips) } : track,
  );
  return { ...project, tracks };
}

/**
 * 计算片段在目标轨道上的合法起点：
 * 若 desired 与其它片段重叠，则吸附到最近的不重叠位置（前一个片段之后或后一个片段之前）。
 */
function resolveStart(clips: Clip[], clipId: string, duration: number, desired: number): number {
  const others = clips
    .filter((c) => c.id !== clipId)
    .sort((a, b) => a.start - b.start);
  let start = Math.max(0, desired);

  for (let guard = 0; guard < 32; guard++) {
    const hit = others.find((c) => start < clipEnd(c) && start + duration > c.start);
    if (!hit) break;
    const candidates = [hit.start - duration, clipEnd(hit)].filter(
      (value) =>
        value >= 0 &&
        !others.some((o) => o !== hit && value < clipEnd(o) && value + duration > o.start),
    );
    if (candidates.length === 0) {
      // 中间没有刚好放得下的空隙：追加到轨道末尾，绝不留下重叠
      start = others.reduce((end, c) => Math.max(end, clipEnd(c)), 0);
      break;
    }
    candidates.sort((a, b) => Math.abs(a - desired) - Math.abs(b - desired));
    start = candidates[0];
  }
  return start;
}

/**
 * 用素材创建一段默认样式的片段。
 * 只负责生成数据结构，插入轨道仍走 addClip，方便统一处理重叠避让。
 */
export function createClipFromSource(source: MediaSource, start = 0, duration?: number): Clip {
  const total = Math.max(MIN_CLIP_DURATION, source.duration || 0);
  return {
    id: createId('clip'),
    source,
    start: Math.max(0, start),
    in: 0,
    duration: Math.min(duration ?? total, total),
    speed: 1,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    opacity: 1,
    blendMode: 'normal',
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    effects: [],
    keyframes: [],
  };
}

/** 文字片段的默认样式（1080p 基准字号） */
export const DEFAULT_TEXT_STYLE: TextStyle = {
  content: '新建文本',
  fontFamily: '"Microsoft YaHei", system-ui, sans-serif',
  fontSize: 96,
  color: '#ffffff',
  backgroundColor: 'rgba(0,0,0,0)',
  bold: true,
  italic: false,
  align: 'center',
  strokeColor: '#000000',
  strokeWidth: 0,
  preset: 'text',
};

/** 贴纸使用系统 emoji 字体，部分系统缺少彩色字形时退回普通字体 */
export const STICKER_FONT = '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';

/**
 * 创建文字 / 贴纸片段。没有素材文件，画面由合成器按 text 样式现场绘制；
 * source.duration 给一个较大值，方便在时间线上把片段拉长。
 */
export function createTextClip(style: TextStyle, start = 0, duration = 3, projectHeight = 1080): Clip {
  const label = style.content.replace(/\s+/g, ' ').trim().slice(0, 16) || '文字';
  const source: MediaSource = {
    id: createId('source'),
    kind: 'text',
    name: label,
    ref: '',
    duration: 600,
    width: Math.round((projectHeight * 16) / 9),
    height: projectHeight,
  };
  const clip = createClipFromSource(source, start, duration);
  return { ...clip, text: { ...style } };
}

/** 在轨道末尾追加片段（start 未指定时），返回新工程。
 * 约束：音频与画面素材不混轨；文字 / 贴纸只在专用文字轨，普通素材不能进文字轨。 */
export function addClip(project: Project, trackId: string, clip: Clip): Project {
  const trackIndex = project.tracks.findIndex((t) => t.id === trackId);
  if (trackIndex < 0) return project;
  const track = project.tracks[trackIndex];
  if (track.kind !== clipTrackKind(clip)) return project;
  if ((track.id === TEXT_TRACK_ID) !== isTextClip(clip)) return project;
  const duration = Math.max(MIN_CLIP_DURATION, clip.duration);
  const desired = clip.start ?? trackEnd(track);
  const start = resolveStart(track.clips, clip.id, duration, desired);
  return replaceClips(project, trackIndex, [...track.clips, { ...clip, start, duration }]);
}

export function removeClip(project: Project, clipId: string): Project {
  const loc = findClip(project, clipId);
  if (!loc) return project;
  return replaceClips(
    project,
    loc.trackIndex,
    loc.track.clips.filter((c) => c.id !== clipId),
  );
}

/**
 * 波纹删除：删掉片段后，同轨后续片段整体左移被删除的时长，保持前后衔接。
 * 只影响同一轨道，避免误动其他轨道的对齐关系。
 */
export function rippleRemoveClip(project: Project, clipId: string): Project {
  const loc = findClip(project, clipId);
  if (!loc) return project;
  const { start, duration } = loc.clip;
  const clips = loc.track.clips
    .filter((c) => c.id !== clipId)
    .map((c) => (c.start >= start ? { ...c, start: Math.max(0, c.start - duration) } : c));
  return replaceClips(project, loc.trackIndex, clips);
}

/** 把片段在时间线 time 处一分为二；time 不在片段内部时原样返回 */
export function splitClip(project: Project, clipId: string, time: number): Project {
  const loc = findClip(project, clipId);
  if (!loc) return project;
  const { clip, track, trackIndex } = loc;
  const end = clipEnd(clip);
  if (time <= clip.start + MIN_CLIP_DURATION || time >= end - MIN_CLIP_DURATION) return project;

  const speed = clip.speed || 1;
  const leftDuration = time - clip.start;
  const localSplit = leftDuration * speed;
  const [leftKeys, rightKeys] = splitKeyframes(clip, leftDuration);

  // 起点没变的左段保留入点转场与淡入，终点没变的右段保留淡出；
  // 否则切点处右段会再淡入 / 再转场一次，左段会在切点淡出
  const left: Clip = { ...clip, duration: leftDuration, keyframes: leftKeys, fadeOut: 0 };
  const right: Clip = {
    ...clip,
    id: createId('clip'),
    start: time,
    in: clip.in + localSplit,
    duration: end - time,
    keyframes: rightKeys,
    transition: undefined,
    fadeIn: 0,
  };

  const clips = track.clips.flatMap((c) => (c.id === clipId ? [left, right] : [c]));
  return replaceClips(project, trackIndex, clips);
}

/** 关键帧随分割点拆到左右两段，边界处补一个插值点保证动画连续；splitTime 为时间线秒 */
function splitKeyframes(clip: Clip, splitTime: number): [Keyframe[], Keyframe[]] {
  const properties = new Set(clip.keyframes.map((k) => k.property));
  const left: Keyframe[] = [];
  const right: Keyframe[] = [];

  for (const key of clip.keyframes) {
    if (key.time < splitTime) left.push({ ...key });
    else if (key.time > splitTime) right.push({ ...key, time: key.time - splitTime });
  }

  for (const property of properties) {
    const value = sampleKeyframes(clip, property, splitTime);
    if (value == null) continue;
    if (!left.some((k) => k.property === property && Math.abs(k.time - splitTime) < 1e-6)) {
      left.push({ time: splitTime, property, value, easing: 'linear' });
    }
    if (!right.some((k) => k.property === property && k.time < 1e-6)) {
      right.push({ time: 0, property, value, easing: 'linear' });
    }
  }

  left.sort((a, b) => a.time - b.time);
  right.sort((a, b) => a.time - b.time);
  return [left, right];
}

/**
 * 裁剪片段边缘。
 * edge='start' 时移动入点（同时调整素材内 in），edge='end' 时只改时长。
 */
export function trimClip(project: Project, clipId: string, edge: 'start' | 'end', time: number): Project {
  const loc = findClip(project, clipId);
  if (!loc) return project;
  const { clip, track, trackIndex } = loc;
  const speed = clip.speed || 1;
  const end = clipEnd(clip);

  // 同轨相邻片段给出不可越过的界线
  const prevEnd = track.clips
    .filter((c) => c.id !== clipId && clipEnd(c) <= clip.start + 1e-6)
    .reduce((max, c) => Math.max(max, clipEnd(c)), 0);
  const nextStart = track.clips
    .filter((c) => c.id !== clipId && c.start >= end - 1e-6)
    .reduce((min, c) => Math.min(min, c.start), Number.POSITIVE_INFINITY);

  let next: Clip;
  if (edge === 'start') {
    const minStart = Math.max(0, prevEnd, clip.start - clip.in / speed);
    const maxStart = end - MIN_CLIP_DURATION;
    if (maxStart < minStart) return project;
    const start = clamp(time, minStart, maxStart);
    const delta = start - clip.start;
    next = { ...clip, start, in: clip.in + delta * speed, duration: clip.duration - delta };
  } else {
    const maxEnd = Math.min(
      Number.isFinite(nextStart) ? nextStart : Number.POSITIVE_INFINITY,
      clip.start + Math.max(MIN_CLIP_DURATION, (clip.source.duration - clip.in) / speed),
    );
    const minEnd = clip.start + MIN_CLIP_DURATION;
    if (maxEnd < minEnd) return project;
    next = { ...clip, duration: clamp(time, minEnd, maxEnd) - clip.start };
  }

  const clips = track.clips.map((c) => (c.id === clipId ? next : c));
  return replaceClips(project, trackIndex, clips);
}

/**
 * 修改倍速（对齐剪映语义）：起点、入点与覆盖的素材范围都不变，
 * 因此时长按 倍速比 缩放；上限沿用 trimClip 右缘的规则——素材剩余长度 ÷ 新倍速，且不越过同轨下一段。
 * 关键帧按时间线秒记录，随时长等比缩放后仍贴在原来的素材内容上；淡入淡出不超过新时长的一半。
 */
export function setClipSpeed(project: Project, clipId: string, speed: number): Project {
  const loc = findClip(project, clipId);
  if (!loc) return project;
  const { clip, track, trackIndex } = loc;
  const oldSpeed = clip.speed || 1;
  const nextSpeed = clamp(speed, MIN_SPEED, MAX_SPEED);
  if (nextSpeed === oldSpeed) return project;

  const end = clipEnd(clip);
  const nextStart = track.clips
    .filter((c) => c.id !== clipId && c.start >= end - 1e-6)
    .reduce((min, c) => Math.min(min, c.start), Number.POSITIVE_INFINITY);
  const maxDuration = Math.min(
    Number.isFinite(nextStart) ? nextStart - clip.start : Number.POSITIVE_INFINITY,
    Math.max(MIN_CLIP_DURATION, (clip.source.duration - clip.in) / nextSpeed),
  );
  if (maxDuration < MIN_CLIP_DURATION) return project;

  const oldDuration = clip.duration || MIN_CLIP_DURATION;
  const duration = clamp(oldDuration * (oldSpeed / nextSpeed), MIN_CLIP_DURATION, maxDuration);
  const ratio = duration / oldDuration;
  const next: Clip = {
    ...clip,
    speed: nextSpeed,
    duration,
    fadeIn: Math.min(clip.fadeIn, duration / 2),
    fadeOut: Math.min(clip.fadeOut, duration / 2),
    keyframes: clip.keyframes
      .map((keyframe) => ({ ...keyframe, time: Math.min(duration, keyframe.time * ratio) }))
      .sort((a, b) => a.time - b.time),
  };
  const clips = track.clips.map((c) => (c.id === clipId ? next : c));
  return replaceClips(project, trackIndex, clips);
}

export interface MoveClipOptions {
  /** 目标轨道；省略则留在原轨道 */
  trackId?: string;
  /** 目标起点（秒）；省略则保持原起点 */
  start?: number;
}

/** 移动片段（可跨同类型轨道），自动避让已有片段。
 * 文字 / 贴纸片段只能在文字轨内移动，普通素材也不能移进文字轨。 */
export function moveClip(project: Project, clipId: string, options: MoveClipOptions = {}): Project {
  const loc = findClip(project, clipId);
  if (!loc) return project;
  const { clip, track, trackIndex } = loc;

  const targetIndex = options.trackId
    ? project.tracks.findIndex((t) => t.id === options.trackId)
    : trackIndex;
  if (targetIndex < 0) return project;

  const target = project.tracks[targetIndex];
  if (target.kind !== track.kind) return project;
  if ((target.id === TEXT_TRACK_ID) !== isTextClip(clip)) return project;

  // 先原轨道剔除，再放入目标轨道
  const tracks = project.tracks.map((t, i) =>
    i === trackIndex ? { ...t, clips: t.clips.filter((c) => c.id !== clipId) } : t,
  );
  const targetClips = targetIndex === trackIndex ? tracks[trackIndex].clips : tracks[targetIndex].clips;
  const duration = clip.duration;
  const start = resolveStart(targetClips, clipId, duration, options.start ?? clip.start);

  tracks[targetIndex] = {
    ...tracks[targetIndex],
    clips: sortClips([...targetClips, { ...clip, start }]),
  };
  return { ...project, tracks };
}