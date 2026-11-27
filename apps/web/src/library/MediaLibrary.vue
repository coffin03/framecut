<script setup lang="ts">
/**
 * 素材库面板。
 *
 * - 选择 / 拖入本地视频或音频后解析元数据、生成首帧 / 波形缩略图，并写入 OPFS；
 * - 卡片可以拖到时间线，也可以点「+」或双击直接追加到播放头位置；
 * - 素材元数据由父组件持有并持久化，组件只负责导入与交互。
 */
import { computed, ref } from 'vue';
import {
  ASSET_MIME,
  deleteAsset,
  formatSize,
  importMediaFile,
  type LibraryAsset,
} from '../media/library';
import { isOpfsSupported } from '../media/opfs';
import { enqueueTask } from '../media/taskQueue';

const props = defineProps<{
  assets: LibraryAsset[];
  /** 文件已丢失的素材引用，卡片会提示并引导重新定位 */
  missingRefs: Set<string>;
  /** media：全部素材；audio：只看音频素材 */
  variant?: 'media' | 'audio';
}>();

const emit = defineEmits<{
  (e: 'update:assets', value: LibraryAsset[]): void;
  (e: 'add', payload: { asset: LibraryAsset }): void;
  (e: 'relink-request', asset: LibraryAsset): void;
}>();

const fileInput = ref<HTMLInputElement | null>(null);
const dragOver = ref(false);
const importing = ref(false);
const errors = ref<string[]>([]);

const opfsReady = isOpfsSupported();

/** 音频模块只展示音频素材，切回媒体模块时恢复全部 */
const isAudioOnly = computed(() => props.variant === 'audio');
const shownAssets = computed(() =>
  isAudioOnly.value ? props.assets.filter((asset) => asset.kind === 'audio') : props.assets,
);

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * 添加请求去重：双击「+」按钮时浏览器会先发两次 click 再发 dblclick，
 * 这里按素材在很短时间内只接受一次，避免一次双击插入多个片段。
 */
const lastAddAt = new Map<string, number>();

function requestAdd(asset: LibraryAsset): void {
  // 文件已丢失时不能插入，先从卡片上的「重新定位」找回文件
  if (props.missingRefs.has(asset.ref)) return;
  const now = performance.now();
  if (now - (lastAddAt.get(asset.id) ?? 0) < 400) return;
  lastAddAt.set(asset.id, now);
  emit('add', { asset });
}

function pickFiles(): void {
  fileInput.value?.click();
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  if (input.files?.length) void importFiles(Array.from(input.files));
  input.value = '';
}

/** 同一批文件按顺序导入，避免多个解码器同时抢占硬件资源 */
async function importFiles(files: File[]): Promise<void> {
  if (files.length === 0) return;
  const merged = [...props.assets];
  errors.value = [];
  importing.value = true;

  for (const file of files) {
    try {
      const asset = await enqueueTask(`导入素材 · ${file.name}`, (report) =>
        importMediaFile(file, report),
      );
      merged.push(asset);
      emit('update:assets', [...merged]);
    } catch (error) {
      errors.value = [...errors.value, `${file.name}：${error instanceof Error ? error.message : String(error)}`];
    }
  }

  importing.value = false;
}

function onDragStart(event: DragEvent, asset: LibraryAsset): void {
  if (!event.dataTransfer) return;
  event.dataTransfer.setData(ASSET_MIME, asset.id);
  event.dataTransfer.effectAllowed = 'copy';
}

function onDragOver(event: DragEvent): void {
  event.preventDefault();
  dragOver.value = true;
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
}

function onDragLeave(event: DragEvent): void {
  // 只在真正离开面板时收起高亮，避免进出子元素时闪烁
  const related = event.relatedTarget as Node | null;
  if (related && (event.currentTarget as HTMLElement).contains(related)) return;
  dragOver.value = false;
}

function onDrop(event: DragEvent): void {
  event.preventDefault();
  dragOver.value = false;
  if (event.dataTransfer?.files.length) {
    void importFiles(Array.from(event.dataTransfer.files));
  }
}

async function remove(asset: LibraryAsset): Promise<void> {
  await deleteAsset(asset);
  emit(
    'update:assets',
    props.assets.filter((item) => item.id !== asset.id),
  );
}
</script>

<template>
  <aside
    class="media-panel"
    :class="{ 'drag-over': dragOver }"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div class="media-head">
      <span class="media-title">{{ isAudioOnly ? '音频素材' : '本地素材' }}</span>
      <button class="import-btn" :disabled="!opfsReady || importing" @click="pickFiles">
        {{ importing ? '导入中…' : '+ 导入' }}
      </button>
      <input
        ref="fileInput"
        class="file-input"
        type="file"
        accept="video/mp4,video/quicktime,audio/*,.mp4,.mov,.m4v,.mp3,.wav,.m4a,.aac,.ogg,.flac"
        multiple
        @change="onFileChange"
      />
    </div>

    <p v-if="!opfsReady" class="media-warn">当前浏览器不支持 OPFS，无法导入本地素材。</p>

    <div v-if="errors.length" class="media-errors">
      <div v-for="(message, index) in errors" :key="index" class="media-error" @click="errors.splice(index, 1)">
        {{ message }}
      </div>
    </div>

    <div class="media-grid">
      <div
        v-for="asset in shownAssets"
        :key="asset.id"
        class="media-card"
        :class="{ 'is-missing': missingRefs.has(asset.ref) }"
        :draggable="!missingRefs.has(asset.ref)"
        :title="
          missingRefs.has(asset.ref)
            ? `${asset.name}\n素材文件已丢失，点击「重新定位」选择本地文件`
            : `${asset.name}\n${asset.kind === 'audio' ? '音频' : `${asset.width}×${asset.height}`} · ${asset.duration.toFixed(1)}s · ${formatSize(asset.size)}\n拖到时间线或双击添加`
        "
        @dragstart="onDragStart($event, asset)"
        @dblclick.stop="requestAdd(asset)"
      >
        <div class="thumb">
          <img v-if="asset.thumbnail" :src="asset.thumbnail" alt="" draggable="false" />
          <span v-else class="thumb-fallback">{{ asset.kind === 'audio' ? '音频' : 'MP4' }}</span>
          <span class="thumb-duration">{{ formatDuration(asset.duration) }}</span>
          <span
            v-if="asset.proxyRef"
            class="thumb-proxy"
            title="预览与胶片条使用 720p 代理，导出仍用原片"
          >
            代理
          </span>
          <button
            v-if="!missingRefs.has(asset.ref)"
            class="thumb-add"
            title="添加到时间线"
            @click.stop="requestAdd(asset)"
            @dblclick.stop
          >
            +
          </button>
          <button class="thumb-remove" title="从素材库删除" @click.stop="remove(asset)" @dblclick.stop>×</button>
          <div v-if="missingRefs.has(asset.ref)" class="thumb-missing">
            <span class="thumb-missing-label">素材丢失</span>
            <button class="thumb-relink" @click.stop="emit('relink-request', asset)" @dblclick.stop>
              重新定位
            </button>
          </div>
        </div>
        <div class="thumb-meta">
          <span class="thumb-name">{{ asset.name }}</span>
          <span class="thumb-spec">{{ asset.kind === 'audio' ? '音频' : `${asset.width}×${asset.height}` }}</span>
        </div>
      </div>

      <div v-if="shownAssets.length === 0 && !importing" class="media-empty">
        <template v-if="isAudioOnly">
          <strong>还没有音频素材</strong>
          <span>支持 MP3 / WAV / M4A / AAC</span>
          <span>拖入文件或点击「导入」添加</span>
        </template>
        <template v-else>
          <strong>拖入视频或音频开始剪辑</strong>
          <span>视频 MP4 / MOV，音频 MP3 / WAV / M4A</span>
          <span>单文件 ≤ 512 MB，素材保存在浏览器本地（OPFS）</span>
        </template>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.media-panel {
  display: flex;
  flex-direction: column;
  width: 280px;
  flex: none;
  min-height: 0;
  border-radius: var(--radius);
  background: var(--panel);
  overflow: hidden;
  transition: box-shadow 0.15s;
}

.media-panel.drag-over {
  box-shadow: inset 0 0 0 2px var(--accent);
}

.media-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 40px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
}

.media-title {
  font-size: 12px;
  font-weight: 600;
}

.import-btn {
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-2);
  font-size: 11px;
  cursor: pointer;
}

.import-btn:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.18);
  background: #262631;
}

.import-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.file-input {
  display: none;
}

.media-warn {
  margin: 8px 12px 0;
  font-size: 11px;
  line-height: 1.5;
  color: #ffb454;
}

.media-errors {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 8px 12px 0;
}

.media-error {
  padding: 5px 8px;
  border-radius: 6px;
  background: rgba(255, 77, 79, 0.14);
  color: #ff9c9e;
  font-size: 11px;
  line-height: 1.4;
  cursor: pointer;
}

.media-grid {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-content: start;
  gap: 8px;
  padding: 12px;
}

.media-card {
  position: relative;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel-2);
  overflow: hidden;
  cursor: grab;
  transition: border-color 0.15s, transform 0.15s;
}

.media-card:hover {
  border-color: rgba(255, 255, 255, 0.22);
}

.media-card:active {
  cursor: grabbing;
}

/* 素材文件丢失：卡片整体降饱和，封面盖一层提示与重新定位入口 */
.media-card.is-missing {
  border-color: rgba(255, 77, 79, 0.5);
  cursor: default;
}

.media-card.is-missing:hover {
  border-color: rgba(255, 77, 79, 0.8);
}

.media-card.is-missing .thumb img {
  opacity: 0.28;
}

.thumb-missing {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  background: rgba(20, 10, 12, 0.62);
}

.thumb-missing-label {
  font-size: 10px;
  color: #ff9c9e;
  letter-spacing: 0.04em;
}

.thumb-relink {
  height: 20px;
  padding: 0 8px;
  border: 1px solid rgba(255, 124, 126, 0.6);
  border-radius: 5px;
  background: rgba(255, 77, 79, 0.22);
  color: #ffd7d8;
  font-size: 10px;
  cursor: pointer;
}

.thumb-relink:hover {
  background: rgba(255, 77, 79, 0.4);
}

.thumb {
  position: relative;
  aspect-ratio: 16 / 9;
  background: #0c0c10;
}

.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.thumb-fallback {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  font-size: 10px;
  color: var(--text-dim);
}

.thumb-duration {
  position: absolute;
  right: 4px;
  bottom: 4px;
  padding: 1px 4px;
  border-radius: 3px;
  background: rgba(0, 0, 0, 0.7);
  font-size: 9px;
  font-variant-numeric: tabular-nums;
}

.thumb-proxy {
  position: absolute;
  left: 4px;
  bottom: 4px;
  padding: 1px 5px;
  border-radius: 3px;
  background: rgba(61, 107, 251, 0.82);
  color: #e6ecff;
  font-size: 9px;
  letter-spacing: 0.04em;
}

.thumb-add,
.thumb-remove {
  position: absolute;
  top: 4px;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
}

.thumb-add {
  left: 4px;
  background: rgba(61, 107, 251, 0.9);
}

.thumb-remove {
  right: 4px;
}

.media-card:hover .thumb-add,
.media-card:hover .thumb-remove {
  opacity: 1;
}

.thumb-add:hover {
  background: var(--accent);
}

.thumb-remove:hover {
  background: rgba(255, 77, 79, 0.9);
}

.thumb-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 7px 7px;
}

.thumb-name {
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.thumb-spec {
  font-size: 10px;
  color: var(--text-dim);
}

.media-empty {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 22px 10px;
  border: 1px dashed rgba(255, 255, 255, 0.14);
  border-radius: 8px;
  text-align: center;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-dim);
}

.media-empty strong {
  font-size: 12px;
  font-weight: 600;
  color: #d8dbe3;
}
</style>