/**
 * 左侧「文本 / 贴纸 / 特效 / 转场」面板。
 *
 * 面板只负责挑选预设并抛事件，工程修改统一在 App.vue 里走 history.commit，
 * 这样撤销、自动保存、导出都沿用原有链路。
 */
<script setup lang="ts">
import { computed } from 'vue';
import { clipEnd, findClip, TRANSITION_GAP, type Project, type TextStyle, type TransitionType } from '@framecut/core';
import {
  EFFECT_PRESETS,
  FONT_OPTIONS,
  STICKERS,
  TEXT_DRAG_MIME,
  TEXT_PRESETS,
  TRANSITION_PRESETS,
  effectPreviewFilter,
  sameEffects,
  transitionName,
} from './presets';

const props = defineProps<{
  mode: 'text' | 'sticker' | 'effect' | 'transition';
  project: Project;
  selectedId: string | null;
}>();

const emit = defineEmits<{
  (event: 'add-text', presetId: string): void;
  (event: 'apply-font', fontFamily: string): void;
  (event: 'add-sticker', emoji: string): void;
  (event: 'apply-effect', presetId: string): void;
  (event: 'clear-effect'): void;
  (event: 'apply-transition', type: TransitionType): void;
  (event: 'clear-transition'): void;
}>();

const TITLES: Record<typeof props.mode, { title: string; hint: string }> = {
  text: { title: '文本', hint: '20 款文字样式；选中文字后可直接更换字体' },
  sticker: { title: '贴纸', hint: '一键添加 emoji 贴纸' },
  effect: { title: '特效', hint: '给选中片段叠加滤镜效果' },
  transition: { title: '转场', hint: '为相邻两段素材添加过渡' },
};

const TRANSITION_ICONS: Record<TransitionType, string> = {
  dissolve: '◐',
  slide: '⇥',
  zoom: '⤢',
  black: '●',
};

const selected = computed(() => (props.selectedId ? findClip(props.project, props.selectedId) : null));
/** 当前选中的是不是文字 / 贴纸片段，用于字体替换的可用状态 */
const textSelected = computed(() => !!selected.value?.clip.text);
const activeFontId = computed(() => {
  const stack = selected.value?.clip.text?.fontFamily;
  return stack ? FONT_OPTIONS.find((font) => font.stack === stack)?.id ?? '' : '';
});
const selectedEffects = computed(() => selected.value?.clip.effects ?? []);
const activeEffectId = computed(() => {
  if (selectedEffects.value.length === 0) return '';
  return EFFECT_PRESETS.find((preset) => sameEffects(preset.effects, selectedEffects.value))?.id ?? 'custom';
});
const activeEffectName = computed(() => {
  if (!activeEffectId.value) return '未添加';
  if (activeEffectId.value === 'custom') return '自定义组合';
  return EFFECT_PRESETS.find((preset) => preset.id === activeEffectId.value)?.name ?? '未添加';
});
const activeTransition = computed(() => selected.value?.clip.transition ?? null);
const canTransition = computed(() => {
  const located = selected.value;
  if (!located) return false;
  const clips = [...located.track.clips].sort((a, b) => a.start - b.start);
  const index = clips.findIndex((clip) => clip.id === located.clip.id);
  if (index <= 0) return false;
  return Math.abs(clipEnd(clips[index - 1]) - located.clip.start) <= TRANSITION_GAP;
});

/** 文本 / 贴纸卡片可拖入时间线：把类型与值放进自定义 MIME，由 TimelineCanvas 落点 */
function onDragStart(event: DragEvent, kind: 'text' | 'sticker', value: string): void {
  event.dataTransfer?.setData(TEXT_DRAG_MIME, JSON.stringify({ kind, value }));
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
}

/** 文本预设缩略图的样式（把 1080p 基准字号压到面板尺寸） */
function sampleStyle(style: Partial<TextStyle>): Record<string, string | undefined> {
  const hasBackground =
    !!style.backgroundColor && style.backgroundColor !== 'rgba(0,0,0,0)' && style.backgroundColor !== 'transparent';
  return {
    fontFamily: style.fontFamily ?? undefined,
    color: style.color ?? '#ffffff',
    fontWeight: style.bold ? '700' : '400',
    fontStyle: style.italic ? 'italic' : 'normal',
    fontSize: `${Math.min(22, Math.max(12, (style.fontSize ?? 96) / 8))}px`,
    background: hasBackground ? style.backgroundColor ?? 'transparent' : 'transparent',
    padding: hasBackground ? '1px 6px' : '0',
    borderRadius: '4px',
    WebkitTextStroke: style.strokeWidth
      ? `${Math.min(1.5, style.strokeWidth / 8)}px ${style.strokeColor ?? '#000'}`
      : '0',
  };
}
</script>

<template>
  <aside class="insert-panel">
    <header class="insert-head">
      <div class="insert-title">
        <h2>{{ TITLES[mode].title }}</h2>
        <span>{{ TITLES[mode].hint }}</span>
      </div>
    </header>

    <div class="insert-body">
      <!-- 文本 -->
      <template v-if="mode === 'text'">
        <div class="block-head">
          <strong>字体</strong>
          <em>{{ textSelected ? '点击应用到选中文字' : '先在时间线选中文字片段' }}</em>
        </div>
        <div class="font-grid">
          <button
            v-for="font in FONT_OPTIONS"
            :key="font.id"
            class="font-chip"
            :class="{ active: textSelected && activeFontId === font.id }"
            :style="{ fontFamily: font.stack }"
            :disabled="!textSelected"
            :title="font.stack"
            @click="emit('apply-font', font.stack)"
          >
            {{ font.name }}
          </button>
        </div>
        <div class="block-head">
          <strong>样式预设</strong>
          <em>{{ TEXT_PRESETS.length }} 款</em>
        </div>
        <button
          v-for="preset in TEXT_PRESETS"
          :key="preset.id"
          class="text-preset"
          draggable="true"
          title="点击添加到播放头，或拖到时间线指定位置"
          @dragstart="onDragStart($event, 'text', preset.id)"
          @click="emit('add-text', preset.id)"
        >
          <span class="text-sample" :style="sampleStyle(preset.style)">{{ preset.sample }}</span>
          <span class="preset-meta">
            <strong>{{ preset.name }}</strong>
            <em>添加到播放头</em>
          </span>
        </button>
      </template>

      <!-- 贴纸 -->
      <template v-else-if="mode === 'sticker'">
        <p class="insert-tip">点击贴纸添加到播放头，或直接拖到时间线；右侧属性面板可调整大小、位置与旋转。</p>
        <div class="sticker-grid">
          <button
            v-for="emoji in STICKERS"
            :key="emoji"
            class="sticker-cell"
            :title="`添加贴纸 ${emoji}`"
            draggable="true"
            @dragstart="onDragStart($event, 'sticker', emoji)"
            @click="emit('add-sticker', emoji)"
          >
            {{ emoji }}
          </button>
        </div>
      </template>

      <!-- 特效 -->
      <template v-else-if="mode === 'effect'">
        <p class="insert-tip">
          {{ selected ? '选择一个预设应用到当前片段：' : '先在时间线上选中一个片段，再应用特效。' }}
        </p>
        <div class="effect-grid">
          <button
            v-for="preset in EFFECT_PRESETS"
            :key="preset.id"
            class="effect-card"
            :class="{ active: activeEffectId === preset.id }"
            @click="emit('apply-effect', preset.id)"
          >
            <span class="effect-thumb">
              <!-- 效果图：同一张示例画面，按预设特效叠加 CSS 滤镜，所见即所得 -->
              <svg
                class="effect-scene"
                viewBox="0 0 160 90"
                :style="{ filter: effectPreviewFilter(preset.effects) }"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="fx-sky" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stop-color="#3d8fd1" />
                    <stop offset="0.55" stop-color="#9fd3ef" />
                    <stop offset="1" stop-color="#eaf6fb" />
                  </linearGradient>
                  <linearGradient id="fx-mount-far" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stop-color="#8ea9c9" />
                    <stop offset="1" stop-color="#5d7ba6" />
                  </linearGradient>
                  <linearGradient id="fx-mount-near" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stop-color="#4e7a63" />
                    <stop offset="1" stop-color="#2f5d4a" />
                  </linearGradient>
                  <linearGradient id="fx-lake" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stop-color="#7db9d9" />
                    <stop offset="1" stop-color="#3f7ba3" />
                  </linearGradient>
                </defs>
                <rect x="0" y="0" width="160" height="58" fill="url(#fx-sky)" />
                <circle cx="118" cy="24" r="20" fill="#fff3b0" opacity="0.28" />
                <circle cx="118" cy="24" r="13" fill="#fff3b0" opacity="0.95" />
                <g fill="#ffffff" opacity="0.9">
                  <ellipse cx="34" cy="20" rx="14" ry="5" />
                  <ellipse cx="44" cy="16" rx="9" ry="4.5" />
                  <ellipse cx="86" cy="14" rx="10" ry="4" />
                </g>
                <path d="M0 58 L34 30 L58 52 L86 22 L118 50 L140 36 L160 58 Z" fill="url(#fx-mount-far)" />
                <path d="M0 58 L26 40 L52 58 L78 42 L104 58 L132 44 L160 58 Z" fill="url(#fx-mount-near)" />
                <rect x="0" y="58" width="160" height="32" fill="url(#fx-lake)" />
                <ellipse cx="118" cy="66" rx="10" ry="2.5" fill="#ffe9a8" opacity="0.8" />
                <ellipse cx="118" cy="74" rx="7" ry="2" fill="#ffe9a8" opacity="0.45" />
                <path d="M0 90 L0 78 Q30 70 62 80 Q100 90 160 76 L160 90 Z" fill="#2b4f3a" />
              </svg>
            </span>
            <strong>{{ preset.name }}</strong>
            <em>{{ preset.description }}</em>
          </button>
        </div>
        <div v-if="selected" class="current-box">
          <span>当前效果</span>
          <strong>{{ activeEffectName }}</strong>
          <button v-if="selectedEffects.length" class="btn sm ghost" @click="emit('clear-effect')">移除特效</button>
        </div>
      </template>

      <!-- 转场 -->
      <template v-else>
        <p class="insert-tip">
          {{
            !selected
              ? '先选中后一段片段，再为它添加转场。'
              : canTransition
                ? '转场作用在当前片段与它前面的相邻片段之间：'
                : '当前片段前面没有紧邻片段，先把两段素材拼在一起。'
          }}
        </p>
        <div class="transition-list">
          <button
            v-for="preset in TRANSITION_PRESETS"
            :key="preset.type"
            class="transition-row"
            :class="{ active: activeTransition?.type === preset.type }"
            @click="emit('apply-transition', preset.type)"
          >
            <span class="transition-icon">{{ TRANSITION_ICONS[preset.type] }}</span>
            <span class="preset-meta">
              <strong>{{ preset.name }}</strong>
              <em>{{ preset.description }}</em>
            </span>
          </button>
        </div>
        <div v-if="selected && activeTransition" class="current-box">
          <span>当前转场</span>
          <strong>{{ transitionName(activeTransition.type) }} · {{ activeTransition.duration.toFixed(1) }}s</strong>
          <button class="btn sm ghost" @click="emit('clear-transition')">移除转场</button>
        </div>
      </template>
    </div>
  </aside>
</template>

<style scoped>
.insert-panel {
  display: flex;
  flex-direction: column;
  width: 280px;
  flex: none;
  min-height: 0;
  border-radius: var(--radius);
  background: var(--panel);
  overflow: hidden;
}

.insert-head {
  flex: none;
  padding: 14px 14px 10px;
  border-bottom: 1px solid var(--border);
}

.insert-title h2 {
  margin: 0 0 3px;
  font-size: 13px;
  font-weight: 600;
}

.insert-title span {
  font-size: 10.5px;
  color: var(--text-dim);
  line-height: 1.5;
}

.insert-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.insert-tip {
  margin: 0 0 2px;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--text-dim);
}

.preset-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  text-align: left;
}

.preset-meta strong {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

.preset-meta em {
  font-style: normal;
  font-size: 10px;
  color: var(--text-faint);
}

/* 字体与分组标题 */
.block-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin: 2px 0 -2px;
}

.block-head strong {
  font-size: 11px;
  font-weight: 600;
  color: var(--text);
}

.block-head em {
  font-style: normal;
  font-size: 9.5px;
  color: var(--text-faint);
  text-align: right;
}

.font-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}

.font-chip {
  height: 30px;
  padding: 0 4px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-2);
  color: var(--text);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, opacity 0.15s;
}

.font-chip:hover:not(:disabled) {
  border-color: var(--border-strong);
  background: var(--panel-3);
}

.font-chip.active {
  border-color: rgba(61, 123, 255, 0.65);
  background: rgba(61, 123, 255, 0.12);
}

.font-chip:disabled {
  opacity: 0.38;
  cursor: default;
}

/* 文本预设 */
.text-preset {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}

.text-preset:hover {
  border-color: var(--border-strong);
  background: var(--panel-3);
}

.text-sample {
  display: block;
  flex: none;
  width: 88px;
  height: 40px;
  line-height: 40px;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.04);
}

/* 贴纸 */
.sticker-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
}

.sticker-cell {
  display: grid;
  place-items: center;
  height: 54px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  font-size: 26px;
  line-height: 1;
  cursor: pointer;
  transition: transform 0.12s, border-color 0.15s, background 0.15s;
}

.sticker-cell:hover {
  transform: translateY(-1px) scale(1.04);
  border-color: var(--border-strong);
  background: var(--panel-3);
}

/* 特效 */
.effect-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}

.effect-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  cursor: pointer;
  text-align: left;
  transition: border-color 0.15s, background 0.15s;
}

.effect-card:hover {
  border-color: var(--border-strong);
  background: var(--panel-3);
}

.effect-card.active {
  border-color: rgba(61, 123, 255, 0.65);
  background: rgba(61, 123, 255, 0.12);
}

/* 特效缩略图：示例画面按预设特效加滤镜；场景外扩 2px 让模糊边缘落在裁切区外 */
.effect-thumb {
  position: relative;
  display: block;
  align-self: stretch;
  aspect-ratio: 16 / 9;
  border-radius: 6px;
  overflow: hidden;
  background: #16203a;
}

.effect-scene {
  position: absolute;
  inset: -2px;
  width: calc(100% + 4px);
  height: calc(100% + 4px);
  display: block;
}

.effect-card strong {
  font-size: 11.5px;
  font-weight: 600;
}

.effect-card em {
  font-style: normal;
  font-size: 9.5px;
  color: var(--text-faint);
}

/* 转场 */
.transition-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.transition-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, opacity 0.15s;
}

.transition-row:hover {
  border-color: var(--border-strong);
  background: var(--panel-3);
}

.transition-row.active {
  border-color: rgba(61, 123, 255, 0.65);
  background: rgba(61, 123, 255, 0.12);
}

.transition-icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex: none;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  color: #9db4ff;
  font-size: 15px;
}

.current-box {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  padding: 8px 10px;
  border: 1px dashed var(--border-strong);
  border-radius: 8px;
  font-size: 10.5px;
  color: var(--text-dim);
}

.current-box strong {
  flex: 1;
  font-size: 11.5px;
  color: var(--text);
}

.current-box .btn {
  flex: none;
}
</style>