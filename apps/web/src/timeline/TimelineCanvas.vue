<script setup lang="ts">
/**
 * Canvas 时间线：
 * - 标尺 / 多轨道 / 片段 / 播放头全部自绘，保证缩放和长工程下的性能；
 * - 拖拽移动、左右边缘裁剪、滚轮缩放与横向滚动；
 * - 编辑结果通过事件交给上层，组件自身只维护拖拽预览。
 */
import { onBeforeUnmount, onMounted, ref, shallowRef, watch, watchEffect } from 'vue';
import { clipEnd, findClip, moveClip, snapToFrame, TEXT_TRACK_ID, trimClip, type Project } from '@framecut/core';
import { ASSET_MIME } from '../media/library';
import { TEXT_DRAG_MIME } from '../editor/presets';
import { ensureWaveform, getWaveform, waveformRevision } from '../media/waveform';
import { ensureFilmstrip, filmstripRevision, getFilmstrip } from '../media/filmstrip';
import {
  METRICS,
  SCROLLBAR_SIZE,
  drawTimeline,
  hitTest,
  maxScrollSec,
  maxScrollY,
  scrollbarRects,
  trackAt,
  xToTime,
  type Rect,
  type TimelineView,
  type TrackAction,
} from './renderer';

const props = defineProps<{
  project: Project;
  playhead: number;
  selectedId: string | null;
  /** 多选集合，selectedId 是其中的主选 */
  selectedIds: string[];
  pxPerSecond: number;
  /** 已丢失的素材引用，片段会画红色蒙层 */
  missingRefs: Set<string>;
}>();

const emit = defineEmits<{
  (e: 'update:playhead', value: number): void;
  (e: 'update:pxPerSecond', value: number): void;
  (e: 'select', payload: { clipId: string | null; additive: boolean }): void;
  (e: 'move', payload: { clipId: string; trackId: string; start: number }): void;
  (e: 'move-many', payload: { ids: string[]; delta: number }): void;
  (e: 'trim', payload: { clipId: string; edge: 'start' | 'end'; time: number }): void;
  (e: 'drop-asset', payload: { assetId: string; trackId: string | null; time: number }): void;
  (e: 'drop-text', payload: { kind: 'text' | 'sticker'; value: string; time: number }): void;
  (e: 'context-menu', payload: { clipId: string; trackId: string; x: number; y: number }): void;
  (e: 'track-toggle', payload: { trackId: string; action: TrackAction }): void;
}>();

const container = ref<HTMLDivElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const width = ref(0);
const containerHeight = ref(0);
const scrollSec = ref(0);
/** 轨道内容的纵向偏移：标尺固定，只有轨道素材上下滚 */
const scrollY = ref(0);
/** 悬停的滚动条轴，用于加亮滑块 */
const hoverScrollbar = ref<'x' | 'y' | null>(null);
/** 刚滚动 / 拖拽过：短暂显示滑块，停手后淡出 */
const scrollActive = ref(false);
let scrollTimer = 0;
const hoverId = ref<string | null>(null);
const cursor = ref('default');
const previewProject = shallowRef<Project | null>(null);
/** 素材卡片拖入时的高亮状态 */
const dropHover = ref(false);

type Intent =
  | { type: 'move'; clipId: string; trackId: string; start: number }
  | { type: 'move-many'; ids: string[]; delta: number }
  | { type: 'trim'; clipId: string; edge: 'start' | 'end'; time: number };

type DragState =
  | { mode: 'scrub' }
  | { mode: 'pan'; startX: number; startScroll: number }
  | { mode: 'hscroll'; grab: number }
  | { mode: 'vscroll'; grab: number }
  | {
      mode: 'move';
      clipId: string;
      movingIds: string[];
      grabOffset: number;
      originTrackIndex: number;
      startX: number;
      startY: number;
      moved: boolean;
    }
  | {
      mode: 'trim';
      clipId: string;
      edge: 'start' | 'end';
      startX: number;
      startY: number;
      moved: boolean;
    };

let drag: DragState | null = null;
let dragIntent: Intent | null = null;
let dragPointerId = -1;

function clampTime(seconds: number): number {
  const max = Math.max(props.project.tracks.reduce((end, track) => {
    for (const clip of track.clips) end = Math.max(end, clipEnd(clip));
    return end;
  }, 0), 0.1);
  return Math.min(max, Math.max(0, seconds));
}

/** 横向滚动：内容不足一屏时停在 0，拖动滚动条不会滚出空白 */
function setScrollSec(seconds: number): void {
  const max = maxScrollSec(props.project, width.value, props.pxPerSecond);
  scrollSec.value = Math.min(max, Math.max(0, seconds));
}

/** 纵向滚动：只滚轨道素材，标尺和滚动条本身不动 */
function setScrollY(offset: number): void {
  const max = maxScrollY(props.project, containerHeight.value);
  scrollY.value = Math.min(max, Math.max(0, offset));
}

function inRect(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

function currentScrollbars() {
  return scrollbarRects(props.project, width.value, containerHeight.value, viewState());
}

/** 拖动横向滑块：把指针位置换算成 0~1 的进度，再乘以最大滚动时间 */
function dragHScroll(pointerX: number, grab: number): void {
  const bars = currentScrollbars();
  const thumb = bars.xThumb;
  if (!thumb) return;
  const span = bars.xTrack.w - thumb.w;
  if (span <= 0) return;
  const progress = Math.min(1, Math.max(0, (pointerX - grab - bars.xTrack.x) / span));
  setScrollSec(progress * maxScrollSec(props.project, width.value, props.pxPerSecond));
}

function dragVScroll(pointerY: number, grab: number): void {
  const bars = currentScrollbars();
  const thumb = bars.yThumb;
  if (!thumb) return;
  const span = bars.yTrack.h - thumb.h;
  if (span <= 0) return;
  const progress = Math.min(1, Math.max(0, (pointerY - grab - bars.yTrack.y) / span));
  setScrollY(progress * maxScrollY(props.project, containerHeight.value));
}

/** 滚动 / 拖拽时让滑块显形，停手 900ms 后自动隐藏 */
function markScrollActive(): void {
  scrollActive.value = true;
  window.clearTimeout(scrollTimer);
  scrollTimer = window.setTimeout(() => {
    scrollActive.value = false;
  }, 900);
}

function viewState(): TimelineView {
  return {
    scrollSec: scrollSec.value,
    pxPerSecond: props.pxPerSecond,
    scrollY: scrollY.value,
    playhead: props.playhead,
    selectedId: props.selectedId,
    selectedIds: props.selectedIds,
    hoverId: hoverId.value,
    hoverScrollbar: hoverScrollbar.value,
    showScrollbars: scrollActive.value,
  };
}

function localPoint(event: { clientX: number; clientY: number }): { x: number; y: number } {
  const rect = canvas.value!.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function setPlayhead(seconds: number): void {
  emit('update:playhead', clampTime(snapToFrame(seconds, props.project.fps)));
}

/** 吸附阈值：屏幕上的 8 像素，缩放后依然手感一致 */
const SNAP_PX = 8;

/** 吸附参考点：播放头、工程起点、其它片段的首尾（跨轨对齐也生效） */
function snapPoints(excludeId: string): number[] {
  const points = [0, props.playhead];
  for (const track of props.project.tracks) {
    for (const clip of track.clips) {
      if (clip.id === excludeId) continue;
      points.push(clip.start, clipEnd(clip));
    }
  }
  return points;
}

/** 移动时同时尝试起点与终点吸附，取距离最近的那个 */
function snapStart(raw: number, duration: number, excludeId: string): number {
  const threshold = SNAP_PX / props.pxPerSecond;
  let best = raw;
  let bestDelta = threshold;
  for (const point of snapPoints(excludeId)) {
    const dStart = Math.abs(raw - point);
    if (dStart < bestDelta) {
      best = point;
      bestDelta = dStart;
    }
    const dEnd = Math.abs(raw + duration - point);
    if (dEnd < bestDelta) {
      best = point - duration;
      bestDelta = dEnd;
    }
  }
  return Math.max(0, best);
}

/** 裁剪边缘吸附到播放头 / 相邻片段边缘 */
function snapEdge(raw: number, excludeId: string): number {
  const threshold = SNAP_PX / props.pxPerSecond;
  let best = raw;
  let bestDelta = threshold;
  for (const point of snapPoints(excludeId)) {
    const delta = Math.abs(raw - point);
    if (delta < bestDelta) {
      best = point;
      bestDelta = delta;
    }
  }
  return Math.max(0, best);
}

/** 多选拖拽预览：按增量直接平移，松手时由上层统一校验避让结果 */
function moveSelection(base: Project, ids: string[], delta: number): Project {
  const moving = new Set(ids);
  return {
    ...base,
    tracks: base.tracks.map((track) => ({
      ...track,
      clips: track.clips.map((clip) =>
        moving.has(clip.id)
          ? { ...clip, start: Math.max(0, snapToFrame(clip.start + delta, base.fps)) }
          : clip,
      ),
    })),
  };
}

function onContextMenu(event: MouseEvent): void {
  if (!canvas.value) return;
  const { x, y } = localPoint(event);
  // 底部滚动条区域不弹片段菜单
  if (y >= containerHeight.value - SCROLLBAR_SIZE) return;
  const hit = hitTest(props.project, x, y, viewState());
  if (hit.type !== 'clip') return;
  event.preventDefault();
  // 右键已选中的片段时保留多选，方便对一组片段操作
  if (!props.selectedIds.includes(hit.clip.id)) emit('select', { clipId: hit.clip.id, additive: false });
  emit('context-menu', {
    clipId: hit.clip.id,
    trackId: props.project.tracks[hit.trackIndex].id,
    x: event.clientX,
    y: event.clientY,
  });
}

function onPointerDown(event: PointerEvent): void {
  if (!canvas.value || event.button !== 0) return;
  const { x, y } = localPoint(event);
  dragIntent = null;

  // 滚动条优先：滑块直接拖，轨道空白处按页跳
  const bars = currentScrollbars();
  const capture = (): void => {
    canvas.value!.setPointerCapture(event.pointerId);
    dragPointerId = event.pointerId;
  };
  if (bars.xThumb && inRect(bars.xThumb, x, y)) {
    capture();
    drag = { mode: 'hscroll', grab: x - bars.xThumb.x };
    hoverScrollbar.value = 'x';
    return;
  }
  if (bars.yThumb && inRect(bars.yThumb, x, y)) {
    capture();
    drag = { mode: 'vscroll', grab: y - bars.yThumb.y };
    hoverScrollbar.value = 'y';
    return;
  }
  if (bars.xThumb && inRect(bars.xTrack, x, y)) {
    capture();
    const grab = bars.xThumb.w / 2;
    drag = { mode: 'hscroll', grab };
    dragHScroll(x, grab);
    hoverScrollbar.value = 'x';
    return;
  }
  if (bars.yThumb && inRect(bars.yTrack, x, y)) {
    capture();
    const grab = bars.yThumb.h / 2;
    drag = { mode: 'vscroll', grab };
    dragVScroll(y, grab);
    hoverScrollbar.value = 'y';
    return;
  }

  // 滚动条占用的两条边不再透给片段 / 轨道，避免在滚动条上误拖片段
  if (x >= width.value - SCROLLBAR_SIZE || y >= containerHeight.value - SCROLLBAR_SIZE) {
    drag = null;
    return;
  }

  const hit = hitTest(props.project, x, y, viewState());

  // 轨道头部的静音 / 隐藏开关：点击即切换，不进入拖拽流程
  if (hit.type === 'track-toggle') {
    emit('track-toggle', {
      trackId: props.project.tracks[hit.trackIndex].id,
      action: hit.action,
    });
    return;
  }

  canvas.value.setPointerCapture(event.pointerId);
  dragPointerId = event.pointerId;

  if (hit.type === 'ruler') {
    drag = { mode: 'scrub' };
    setPlayhead(hit.time);
    return;
  }

  if (hit.type === 'clip') {
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    emit('select', { clipId: hit.clip.id, additive });
    if (hit.zone === 'body') {
      // 已选中的片段按住拖动时整组平移
      const group =
        !additive && props.selectedIds.includes(hit.clip.id) && props.selectedIds.length > 1
          ? [...props.selectedIds]
          : [hit.clip.id];
      drag = {
        mode: 'move',
        clipId: hit.clip.id,
        movingIds: group,
        grabOffset: hit.time - hit.clip.start,
        originTrackIndex: hit.trackIndex,
        startX: x,
        startY: y,
        moved: false,
      };
      cursor.value = 'grabbing';
    } else {
      drag = {
        mode: 'trim',
        clipId: hit.clip.id,
        edge: hit.zone === 'left' ? 'start' : 'end',
        startX: x,
        startY: y,
        moved: false,
      };
      cursor.value = 'ew-resize';
    }
    return;
  }

  if (hit.type === 'header') {
    drag = null;
    return;
  }

  // 空白处：非追加点击时取消选中，并准备拖拽平移
  if (!event.shiftKey && !event.ctrlKey && !event.metaKey) emit('select', { clipId: null, additive: false });
  drag = { mode: 'pan', startX: x, startScroll: scrollSec.value };
}

function onPointerMove(event: PointerEvent): void {
  if (!canvas.value) return;
  const { x, y } = localPoint(event);

  if (!drag) {
    // 先判断滚动条，避免把滚动条当成片段或空白
    const bars = currentScrollbars();
    if (bars.xThumb && inRect(bars.xTrack, x, y)) {
      hoverScrollbar.value = 'x';
      hoverId.value = null;
      cursor.value = 'default';
      return;
    }
    if (bars.yThumb && inRect(bars.yTrack, x, y)) {
      hoverScrollbar.value = 'y';
      hoverId.value = null;
      cursor.value = 'default';
      return;
    }
    hoverScrollbar.value = null;

    const hit = hitTest(props.project, x, y, viewState());
    hoverId.value = hit.type === 'clip' ? hit.clip.id : null;
    if (hit.type === 'clip') cursor.value = hit.zone === 'body' ? 'grab' : 'ew-resize';
    else if (hit.type === 'ruler' || hit.type === 'track-toggle') cursor.value = 'pointer';
    else cursor.value = 'default';
    return;
  }

  if (drag.mode === 'hscroll') {
    dragHScroll(x, drag.grab);
    return;
  }

  if (drag.mode === 'vscroll') {
    dragVScroll(y, drag.grab);
    return;
  }

  if (drag.mode === 'scrub') {
    setPlayhead(xToTime(x, { scrollSec: scrollSec.value, pxPerSecond: props.pxPerSecond }));
    return;
  }

  if (drag.mode === 'pan') {
    setScrollSec(drag.startScroll - (x - drag.startX) / props.pxPerSecond);
    return;
  }

  if (drag.mode === 'move') {
    const distance = Math.hypot(x - drag.startX, y - drag.startY);
    if (distance > 2) drag.moved = true;

    const multi = drag.movingIds.length > 1;
    const targetIndex = trackAt(props.project, y, METRICS, scrollY.value);
    const origin = props.project.tracks[drag.originTrackIndex];
    const candidate = targetIndex >= 0 ? props.project.tracks[targetIndex] : null;
    // 多选拖拽不跨轨；单选也只在「同类型 + 文字轨归属一致」的轨道间移动，
    // 避免把普通素材拖进文字轨（或把文字拖进普通视频轨）
    const sameTextScope = candidate ? (candidate.id === TEXT_TRACK_ID) === (origin.id === TEXT_TRACK_ID) : false;
    const targetTrack =
      !multi && candidate && candidate.kind === origin.kind && sameTextScope ? candidate : origin;

    const rawStart = xToTime(x, { scrollSec: scrollSec.value, pxPerSecond: props.pxPerSecond }) - drag.grabOffset;
    const dragging = findClip(props.project, drag.clipId);
    const snapped = snapStart(rawStart, dragging?.clip.duration ?? 0, drag.clipId);
    const start = Math.max(0, snapToFrame(snapped, props.project.fps));
    if (multi) {
      const delta = start - (dragging?.clip.start ?? 0);
      previewProject.value = moveSelection(props.project, drag.movingIds, delta);
      dragIntent = { type: 'move-many', ids: drag.movingIds, delta };
      return;
    }
    const preview = moveClip(props.project, drag.clipId, { trackId: targetTrack.id, start });
    previewProject.value = preview;

    const located = findClip(preview, drag.clipId);
    if (located) {
      dragIntent = { type: 'move', clipId: drag.clipId, trackId: targetTrack.id, start: located.clip.start };
    }
    return;
  }

  if (drag.mode === 'trim') {
    const distance = Math.hypot(x - drag.startX, y - drag.startY);
    if (distance > 2) drag.moved = true;

    const rawEdge = xToTime(x, { scrollSec: scrollSec.value, pxPerSecond: props.pxPerSecond });
    const time = snapToFrame(snapEdge(rawEdge, drag.clipId), props.project.fps);
    const preview = trimClip(props.project, drag.clipId, drag.edge, time);
    previewProject.value = preview;
    dragIntent = { type: 'trim', clipId: drag.clipId, edge: drag.edge, time };
  }
}

function onPointerUp(event: PointerEvent): void {
  if (canvas.value && dragPointerId >= 0 && canvas.value.hasPointerCapture(dragPointerId)) {
    canvas.value.releasePointerCapture(dragPointerId);
  }
  dragPointerId = -1;

  if (drag && (drag.mode === 'move' || drag.mode === 'trim') && drag.moved && dragIntent) {
    if (dragIntent.type === 'move') emit('move', dragIntent);
    else if (dragIntent.type === 'move-many') emit('move-many', dragIntent);
    else emit('trim', dragIntent);
  }

  drag = null;
  dragIntent = null;
  previewProject.value = null;
}

function onPointerCancel(): void {
  drag = null;
  dragIntent = null;
  previewProject.value = null;
  dragPointerId = -1;
}

function onWheel(event: WheelEvent): void {
  // 滚轮不再平移轨道内容：横向 / 纵向都交给滚动条拖动
  if (!event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  const rect = canvas.value?.getBoundingClientRect();
  if (!rect) return;
  const mouseX = event.clientX - rect.left;

  // 只保留 Ctrl / Cmd + 滚轮缩放，并以鼠标所在时间点为锚点
  const anchorTime = xToTime(mouseX, { scrollSec: scrollSec.value, pxPerSecond: props.pxPerSecond });
  const factor = Math.exp(-event.deltaY * 0.002);
  const next = Math.min(400, Math.max(4, props.pxPerSecond * factor));
  const nextScroll = anchorTime - (mouseX - METRICS.headerWidth) / next;
  const max = maxScrollSec(props.project, width.value, next);
  scrollSec.value = Math.min(max, Math.max(0, nextScroll));
  emit('update:pxPerSecond', Math.round(next * 10) / 10);
}

function onPointerLeave(): void {
  if (!drag) {
    hoverId.value = null;
    hoverScrollbar.value = null;
    cursor.value = 'default';
  }
}

/** 素材库卡片 / 文本贴纸拖入：只在自定义 MIME 上启用放置 */
function onAssetDragOver(event: DragEvent): void {
  const types = event.dataTransfer?.types;
  if (!types?.includes(ASSET_MIME) && !types?.includes(TEXT_DRAG_MIME)) return;
  event.preventDefault();
  event.dataTransfer!.dropEffect = 'copy';
  dropHover.value = true;
}

function onAssetDragLeave(): void {
  dropHover.value = false;
}

function onAssetDrop(event: DragEvent): void {
  dropHover.value = false;
  if (!canvas.value) return;

  const { x, y } = localPoint(event);
  const time = Math.max(
    0,
    snapToFrame(
      xToTime(x, { scrollSec: scrollSec.value, pxPerSecond: props.pxPerSecond }),
      props.project.fps,
    ),
  );

  // 文本 / 贴纸：落在拖放位置，交给文字轨
  const textPayload = event.dataTransfer?.getData(TEXT_DRAG_MIME);
  if (textPayload) {
    try {
      const parsed = JSON.parse(textPayload) as { kind: 'text' | 'sticker'; value: string };
      if (parsed.kind === 'text' || parsed.kind === 'sticker') {
        event.preventDefault();
        emit('drop-text', { kind: parsed.kind, value: parsed.value, time });
        return;
      }
    } catch {
      /* 数据损坏按未命中处理 */
    }
  }

  const assetId = event.dataTransfer?.getData(ASSET_MIME);
  if (!assetId) return;
  event.preventDefault();
  const index = trackAt(props.project, y, METRICS, scrollY.value);
  emit('drop-asset', {
    assetId,
    trackId: index >= 0 ? props.project.tracks[index].id : null,
    time,
  });
}

function draw(): void {
  const element = canvas.value;
  if (!element || width.value <= 0 || containerHeight.value <= 0) return;
  const dpr = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width.value * dpr);
  const pixelHeight = Math.round(containerHeight.value * dpr);
  if (element.width !== pixelWidth || element.height !== pixelHeight) {
    element.width = pixelWidth;
    element.height = pixelHeight;
  }
  const ctx = element.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawTimeline(
    ctx,
    previewProject.value ?? props.project,
    width.value,
    containerHeight.value,
    viewState(),
    METRICS,
    getWaveform,
    getFilmstrip,
    (ref) => props.missingRefs.has(ref),
  );
}

watchEffect(draw);

// 工程变化 / 缩放 / 面板尺寸变化后，重新夹紧滚动位置，避免滑块跑到内容之外
watch([() => props.project, () => props.pxPerSecond, containerHeight], () => {
  setScrollSec(scrollSec.value);
  setScrollY(scrollY.value);
});

// 滚动或缩放后短暂显示滚动条滑块
watch([scrollSec, scrollY, () => props.pxPerSecond], markScrollActive);

/** 音频轨按需生成波形，视频轨按需生成胶片条；已就绪或进行中的引用会自动去重 */
function scanMedia(project: Project): void {
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      // 文字 / 贴纸没有素材文件，不需要抽帧或波形
      if (clip.text || clip.source.kind === 'text') continue;
      // 丢失的素材不必再反复解码，等重新定位后 project 变化会重新触发
      if (props.missingRefs.has(clip.source.ref)) continue;
      if (track.kind === 'audio') void ensureWaveform(clip.source.ref, clip.source.name);
      else void ensureFilmstrip(clip.source.ref, clip.source.name);
    }
  }
}

watch(() => props.project, scanMedia, { immediate: true });
watch(waveformRevision, () => draw());
watch(filmstripRevision, () => draw());

let observer: ResizeObserver | null = null;

onMounted(() => {
  observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      width.value = entry.contentRect.width;
      containerHeight.value = entry.contentRect.height;
    }
  });
  if (container.value) observer.observe(container.value);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
  window.clearTimeout(scrollTimer);
});
</script>

<template>
  <div ref="container" class="timeline-host">
    <canvas
      ref="canvas"
      class="timeline-canvas"
      role="application"
      aria-label="时间线：拖动片段调整位置，右键打开片段菜单"
      :class="{ 'drop-target': dropHover }"
      :style="{ cursor }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
      @pointerleave="onPointerLeave"
      @contextmenu="onContextMenu"
      @wheel="onWheel"
      @dragover="onAssetDragOver"
      @dragleave="onAssetDragLeave"
      @drop="onAssetDrop"
    />
  </div>
</template>

<style scoped>
.timeline-host {
  position: relative;
  width: 100%;
  height: 100%;
  /* 时间线自己管滚动（标尺固定 + 底部/右侧滚动条），不再用原生滚动 */
  overflow: hidden;
  background: #17171a;
}
.timeline-canvas {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
}
.timeline-canvas.drop-target {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
</style>