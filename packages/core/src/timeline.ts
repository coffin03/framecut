/**
 * 时间线数据模型。
 *
 * 设计约束：
 * 1. 工程文件是唯一事实（JSON 可序列化），预览与导出都从它求值；
 * 2. 素材只存引用，不拷贝文件；
 * 3. 所有时间单位统一为秒，只有交给编解码器时才转成微秒。
 */

export interface Project {
  version: 1;
  id: string;
  name: string;
  width: number;
  height: number;
  /** 时间线吸附 / 步进用的内部帧率，界面不暴露；成片帧率在导出时单独选（参考剪映） */
  fps: number;
  background: string;
  tracks: Track[];
}

export type TrackKind = 'video' | 'audio';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  hidden: boolean;
  clips: Clip[];
}

export interface MediaSource {
  id: string;
  /** text（文字 / 贴纸）没有素材文件，画面由合成器按 clip.text 现场绘制 */
  kind: 'video' | 'audio' | 'image' | 'text';
  name: string;
  /** Web 端是 FileSystemFileHandle 的 id，桌面端是绝对路径；文字片段为空串 */
  ref: string;
  duration: number;
  width?: number;
  height?: number;
}

export interface Transform {
  x: number;
  y: number;
  scale: number;
  rotation: number;
}

export type BlendMode = 'normal' | 'multiply' | 'screen' | 'add' | 'overlay';

export type EffectType =
  | 'lut'
  | 'blur'
  | 'brightness'
  | 'saturation'
  | 'contrast'
  | 'grayscale'
  | 'sepia';

export interface Effect {
  type: EffectType;
  value: number;
}

/** 文本 / 贴纸样式；坐标沿用片段的 transform，字号以 1080p 画面高度为基准 */
export interface TextStyle {
  content: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  /** 透明色用 rgba(0,0,0,0) 表示 */
  backgroundColor: string;
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  strokeColor: string;
  strokeWidth: number;
  /** text：文字；sticker：贴纸（emoji 大字号） */
  preset: 'text' | 'sticker';
  /** 贴纸面板中的 emoji，用于回显当前选中的贴纸 */
  stickerId?: string;
}

export type TransitionType = 'dissolve' | 'slide' | 'zoom' | 'black';

/** 片段起点处的转场，作用于同轨紧邻的前一个片段 */
export interface Transition {
  type: TransitionType;
  duration: number;
}

export type Easing = 'linear' | 'easeInOut';

export interface Keyframe {
  /** 相对片段起点的秒数 */
  time: number;
  property: 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'volume';
  value: number;
  easing: Easing;
}

export interface Clip {
  id: string;
  source: MediaSource;
  /** 在时间线上的起点（秒） */
  start: number;
  /** 在素材内的入点（秒） */
  in: number;
  /** 时长（秒） */
  duration: number;
  speed: number;
  transform: Transform;
  opacity: number;
  blendMode: BlendMode;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  effects: Effect[];
  keyframes: Keyframe[];
  /** 文字 / 贴纸片段的内容与样式；存在时画面不走素材解码 */
  text?: TextStyle;
  /** 片段起点处的转场（与同轨紧邻的前一个片段之间） */
  transition?: Transition;
}

/** 某一时刻参与合成的图层，按从下到上的顺序排列 */
export interface RenderLayer {
  clip: Clip;
  /** 素材内的播放位置（秒） */
  sourceTime: number;
  /** 该帧上生效的透明度（已叠加淡入淡出与关键帧） */
  opacity: number;
  /** 该帧上生效的变换（已叠加关键帧） */
  transform: Transform;
  blendMode: BlendMode;
}

export function clipEnd(clip: Clip): number {
  return clip.start + clip.duration;
}

export function totalDuration(project: Project): number {
  let end = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) end = Math.max(end, clipEnd(clip));
  }
  return end;
}

function easeValue(easing: Easing, t: number): number {
  if (easing === 'easeInOut') return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  return t;
}

/** 求某个属性在片段内某一时刻的值（关键帧线性插值） */
export function sampleKeyframes(clip: Clip, property: Keyframe['property'], localTime: number): number | null {
  const points = clip.keyframes
    .filter((k) => k.property === property)
    .sort((a, b) => a.time - b.time);
  if (points.length === 0) return null;
  if (localTime <= points[0].time) return points[0].value;
  const last = points[points.length - 1];
  if (localTime >= last.time) return last.value;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (localTime >= a.time && localTime <= b.time) {
      const span = b.time - a.time || 1;
      const t = easeValue(b.easing, (localTime - a.time) / span);
      return a.value + (b.value - a.value) * t;
    }
  }
  return last.value;
}

/** 同轨两段之间允许的最大空隙；超过就不算紧邻，转场不生效 */
export const TRANSITION_GAP = 0.06;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** 计算某个时间点上所有可见图层，供预览和导出共用 */
export function layersAt(project: Project, time: number): RenderLayer[] {
  const layers: RenderLayer[] = [];
  // 轨道数组前面的在下层，后面的在上层
  for (const track of project.tracks) {
    if (track.kind !== 'video' || track.hidden) continue;
    const clips = [...track.clips].sort((a, b) => a.start - b.start);
    for (let index = 0; index < clips.length; index++) {
      const clip = clips[index];
      const prev = index > 0 ? clips[index - 1] : null;
      const next = index + 1 < clips.length ? clips[index + 1] : null;
      // 只有紧邻前一段时，片段起点处的转场才生效
      const incoming =
        clip.transition && prev && Math.abs(clipEnd(prev) - clip.start) <= TRANSITION_GAP
          ? clip.transition
          : null;
      const transitionDuration =
        incoming && prev ? Math.min(incoming.duration, clip.duration, prev.duration) : 0;

      // 片段本体
      if (time >= clip.start && time < clipEnd(clip)) {
        const local = (time - clip.start) * clip.speed;
        // 关键帧按时间线秒记录（属性面板、时长上限都是时间线秒），不受倍速影响
        const keyTime = time - clip.start;
        let opacity = sampleKeyframes(clip, 'opacity', keyTime) ?? clip.opacity;
        if (clip.fadeIn > 0) opacity *= Math.min(1, (time - clip.start) / clip.fadeIn);
        if (clip.fadeOut > 0) opacity *= Math.min(1, (clipEnd(clip) - time) / clip.fadeOut);
        const transform: Transform = {
          x: sampleKeyframes(clip, 'x', keyTime) ?? clip.transform.x,
          y: sampleKeyframes(clip, 'y', keyTime) ?? clip.transform.y,
          scale: sampleKeyframes(clip, 'scale', keyTime) ?? clip.transform.scale,
          rotation: sampleKeyframes(clip, 'rotation', keyTime) ?? clip.transform.rotation,
        };
        if (incoming && transitionDuration > 0 && time < clip.start + transitionDuration) {
          const progress = (time - clip.start) / transitionDuration;
          if (incoming.type === 'dissolve' || incoming.type === 'black') opacity *= progress;
          if (incoming.type === 'slide') transform.x += (1 - progress) * project.width;
          if (incoming.type === 'zoom') transform.scale *= 1 - 0.18 * (1 - progress);
        }
        layers.push({
          clip,
          sourceTime: clip.in + local,
          opacity: clamp01(opacity),
          transform,
          blendMode: clip.blendMode,
        });
      }

      // 后一段带转场时，前一段延迟退场，形成真正的叠化 / 推出效果
      if (next?.transition && Math.abs(clipEnd(clip) - next.start) <= TRANSITION_GAP) {
        const duration = Math.min(next.transition.duration, clip.duration, next.duration);
        const end = clipEnd(clip);
        if (duration > 0 && time >= end && time < end + duration) {
          const progress = (time - end) / duration;
          const local = clip.duration * clip.speed;
          // 转场尾段保持片段结尾时的关键帧状态（时间线秒）
          const keyTime = clip.duration;
          let opacity = sampleKeyframes(clip, 'opacity', keyTime) ?? clip.opacity;
          const transform: Transform = {
            x: sampleKeyframes(clip, 'x', keyTime) ?? clip.transform.x,
            y: sampleKeyframes(clip, 'y', keyTime) ?? clip.transform.y,
            scale: sampleKeyframes(clip, 'scale', keyTime) ?? clip.transform.scale,
            rotation: sampleKeyframes(clip, 'rotation', keyTime) ?? clip.transform.rotation,
          };
          if (next.transition.type === 'dissolve') opacity *= 1 - progress;
          if (next.transition.type === 'black') opacity = 0;
          if (next.transition.type === 'slide') transform.x -= progress * project.width;
          if (next.transition.type === 'zoom') transform.scale *= 1 + 0.18 * progress;
          if (opacity > 0.001) {
            // 前一段结尾没有素材时保持最后一帧，避免转场中途黑闪
            let sourceTime = clip.in + local + (time - end) * clip.speed;
            if (clip.source.kind !== 'text') {
              const maxTime = Math.max(0, clip.source.duration - 1 / project.fps);
              sourceTime = Math.min(sourceTime, maxTime);
            }
            layers.push({
              clip,
              sourceTime,
              opacity: clamp01(opacity),
              transform,
              blendMode: clip.blendMode,
            });
          }
        }
      }
    }
  }
  return layers;
}

/** 生成一个用于验证的示例工程：三条视频轨 + 一条音频轨 */
export function createSampleProject(): Project {
  const makeSource = (id: string, name: string, ref: string, duration: number): MediaSource => ({
    id,
    kind: 'video',
    name,
    ref,
    duration,
    width: 1920,
    height: 1080,
  });

  const baseStyle = {
    speed: 1,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    opacity: 1,
    blendMode: 'normal' as BlendMode,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    effects: [] as Effect[],
    keyframes: [] as Keyframe[],
  };

  return {
    version: 1,
    id: 'sample-project',
    name: 'M0 验证工程',
    width: 1920,
    height: 1080,
    fps: 30,
    background: '#000000',
    tracks: [
      {
        id: 'track-v1',
        kind: 'video',
        name: '主画面',
        muted: false,
        hidden: false,
        clips: [
          {
            ...baseStyle,
            id: 'clip-1',
            source: makeSource('src-1', 'test-1080p.mp4', 'assets/generated/test-1080p.mp4', 10),
            start: 0,
            in: 0,
            duration: 6,
            fadeIn: 0.5,
            fadeOut: 0.5,
          },
          {
            ...baseStyle,
            id: 'clip-2',
            source: makeSource('src-1', 'test-1080p.mp4', 'assets/generated/test-1080p.mp4', 10),
            start: 6,
            in: 2,
            duration: 4,
            keyframes: [
              { time: 0, property: 'scale', value: 1, easing: 'easeInOut' },
              { time: 4, property: 'scale', value: 1.15, easing: 'easeInOut' },
            ],
          },
        ],
      },
      {
        id: 'track-v2',
        kind: 'video',
        name: '画中画',
        muted: false,
        hidden: false,
        clips: [
          {
            ...baseStyle,
            id: 'clip-3',
            source: makeSource('src-2', 'test-4k.mp4', 'assets/generated/test-4k.mp4', 5),
            start: 2,
            in: 0,
            duration: 4,
            transform: { x: 480, y: -240, scale: 0.35, rotation: 0 },
            opacity: 0.9,
            blendMode: 'screen',
          },
        ],
      },
      {
        id: 'track-a1',
        kind: 'audio',
        name: '背景音',
        muted: false,
        hidden: false,
        clips: [
          {
            ...baseStyle,
            id: 'clip-4',
            source: makeSource('src-3', 'music.mp4', 'assets/generated/music.mp4', 10),
            start: 0,
            in: 0,
            duration: 10,
            volume: 0.6,
          },
        ],
      },
    ],
  };
}