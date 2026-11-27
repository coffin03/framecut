/**
 * 时间线 Canvas 渲染与命中测试。
 *
 * 这里不依赖 Vue，只接收纯数据和 2D 上下文，方便后续复用到桌面端。
 * 所有坐标使用 CSS 像素，DPR 缩放由调用方在 setTransform 中处理。
 */
import { clipEnd, type Clip, type Project } from '@framecut/core';

export interface TimelineMetrics {
  headerWidth: number;
  rulerHeight: number;
  trackHeight: number;
  trackGap: number;
  paddingTop: number;
  paddingBottom: number;
}

export const METRICS: TimelineMetrics = {
  headerWidth: 148,
  rulerHeight: 24,
  trackHeight: 52,
  trackGap: 4,
  paddingTop: 6,
  paddingBottom: 14,
};

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 单条轨道可执行的操作，全部收进左侧轨道头 */
export type TrackAction = 'mute' | 'hide' | 'up' | 'down' | 'remove';

/**
 * 轨道头操作按钮位置：左侧轨道类型图标，右侧一排操作按钮。
 * 两种轨道共用一套槽位，保证上下轨道的图标列对齐；音频轨没有「隐藏」，槽位留空。
 */
const TRACK_ACTION_SLOTS: TrackAction[] = ['hide', 'mute', 'up', 'down', 'remove'];

export interface TrackHeaderRects {
  /** 轨道类型图标（仅展示，不可点击） */
  icon: Rect;
  actions: Partial<Record<TrackAction, Rect>>;
}

export function trackActionRects(top: number, kind: 'video' | 'audio', m: TimelineMetrics = METRICS): TrackHeaderRects {
  const size = 18;
  const gap = 5;
  const iconSize = 16;
  const total = iconSize + gap + TRACK_ACTION_SLOTS.length * size + (TRACK_ACTION_SLOTS.length - 1) * gap;
  const startX = (m.headerWidth - total) / 2;
  const y = top + (m.trackHeight - size) / 2;
  const actions: Partial<Record<TrackAction, Rect>> = {};
  TRACK_ACTION_SLOTS.forEach((action, index) => {
    if (action === 'hide' && kind !== 'video') return;
    actions[action] = { x: startX + iconSize + gap + index * (size + gap), y, w: size, h: size };
  });
  return {
    icon: { x: startX, y: top + (m.trackHeight - iconSize) / 2, w: iconSize, h: iconSize },
    actions,
  };
}

function inRect(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

export interface TimelineView {
  scrollSec: number;
  pxPerSecond: number;
  /** 轨道内容的纵向偏移：标尺固定，只有轨道素材跟着上下滚 */
  scrollY: number;
  playhead: number;
  selectedId: string | null;
  /** 多选集合：全部高亮描边，但只有 selectedId 的主选显示裁剪手柄 */
  selectedIds?: string[];
  hoverId: string | null;
  /** 鼠标悬停在滚动条上的轴，用来加亮对应滑块 */
  hoverScrollbar?: 'x' | 'y' | null;
  /** 刚刚滚动过 / 正在拖动：短暂显示滑块，停下后淡出 */
  showScrollbars?: boolean;
}

/** 画波形需要的最小数据（与 media/waveform 的 WaveformData 结构一致） */
export interface WaveformPeaks {
  binsPerSecond: number;
  peaks: Float32Array;
}

export function trackTop(index: number, m: TimelineMetrics = METRICS): number {
  return m.rulerHeight + m.paddingTop + index * (m.trackHeight + m.trackGap);
}

export function contentHeight(project: Project, m: TimelineMetrics = METRICS): number {
  return trackTop(project.tracks.length, m) + m.paddingBottom;
}

/** 底部横向、右侧纵向滚动条的厚度（CSS 像素） */
export const SCROLLBAR_SIZE = 10;

/** 时间线内容总时长：所有轨道片段末尾的最大值 */
export function contentDuration(project: Project): number {
  let end = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) end = Math.max(end, clipEnd(clip));
  }
  return end;
}

/** 轨道内容区可视高度：标尺以下、横向滚动条以上 */
export function trackViewportHeight(height: number, m: TimelineMetrics = METRICS): number {
  return Math.max(0, height - m.rulerHeight - SCROLLBAR_SIZE);
}

/** 轨道内容总高度（不含标尺） */
export function tracksContentHeight(project: Project, m: TimelineMetrics = METRICS): number {
  return Math.max(0, contentHeight(project, m) - m.rulerHeight);
}

/** 纵向最多能滚动多少：轨道内容超出一屏的高度 */
export function maxScrollY(project: Project, height: number, m: TimelineMetrics = METRICS): number {
  return Math.max(0, tracksContentHeight(project, m) - trackViewportHeight(height, m));
}

/** 横向最多能滚动多少秒 */
export function maxScrollSec(
  project: Project,
  width: number,
  pxPerSecond: number,
  m: TimelineMetrics = METRICS,
): number {
  const viewport = Math.max(1, width - m.headerWidth - SCROLLBAR_SIZE);
  return Math.max(0, contentDuration(project) - viewport / pxPerSecond);
}

export function timeToX(time: number, view: Pick<TimelineView, 'scrollSec' | 'pxPerSecond'>, m: TimelineMetrics = METRICS): number {
  return m.headerWidth + (time - view.scrollSec) * view.pxPerSecond;
}

export function xToTime(x: number, view: Pick<TimelineView, 'scrollSec' | 'pxPerSecond'>, m: TimelineMetrics = METRICS): number {
  return view.scrollSec + (x - m.headerWidth) / view.pxPerSecond;
}

export type Hit =
  | { type: 'ruler'; time: number }
  | { type: 'clip'; clip: Clip; trackIndex: number; zone: 'left' | 'right' | 'body'; time: number }
  | { type: 'track-empty'; trackIndex: number; time: number }
  | { type: 'header'; trackIndex: number }
  | { type: 'track-toggle'; trackIndex: number; action: TrackAction }
  | { type: 'empty'; time: number };

export function hitTest(project: Project, x: number, y: number, view: TimelineView, m: TimelineMetrics = METRICS): Hit {
  const time = xToTime(x, view, m);
  if (y < m.rulerHeight) {
    return x >= m.headerWidth ? { type: 'ruler', time } : { type: 'empty', time };
  }

  let trackIndex = -1;
  for (let i = 0; i < project.tracks.length; i++) {
    const top = trackTop(i, m) - view.scrollY;
    if (y >= top && y <= top + m.trackHeight) {
      trackIndex = i;
      break;
    }
  }
  if (trackIndex < 0) return { type: 'empty', time };
  if (x < m.headerWidth) {
    const track = project.tracks[trackIndex];
    const rects = trackActionRects(trackTop(trackIndex, m) - view.scrollY, track.kind, m);
    for (const [action, rect] of Object.entries(rects.actions) as [TrackAction, Rect][]) {
      if (!inRect(rect, x, y)) continue;
      // 首条不能上移、末条不能下移、有片段不能删轨：这些位置按轨道头空白处理
      if (action === 'up' && trackIndex === 0) continue;
      if (action === 'down' && trackIndex === project.tracks.length - 1) continue;
      if (action === 'remove' && track.clips.length > 0) continue;
      return { type: 'track-toggle', trackIndex, action };
    }
    return { type: 'header', trackIndex };
  }

  const track = project.tracks[trackIndex];
  for (const clip of track.clips) {
    const left = timeToX(clip.start, view, m);
    const right = timeToX(clipEnd(clip), view, m);
    if (x < left || x > right) continue;
    const edge = Math.min(9, Math.max(4, (right - left) / 4));
    const zone: 'left' | 'right' | 'body' = x <= left + edge ? 'left' : x >= right - edge ? 'right' : 'body';
    return { type: 'clip', clip, trackIndex, zone, time };
  }
  return { type: 'track-empty', trackIndex, time };
}

/** 轨道高度范围内、指定 y 落在哪条轨道；返回 -1 表示不在任何轨道内 */
export function trackAt(
  project: Project,
  y: number,
  m: TimelineMetrics = METRICS,
  scrollY = 0,
): number {
  for (let i = 0; i < project.tracks.length; i++) {
    const top = trackTop(i, m) - scrollY;
    if (y >= top && y <= top + m.trackHeight) return i;
  }
  return -1;
}

export interface ScrollbarRects {
  /** 横向滚动条的整条轨道 */
  xTrack: Rect;
  /** 纵向滚动条的整条轨道 */
  yTrack: Rect;
  /** 横向滑块；内容不足一屏时为 null */
  xThumb: Rect | null;
  /** 纵向滑块；内容不足一屏时为 null */
  yThumb: Rect | null;
}

/**
 * 滚动条几何：横向固定在底部、纵向固定在右侧，滑块长度按内容与可视区比例换算。
 * 绘制与命中测试共用同一套坐标，缩放 / 增删轨道后重新调用即可。
 */
export function scrollbarRects(
  project: Project,
  width: number,
  height: number,
  view: Pick<TimelineView, 'scrollSec' | 'scrollY' | 'pxPerSecond'>,
  m: TimelineMetrics = METRICS,
): ScrollbarRects {
  const xTrack: Rect = {
    x: m.headerWidth,
    y: height - SCROLLBAR_SIZE,
    w: Math.max(0, width - m.headerWidth - SCROLLBAR_SIZE),
    h: SCROLLBAR_SIZE,
  };
  const yTrack: Rect = {
    x: width - SCROLLBAR_SIZE,
    y: m.rulerHeight,
    w: SCROLLBAR_SIZE,
    h: Math.max(0, height - m.rulerHeight - SCROLLBAR_SIZE),
  };

  const contentW = contentDuration(project) * view.pxPerSecond;
  let xThumb: Rect | null = null;
  if (xTrack.w > 0 && contentW > xTrack.w + 0.5) {
    const w = Math.max(36, (xTrack.w * xTrack.w) / contentW);
    const progress = Math.min(1, Math.max(0, (view.scrollSec * view.pxPerSecond) / (contentW - xTrack.w)));
    xThumb = { x: xTrack.x + progress * (xTrack.w - w), y: xTrack.y, w, h: xTrack.h };
  }

  const contentH = tracksContentHeight(project, m);
  let yThumb: Rect | null = null;
  if (yTrack.h > 0 && contentH > yTrack.h + 0.5) {
    const h = Math.max(28, (yTrack.h * yTrack.h) / contentH);
    const progress = Math.min(1, Math.max(0, view.scrollY / (contentH - yTrack.h)));
    yThumb = { x: yTrack.x, y: yTrack.y + progress * (yTrack.h - h), w: yTrack.w, h };
  }

  return { xTrack, yTrack, xThumb, yThumb };
}

/** 选择刻度间隔：保证相邻标签至少 64px，且取值是「好看」的数字 */
export function pickTickStep(pxPerSecond: number): number {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  for (const step of steps) {
    if (step * pxPerSecond >= 64) return step;
  }
  return steps[steps.length - 1];
}

export function formatShortTime(seconds: number, step: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const rest = safe - minutes * 60;
  if (step < 1) {
    return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
  }
  return `${minutes}:${String(Math.floor(rest)).padStart(2, '0')}`;
}

export function formatTimecode(seconds: number, fps = 30): string {
  const frames = Math.max(0, Math.round(seconds * fps));
  const total = Math.floor(frames / fps);
  const ff = frames % fps;
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}.${pad(ff)}`;
}

const CLIP_COLORS = ['#4f7cff', '#8b5cf6', '#10a37f', '#e07a2f', '#d6537d', '#2b93a8', '#6d9e2f'];

function sourceColor(sourceId: string): string {
  let hash = 0;
  for (let i = 0; i < sourceId.length; i++) hash = (hash * 31 + sourceId.charCodeAt(i)) >>> 0;
  return CLIP_COLORS[hash % CLIP_COLORS.length];
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function drawTimeline(
  ctx: CanvasRenderingContext2D,
  project: Project,
  width: number,
  height: number,
  view: TimelineView,
  m: TimelineMetrics = METRICS,
  waveformAt?: (ref: string) => WaveformPeaks | null,
  filmstripAt?: (ref: string) => HTMLImageElement[] | null,
  missingAt?: (ref: string) => boolean,
): void {
  ctx.clearRect(0, 0, width, height);

  // 底色
  ctx.fillStyle = '#17171a';
  ctx.fillRect(0, 0, width, height);

  const scrollY = view.scrollY;
  const contentTop = m.rulerHeight;
  const contentBottom = height - SCROLLBAR_SIZE;
  const contentRight = width - SCROLLBAR_SIZE;
  const areaW = Math.max(0, contentRight - m.headerWidth);
  const areaH = Math.max(0, contentBottom - contentTop);

  // 轨道区：标尺固定，素材随 scrollY 上下移动，超出可视区直接裁掉
  ctx.save();
  ctx.beginPath();
  ctx.rect(m.headerWidth, contentTop, areaW, areaH);
  ctx.clip();

  // 轨道条：圆角灰块，靠间隙分隔，平面化更接近剪辑软件
  project.tracks.forEach((_, index) => {
    const top = trackTop(index, m) - scrollY;
    if (top + m.trackHeight < contentTop || top > contentBottom) return;
    ctx.fillStyle = '#212126';
    roundRect(ctx, m.headerWidth + 4, top + 1, Math.max(0, areaW - 8), Math.max(0, m.trackHeight - 2), 6);
    ctx.fill();
  });

  // 很淡的竖向网格线，只对齐主刻度，方便对齐又不像表格
  const gridStep = pickTickStep(view.pxPerSecond);
  const firstGrid = Math.floor(view.scrollSec / gridStep) * gridStep;
  for (let t = firstGrid; ; t += gridStep) {
    const x = timeToX(t, view, m);
    if (x > contentRight) break;
    if (x < m.headerWidth) continue;
    ctx.fillStyle = 'rgba(255,255,255,0.035)';
    ctx.fillRect(Math.round(x) + 0.5, contentTop, 1, areaH);
  }

  // 片段
  project.tracks.forEach((track, trackIndex) => {
    const top = trackTop(trackIndex, m) - scrollY;
    if (top + m.trackHeight < contentTop || top > contentBottom) return;
    for (const clip of track.clips) {
      drawClip(
        ctx,
        clip,
        top,
        view,
        m,
        track.kind,
        view.selectedId === clip.id || Boolean(view.selectedIds?.includes(clip.id)),
        view.selectedId === clip.id,
        view.hoverId === clip.id,
        contentRight,
        waveformAt ? waveformAt(clip.source.ref) : null,
        filmstripAt ? filmstripAt(clip.source.ref) : null,
        missingAt ? missingAt(clip.source.ref) : false,
      );
    }
    // 静音 / 隐藏的轨道整体压暗，让「没有声音 / 没有画面」一眼可见
    if (track.muted || track.hidden) {
      ctx.fillStyle = 'rgba(8, 9, 12, 0.5)';
      ctx.fillRect(m.headerWidth, top, areaW, m.trackHeight);
    }
  });
  ctx.restore();

  // 轨道标题列：和轨道一起上下滚，但被标尺挡住的区域不画
  drawTrackHeaders(ctx, project, height, m, scrollY);

  // 滚动条：横向在底部、纵向在右侧
  drawScrollbars(ctx, project, width, height, view, m);

  // 标尺固定在顶部，永远不被轨道内容盖住
  drawRuler(ctx, width, view, m);

  // 播放头：细白线 + 顶部圆角手柄
  const px = timeToX(view.playhead, view, m);
  if (px >= m.headerWidth && px <= contentRight) {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
    ctx.shadowBlur = 4;
    ctx.fillStyle = '#e9ebef';
    ctx.fillRect(Math.round(px) - 0.5, 0, 1.5, contentBottom);
    roundRect(ctx, px - 4, 0, 9, 15, 3);
    ctx.fill();
    ctx.restore();
  }

  // 边框
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.beginPath();
  ctx.moveTo(0, m.rulerHeight + 0.5);
  ctx.lineTo(width, m.rulerHeight + 0.5);
  ctx.moveTo(m.headerWidth + 0.5, 0);
  ctx.lineTo(m.headerWidth + 0.5, contentBottom);
  ctx.moveTo(0, contentBottom + 0.5);
  ctx.lineTo(contentRight, contentBottom + 0.5);
  ctx.stroke();
}

/** 底部 / 右侧滚动条：轨道条常隐，滑块始终可见，悬停时加亮 */
function drawScrollbars(
  ctx: CanvasRenderingContext2D,
  project: Project,
  width: number,
  height: number,
  view: TimelineView,
  m: TimelineMetrics,
): void {
  const rects = scrollbarRects(project, width, height, view, m);
  const contentBottom = height - SCROLLBAR_SIZE;

  // 左下角与右下角补齐底色，避免出现穿透的空白
  ctx.fillStyle = '#191a1e';
  ctx.fillRect(0, contentBottom, m.headerWidth, SCROLLBAR_SIZE);
  ctx.fillStyle = '#17171a';
  ctx.fillRect(width - SCROLLBAR_SIZE, contentBottom, SCROLLBAR_SIZE, SCROLLBAR_SIZE);

  // 默认隐藏滑块，只在悬停滚动条或刚刚滚动过时显形
  const show = view.showScrollbars === true;
  const inset = 2;
  const thickness = SCROLLBAR_SIZE - inset * 2;
  const drawThumb = (rect: Rect, axis: 'x' | 'y'): void => {
    const hovered = view.hoverScrollbar === axis;
    if (!show && !hovered) return;
    ctx.fillStyle = hovered ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.22)';
    if (axis === 'x') roundRect(ctx, rect.x, rect.y + inset, rect.w, thickness, thickness / 2);
    else roundRect(ctx, rect.x + inset, rect.y, thickness, rect.h, thickness / 2);
    ctx.fill();
  };

  if (rects.xThumb) {
    if (show || view.hoverScrollbar === 'x') {
      ctx.fillStyle = 'rgba(255,255,255,0.025)';
      ctx.fillRect(rects.xTrack.x, rects.xTrack.y, rects.xTrack.w, rects.xTrack.h);
    }
    drawThumb(rects.xThumb, 'x');
  }
  if (rects.yThumb) {
    if (show || view.hoverScrollbar === 'y') {
      ctx.fillStyle = 'rgba(255,255,255,0.025)';
      ctx.fillRect(rects.yTrack.x, rects.yTrack.y, rects.yTrack.w, rects.yTrack.h);
    }
    drawThumb(rects.yThumb, 'y');
  }
}

function drawRuler(
  ctx: CanvasRenderingContext2D,
  width: number,
  view: TimelineView,
  m: TimelineMetrics,
): void {
  ctx.fillStyle = '#1d1d22';
  ctx.fillRect(0, 0, width, m.rulerHeight);

  const step = pickTickStep(view.pxPerSecond);
  const minor = step / 5;
  const ticksPerMajor = 5;

  ctx.save();
  ctx.beginPath();
  ctx.rect(m.headerWidth, 0, width - m.headerWidth, m.rulerHeight);
  ctx.clip();

  ctx.font = '10px system-ui, "Segoe UI", sans-serif';
  ctx.textBaseline = 'top';

  // 用整数下标推算刻度时间，避免 0.4 * n 的浮点误差把 4s 显示成 0:03
  const firstIndex = Math.floor(view.scrollSec / minor);
  for (let i = firstIndex; ; i++) {
    const t = i * minor;
    const x = timeToX(t, view, m);
    if (x > width) break;
    if (x < m.headerWidth) continue;
    const major = i % ticksPerMajor === 0;
    ctx.fillStyle = major ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.13)';
    const tickHeight = major ? 7 : 3;
    ctx.fillRect(Math.round(x) + 0.5, m.rulerHeight - tickHeight, 1, tickHeight);
    if (major) {
      ctx.fillStyle = '#7d838f';
      const labelTime = Math.round(t * 1000) / 1000;
      ctx.fillText(formatShortTime(labelTime, step), x + 5, 4);
    }
  }
  ctx.restore();
}

function drawTrackHeaders(
  ctx: CanvasRenderingContext2D,
  project: Project,
  height: number,
  m: TimelineMetrics,
  scrollY: number,
): void {
  const contentTop = m.rulerHeight;
  const contentBottom = height - SCROLLBAR_SIZE;
  const areaH = Math.max(0, contentBottom - contentTop);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, contentTop, m.headerWidth, areaH);
  ctx.clip();

  ctx.fillStyle = '#191a1e';
  ctx.fillRect(0, contentTop, m.headerWidth, areaH);

  project.tracks.forEach((track, index) => {
    const top = trackTop(index, m) - scrollY;
    if (top + m.trackHeight < contentTop || top > contentBottom) return;

    // 轨道头也做成圆角灰块，和右侧素材带对齐
    ctx.fillStyle = '#1f1f23';
    roundRect(ctx, 5, top + 2, Math.max(0, m.headerWidth - 10), Math.max(0, m.trackHeight - 4), 6);
    ctx.fill();

    // 轨道头的全部内容：类型图标 + 隐藏 / 静音 / 上移 / 下移 / 删除空轨
    const rects = trackActionRects(top, track.kind, m);
    drawTrackTypeIcon(ctx, rects.icon, track);
    if (rects.actions.hide) drawTrackToggle(ctx, rects.actions.hide, 'hide', track.hidden);
    drawTrackToggle(ctx, rects.actions.mute!, 'mute', track.muted);
    drawTrackToggle(ctx, rects.actions.up!, 'up', false, index === 0);
    drawTrackToggle(ctx, rects.actions.down!, 'down', false, index === project.tracks.length - 1);
    drawTrackToggle(ctx, rects.actions.remove!, 'remove', false, track.clips.length > 0);
  });

  ctx.restore();
  ctx.textAlign = 'left';
}

/** 轨道类型图标：视频轨胶片播放框、音频轨音符、文字轨 T（放在操作按钮前，仅展示不可点）。
 * 颜色与旁边按钮一致的中性灰，靠形状区分类型，避免高饱和色突兀。 */
function drawTrackTypeIcon(ctx: CanvasRenderingContext2D, rect: Rect, track: { kind: 'video' | 'audio'; id: string }): void {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  // 文字轨是挂 在视频轨道系下的专用轨（id 固定），用 T 字标识
  const variant: 'video' | 'audio' | 'text' = track.kind === 'audio' ? 'audio' : track.id === 'track-text' ? 'text' : 'video';
  const color = 'rgba(255,255,255,0.5)';

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (variant === 'video') {
    // 圆角框 + 内部播放三角
    roundRect(ctx, cx - 7, cy - 5.5, 14, 11, 2.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 1.6, cy - 2.6);
    ctx.lineTo(cx + 3.2, cy);
    ctx.lineTo(cx - 1.6, cy + 2.6);
    ctx.closePath();
    ctx.fill();
  } else if (variant === 'audio') {
    // 音符：实心符头 + 符杆 + 小旗
    ctx.beginPath();
    ctx.ellipse(cx - 2.4, cy + 4, 2.7, 2, -0.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx, cy + 3.6);
    ctx.lineTo(cx, cy - 6);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - 6);
    ctx.quadraticCurveTo(cx + 4.8, cy - 5.2, cx + 4.4, cy - 1.4);
    ctx.stroke();
  } else {
    // 文字轨：T 字
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('T', cx, cy + 0.5);
  }

  ctx.restore();
}

/** 轨道头图标按钮，开启时用警示色，停用时降到几乎不可见 */
function drawTrackToggle(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  kind: TrackAction,
  active: boolean,
  disabled = false,
): void {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const color = disabled ? 'rgba(255,255,255,0.14)' : active ? '#e8a33d' : 'rgba(255,255,255,0.5)';

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (kind === 'mute') {
    // 喇叭：实心箱体 + 两道声波，静音时换成斜杠
    ctx.beginPath();
    ctx.moveTo(cx - 6, cy - 2.2);
    ctx.lineTo(cx - 3.6, cy - 2.2);
    ctx.lineTo(cx - 0.6, cy - 4.6);
    ctx.lineTo(cx - 0.6, cy + 4.6);
    ctx.lineTo(cx - 3.6, cy + 2.2);
    ctx.lineTo(cx - 6, cy + 2.2);
    ctx.closePath();
    ctx.fill();
    if (active) {
      ctx.beginPath();
      ctx.moveTo(cx + 1.8, cy - 4.2);
      ctx.lineTo(cx + 5.8, cy + 4.2);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(cx + 0.4, cy, 2.9, -0.85, 0.85);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx + 0.4, cy, 5, -0.85, 0.85);
      ctx.stroke();
    }
  } else if (kind === 'hide') {
    // 眼睛
    ctx.beginPath();
    ctx.moveTo(cx - 6.5, cy);
    ctx.quadraticCurveTo(cx, cy - 7.2, cx + 6.5, cy);
    ctx.quadraticCurveTo(cx, cy + 7.2, cx - 6.5, cy);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 1.9, 0, Math.PI * 2);
    ctx.fill();
    if (active) {
      ctx.beginPath();
      ctx.moveTo(cx - 5.8, cy + 4);
      ctx.lineTo(cx + 5.8, cy - 4);
      ctx.stroke();
    }
  } else if (kind === 'up' || kind === 'down') {
    // 箭头：竖杆 + 箭头，比单独的折线更清楚是「移动」
    const dir = kind === 'up' ? -1 : 1;
    const tip = cy + dir * 4.7;
    const base = cy + dir * 1.1;
    ctx.beginPath();
    ctx.moveTo(cx, cy - dir * 4.6);
    ctx.lineTo(cx, cy + dir * 4.6);
    ctx.moveTo(cx - 3.6, base);
    ctx.lineTo(cx, tip);
    ctx.lineTo(cx + 3.6, base);
    ctx.stroke();
  } else {
    // 删除空轨道
    ctx.beginPath();
    ctx.moveTo(cx - 4.2, cy - 4.2);
    ctx.lineTo(cx + 4.2, cy + 4.2);
    ctx.moveTo(cx + 4.2, cy - 4.2);
    ctx.lineTo(cx - 4.2, cy + 4.2);
    ctx.stroke();
  }

  ctx.restore();
}

function drawClip(
  ctx: CanvasRenderingContext2D,
  clip: Clip,
  trackTopY: number,
  view: TimelineView,
  m: TimelineMetrics,
  kind: 'video' | 'audio',
  selected: boolean,
  primary: boolean,
  hovered: boolean,
  canvasWidth: number,
  waveform: WaveformPeaks | null,
  filmstrip: HTMLImageElement[] | null,
  missing: boolean,
): void {
  const left = timeToX(clip.start, view, m);
  const right = timeToX(clipEnd(clip), view, m);
  const w = Math.max(2, right - left);
  const top = trackTopY + 2;
  const h = m.trackHeight - 4;
  const style = clip.text;
  const color = style
    ? style.preset === 'sticker'
      ? '#e0559a'
      : '#8b5cf6'
    : sourceColor(clip.source.id);

  ctx.save();
  roundRect(ctx, left, top, w, h, 4);
  ctx.clip();

  // 主体：没有缩略图的片段用低饱和色块打底
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.26;
  ctx.fillRect(left, top, w, h);
  ctx.globalAlpha = 1;

  // 音频轨：波形就绪后画真实峰值，未就绪时用占位纹理
  if (kind === 'audio') {
    if (waveform && waveform.peaks.length > 0) {
      drawWaveform(ctx, clip, left, top, w, h, canvasWidth, m, waveform);
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      const center = top + h / 2;
      const base = 2.5;
      for (let x = left + 6; x < left + w - 4; x += 5) {
        const seed = Math.sin((x + clip.id.length * 13) * 0.35) * 0.5 + 0.5;
        const bar = base + seed * (h * 0.34);
        ctx.fillRect(x, center - bar, 2, bar * 2);
      }
    }
  }

  // 视频轨：胶片条就绪后用抽帧铺满片段，未就绪时保留纯色底；文字 / 贴纸没有素材帧
  if (kind === 'video' && !style && filmstrip && filmstrip.length > 0) {
    drawFilmstrip(ctx, clip, filmstrip, left, top, w, h, canvasWidth, m);
  }

  // 顶部名称条：整条铺满，左侧文件名、右侧时长，接近剪映的片段标签
  if (w > 34) {
    const barHeight = Math.min(15, h * 0.42);
    ctx.fillStyle = selected ? '#0a2a32' : 'rgba(13, 15, 20, 0.82)';
    ctx.fillRect(left, top, w, barHeight);

    const label = style ? style.content.replace(/\s*\n\s*/g, ' ') || '文字' : clip.source.name;
    const duration = `${clip.duration.toFixed(clip.duration < 10 ? 1 : 0)}s`;
    ctx.font = '10px system-ui, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';

    let textRight = left + w - 6;
    if (w > 96) {
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.textAlign = 'right';
      ctx.fillText(duration, textRight, top + barHeight / 2 + 0.5);
      ctx.textAlign = 'left';
      textRight -= Math.ceil(ctx.measureText(duration).width) + 8;
    }

    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    ctx.fillText(label, left + 6, top + barHeight / 2 + 0.5, Math.max(10, textRight - left - 6));
  }

  // 片段起点处的转场：左侧小菱形标记
  if (clip.transition && w > 24) {
    const cx = left + 13;
    const cy = top + h / 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 5);
    ctx.lineTo(cx + 5, cy);
    ctx.lineTo(cx, cy + 5);
    ctx.lineTo(cx - 5, cy);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fill();
  }

  // 已叠加特效：名称条下方的 FX 角标
  if (clip.effects.length > 0 && w > 56) {
    const badgeWidth = 22;
    const badgeLeft = left + w - badgeWidth - 5;
    roundRect(ctx, badgeLeft, top + 19, badgeWidth, 14, 3);
    ctx.fillStyle = 'rgba(10,12,18,0.66)';
    ctx.fill();
    ctx.fillStyle = '#9db4ff';
    ctx.font = '600 9px system-ui, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('FX', badgeLeft + badgeWidth / 2, top + 26.5);
    ctx.textAlign = 'left';
  }

  // 素材丢失：红色蒙层 + 虚线边框，右下角标注，便于在长工程里快速定位
  if (missing) {
    ctx.fillStyle = 'rgba(255,77,79,0.16)';
    ctx.fillRect(left, top, w, h);
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = 'rgba(255,77,79,0.72)';
    ctx.lineWidth = 1;
    ctx.strokeRect(left + 1, top + 1, Math.max(0, w - 2), h - 2);
    ctx.restore();
    if (w > 56) {
      ctx.fillStyle = '#ff9c9e';
      ctx.font = '10px system-ui, "Segoe UI", sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText('素材丢失', left + w - 8, top + h - 14);
      ctx.textAlign = 'left';
    }
  }

  // 选中/悬停描边：剪映式的青色描边，不做整块高亮
  if (selected || hovered) {
    roundRect(ctx, left + 0.75, top + 0.75, Math.max(0, w - 1.5), h - 1.5, 4);
    ctx.strokeStyle = selected ? '#2fd7e8' : 'rgba(255,255,255,0.35)';
    ctx.lineWidth = selected ? 1.5 : 1;
    ctx.stroke();
  }

  // 裁剪手柄只画在主选片段上，多选时其余片段仅描边
  if (primary && w > 22) {
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillRect(left + 2, top + h / 2 - 8, 3, 16);
    ctx.fillRect(left + w - 5, top + h / 2 - 8, 3, 16);
  }

  ctx.restore();
}

/**
 * 绘制音频波形：按可见像素列取样峰值，源时间由 in + 可见比例 * (时长 * 倍速) 换算。
 * 只遍历可见区间，长片段放大后也不会产生大量无效绘制。
 */
function drawWaveform(
  ctx: CanvasRenderingContext2D,
  clip: Clip,
  left: number,
  top: number,
  w: number,
  h: number,
  canvasWidth: number,
  m: TimelineMetrics,
  waveform: WaveformPeaks,
): void {
  const center = top + h / 2;
  const maxBar = h * 0.4;
  const sourceSpan = Math.max(0.001, clip.duration * clip.speed);
  const startX = Math.max(left + 2, m.headerWidth);
  const endX = Math.min(left + w - 2, canvasWidth);
  if (endX <= startX) return;

  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  for (let x = startX; x < endX; x += 2) {
    const sourceTime = clip.in + ((x - left) / w) * sourceSpan;
    const bin = Math.floor(sourceTime * waveform.binsPerSecond);
    if (bin < 0 || bin >= waveform.peaks.length) continue;
    const bar = Math.max(0.5, Math.min(1, waveform.peaks[bin]) * maxBar);
    ctx.fillRect(x, center - bar, 2, bar * 2);
  }
}

/**
 * 绘制视频轨胶片条：按片段高度算出格子宽度，每个格子画对应源时间的抽帧。
 * 只遍历可见格子；图片尚未加载时跳过，等加载完成后的重绘再补上。
 */
function drawFilmstrip(
  ctx: CanvasRenderingContext2D,
  clip: Clip,
  images: HTMLImageElement[],
  left: number,
  top: number,
  w: number,
  h: number,
  canvasWidth: number,
  m: TimelineMetrics,
): void {
  const sourceDuration = Math.max(0.001, clip.source.duration);
  const aspect = clip.source.width && clip.source.height ? clip.source.width / clip.source.height : 16 / 9;
  const tileWidth = Math.max(18, Math.round(h * aspect));
  const startX = Math.max(left, m.headerWidth);
  const endX = Math.min(left + w, canvasWidth);
  if (endX <= startX) return;

  const first = Math.floor((startX - left) / tileWidth);
  const last = Math.ceil((endX - left) / tileWidth);
  for (let index = first; index < last; index++) {
    const tileLeft = left + index * tileWidth;
    const x0 = Math.max(tileLeft, startX);
    const x1 = Math.min(tileLeft + tileWidth, endX);
    if (x1 <= x0) continue;

    // 用格子中心时间挑最近的抽帧
    const time = clip.in + (((x0 + x1) / 2 - left) / w) * clip.duration * clip.speed;
    const ratio = Math.min(0.999999, Math.max(0, time / sourceDuration));
    const image = images[Math.min(images.length - 1, Math.floor(ratio * images.length))];
    if (!image || !image.complete || image.naturalWidth === 0) continue;

    // 只画格子里可见的部分，缩放后不用整帧重采样
    const sx = ((x0 - tileLeft) / tileWidth) * image.naturalWidth;
    const sw = ((x1 - x0) / tileWidth) * image.naturalWidth;
    ctx.drawImage(image, sx, 0, Math.max(1, sw), image.naturalHeight, x0, top, x1 - x0, h);
  }
}