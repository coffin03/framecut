<script setup lang="ts">
/**
 * 封面选择弹层（剪映式）：
 * - 「视频帧」页：沿时间线采样缩略图组成帧条，点击 / 拖动选一帧当封面；
 * - 「本地」页：点击或拖入图片上传，下方显示封面地址；
 * - 底部「确定」把选中的封面交还导出弹层（视频帧按工程分辨率重新合成，保证清晰度）。
 */
import { computed, onMounted, ref } from 'vue';
import { layersAt, totalDuration, type Project, type RenderLayer } from '@framecut/core';
import { VideoSource, resolveSourceUrl, type DecodedFrame } from '../media/videoSource';
import { drawComposite } from '../preview/compositor';
import { imageFileToJpegCover } from '../media/coverImage';

const props = defineProps<{
  project: Project;
  /** 当前封面（JPEG dataURL） */
  cover: string;
  /** 自定义封面的来源文件名；空串表示封面就是视频当前帧 */
  coverName: string;
  /** 打开时的播放头位置，视频帧页默认选它 */
  playhead: number;
}>();
const emit = defineEmits<{
  (e: 'confirm', payload: { cover: string; name: string }): void;
  (e: 'close'): void;
}>();

type CoverTab = 'frame' | 'local';

const tab = ref<CoverTab>(props.coverName ? 'local' : 'frame');
/** 视频帧页选中的封面；打开时沿用调用方传来的封面 */
const frameCover = ref(props.coverName ? '' : props.cover);
/** 本地上传的封面 */
const localCover = ref(props.coverName ? props.cover : '');
const localName = ref(props.coverName);
/** 帧条缩略图：{ 时刻, dataURL } */
const thumbs = ref<{ time: number; url: string }[]>([]);
const pickTime = ref(Math.max(0, props.playhead));
const busy = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);
const stripRef = ref<HTMLElement | null>(null);

const duration = computed(() => totalDuration(props.project));
/** 帧条上黄色播放头的位置（百分比） */
const headLeft = computed(() => `${(pickTime.value / Math.max(0.001, duration.value)) * 100}%`);

/** 素材帧解码器按 ref 缓存，帧条采样时避免重复创建 */
const sourceCache = new Map<string, VideoSource>();
function sourceFor(ref: string): VideoSource {
  let source = sourceCache.get(ref);
  if (!source) {
    source = new VideoSource(resolveSourceUrl(ref));
    sourceCache.set(ref, source);
  }
  return source;
}

/**
 * 取一层对应的素材帧。
 * 解码器在跳转 / 复位后要从关键帧重喂上百帧，300ms 等不到就会返回 null
 * （等待期间早于目标的帧又被丢弃，缓存可能整段都是空的）；此时解码器已经热了，
 * 稍等再取一次通常立刻命中，所以取不到时自动重试。
 */
async function frameFor(layer: RenderLayer, attempt = 0): Promise<DecodedFrame | null> {
  // 文字 / 贴纸由合成器现场绘制，不需要素材帧
  if (layer.clip.text) return null;
  try {
    const frame = await sourceFor(layer.clip.source.ref).frameAt(layer.sourceTime);
    if (frame || attempt >= 2) return frame;
  } catch {
    if (attempt >= 2) return null;
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
  return frameFor(layer, attempt + 1);
}

/** 按时刻合成一帧并转成 JPEG dataURL；width 不给则按工程分辨率（封面上限 1920） */
async function renderFrame(time: number, width?: number): Promise<string> {
  const project = props.project;
  const target = Math.min(width ?? project.width, 1920);
  const scale = target / project.width;
  const layers = layersAt(project, time);
  const frames = await Promise.all(layers.map((layer) => frameFor(layer)));
  const canvas = document.createElement('canvas');
  drawComposite(canvas, project, layers, frames, {
    width: Math.max(2, Math.round((project.width * scale) / 2) * 2),
    height: Math.max(2, Math.round((project.height * scale) / 2) * 2),
  });
  return canvas.toDataURL('image/jpeg', 0.85);
}

/** 沿时间线均匀采样 10 张缩略图铺满帧条 */
async function buildStrip(): Promise<void> {
  const count = 10;
  const list: { time: number; url: string }[] = [];
  for (let i = 0; i < count; i++) {
    const time = ((i + 0.5) / count) * duration.value;
    try {
      list.push({ time, url: await renderFrame(time, 256) });
    } catch {
      /* 取不到帧的时刻直接跳过 */
    }
  }
  thumbs.value = list;
}

/** 预览渲染请求令牌：连续点击 / 拖动帧条时，只接受最新一次的结果 */
let renderToken = 0;

/** 选中某个时刻：更新播放头位置并重新合成预览 */
async function selectTime(time: number): Promise<void> {
  const token = ++renderToken;
  pickTime.value = Math.min(Math.max(0, time), duration.value);
  busy.value = true;
  try {
    const url = await renderFrame(pickTime.value, 960);
    if (token === renderToken) frameCover.value = url;
  } catch {
    /* 合成失败时保留上一张预览 */
  } finally {
    if (token === renderToken) busy.value = false;
  }
}

/** 帧条交互：按下即选中，按住拖动连续选帧 */
function onStripDown(event: PointerEvent): void {
  const strip = stripRef.value;
  if (!strip) return;
  const pick = (e: PointerEvent): void => {
    const rect = strip.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    void selectTime(ratio * duration.value);
  };
  pick(event);
  const move = (e: PointerEvent): void => pick(e);
  const up = (): void => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function pickFile(): void {
  fileInput.value?.click();
}

/** 选择本地图片（文件选择器或拖入） */
async function useImageFile(file: File | undefined | null): Promise<void> {
  if (!file) return;
  try {
    localCover.value = await imageFileToJpegCover(file);
    localName.value = file.name;
  } catch {
    /* 读取失败时保留原状 */
  }
}

function onFilePicked(event: Event): void {
  const input = event.target as HTMLInputElement;
  void useImageFile(input.files?.[0]);
  input.value = '';
}

function onDrop(event: DragEvent): void {
  void useImageFile(event.dataTransfer?.files?.[0]);
}

/** 确定：视频帧按全分辨率重新合成；本地直接用已上传的图片 */
async function confirm(): Promise<void> {
  if (tab.value === 'local') {
    if (localCover.value) emit('confirm', { cover: localCover.value, name: localName.value });
    else emit('close');
    return;
  }
  if (!frameCover.value) {
    emit('close');
    return;
  }
  busy.value = true;
  try {
    emit('confirm', { cover: await renderFrame(pickTime.value), name: '' });
  } catch {
    emit('confirm', { cover: frameCover.value, name: '' });
  } finally {
    busy.value = false;
  }
}

onMounted(() => {
  if (tab.value === 'frame' && duration.value > 0) {
    // 初始预览按播放头重新合成：调用方截的画布快照在视频还没解码出来时是黑帧
    void selectTime(pickTime.value);
    void buildStrip();
  }
});
</script>

<template>
  <div class="ctx-backdrop dim" @pointerdown.self="emit('close')">
    <div class="panel-dialog cover-dialog" @pointerdown.stop>
      <header>
        <h3>封面选择</h3>
        <button class="icon-btn" title="关闭" @click="emit('close')">
          <svg class="icon" aria-hidden="true"><use href="#i-close" /></svg>
        </button>
      </header>
      <div class="dialog-body cover-body">
        <!-- 顶部：视频帧页显示大预览；本地页有图显示图、无图显示拖放区 -->
        <div class="cover-stage">
          <template v-if="tab === 'frame'">
            <img v-if="frameCover" :src="frameCover" alt="" />
          </template>
          <template v-else>
            <img v-if="localCover" :src="localCover" alt="" />
            <div
              v-else
              class="cover-drop"
              @click="pickFile"
              @dragover.prevent
              @drop.prevent="onDrop"
            >
              <span class="cover-drop-plus">+</span>
              <strong>点击或将图片拖至此区域</strong>
              <span>（建议比例16:9）</span>
            </div>
          </template>
          <span v-if="busy" class="cover-busy">合成中…</span>
        </div>

        <!-- 分段切换：视频帧 / 本地 -->
        <div class="cover-tabs">
          <button :class="{ on: tab === 'frame' }" @click="tab = 'frame'">视频帧</button>
          <button :class="{ on: tab === 'local' }" @click="tab = 'local'">本地</button>
        </div>

        <!-- 视频帧页：缩略图帧条 + 黄色播放头 -->
        <div v-if="tab === 'frame'" ref="stripRef" class="cover-strip" @pointerdown="onStripDown">
          <img v-for="thumb in thumbs" :key="thumb.time" class="cover-strip-thumb" :src="thumb.url" alt="" />
          <span class="cover-strip-head" :style="{ left: headLeft }"></span>
        </div>

        <!-- 本地页：封面地址行 -->
        <div v-else class="cover-path">
          <span>封面地址</span>
          <input
            class="text-input"
            :value="localName"
            placeholder="未选择图片"
            readonly
          />
          <button class="btn sm cover-dots" title="选择图片" @click="pickFile">···</button>
          <button class="icon-btn" title="选择图片" @click="pickFile">
            <svg class="icon" aria-hidden="true"><use href="#i-folder" /></svg>
          </button>
        </div>

        <input
          ref="fileInput"
          class="hidden"
          type="file"
          accept="image/*"
          @change="onFilePicked"
        />
      </div>
      <footer class="dialog-foot">
        <span class="dialog-spacer" />
        <button class="btn ghost sm" @click="emit('close')">取消</button>
        <button class="btn primary sm" @click="confirm">确定</button>
      </footer>
    </div>
  </div>
</template>
