<script setup lang="ts">
/**
 * 预览画布交互层：
 * - 点击命中当前帧最上层的元素（视频 / 文字 / 贴纸），选中同步到时间线与属性面板；
 * - 按住拖动改变片段位置：没有关键帧时直接改 transform.x / y，有关键帧时改写播放头处的关键帧；
 * - 选中框四角是缩放手柄（以元素锚点为基准，Shift 吸附到 0.05 步长），框底的圆钮是旋转手柄（Shift 吸附 15°）；
 * - 包围盒几何规则与 compositor 的绘制保持一致。
 *
 * 坐标：画布按工程分辨率拉伸铺满容器，屏幕点 → 工程点按容器宽高等比换算。
 */
import { computed, ref } from 'vue';
import { layersAt, type Project, type RenderLayer, type Transform } from '@framecut/core';

const props = defineProps<{
  project: Project;
  playhead: number;
  selectedId: string | null;
}>();

const emit = defineEmits<{
  select: [id: string | null, additive: boolean];
  /** values 是本次手势的目标绝对值；同一次拖拽 gesture 相同，用于合并成一步撤销 */
  transform: [payload: { clipId: string; values: Partial<Transform>; gesture: number }];
}>();

/** 图层在工程坐标系中的包围盒 */
interface LayerBox {
  /** 包围盒中心 */
  cx: number;
  cy: number;
  w: number;
  h: number;
  rotation: number;
  /** 变换锚点（合成器缩放 / 旋转围绕的点）：视频是包围盒中心，文字是基线锚点 */
  ax: number;
  ay: number;
}

type Mode = 'move' | 'scale' | 'rotate';

interface DragState {
  mode: Mode;
  clipId: string;
  pointerId: number;
  /** 按下时的屏幕坐标 */
  startX: number;
  startY: number;
  gesture: number;
  /** 超过阈值后才真正开始，避免单击也产生历史记录 */
  active: boolean;
  /** 锚点（工程坐标）与按下时采样的 transform，缩放 / 旋转都基于它们计算 */
  anchor: { x: number; y: number };
  origin: Transform;
  /** 按下时指针到锚点的距离（工程像素），缩放按它的比例计算 */
  startDist: number;
  /** 上一帧指针相对锚点的角度（度），逐帧累加差值以支持多圈旋转 */
  lastAngle: number;
  accumulated: number;
  cursor: string;
}

/** 拖拽阈值（屏幕像素） */
const DRAG_THRESHOLD = 3;
/** 缩放范围与属性面板一致 */
const MIN_SCALE = 0.1;
const MAX_SCALE = 4;

const root = ref<HTMLElement | null>(null);
const hoverId = ref<string | null>(null);
const dragging = ref(false);
const dragCursor = ref('move');

/** 文字包围盒要用和合成器相同的字体量宽，复用一个离屏 2D 上下文 */
const measureContext = document.createElement('canvas').getContext('2d');

/** 与 compositor 相同的几何：视频按「完整装进画面」再乘 scale；文字按量出的文字块 */
function layerBox(layer: RenderLayer, project: Project): LayerBox {
  const { clip, transform } = layer;
  const ax = project.width / 2 + transform.x;
  const ay = project.height / 2 + transform.y;
  const style = clip.text;
  if (style && measureContext) {
    const size = Math.max(6, ((style.fontSize * project.height) / 1080) * transform.scale);
    const lines = style.content.split('\n');
    const lineHeight = size * 1.26;
    measureContext.font = `${style.italic ? 'italic ' : ''}${style.bold ? '700 ' : '400 '}${size}px ${style.fontFamily}`;
    const widths = lines.map((line) => measureContext.measureText(line).width);
    const blockWidth = Math.max(size * 0.6, ...widths);
    const blockHeight = lines.length * lineHeight;
    const blockLeft = style.align === 'left' ? 0 : style.align === 'right' ? -blockWidth : -blockWidth / 2;
    return { cx: ax + blockLeft + blockWidth / 2, cy: ay, w: blockWidth, h: blockHeight, rotation: transform.rotation, ax, ay };
  }
  const sourceWidth = clip.source.width || project.width;
  const sourceHeight = clip.source.height || project.height;
  const fit = Math.min(project.width / sourceWidth, project.height / sourceHeight);
  return {
    cx: ax,
    cy: ay,
    w: sourceWidth * fit * transform.scale,
    h: sourceHeight * fit * transform.scale,
    rotation: transform.rotation,
    ax,
    ay,
  };
}

const layers = computed(() => layersAt(props.project, props.playhead));
const boxes = computed(() => layers.value.map((layer) => ({ layer, box: layerBox(layer, props.project) })));
const selectedEntry = computed(
  () => boxes.value.find((item) => item.layer.clip.id === props.selectedId) ?? null,
);

/** 点（工程坐标）是否落在旋转后的包围盒内 */
function inBox(box: LayerBox, x: number, y: number): boolean {
  const dx = x - box.ax;
  const dy = y - box.ay;
  const radians = (-box.rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const localX = dx * cos - dy * sin;
  const localY = dx * sin + dy * cos;
  // 包围盒中心相对锚点的偏移也转到局部坐标
  const ox = box.cx - box.ax;
  const oy = box.cy - box.ay;
  return (
    Math.abs(localX - (ox * cos - oy * sin)) <= box.w / 2 && Math.abs(localY - (ox * sin + oy * cos)) <= box.h / 2
  );
}

/** 从上层到下层找第一个命中的可见图层 */
function hitTest(x: number, y: number): { layer: RenderLayer; box: LayerBox } | null {
  for (let index = boxes.value.length - 1; index >= 0; index--) {
    const entry = boxes.value[index];
    if (entry.layer.opacity < 0.05) continue;
    if (inBox(entry.box, x, y)) return entry;
  }
  return null;
}

/** 屏幕点 → 工程坐标 */
function projectPoint(event: PointerEvent): { x: number; y: number } {
  const rect = root.value?.getBoundingClientRect();
  const width = rect?.width || props.project.width;
  const height = rect?.height || props.project.height;
  return {
    x: ((event.clientX - (rect?.left ?? 0)) / width) * props.project.width,
    y: ((event.clientY - (rect?.top ?? 0)) / height) * props.project.height,
  };
}

/** 选中元素的包围盒，换算成容器百分比定位；旋转围绕合成器锚点 */
const selectionStyle = computed(() => {
  const entry = selectedEntry.value;
  if (!entry) return null;
  const { box } = entry;
  const { width, height } = props.project;
  const left = box.cx - box.w / 2;
  const top = box.cy - box.h / 2;
  return {
    left: `${(left / width) * 100}%`,
    top: `${(top / height) * 100}%`,
    width: `${(box.w / width) * 100}%`,
    height: `${(box.h / height) * 100}%`,
    transform: `rotate(${box.rotation}deg)`,
    transformOrigin: `${((box.ax - left) / box.w) * 100}% ${((box.ay - top) / box.h) * 100}%`,
  };
});

const cursor = computed(() => (dragging.value ? dragCursor.value : hoverId.value ? 'move' : 'default'));

/** 每次按下生成新的手势号，同一次拖拽内的移动在历史里合并为一步 */
let gesture = 0;
let drag: DragState | null = null;

function beginGesture(
  event: PointerEvent,
  mode: Mode,
  layer: RenderLayer,
  box: LayerBox,
  nextCursor: string,
): void {
  if (!root.value) return;
  event.preventDefault();
  event.stopPropagation();
  root.value.setPointerCapture(event.pointerId);
  const point = projectPoint(event);
  drag = {
    mode,
    clipId: layer.clip.id,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    gesture: ++gesture,
    active: false,
    anchor: { x: box.ax, y: box.ay },
    origin: { ...layer.transform },
    startDist: Math.hypot(point.x - box.ax, point.y - box.ay) || 1,
    lastAngle: (Math.atan2(point.y - box.ay, point.x - box.ax) * 180) / Math.PI,
    accumulated: 0,
    cursor: nextCursor,
  };
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || !root.value) return;
  event.preventDefault();
  const point = projectPoint(event);
  const hit = hitTest(point.x, point.y);
  const additive = event.shiftKey || event.ctrlKey || event.metaKey;
  if (!hit) {
    if (!additive) emit('select', null, false);
    return;
  }
  emit('select', hit.layer.clip.id, additive);
  // Shift / Ctrl 点击只调整选中集合，不进入拖拽
  if (additive) return;
  beginGesture(event, 'move', hit.layer, hit.box, 'move');
}

function onScaleStart(event: PointerEvent, nextCursor: string): void {
  if (event.button !== 0) return;
  const entry = selectedEntry.value;
  if (entry) beginGesture(event, 'scale', entry.layer, entry.box, nextCursor);
}

function onRotateStart(event: PointerEvent): void {
  if (event.button !== 0) return;
  const entry = selectedEntry.value;
  if (entry) beginGesture(event, 'rotate', entry.layer, entry.box, 'grabbing');
}

function onPointerMove(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) {
    const point = projectPoint(event);
    hoverId.value = hitTest(point.x, point.y)?.layer.clip.id ?? null;
    return;
  }
  if (!drag.active) {
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) return;
    drag.active = true;
    dragging.value = true;
    dragCursor.value = drag.cursor;
  }
  const rect = root.value?.getBoundingClientRect();
  if (!rect?.width || !rect.height) return;
  if (drag.mode === 'move') {
    emit('transform', {
      clipId: drag.clipId,
      gesture: drag.gesture,
      values: {
        x: drag.origin.x + ((event.clientX - drag.startX) / rect.width) * props.project.width,
        y: drag.origin.y + ((event.clientY - drag.startY) / rect.height) * props.project.height,
      },
    });
    return;
  }
  const point = projectPoint(event);
  const dx = point.x - drag.anchor.x;
  const dy = point.y - drag.anchor.y;
  if (drag.mode === 'scale') {
    let scale = drag.origin.scale * (Math.hypot(dx, dy) / drag.startDist);
    if (event.shiftKey) scale = Math.round(scale / 0.05) * 0.05;
    emit('transform', {
      clipId: drag.clipId,
      gesture: drag.gesture,
      values: { scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale)) },
    });
    return;
  }
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  // 差值归一到 (-180, 180]，跨过 ±180° 时不会突然反转
  drag.accumulated += ((angle - drag.lastAngle + 540) % 360) - 180;
  drag.lastAngle = angle;
  let rotation = drag.origin.rotation + drag.accumulated;
  if (event.shiftKey) rotation = Math.round(rotation / 15) * 15;
  emit('transform', { clipId: drag.clipId, gesture: drag.gesture, values: { rotation } });
}

function onPointerUp(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  if (root.value?.hasPointerCapture(event.pointerId)) root.value.releasePointerCapture(event.pointerId);
  drag = null;
  dragging.value = false;
}

function onPointerLeave(): void {
  hoverId.value = null;
}
</script>

<template>
  <div
    ref="root"
    class="stage-overlay"
    :style="{ cursor }"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @pointerleave="onPointerLeave"
  >
    <div v-if="selectionStyle" class="stage-selection" :style="selectionStyle">
      <span class="stage-handle tl" @pointerdown="onScaleStart($event, 'nwse-resize')" />
      <span class="stage-handle tr" @pointerdown="onScaleStart($event, 'nesw-resize')" />
      <span class="stage-handle bl" @pointerdown="onScaleStart($event, 'nesw-resize')" />
      <span class="stage-handle br" @pointerdown="onScaleStart($event, 'nwse-resize')" />
      <span class="stage-rotate" title="拖动旋转" @pointerdown="onRotateStart">
        <svg class="rotate-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      </span>
    </div>
  </div>
</template>

<style scoped>
.stage-overlay {
  position: absolute;
  inset: 0;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
}

.stage-selection {
  position: absolute;
  border: 1.5px solid #fff;
  border-radius: 2px;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55), inset 0 0 0 1px rgba(0, 0, 0, 0.35);
  pointer-events: none;
}

/* 四角缩放手柄：14px 透明命中区，中心 8px 白方块 */
.stage-handle {
  position: absolute;
  width: 14px;
  height: 14px;
  margin: -7px 0 0 -7px;
  pointer-events: auto;
  touch-action: none;
}

.stage-handle::before {
  content: '';
  position: absolute;
  inset: 3px;
  background: #fff;
  border-radius: 1.5px;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6);
}

.stage-handle.tl {
  left: 0;
  top: 0;
  cursor: nwse-resize;
}

.stage-handle.tr {
  left: 100%;
  top: 0;
  cursor: nesw-resize;
}

.stage-handle.bl {
  left: 0;
  top: 100%;
  cursor: nesw-resize;
}

.stage-handle.br {
  left: 100%;
  top: 100%;
  cursor: nwse-resize;
}

/* 旋转手柄：框底居中的圆钮（深色底 + 白边），里面是旋转图标 */
.stage-rotate {
  position: absolute;
  left: 50%;
  top: 100%;
  width: 28px;
  height: 32px;
  margin-left: -14px;
  pointer-events: auto;
  touch-action: none;
  cursor: grab;
  color: #fff;
}

.stage-rotate::before {
  content: '';
  position: absolute;
  left: 50%;
  top: 11px;
  width: 16px;
  height: 16px;
  margin-left: -8px;
  box-sizing: border-box;
  border: 1.5px solid #fff;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.7);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
}

.rotate-icon {
  position: absolute;
  left: 50%;
  top: 14px;
  width: 10px;
  height: 10px;
  margin-left: -5px;
  pointer-events: none;
}
</style>
