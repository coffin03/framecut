<script setup lang="ts">
/**
 * 预览合成：
 * - 按 layersAt(project, playhead) 取当前帧所有图层；
 * - 每个图层通过 VideoSource（WebCodecs）取到对应素材时间的帧；
 * - 在 2D canvas 上按项目分辨率做变换、透明度与混合模式合成。
 *
 * 渲染采用“最新优先”的串行队列：解码较慢时跳过中间帧，始终绘制最新播放头。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { layersAt, type Project } from '@framecut/core';
import { VideoSource, resolveSourceUrl } from '../media/videoSource';
import { playbackRef, proxyRevision } from '../media/proxy';
import { playbackQuality, playbackQualityCap } from './playbackQuality';
import { drawComposite } from './compositor';

const props = defineProps<{
  project: Project;
  playhead: number;
  playing: boolean;
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
const loading = ref(true);
const errorText = ref('');
const displayFps = ref(0);

const sources = new Map<string, VideoSource>();

let dirty = false;
let rendering = false;
let scheduled = false;
let raf = 0;
let resizeObserver: ResizeObserver | null = null;
let drawn = 0;
let fpsWindowStart = 0;
/** 上一次实际呈现的帧组合，用于区分「真的换了新帧」和「重复绘制同一帧」 */
let lastSignature = '';

/**
 * 预览画布输出尺寸（受预览画质档位控制，见 playbackQuality.ts）：
 * - 原画质：始终按工程分辨率合成；
 * - 其余：按屏幕实际显示大小合成，不超过工程分辨率；
 * - 流畅 / 低清：再把长边压到档位上限以内。
 */
function outputSize(element: HTMLCanvasElement): { width: number; height: number } {
  const rect = element.getBoundingClientRect();
  const project = props.project;
  if (!rect.width || !rect.height) return { width: project.width, height: project.height };
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const scale = playbackQuality.value === 'original' ? 1 : Math.min(1, (rect.width * dpr) / project.width);
  let width = project.width * scale;
  let height = project.height * scale;
  const cap = playbackQualityCap();
  if (cap > 0) {
    const squeeze = Math.min(1, cap / Math.max(width, height));
    width *= squeeze;
    height *= squeeze;
  }
  return {
    width: Math.max(2, Math.round(width / 2) * 2),
    height: Math.max(2, Math.round(height / 2) * 2),
  };
}

function getSource(ref: string): VideoSource {
  const cached = sources.get(ref);
  if (cached) return cached;

  // 原画质直接读原片；其余档位高清素材优先读 720p 代理，画质渲染留给导出
  const playable = playbackQuality.value === 'original' ? ref : playbackRef(ref);
  const source = new VideoSource(resolveSourceUrl(playable));
  sources.set(ref, source);
  void source.load().then(() => {
    if (source.status !== 'error') {
      // 素材解码就绪后补一帧，避免暂停在首帧时一直停在黑场
      schedule();
      return;
    }
    if (playable !== ref) {
      // 代理缺失 / 损坏时回退原片，避免整段画面黑屏
      source.dispose();
      const fallback = new VideoSource(resolveSourceUrl(ref));
      sources.set(ref, fallback);
      void fallback.load().then(() => {
        if (fallback.status === 'error') errorText.value = fallback.error;
      });
      schedule();
      return;
    }
    errorText.value = source.error;
  });
  return source;
}

function schedule(): void {
  dirty = true;
  if (rendering || scheduled) return;
  scheduled = true;
  raf = requestAnimationFrame(() => {
    scheduled = false;
    void pump();
  });
}

async function pump(): Promise<void> {
  if (rendering) return;
  rendering = true;
  try {
    while (dirty) {
      dirty = false;
      await renderOnce();
    }
  } finally {
    rendering = false;
  }
}

async function renderOnce(): Promise<void> {
  const element = canvas.value;
  if (!element) return;
  const project = props.project;
  const time = props.playhead;
  const layers = layersAt(project, time);

  // 先取帧再统一绘制，保证同一帧内所有图层时间一致；文字 / 贴纸没有素材帧
  const frames = await Promise.all(
    layers.map(async (layer) => {
      if (layer.clip.text) return null;
      const source = getSource(layer.clip.source.ref);
      try {
        return await source.frameAt(layer.sourceTime);
      } catch {
        return null;
      }
    }),
  );

  if (!canvas.value) return;
  try {
    drawComposite(canvas.value, project, layers, frames, outputSize(canvas.value));
  } catch {
    // 代理映射恢复会销毁旧数据源并关闭其帧，这一轮可能画不出来；下一轮走新数据源重绘
  }
  loading.value = false;

  // 音频轨不参与画面合成，错误只反映视频素材的真实状态（成功后会清掉旧提示）
  let firstError = '';
  for (const source of sources.values()) {
    if (source.status === 'error' && !firstError) firstError = source.error;
  }
  errorText.value = firstError;

  // 只在真的换上新帧时计入帧率：播放头按屏幕刷新率推进，素材只有 30fps，
  // 如果按绘制次数统计会虚高到 50+。
  const signature = layers.map((layer, index) => `${layer.clip.id}:${frames[index]?.timestamp ?? -1}`).join('|');
  if (signature !== lastSignature) {
    lastSignature = signature;
    measureFps();
  }
}

function measureFps(): void {
  const now = performance.now();
  if (!fpsWindowStart) {
    fpsWindowStart = now;
    drawn = 0;
    return;
  }
  drawn++;
  const elapsed = now - fpsWindowStart;
  if (elapsed >= 500) {
    displayFps.value = Math.round((drawn / elapsed) * 1000);
    fpsWindowStart = now;
    drawn = 0;
  }
}

const statusText = computed(() => {
  if (errorText.value) return errorText.value;
  if (loading.value) return '正在解码预览…';
  return `${props.playing ? '播放中 · ' : ''}${displayFps.value} fps`;
});

watch(
  () => props.playhead,
  () => {
    schedule();
  },
);

watch(
  () => props.project,
  () => {
    schedule();
  },
);

/** 丢掉所有视频源，下一帧按当前代理映射 / 画质档位重新建源 */
function rebuildSources(): void {
  for (const source of sources.values()) source.dispose();
  sources.clear();
  lastSignature = '';
  errorText.value = '';
  schedule();
}

// 刷新后代理映射是异步恢复的，可能晚于首帧渲染；恢复后重建数据源，让高清素材改读代理
watch(proxyRevision, rebuildSources);

// 切画质：原片 / 代理之间切换要重建数据源；只是画布缩放的话直接重绘
watch(playbackQuality, (next, prev) => {
  if ((next === 'original') !== (prev === 'original')) rebuildSources();
  else schedule();
});

onMounted(() => {
  // 先把工程里用到的视频素材全部预热，减少首帧等待；音频轨不参与画面合成
  for (const track of props.project.tracks) {
    if (track.kind !== 'video') continue;
    for (const clip of track.clips) {
      if (clip.source.kind === 'audio' || clip.source.kind === 'text') continue;
      getSource(clip.source.ref);
    }
  }
  // 窗口尺寸变化后按新的显示大小重新合成，避免画面发虚
  if (typeof ResizeObserver !== 'undefined' && canvas.value) {
    resizeObserver = new ResizeObserver(() => {
      schedule();
    });
    resizeObserver.observe(canvas.value);
  }
  schedule();
});

onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  resizeObserver?.disconnect();
  resizeObserver = null;
  for (const source of sources.values()) source.dispose();
  sources.clear();
});
</script>

<template>
  <canvas ref="canvas" class="preview-canvas" />
  <div class="preview-badge" :class="{ error: !!errorText }">{{ statusText }}</div>
</template>

<style scoped>
.preview-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  background: #000;
}

.preview-badge {
  position: absolute;
  left: 50%;
  bottom: 8px;
  transform: translateX(-50%);
  max-width: 60%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.45);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.7);
  pointer-events: none;
}

.preview-badge.error {
  color: #ff8080;
}
</style>