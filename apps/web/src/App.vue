<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRaw, watch } from 'vue';
import {
  MAX_SPEED,
  MIN_CLIP_DURATION,
  MIN_SPEED,
  TRANSITION_GAP,
  addClip,
  clipEnd,
  createClipFromSource,
  createId,
  createSampleProject,
  createTextClip,
  findClip,
  layersAt,
  moveClip,
  removeClip,
  rippleRemoveClip,
  sampleKeyframes,
  setClipSpeed as applyClipSpeed,
  snapToFrame,
  splitClip,
  TEXT_TRACK_ID,
  totalDuration,
  trimClip,
  type BlendMode,
  type Clip,
  type Keyframe,
  type EffectType,
  type Project,
  type TextStyle,
  type Track,
  type Transform,
  type TransitionType,
} from '@framecut/core';
import { formatTimecode } from './timeline/renderer';
import { useProjectHistory } from './history';
import { parseProjectFile, projectFileName, serializeProject } from './projectFile';
import { exportProjectToMp4 } from './export/exporter';
import { exportProjectWithDesktop, hasDesktopBridge } from './export/desktopExport';
import { enqueueTask } from './media/taskQueue';
import {
  importMediaFile,
  loadLibrary,
  mediaKind,
  saveLibrary,
  toMediaSource,
  type LibraryAsset,
} from './media/library';
import {
  chooseDesktopStorageRoot,
  deleteMediaFile,
  desktopStoragePaths,
  mediaFileExists,
  openDesktopStorageRoot,
  setDesktopStorageRoot,
} from './storage/desktop';
import { restoreProxies, unregisterProxy } from './media/proxy';
import MediaLibrary from './library/MediaLibrary.vue';
import TaskCenter from './library/TaskCenter.vue';
import InsertPanel from './editor/InsertPanel.vue';
import CoverPickerDialog from './editor/CoverPickerDialog.vue';
import ShortcutDialog from './editor/ShortcutDialog.vue';
import {
  SHORTCUT_ACTIONS,
  eventToBinding,
  loadBindings,
  saveBindings,
  type BindingMap,
} from './shortcuts';
import {
  FONT_OPTIONS,
  STICKER_STYLE,
  findEffectPreset,
  findTextPreset,
  textStyleFor,
  transitionName,
} from './editor/presets';
import PreviewStage from './preview/PreviewStage.vue';
import { PLAYBACK_QUALITY_OPTIONS, playbackQuality, type PlaybackQuality } from './preview/playbackQuality';
import StageOverlay from './preview/StageOverlay.vue';
import { PreviewAudioEngine } from './preview/audioEngine';
import TimelineCanvas from './timeline/TimelineCanvas.vue';
import HomeView from './home/HomeView.vue';
import {
  createBlankProject,
  createRecord,
  duplicateProject,
  loadRecords,
  removeRecord,
  saveRecord,
  setActiveId,
  type ProjectRecord,
} from './projects/store';

/** 一级页面：草稿首页 / 编辑器 */
const view = ref<'home' | 'editor'>('home');
const records = ref<ProjectRecord[]>(loadRecords());
/** 当前打开的草稿 id，空串表示编辑器尚未打开任何草稿 */
const activeId = ref('');
const initialProject = createBlankProject('未命名项目');
const history = useProjectHistory(initialProject, null);
const { project, selectedId, canUndo, canRedo } = history;
const playhead = ref(0);
const playing = ref(false);
const pxPerSecond = ref(48);
/** 预览音频：播放时按播放头同步多轨声音，静音轨 / 淡入淡出都由它处理 */
const previewAudio = new PreviewAudioEngine();
/** 导入的本地素材（元数据持久化在 localStorage，文件本体在 OPFS） */
const library = ref<LibraryAsset[]>(loadLibrary());
const projectInput = ref<HTMLInputElement | null>(null);
const projectError = ref('');
const exporting = ref(false);
const exportNote = ref('');
const exportPath = ref('');
/** Electron 桌面端把编码交给本机 FFmpeg，浏览器里仍走 WebCodecs */
const desktopExport = hasDesktopBridge();
/** 桌面端无边框窗口：存在时才渲染自绘标题栏（浏览器里没有） */
const windowBridge = window.framecut?.window;
const windowMaximized = ref(false);

function minimizeWindow(): void {
  windowBridge?.minimize();
}

function toggleMaximizeWindow(): void {
  windowBridge?.toggleMaximize();
}

function closeWindow(): void {
  // 走 win.close()，主进程仍会先让渲染层刷盘再关窗
  windowBridge?.close();
}

/** 左侧面板当前模块：媒体 / 音频 / 文本 / 贴纸 / 特效 / 转场 */
const railTab = ref<'media' | 'audio' | 'text' | 'sticker' | 'effect' | 'transition'>('media');
/** 预览区容器，用于全屏预览 */
const stageFrame = ref<HTMLElement | null>(null);
/** 工程名重命名 */
const renaming = ref(false);
const nameDraft = ref('');
const nameInput = ref<HTMLInputElement | null>(null);
/** 内部剪贴板：复制片段后在播放头粘贴，支持一次复制多个片段 */
const clipboard = ref<{ clip: Clip; kind: 'video' | 'audio' }[] | null>(null);
/** 多选片段：selectedId 是主选，selectedIds 是完整选中集合 */
const selectedIds = ref<string[]>([]);
/** 轨道管理下拉菜单 */
const showTracks = ref(false);
/** 预览栏「比例」下拉菜单 */
const showRatio = ref(false);
/** 预览栏「画质」下拉菜单 */
const showQuality = ref(false);
/** 片段右键菜单 */
const contextMenu = ref<{ clipId: string; trackId: string; x: number; y: number } | null>(null);
/** 快捷键设置弹层（顶栏按钮或 ? 打开） */
const showKeymap = ref(false);
/** 时间线工具栏「当前帧图层」弹层：列出播放头时刻参与合成的所有图层 */
const showLayers = ref(false);
/** 从首页进入草稿的过渡遮罩：编辑器初始化期间盖住界面，首帧画完后撤掉 */
const entering = ref(false);
/** 快捷键绑定：动作 id -> 规范绑定串（如 Ctrl+Shift+Z） */
const bindings = ref<BindingMap>(loadBindings());
/** 绑定串 -> 动作 id 的反向索引，按键时直接查表 */
const bindingIndex = computed(() => {
  const map: Record<string, string> = {};
  for (const action of SHORTCUT_ACTIONS) {
    const binding = bindings.value[action.id];
    if (binding) map[binding] = action.id;
  }
  return map;
});

function applyBindings(next: BindingMap): void {
  saveBindings(next);
  bindings.value = next;
  showKeymap.value = false;
}
/** 导出参数弹层 */
const showExport = ref(false);
/** 桌面端应用设置弹层（本地数据、关于） */
const showAppSettings = ref(false);
const appVersion = ref('');
const storageInfo = ref<{ root: string; projects: string; assets: string } | null>(null);
const storageRootPath = ref('');
const storageMessage = ref('');
const storageBusy = ref(false);
/* ---------- 导出弹层状态 ---------- */
/** 输出高度与码率，0 表示跟随工程 / 推荐 */
const exportHeight = ref(0);
const exportBitrate = ref(0);
/** 输出帧率：参考剪映，帧率只在导出时选，工程本身不暴露帧率 */
const exportFps = ref(30);
/** 视频编码：桌面端走 FFmpeg，H.264 / H.265 都可用 */
const exportCodec = ref<'h264' | 'h265'>('h264');
/** 标题即输出文件名；切到别的草稿时重置为该草稿名 */
const exportTitle = ref('');
const exportTitleFor = ref('');
/** 导出目录：空串表示系统下载目录（桌面端） */
const exportDir = ref('');
const exportDefaultDir = ref('');
const exportVideoOn = ref(true);
const exportAudioOn = ref(false);
const exportShowVideo = ref(true);
const exportShowAudio = ref(true);
/** 封面：打开导出弹层时从预览画布截的当前帧 */
const exportCover = ref('');
/** 自定义封面的来源文件名；空串表示封面就是视频当前帧 */
const exportCoverName = ref('');
/** 是否在「封面选择」弹层里选过封面（视频帧或本地图片） */
const exportCoverCustom = ref(false);
/** 「封面选择」弹层 */
const showCoverPicker = ref(false);
const exportAudioFormat = ref<'mp3'>('mp3');

const EXPORT_HEIGHT_PRESETS = [
  { value: 2160, name: '2160P · 4K' },
  { value: 1440, name: '1440P · 2K' },
  { value: 1080, name: '1080P' },
  { value: 720, name: '720P' },
  { value: 480, name: '480P' },
];
const EXPORT_BITRATE_PRESETS = [
  { value: 6_000_000, name: '6 Mbps' },
  { value: 10_000_000, name: '10 Mbps' },
  { value: 16_000_000, name: '16 Mbps' },
  { value: 24_000_000, name: '24 Mbps' },
];
const EXPORT_FPS_PRESETS = [24, 25, 30, 60];

/** 「推荐」码率：按分辨率与帧率估算，夹在 2 ~ 24 Mbps 之间（与 Web 导出的自动码率一致） */
function recommendedBitrate(width: number, height: number, fps: number): number {
  return Math.min(24_000_000, Math.max(2_000_000, Math.round(width * height * fps * 0.12)));
}

/** 文件名里的非法字符替换成下划线（与主进程 safeFileName 规则一致） */
function safeFileName(name: string): string {
  return (
    String(name || '')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .trim()
      .slice(0, 80) || 'FrameCut'
  );
}

/** 导出实际输出尺寸（等比缩放，宽高取偶数） */
const exportSize = computed(() => {
  const base = project.value;
  if (!exportHeight.value) return { width: base.width, height: base.height };
  const ratio = exportHeight.value / base.height;
  const height = Math.round(exportHeight.value / 2) * 2;
  const width = Math.round((base.width * ratio) / 2) * 2;
  return { width: Math.max(2, width), height: Math.max(2, height) };
});
/** 分辨率下拉：第一项跟随工程，并标出工程当前高度 */
const exportHeightOptions = computed(() => [
  { value: 0, name: `与工程一致 · ${project.value.height}P` },
  ...EXPORT_HEIGHT_PRESETS,
]);
/** 实际输出帧率：参考剪映，帧率只在导出时选，与工程无关 */
const exportFpsValue = computed(() => exportFps.value);
/** 时间线上有未静音且带音量的素材片段时，导出才会带音轨 */
const exportHasAudio = computed(() =>
  project.value.tracks.some(
    (track) => !track.muted && track.clips.some((clip) => !clip.text && clip.volume > 0),
  ),
);
/** 导出是否包含音频轨（视频里的音轨，或单独导出的音频文件） */
const exportAudioIncluded = computed(
  () => exportHasAudio.value && (exportVideoOn.value || exportAudioOn.value),
);
/** 估算体积 = 视频码率 + 128k 音频，乘以时长 */
const exportEstimateBytes = computed(() => {
  const videoBits = exportVideoOn.value
    ? (exportBitrate.value || recommendedBitrate(exportSize.value.width, exportSize.value.height, exportFpsValue.value)) *
      duration.value
    : 0;
  const audioBits = exportAudioIncluded.value ? 128_000 * duration.value : 0;
  return Math.round((videoBits + audioBits) / 8);
});
/** 估算体积只取整显示：296 MB / 1.2 GB */
const exportSizeLabel = computed(() => {
  const bytes = exportEstimateBytes.value;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
});
/** 底栏时长：4分58秒 / 1小时2分3秒 */
const exportDurationLabel = computed(() => {
  const total = Math.round(duration.value);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) return `${hours}小时${minutes}分${seconds}秒`;
  return `${minutes}分${seconds}秒`;
});
/** 输出文件名（不含扩展名） */
const exportFileName = computed(() => safeFileName(exportTitle.value || project.value.name));
/** 「导出至」预览：目录 + 文件名 */
const exportTargetPath = computed(() => {
  const dir = (exportDir.value || exportDefaultDir.value || '下载目录')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  const ext = exportVideoOn.value ? '.mp4' : `.${exportAudioFormat.value}`;
  return `${dir.replace(/[\\/]+$/, '')}/${exportFileName.value}${ext}`;
});
const exportCanSubmit = computed(() => exportVideoOn.value || exportAudioOn.value);

const hasClips = computed(() => project.value.tracks.some((track) => track.clips.length > 0));
const videoAssetCount = computed(() => library.value.filter((asset) => asset.kind === 'video').length);
const audioAssetCount = computed(() => library.value.filter((asset) => asset.kind === 'audio').length);

function startRename(): void {
  nameDraft.value = project.value.name;
  renaming.value = true;
  void nextTick(() => {
    nameInput.value?.focus();
    nameInput.value?.select();
  });
}

function cancelRename(): void {
  renaming.value = false;
}

/** 工程名改动也走历史记录，撤销可以恢复旧名字 */
function commitRename(): void {
  if (!renaming.value) return;
  renaming.value = false;
  const name = nameDraft.value.trim();
  if (!name || name === project.value.name) return;
  history.commit({ ...project.value, name }, { select: selectedId.value });
}

/** 逐帧移动播放头，配合播放器上的前后帧按钮 */
function stepFrame(delta: number): void {
  stopPlayback();
  const fps = project.value.fps;
  playhead.value = Math.min(
    duration.value,
    Math.max(0, snapToFrame(playhead.value + delta / fps, fps)),
  );
}

function toggleFullscreen(): void {
  const element = stageFrame.value;
  if (!element) return;
  if (document.fullscreenElement) void document.exitFullscreen();
  else void element.requestFullscreen?.();
}

/** 丢失的素材引用：磁盘 / OPFS 文件不存在，或工程来自其他设备 */
const missingRefs = ref<Set<string>>(new Set());
const relinkInput = ref<HTMLInputElement | null>(null);
const relinkTarget = ref<{ ref: string; kind: 'video' | 'audio' } | null>(null);
const relinkError = ref('');
/** 已经检查过的引用，避免每次编辑都重复访问磁盘 */
const refExists = new Map<string, boolean>();
let missingToken = 0;

/** 素材库与工程里所有本地素材引用（桌面端 fcasset: / 浏览器 opfs:） */
function collectRefs(): string[] {
  const refs = new Set<string>();
  const local = (ref: string): boolean => ref.startsWith('opfs:') || ref.startsWith('fcasset:');
  for (const asset of library.value) {
    if (local(asset.ref)) refs.add(asset.ref);
  }
  for (const track of project.value.tracks) {
    for (const clip of track.clips) {
      if (local(clip.source.ref)) refs.add(clip.source.ref);
    }
  }
  return [...refs];
}

/** 扫描所有引用，记录哪些素材文件已经不存在 */
async function refreshMissingRefs(): Promise<void> {
  const token = ++missingToken;
  const refs = collectRefs();
  const results = await Promise.all(
    refs.map(async (ref) => {
      const cached = refExists.get(ref);
      if (cached !== undefined) return [ref, cached] as const;
      const exists = await mediaFileExists(ref);
      refExists.set(ref, exists);
      return [ref, exists] as const;
    }),
  );
  if (token !== missingToken) return;

  const missing = new Set<string>();
  for (const [ref, exists] of results) if (!exists) missing.add(ref);
  for (const ref of [...refExists.keys()]) {
    if (!refs.includes(ref)) refExists.delete(ref);
  }
  missingRefs.value = missing;
}

watch(library, (next, prev) => {
  saveLibrary(next);
  // 被删掉的素材强制重新检查，工程里残留的引用会立即标记为丢失
  for (const asset of prev) {
    if (!next.some((item) => item.ref === asset.ref)) refExists.delete(asset.ref);
  }
  void refreshMissingRefs();
});

watch(project, () => void refreshMissingRefs(), { deep: false });

watch(
  project,
  (value) => {
    // 只把已打开的草稿写回草稿库；首页的占位工程不落盘
    if (activeId.value) {
      const record = records.value.find((item) => item.id === activeId.value);
      if (record && record.project !== value) {
        const next: ProjectRecord = {
          ...record,
          name: value.name,
          updatedAt: Date.now(),
          project: value,
        };
        records.value = records.value.map((item) => (item.id === next.id ? next : item));
        saveRecord(next);
      }
    }
    if (selectedId.value && !findClip(value, selectedId.value)) selectedId.value = null;
    if (selectedIds.value.length) {
      const alive = selectedIds.value.filter((id) => findClip(value, id));
      if (alive.length !== selectedIds.value.length) selectedIds.value = alive;
    }
    if (playhead.value > totalDuration(value)) playhead.value = totalDuration(value);
  },
  { deep: false },
);

// 暂停状态下拖动播放头立即静音；播放中由 tick 每帧重新对齐
watch(playhead, () => {
  if (!playing.value) previewAudio.pause();
});

/** 打开一条草稿：切换工程并清空撤销栈 */
function openRecord(id: string): void {
  const record = records.value.find((item) => item.id === id);
  if (!record) return;
  stopPlayback();
  projectError.value = '';
  relinkError.value = '';
  activeId.value = id;
  setActiveId(id);
  playhead.value = 0;
  // records 是深度响应式的，这里取 toRaw 让编辑树保持纯对象，避免响应式代理混进后续每次提交
  history.reset(toRaw(record.project), record.project.tracks[0]?.clips[0]?.id ?? null);
  // 进入编辑器先盖遮罩，等编辑器挂载并画完首帧再撤掉；
  // 最少展示 400ms，避免一闪而过用户还没看清就没了
  entering.value = true;
  view.value = 'editor';
  const enterStart = Date.now();
  nextTick(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const wait = Math.max(0, 400 - (Date.now() - enterStart));
        window.setTimeout(() => {
          entering.value = false;
        }, wait);
      });
    });
  });
}

/** 新建草稿；传入工程时用于导入 / 示例工程 */
function createProject(next?: Project): void {
  const projectToUse = next ?? createBlankProject(`新建项目 ${records.value.length + 1}`);
  const record = createRecord(projectToUse);
  records.value = saveRecord(record);
  openRecord(record.id);
}

function openSampleProject(): void {
  createProject(createSampleProject());
}

/** 首页导入 .json 工程：直接变成一条新草稿并打开 */
function importProjectText(text: string): void {
  try {
    createProject(parseProjectFile(text));
  } catch (error) {
    projectError.value = error instanceof Error ? error.message : String(error);
  }
}

function renameRecord(id: string, name: string): void {
  const record = records.value.find((item) => item.id === id);
  const next = name.trim();
  if (!record || !next || next === record.name) return;
  const updated: ProjectRecord = {
    ...record,
    name: next,
    updatedAt: Date.now(),
    project: { ...record.project, name: next },
  };
  records.value = records.value.map((item) => (item.id === id ? updated : item));
  saveRecord(updated);
}

function duplicateRecord(id: string): void {
  const record = records.value.find((item) => item.id === id);
  if (!record) return;
  records.value = saveRecord(createRecord(duplicateProject(record.project, `${record.name} 副本`)));
}

function deleteRecord(id: string): void {
  records.value = removeRecord(id);
  if (activeId.value === id) {
    activeId.value = '';
    history.reset(createBlankProject('未命名项目'), null);
  }
}

/** 返回草稿首页（工程已由 watch 自动保存） */
function backHome(): void {
  stopPlayback();
  view.value = 'home';
}

const duration = computed(() => totalDuration(project.value));
const selected = computed(() => (selectedId.value ? findClip(project.value, selectedId.value) : null));
/** 选中片段的文字样式（文字 / 贴纸片段才有） */
const textStyle = computed(() => selected.value?.clip.text ?? null);
const activeLayers = computed(() => layersAt(project.value, playhead.value));
/** 弹窗列表按画面层级从上到下展示（layersAt 返回的顺序是从下到上） */
const layerRows = computed(() => [...activeLayers.value].reverse());
/** 图层类型：视频 / 文字 / 贴纸，列表行用色点区分 */
function layerKind(clip: Clip): 'video' | 'text' | 'sticker' {
  if (!clip.text) return 'video';
  return clip.text.preset === 'sticker' ? 'sticker' : 'text';
}
/** 图层类型中文名 */
function layerTypeLabel(clip: Clip): string {
  if (!clip.text) return '视频';
  return clip.text.preset === 'sticker' ? '贴纸' : '文字';
}
/** 图层显示名：文字 / 贴纸用内容，素材用文件名 */
function layerName(clip: Clip): string {
  return clip.text?.content || clip.source.name;
}
/** 预览栏时间：当前播放头单独用强调色，总时长保持灰色 */
const currentTimeLabel = computed(() => formatTimecode(playhead.value, project.value.fps));
const totalTimeLabel = computed(() => formatTimecode(duration.value, project.value.fps));

/** 完整选中集合对应的片段，按工程轨道顺序返回 */
function selectedClips(): { clip: Clip; track: Track }[] {
  const ids = new Set(selectedIds.value.length ? selectedIds.value : selectedId.value ? [selectedId.value] : []);
  const result: { clip: Clip; track: Track }[] = [];
  for (const track of project.value.tracks) {
    for (const clip of track.clips) if (ids.has(clip.id)) result.push({ clip, track });
  }
  return result;
}

/** 统一的选择入口：additive 对应 Shift / Ctrl 点击 */
function selectClip(id: string | null, additive = false): void {
  if (!id) {
    if (!additive) {
      selectedIds.value = [];
      selectedId.value = null;
    }
    return;
  }
  if (!additive) {
    selectedIds.value = [id];
    selectedId.value = id;
    return;
  }
  const exists = selectedIds.value.includes(id);
  const next = exists ? selectedIds.value.filter((item) => item !== id) : [...selectedIds.value, id];
  selectedIds.value = next;
  selectedId.value = next.length ? (exists ? next[next.length - 1] : id) : null;
}

// 其他入口（图层条、右键等）直接改 selectedId 时，把多选收敛成单选
watch(
  selectedId,
  (id) => {
    if (!id) {
      selectedIds.value = [];
      return;
    }
    if (!selectedIds.value.includes(id)) selectedIds.value = [id];
  },
  { immediate: true },
);

let raf = 0;
let lastFrame = 0;

function tick(now: number): void {
  if (!playing.value) return;
  const delta = (now - lastFrame) / 1000;
  lastFrame = now;
  const next = playhead.value + delta;
  if (next >= duration.value) {
    playhead.value = duration.value;
    playing.value = false;
    previewAudio.pause();
    return;
  }
  playhead.value = next;
  previewAudio.sync(project.value, playhead.value, true);
  raf = requestAnimationFrame(tick);
}

function togglePlay(): void {
  if (playing.value) {
    playing.value = false;
    cancelAnimationFrame(raf);
    previewAudio.pause();
    return;
  }
  if (duration.value <= 0) return;
  if (playhead.value >= duration.value) playhead.value = 0;
  playing.value = true;
  lastFrame = performance.now();
  previewAudio.sync(project.value, playhead.value, true);
  raf = requestAnimationFrame(tick);
}

function stopPlayback(): void {
  previewAudio.pause();
  if (!playing.value) return;
  playing.value = false;
  cancelAnimationFrame(raf);
}

function undo(): void {
  stopPlayback();
  history.undo();
}

function redo(): void {
  stopPlayback();
  history.redo();
}

function zoom(factor: number): void {
  pxPerSecond.value = Math.round(Math.min(400, Math.max(4, pxPerSecond.value * factor)) * 10) / 10;
}

/** 缩放滑杆位置（0–100）：对数刻度，对应 4 ~ 400 px/s，拖动时时间线实时缩放 */
const zoomSliderValue = computed(() => {
  const px = Math.min(400, Math.max(4, pxPerSecond.value));
  return Math.round(Math.log10(px / 4) * 50 * 10) / 10;
});

function onZoomSlider(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value);
  if (Number.isNaN(value)) return;
  pxPerSecond.value = Math.round(4 * 10 ** (value / 50) * 10) / 10;
}

/** 把素材库条目插入时间线；视频进视频轨、音频进音频轨，没有对应轨道时自动补一条 */
/** 找到指定类型的轨道；没有就在末尾新建一条（素材插入与粘贴共用，保证音频 / 画面不混轨）。
 * 文字轨是视频轨里的专用轨，普通素材要跳过它。 */
function ensureTrackOfKind(base: Project, kind: 'video' | 'audio'): { project: Project; track: Track } {
  const existing = base.tracks.find((track) => track.kind === kind && track.id !== TEXT_TRACK_ID);
  if (existing) return { project: base, track: existing };
  const count = base.tracks.filter((track) => track.kind === kind).length;
  const created: Track = {
    id: createId('track'),
    kind,
    name: `${kind === 'audio' ? '音频' : '视频'} ${count + 1}`,
    muted: false,
    hidden: false,
    clips: [],
  };
  return { project: { ...base, tracks: [...base.tracks, created] }, track: created };
}

function insertAsset(asset: LibraryAsset, options: { start?: number; trackId?: string | null } = {}): void {
  const kind = asset.kind;
  let next = project.value;
  // 拖到类型不符的轨道（或文字轨）上时忽略该轨道，落到同类型轨道（没有就新建一条）
  const preferred = options.trackId ? next.tracks.find((t) => t.id === options.trackId) : undefined;
  const ensured =
    preferred && preferred.kind === kind && preferred.id !== TEXT_TRACK_ID
      ? { project: next, track: preferred }
      : ensureTrackOfKind(next, kind);
  next = ensured.project;
  const track = ensured.track;

  const start = Math.max(0, options.start ?? snapToFrame(playhead.value, next.fps));
  const clip = createClipFromSource(toMediaSource(asset), start);
  next = addClip(next, track.id, clip);
  history.commit(next, { select: clip.id });

  const located = findClip(next, clip.id);
  if (located) playhead.value = located.clip.start;
}

function onAssetAdd(payload: { asset: LibraryAsset }): void {
  insertAsset(payload.asset);
}

function onTimelineDropAsset(payload: { assetId: string; trackId: string | null; time: number }): void {
  const asset = library.value.find((item) => item.id === payload.assetId);
  if (!asset) return;
  insertAsset(asset, { start: payload.time, trackId: payload.trackId });
}

/** 文字 / 贴纸统一放在专用视频轨上（TEXT_TRACK_ID = 'track-text'，定义在 core），时间线与导出沿用原有片段逻辑 */

function withTextTrack(base: Project): { project: Project; trackId: string } {
  const existing = base.tracks.find((track) => track.id === TEXT_TRACK_ID);
  if (existing) return { project: base, trackId: existing.id };
  const track: Track = {
    id: TEXT_TRACK_ID,
    kind: 'video',
    name: '文字',
    muted: false,
    hidden: false,
    clips: [],
  };
  const lastVideo = base.tracks.map((item) => item.kind).lastIndexOf('video');
  const tracks = [...base.tracks];
  tracks.splice(lastVideo + 1, 0, track);
  return { project: { ...base, tracks }, trackId: track.id };
}

/** 添加文字片段：预设样式来自左侧文本面板，插入播放头位置 */
function addText(presetId: string): void {
  const preset = findTextPreset(presetId);
  if (!preset) return;
  const { project: base, trackId } = withTextTrack(project.value);
  const start = Math.max(0, snapToFrame(playhead.value, base.fps));
  const clip = createTextClip(textStyleFor(preset.style), start, 4, base.height);
  const next = addClip(base, trackId, clip);
  history.commit(next, { select: clip.id });
  const located = findClip(next, clip.id);
  if (located) playhead.value = located.clip.start;
}

/** 添加 emoji 贴纸 */
function addSticker(emoji: string): void {
  addTextClip({ kind: 'sticker', value: emoji }, Math.max(0, snapToFrame(playhead.value, project.value.fps)));
}

/** 文本 / 贴纸拖到时间线指定位置：统一落到文字轨（没有就自动创建） */
function onTimelineDropText(payload: { kind: 'text' | 'sticker'; value: string; time: number }): void {
  addTextClip(payload, Math.max(0, snapToFrame(payload.time, project.value.fps)));
}

/** 在指定时间往文字轨加一个文本 / 贴纸片段 */
function addTextClip(item: { kind: 'text' | 'sticker'; value: string }, start: number): void {
  const { project: base, trackId } = withTextTrack(project.value);
  const style =
    item.kind === 'text'
      ? textStyleFor(findTextPreset(item.value)?.style ?? {})
      : { ...textStyleFor(STICKER_STYLE), content: item.value, stickerId: item.value };
  const clip = createTextClip(style, start, 4, base.height);
  const next = addClip(base, trackId, clip);
  history.commit(next, { select: clip.id });
  const located = findClip(next, clip.id);
  if (located) playhead.value = located.clip.start;
}

/** 修改选中片段；所有编辑统一走历史记录，撤销 / 自动保存沿用原链路 */
function mutateSelectedClip(mutate: (clip: Clip) => Clip): void {
  const located = selected.value;
  if (!located) return;
  const next: Project = {
    ...project.value,
    tracks: project.value.tracks.map((track) =>
      track.id === located.track.id
        ? { ...track, clips: track.clips.map((clip) => (clip.id === located.clip.id ? mutate(clip) : clip)) }
        : track,
    ),
  };
  history.commit(next, { select: located.clip.id });
}

function updateSelectedClip(patch: Partial<Clip>): void {
  mutateSelectedClip((clip) => ({ ...clip, ...patch }));
}

/** 更新文字 / 贴纸样式，并同步片段名，时间线标签随之更新 */
function updateTextStyle(patch: Partial<TextStyle>): void {
  mutateSelectedClip((clip) => {
    if (!clip.text) return clip;
    const text: TextStyle = { ...clip.text, ...patch };
    const name =
      text.content.replace(/\s+/g, ' ').trim().slice(0, 16) || (text.preset === 'sticker' ? '贴纸' : '文字');
    return { ...clip, text, source: { ...clip.source, name } };
  });
}

/** 文字位置 / 大小 / 旋转 */
function updateTransform(patch: Partial<Transform>): void {
  mutateSelectedClip((clip) => ({ ...clip, transform: { ...clip.transform, ...patch } }));
}

/**
 * 预览画布手势（移动 / 缩放 / 旋转）：values 是目标绝对值，每次移动都提交，同一手势合并为一步撤销。
 * 属性没有关键帧时直接改基准值；有关键帧时改写播放头处的关键帧（没有就在这里新建），
 * 这样带动画的片段拖动后画面才会跟着动。
 */
function onStageTransform(payload: {
  clipId: string;
  values: Partial<Transform>;
  gesture: number;
}): void {
  const located = findClip(project.value, payload.clipId);
  if (!located) return;
  const local = Math.min(located.clip.duration, Math.max(0, playhead.value - located.clip.start));
  const round = (value: number): number => Math.round(value * 1000) / 1000;
  const applyProperty = (clip: Clip, property: 'x' | 'y' | 'scale' | 'rotation', value: number): Clip => {
    const next = round(value);
    if (!clip.keyframes.some((keyframe) => keyframe.property === property)) {
      const transform = { ...clip.transform, [property]: next } as Transform;
      return { ...clip, transform };
    }
    const time = Math.round(local * 100) / 100;
    const index = clip.keyframes.findIndex(
      (keyframe) => keyframe.property === property && Math.abs(keyframe.time - time) < 1e-3,
    );
    let keyframes: Keyframe[];
    if (index >= 0) {
      keyframes = clip.keyframes.map((keyframe, i) => (i === index ? { ...keyframe, value: next } : keyframe));
    } else {
      keyframes = [...clip.keyframes, { time, property, value: next, easing: 'easeInOut' as const }].sort(
        (a, b) => a.time - b.time,
      );
    }
    return { ...clip, keyframes };
  };
  const next: Project = {
    ...project.value,
    tracks: project.value.tracks.map((track) =>
      track.id === located.track.id
        ? {
            ...track,
            clips: track.clips.map((clip) => {
              if (clip.id !== payload.clipId) return clip;
              let result = clip;
              for (const property of ['x', 'y', 'scale', 'rotation'] as const) {
                const value = payload.values[property];
                if (value !== undefined) result = applyProperty(result, property, value);
              }
              return result;
            }),
          }
        : track,
    ),
  };
  history.commit(next, { select: payload.clipId, merge: `stage-drag:${payload.gesture}` });
}

/** 关键帧可编辑属性及取值范围 */
const KEYFRAME_PROPS: {
  id: Keyframe['property'];
  name: string;
  min: number;
  max: number;
  step: number;
}[] = [
  { id: 'x', name: '位置 X', min: -10000, max: 10000, step: 1 },
  { id: 'y', name: '位置 Y', min: -10000, max: 10000, step: 1 },
  { id: 'scale', name: '缩放', min: 0.05, max: 4, step: 0.01 },
  { id: 'rotation', name: '旋转', min: -3600, max: 3600, step: 1 },
  { id: 'opacity', name: '不透明度', min: 0, max: 1, step: 0.01 },
  { id: 'volume', name: '音量', min: 0, max: 2, step: 0.01 },
];

/** 播放头在选中片段内的局部时间（秒） */
const clipLocalTime = computed(() => {
  const located = selected.value;
  if (!located) return 0;
  return Math.min(located.clip.duration, Math.max(0, playhead.value - located.clip.start));
});

/** 没有关键帧时的基准值 */
function baseKeyframeValue(clip: Clip, property: Keyframe['property']): number {
  if (property === 'x') return clip.transform.x;
  if (property === 'y') return clip.transform.y;
  if (property === 'scale') return clip.transform.scale;
  if (property === 'rotation') return clip.transform.rotation;
  if (property === 'volume') return clip.volume;
  return clip.opacity;
}

/** 播放头处的实际取值（有关键帧就采样，否则用基准值） */
function keyframeValueAt(clip: Clip, property: Keyframe['property']): number {
  return sampleKeyframes(clip, property, clipLocalTime.value) ?? baseKeyframeValue(clip, property);
}

function keyframePropName(property: Keyframe['property']): string {
  return KEYFRAME_PROPS.find((item) => item.id === property)?.name ?? property;
}

/** 关键帧数值的展示单位 */
function keyframeDisplay(property: Keyframe['property'], value: number): string {
  if (property === 'opacity' || property === 'volume') return `${Math.round(value * 100)}%`;
  if (property === 'scale') return `${value.toFixed(2)}×`;
  if (property === 'rotation') return `${Math.round(value)}°`;
  return `${Math.round(value)}px`;
}

/** 按时间排序后的关键帧，附带原始下标用于编辑 */
const sortedKeyframes = computed(() => {
  const clip = selected.value?.clip;
  if (!clip) return [] as { keyframe: Keyframe; index: number }[];
  const order = new Map(KEYFRAME_PROPS.map((item, index) => [item.id, index]));
  return clip.keyframes
    .map((keyframe, index) => ({ keyframe, index }))
    .sort(
      (a, b) =>
        a.keyframe.time - b.keyframe.time ||
        (order.get(a.keyframe.property) ?? 0) - (order.get(b.keyframe.property) ?? 0),
    );
});

/** 在播放头记录当前值；同一属性同一时刻只保留一个关键帧 */
function addKeyframe(property: Keyframe['property']): void {
  const located = selected.value;
  if (!located) return;
  const time = Math.round(clipLocalTime.value * 100) / 100;
  const value = Math.round(keyframeValueAt(located.clip, property) * 1000) / 1000;
  mutateSelectedClip((clip) => {
    const keyframes = clip.keyframes.filter(
      (keyframe) => !(keyframe.property === property && Math.abs(keyframe.time - time) < 1e-3),
    );
    keyframes.push({ time, property, value, easing: 'easeInOut' });
    keyframes.sort((a, b) => a.time - b.time);
    return { ...clip, keyframes };
  });
}

function updateKeyframe(index: number, patch: Partial<Keyframe>): void {
  mutateSelectedClip((clip) => ({
    ...clip,
    keyframes: clip.keyframes.map((keyframe, i) => (i === index ? { ...keyframe, ...patch } : keyframe)),
  }));
}

function setKeyframeTime(index: number, value: number): void {
  const clip = selected.value?.clip;
  if (!clip) return;
  updateKeyframe(index, { time: Math.round(clampNumber(value, 0, clip.duration) * 100) / 100 });
}

function setKeyframeValue(index: number, property: Keyframe['property'], value: number): void {
  const meta = KEYFRAME_PROPS.find((item) => item.id === property);
  if (!meta) return;
  updateKeyframe(index, { value: Math.round(clampNumber(value, meta.min, meta.max) * 1000) / 1000 });
}

function removeKeyframe(index: number): void {
  mutateSelectedClip((clip) => ({ ...clip, keyframes: clip.keyframes.filter((_, i) => i !== index) }));
}

/** 文字入 / 出场动画预设，用 opacity / scale / y 关键帧实现 */
const TEXT_IN_ANIMATIONS = [
  { id: 'none', name: '无' },
  { id: 'fade', name: '淡入' },
  { id: 'zoom', name: '缩放入场' },
  { id: 'slideUp', name: '上滑入场' },
];
const TEXT_OUT_ANIMATIONS = [
  { id: 'none', name: '无' },
  { id: 'fade', name: '淡出' },
  { id: 'zoom', name: '缩小退场' },
];

/** 从关键帧反推当前入场 / 出场动画 */
function detectTextAnimation(clip: Clip, phase: 'in' | 'out'): string {
  const at = (time: number) => clip.keyframes.filter((keyframe) => Math.abs(keyframe.time - time) < 0.011);
  if (phase === 'in') {
    const start = at(0);
    if (start.some((keyframe) => keyframe.property === 'y')) return 'slideUp';
    if (start.some((keyframe) => keyframe.property === 'scale')) return 'zoom';
    if (start.some((keyframe) => keyframe.property === 'opacity')) return 'fade';
    return 'none';
  }
  const end = at(clip.duration);
  if (end.some((keyframe) => keyframe.property === 'scale')) return 'zoom';
  if (end.some((keyframe) => keyframe.property === 'opacity')) return 'fade';
  return 'none';
}

/** 应用文字动画：替换入场 / 出场窗口内这三类属性的关键帧 */
function applyTextAnimation(phase: 'in' | 'out', id: string): void {
  const located = selected.value;
  if (!located) return;
  const clip = located.clip;
  const span = Math.round(Math.min(0.5, clip.duration / 2) * 100) / 100;
  const touched: Keyframe['property'][] = ['opacity', 'scale', 'y'];
  const inWindow = (keyframe: Keyframe): boolean =>
    phase === 'in' ? keyframe.time <= span + 1e-3 : keyframe.time >= clip.duration - span - 1e-3;
  const kept = clip.keyframes.filter(
    (keyframe) => !(touched.includes(keyframe.property) && inWindow(keyframe)),
  );
  const added: Keyframe[] = [];
  const at = (time: number, property: Keyframe['property'], value: number): Keyframe => ({
    time: Math.round(time * 100) / 100,
    property,
    value: Math.round(value * 1000) / 1000,
    easing: 'easeInOut',
  });
  if (phase === 'in') {
    if (id === 'fade') {
      added.push(at(0, 'opacity', 0), at(span, 'opacity', 1));
    } else if (id === 'zoom') {
      added.push(
        at(0, 'opacity', 0),
        at(span, 'opacity', 1),
        at(0, 'scale', clip.transform.scale * 0.6),
        at(span, 'scale', clip.transform.scale),
      );
    } else if (id === 'slideUp') {
      added.push(
        at(0, 'opacity', 0),
        at(span, 'opacity', 1),
        at(0, 'y', clip.transform.y + 120),
        at(span, 'y', clip.transform.y),
      );
    }
  } else if (id === 'fade') {
    added.push(at(clip.duration - span, 'opacity', 1), at(clip.duration, 'opacity', 0));
  } else if (id === 'zoom') {
    added.push(
      at(clip.duration - span, 'opacity', 1),
      at(clip.duration, 'opacity', 0),
      at(clip.duration - span, 'scale', 1),
      at(clip.duration, 'scale', 0.6),
    );
  }
  const keyframes = [...kept, ...added].sort((a, b) => a.time - b.time);
  mutateSelectedClip((current) => ({ ...current, keyframes }));
}

/** 混合模式选项：与 core 的 BlendMode 保持一致 */
const BLEND_OPTIONS: { id: BlendMode; name: string }[] = [
  { id: 'normal', name: '正常' },
  { id: 'multiply', name: '正片叠底' },
  { id: 'screen', name: '滤色' },
  { id: 'add', name: '叠加（变亮）' },
  { id: 'overlay', name: '叠加（柔光）' },
];

/** 特效参数的显示名与取值范围（滑块用） */
const EFFECT_META: Record<EffectType, { name: string; min: number; max: number; step: number }> = {
  lut: { name: '滤镜强度', min: 0, max: 1, step: 0.05 },
  blur: { name: '模糊半径', min: 0, max: 40, step: 0.5 },
  brightness: { name: '亮度', min: 0.3, max: 1.8, step: 0.01 },
  saturation: { name: '饱和度', min: 0, max: 2.5, step: 0.01 },
  contrast: { name: '对比度', min: 0.3, max: 2.5, step: 0.01 },
  grayscale: { name: '去色', min: 0, max: 1, step: 0.05 },
  sepia: { name: '怀旧', min: 0, max: 1, step: 0.05 },
};

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** 起点变动走 moveClip，自动避开同轨其它片段，绝不产生重叠 */
function setClipStart(value: number): void {
  const located = selected.value;
  if (!located) return;
  const start = Math.max(0, snapToFrame(clampNumber(value, 0, 36000), project.value.fps));
  if (start === located.clip.start) return;
  history.commit(moveClip(project.value, located.clip.id, { start }), { select: located.clip.id });
}

/** 入点：不能让 片段时长 × 倍速 超出素材剩余长度 */
function setClipIn(value: number): void {
  const located = selected.value;
  if (!located) return;
  const clip = located.clip;
  const maxIn = Math.max(0, (clip.source.duration || 0) - clip.duration * (clip.speed || 1));
  const next = Math.round(clampNumber(value, 0, maxIn) * 100) / 100;
  if (next === clip.in) return;
  updateSelectedClip({ in: next });
}

/** 时长：按倍速换算成素材秒后限制在素材可用范围内，且不越过同轨下一段 */
function setClipDuration(value: number): void {
  const located = selected.value;
  if (!located) return;
  const clip = located.clip;
  const nextStart = located.track.clips
    .filter((c) => c.id !== clip.id && c.start >= clipEnd(clip) - 1e-6)
    .reduce((min, c) => Math.min(min, c.start), Number.POSITIVE_INFINITY);
  const available = Math.min(
    Number.isFinite(nextStart) ? nextStart - clip.start : Number.POSITIVE_INFINITY,
    Math.max(MIN_CLIP_DURATION, ((clip.source.duration || 0) - clip.in) / (clip.speed || 1)),
  );
  const next = Math.round(clampNumber(value, MIN_CLIP_DURATION, available) * 100) / 100;
  if (next === clip.duration) return;
  updateSelectedClip({ duration: next, fadeIn: Math.min(clip.fadeIn, next / 2), fadeOut: Math.min(clip.fadeOut, next / 2) });
}

/** 倍速：时长按倍速比缩放、关键帧跟着缩放，具体规则见 core 的 setClipSpeed */
function setClipSpeed(value: number): void {
  const located = selected.value;
  if (!located) return;
  const next = Math.round(clampNumber(value, MIN_SPEED, MAX_SPEED) * 4) / 4;
  if (next === located.clip.speed) return;
  history.commit(applyClipSpeed(project.value, located.clip.id, next), { select: located.clip.id });
}

/** 特效强度：按类型换算范围，实时预览并写入历史 */
function updateEffectValue(index: number, value: number): void {
  const located = selected.value;
  if (!located) return;
  mutateSelectedClip((clip) => {
    if (!clip.effects[index]) return clip;
    const meta = EFFECT_META[clip.effects[index].type];
    const effects = clip.effects.map((effect, i) =>
      i === index ? { ...effect, value: clampNumber(value, meta.min, meta.max) } : effect,
    );
    return { ...clip, effects };
  });
}

function removeEffect(index: number): void {
  mutateSelectedClip((clip) => ({ ...clip, effects: clip.effects.filter((_, i) => i !== index) }));
}

/** 转场时长不能超过前后任一片段的长度 */
function setTransitionDuration(value: number): void {
  const located = selected.value;
  if (!located?.clip.transition) return;
  const clips = [...located.track.clips].sort((a, b) => a.start - b.start);
  const index = clips.findIndex((clip) => clip.id === located.clip.id);
  const prev = index > 0 ? clips[index - 1] : null;
  const max = Math.min(1.5, located.clip.duration / 2, prev ? prev.duration / 2 : 1.5);
  const duration = Math.round(clampNumber(value, 0.1, Math.max(0.1, max)) * 100) / 100;
  updateSelectedClip({ transition: { ...located.clip.transition, duration } });
}

/** 淡入淡出最长不超过片段的一半 */
const fadeLimit = computed(() => Math.max(0, (selected.value?.clip.duration ?? 0) / 2));

/** 轻量提示：点击需要选中片段的功能但未选中时浮现，2.5 秒后自动消失 */
const notice = ref('');
let noticeTimer = 0;
function showNotice(text: string): void {
  notice.value = text;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    notice.value = '';
  }, 2500);
}

function applyEffect(presetId: string): void {
  const preset = findEffectPreset(presetId);
  if (!preset) return;
  // 未选中片段时不置灰卡片，点击后给提示，引导先去时间线选择
  if (!selected.value) {
    showNotice('请先在时间线中选择一个片段，再应用效果');
    return;
  }
  updateSelectedClip({ effects: preset.effects.map((effect) => ({ ...effect })) });
}

function clearEffect(): void {
  if (!selected.value) return;
  updateSelectedClip({ effects: [] });
}

/** 转场挂在后一段片段的起点；只有同轨紧邻的前一段才能做过渡 */
function applyTransition(type: TransitionType): void {
  const located = selected.value;
  if (!located) {
    showNotice('请先在时间线中选择一个片段，再添加转场');
    return;
  }
  const clips = [...located.track.clips].sort((a, b) => a.start - b.start);
  const index = clips.findIndex((clip) => clip.id === located.clip.id);
  if (index <= 0) {
    showNotice('转场加在两个片段之间，请选中后面那段');
    return;
  }
  const prev = clips[index - 1];
  if (Math.abs(clipEnd(prev) - located.clip.start) > TRANSITION_GAP) {
    showNotice('转场只能加在同轨相邻的两个片段之间');
    return;
  }
  const duration = Math.round(Math.max(0.2, Math.min(0.8, located.clip.duration, prev.duration)) * 100) / 100;
  updateSelectedClip({ transition: { type, duration } });
}

function clearTransition(): void {
  mutateSelectedClip((clip) => {
    const next = { ...clip };
    delete next.transition;
    return next;
  });
}

/** 颜色输入框只接受 #rrggbb，把工程里的 rgba 颜色转换过去 */
function toHex(color: string, fallback = '#ffffff'): string {
  if (!color) return fallback;
  if (color.startsWith('#')) {
    return color.length === 4
      ? `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`
      : color.slice(0, 7);
  }
  const match = color.match(/rgba?\(([^)]+)\)/i);
  if (!match) return fallback;
  const [r, g, b] = match[1].split(',').map((part) => Math.round(Number.parseFloat(part)));
  if ([r, g, b].some((value) => Number.isNaN(value))) return fallback;
  return `#${[r, g, b]
    .map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0'))
    .join('')}`;
}

/** 文字背景是否可见：rgba(0,0,0,0) 视为无背景 */
function hasBackground(color: string): boolean {
  if (!color) return false;
  const match = color.match(/rgba\(([^)]+)\)/i);
  if (match) {
    const parts = match[1].split(',');
    const alpha = parts.length > 3 ? Number.parseFloat(parts[3]) : 1;
    return alpha > 0.01;
  }
  return color !== 'transparent';
}

/** 素材卡片或选中片段触发重新定位：记下旧引用后打开文件选择 */
function requestRelink(ref: string, kind: 'video' | 'audio'): void {
  relinkTarget.value = { ref, kind };
  relinkInput.value?.click();
}

function onRelinkFileChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  const target = relinkTarget.value;
  relinkTarget.value = null;
  if (file && target) void relinkAsset(target.ref, target.kind, file);
}

/**
 * 用新选择的文件替换丢失的素材：
 * 重新导入 -> 更新素材库条目 -> 工程里所有旧引用指向新文件，走历史记录可撤销。
 */
async function relinkAsset(ref: string, kind: 'video' | 'audio', file: File): Promise<void> {
  relinkError.value = '';
  if (mediaKind(file) !== kind) {
    relinkError.value = kind === 'audio' ? '请选择音频文件重新定位' : '请选择视频文件重新定位';
    return;
  }
  try {
    const imported = await enqueueTask(`重新定位素材 · ${file.name}`, (report) =>
      importMediaFile(file, report),
    );
    const existing = library.value.find((item) => item.ref === ref);
    // 素材库已有卡片时沿用原 id，颜色与排序保持不变
    const asset: LibraryAsset = existing
      ? { ...imported, id: existing.id, createdAt: existing.createdAt }
      : imported;
    // 旧代理是旧文件的转码产物，重新定位后直接丢弃，映射一并失效
    if (existing?.proxyRef) {
      void deleteMediaFile(existing.proxyRef);
      unregisterProxy(ref);
    }
    library.value = existing
      ? library.value.map((item) => (item.ref === ref ? asset : item))
      : [...library.value, asset];

    let changed = false;
    const next: Project = {
      ...project.value,
      tracks: project.value.tracks.map((track) => ({
        ...track,
        clips: track.clips.map((clip) => {
          if (clip.source.ref !== ref) return clip;
          changed = true;
          const duration = Math.max(0.05, Math.min(clip.duration, asset.duration - clip.in));
          return { ...clip, duration, source: toMediaSource(asset) };
        }),
      })),
    };
    if (changed) history.commit(next, { select: selectedId.value });
    refExists.delete(ref);
    refExists.set(asset.ref, true);
    await refreshMissingRefs();
  } catch (error) {
    relinkError.value = `重新定位失败：${error instanceof Error ? error.message : String(error)}`;
  }
}

function clipUnderPlayhead(): Clip | null {
  for (const track of project.value.tracks) {
    if (track.kind !== 'video') continue;
    for (const clip of track.clips) {
      if (playhead.value > clip.start && playhead.value < clipEnd(clip)) return clip;
    }
  }
  return null;
}

function splitAtPlayhead(): void {
  // 优先切播放头下方的片段，没有再用当前选中片段
  const target = clipUnderPlayhead() ?? selected.value?.clip ?? null;
  if (!target) return;
  const next = splitClip(project.value, target.id, playhead.value);
  if (next !== project.value) {
    history.commit(next, { select: target.id });
  }
}

function deleteSelected(): void {
  const items = selectedClips();
  if (!items.length) return;
  let next = project.value;
  for (const { clip } of items) next = removeClip(next, clip.id);
  if (next !== project.value) history.commit(next, { select: null });
}

/** Ctrl+A：选中所有片段 */
function selectAll(): void {
  const ids: string[] = [];
  for (const track of project.value.tracks) for (const clip of track.clips) ids.push(clip.id);
  selectedIds.value = ids;
  selectedId.value = ids[0] ?? null;
}

/** 复制选中片段到内部剪贴板（深拷贝，后续编辑互不影响） */
function copySelected(): void {
  const items = selectedClips();
  if (!items.length) return;
  clipboard.value = items.map(({ clip, track }) => ({
    clip: JSON.parse(JSON.stringify(clip)) as Clip,
    kind: track.kind,
  }));
}

/** 在播放头粘贴：保持相对位置，落到同类型轨道，重叠时由 addClip 自动避让 */
function pasteClip(): void {
  const items = clipboard.value;
  if (!items?.length) return;
  const base = Math.min(...items.map((item) => item.clip.start));
  const at = Math.max(0, snapToFrame(playhead.value, project.value.fps));
  let next = project.value;
  const created: string[] = [];
  for (const item of items) {
    // 只落同类型轨道；没有就新建一条，绝不把音频粘到视频轨（或反之）
    const ensured = ensureTrackOfKind(next, item.kind);
    next = ensured.project;
    const clip: Clip = {
      ...(JSON.parse(JSON.stringify(item.clip)) as Clip),
      id: createId('clip'),
      start: Math.max(0, snapToFrame(at + (item.clip.start - base), project.value.fps)),
    };
    next = addClip(next, ensured.track.id, clip);
    created.push(clip.id);
  }
  if (!created.length) return;
  selectedIds.value = created;
  history.commit(next, { select: created[0] });
}

/** 复制片段：紧贴原片段之后放置一份 */
function duplicateSelected(): void {
  const items = selectedClips();
  if (!items.length) return;
  let next = project.value;
  const created: string[] = [];
  for (const { clip, track } of items) {
    const copy: Clip = {
      ...(JSON.parse(JSON.stringify(clip)) as Clip),
      id: createId('clip'),
      start: clipEnd(clip),
    };
    next = addClip(next, track.id, copy);
    created.push(copy.id);
  }
  selectedIds.value = created;
  history.commit(next, { select: created[0] });
}

/** 波纹删除：同轨后续片段整体左移，保持衔接 */
function rippleDeleteSelected(clipId = selectedId.value): void {
  if (!clipId) return;
  const next = rippleRemoveClip(project.value, clipId);
  if (next !== project.value) history.commit(next, { select: null });
}

/** 时间线多选拖拽：整体平移，任一被移动片段没落到预期位置就整体放弃 */
function onTimelineMoveMany(payload: { ids: string[]; delta: number }): void {
  const items = payload.ids
    .map((id) => findClip(project.value, id))
    .filter((item): item is NonNullable<typeof item> => !!item)
    .sort((a, b) => a.clip.start - b.clip.start);
  if (!items.length) return;
  const fps = project.value.fps;
  let next = project.value;
  for (const { clip } of items) {
    next = moveClip(next, clip.id, { start: Math.max(0, snapToFrame(clip.start + payload.delta, fps)) });
  }
  for (const { clip } of items) {
    const expected = Math.max(0, snapToFrame(clip.start + payload.delta, fps));
    const located = findClip(next, clip.id);
    if (!located || Math.abs(located.clip.start - expected) > 1e-6) return;
  }
  if (next !== project.value) history.commit(next, { select: selectedId.value });
}

/** 轨道头操作：静音 / 隐藏 / 上移 / 下移 / 删除空轨 */
function onTrackAction(payload: { trackId: string; action: 'mute' | 'hide' | 'up' | 'down' | 'remove' }): void {
  if (payload.action === 'up' || payload.action === 'down') {
    moveTrack(payload.trackId, payload.action === 'up' ? -1 : 1);
    return;
  }
  if (payload.action === 'remove') {
    removeTrack(payload.trackId);
    return;
  }
  const tracks = project.value.tracks.map((track) => {
    if (track.id !== payload.trackId) return track;
    return payload.action === 'mute'
      ? { ...track, muted: !track.muted }
      : { ...track, hidden: !track.hidden };
  });
  history.commit({ ...project.value, tracks }, { select: selectedId.value });
}

/** 轨道上移 / 下移：数组顺序即绘制顺序 */
function moveTrack(trackId: string, delta: number): void {
  const tracks = [...project.value.tracks];
  const index = tracks.findIndex((track) => track.id === trackId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= tracks.length) return;
  [tracks[index], tracks[target]] = [tracks[target], tracks[index]];
  history.commit({ ...project.value, tracks }, { select: selectedId.value });
}

/** 删除空轨道，避免误删已有片段 */
function removeTrack(trackId: string): void {
  const track = project.value.tracks.find((item) => item.id === trackId);
  if (!track || track.clips.length > 0) return;
  history.commit(
    { ...project.value, tracks: project.value.tracks.filter((item) => item.id !== trackId) },
    { select: selectedId.value },
  );
}

/** 追加一条空轨道 */
function addTrack(kind: 'video' | 'audio'): void {
  const count = project.value.tracks.filter((track) => track.kind === kind).length;
  const track: Track = {
    id: createId('track'),
    kind,
    name: `${kind === 'video' ? '视频' : '音频'} ${count + 1}`,
    muted: false,
    hidden: false,
    clips: [],
  };
  history.commit({ ...project.value, tracks: [...project.value.tracks, track] }, { select: selectedId.value });
}

function openContextMenu(payload: { clipId: string; trackId: string; x: number; y: number }): void {
  stopPlayback();
  contextMenu.value = payload;
}

function clipSplittable(clipId: string): boolean {
  const clip = findClip(project.value, clipId)?.clip;
  return !!clip && playhead.value > clip.start && playhead.value < clipEnd(clip);
}

/** 片段右键菜单动作 */
function contextAction(action: 'copy' | 'paste' | 'duplicate' | 'split' | 'ripple' | 'delete'): void {
  const menu = contextMenu.value;
  if (!menu) return;
  contextMenu.value = null;
  // 粘贴落到播放头，不依赖右键命中的片段
  if (action === 'paste') {
    pasteClip();
    return;
  }
  const clip = findClip(project.value, menu.clipId)?.clip;
  if (!clip) return;
  selectedId.value = menu.clipId;
  if (action === 'copy') {
    copySelected();
  } else if (action === 'duplicate') {
    duplicateSelected();
  } else if (action === 'ripple') {
    rippleDeleteSelected(menu.clipId);
  } else if (action === 'delete') {
    history.commit(removeClip(project.value, menu.clipId), { select: null });
  } else if (action === 'split') {
    const next = splitClip(project.value, menu.clipId, playhead.value);
    if (next !== project.value) history.commit(next, { select: menu.clipId });
  }
}

function resetProject(): void {
  stopPlayback();
  const sample = createSampleProject();
  history.commit(sample, { select: sample.tracks[0]?.clips[0]?.id ?? null });
  playhead.value = 0;
}

function exportProject(): void {
  const blob = new Blob([serializeProject(project.value)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = projectFileName(project.value);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function pickProjectFile(): void {
  projectInput.value?.click();
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${(bytes / 1024).toFixed(0)} KB`;
}

/* ---------- 画布颜色 / 自定义尺寸（原工程设置弹窗拆到播放栏，参考剪映） ---------- */

/** 播放栏「画布颜色」菜单 */
const showCanvasColor = ref(false);

/** 常用画布颜色：黑 / 白 在前，其余按色相排 */
const CANVAS_COLORS = [
  '#000000', '#ffffff', '#9aa0a6', '#ff4d4f', '#ff7a45', '#ffc53d',
  '#73d13d', '#36cfc9', '#3d7bff', '#9254de', '#f759ab', '#8b5a2b',
];

/** 自定义颜色输入框的临时值，确认时才写进工程 */
const canvasColorDraft = ref('#000000');

/** 比例菜单底部的「自定义…」宽高输入 */
const showCustomSize = ref(false);
const customSizeDraft = ref({ width: 1920, height: 1080 });

function applyCanvasColor(color: string): void {
  showCanvasColor.value = false;
  if (!/^#[0-9a-f]{6}$/i.test(color) || color.toLowerCase() === project.value.background.toLowerCase()) return;
  history.commit({ ...project.value, background: color.toLowerCase() }, { select: selectedId.value });
}

/** 打开「自定义…」时把当前尺寸填进输入框 */
function toggleCustomSize(): void {
  if (showCustomSize.value) {
    showCustomSize.value = false;
    return;
  }
  customSizeDraft.value = { width: project.value.width, height: project.value.height };
  showCustomSize.value = true;
}

/** 自定义尺寸确认：160 ~ 7680，取偶数 */
function applyCustomSize(): void {
  const width = Math.round(clampNumber(Number(customSizeDraft.value.width), 160, 7680));
  const height = Math.round(clampNumber(Number(customSizeDraft.value.height), 160, 7680));
  commitCanvasSize(width, height);
  showCustomSize.value = false;
  showRatio.value = false;
}

/** 预览栏「比例」菜单（参考剪映）：前 5 项横向、其余竖向，note 是括号里的说明 */
const RATIO_PRESETS = [
  { label: '16:9', note: '西瓜视频', ratio: 16 / 9 },
  { label: '4:3', note: '', ratio: 4 / 3 },
  { label: '2.35:1', note: '', ratio: 2.35 },
  { label: '2:1', note: '', ratio: 2 },
  { label: '1.85:1', note: '', ratio: 1.85 },
  { label: '9:16', note: '抖音', ratio: 9 / 16 },
  { label: '3:4', note: '', ratio: 3 / 4 },
  { label: '5.8寸', note: '', ratio: 9 / 19.5 },
  { label: '1:1', note: '', ratio: 1 },
];
/** 竖向组从哪一项开始，菜单里用分隔线把横 / 竖两组分开 */
const PORTRAIT_START = 5;

/** 当前工程画幅命中的比例文案；不在预设里返回空串（按钮显示「自定义」） */
const activeRatioLabel = computed(() => {
  const ratio = project.value.width / Math.max(1, project.value.height);
  return RATIO_PRESETS.find((item) => Math.abs(ratio - item.ratio) < 0.01)?.label ?? '';
});

/** 「适应（原始）」的依据：选中片段（否则第一个画面片段）的素材原始尺寸 */
const originalSize = computed(() => {
  const clips = project.value.tracks.flatMap((track) => track.clips);
  const hasSize = (clip: Clip): boolean =>
    clip.source.kind !== 'audio' && Boolean(clip.source.width && clip.source.height);
  const picked =
    clips.find((clip) => clip.id === selectedId.value && hasSize(clip)) ?? clips.find(hasSize);
  return picked ? { width: picked.source.width ?? 0, height: picked.source.height ?? 0 } : null;
});

/** 画布比例是否已经和素材原始比例一致 */
const isFitOriginal = computed(() => {
  const size = originalSize.value;
  if (!size) return false;
  return Math.abs(project.value.width / project.value.height - size.width / size.height) < 0.005;
});

/** 写入新画布尺寸（取偶数），尺寸没变就不进历史 */
function commitCanvasSize(width: number, height: number): void {
  const nextWidth = Math.max(2, Math.round(width / 2) * 2);
  const nextHeight = Math.max(2, Math.round(height / 2) * 2);
  if (nextWidth === project.value.width && nextHeight === project.value.height) return;
  history.commit({ ...project.value, width: nextWidth, height: nextHeight }, { select: selectedId.value });
}

/** 「适应（原始）」：画布直接改成素材原始尺寸 */
function applyOriginalRatio(): void {
  const size = originalSize.value;
  if (!size) return;
  commitCanvasSize(size.width, size.height);
  showRatio.value = false;
}

/** 切预设比例：短边保持不变，长边按比例换算 */
function applyRatioPreset(item: (typeof RATIO_PRESETS)[number]): void {
  const short = Math.min(project.value.width, project.value.height);
  const long = Math.round((short * Math.max(item.ratio, 1 / item.ratio)) / 2) * 2;
  if (item.ratio >= 1) commitCanvasSize(long, short);
  else commitCanvasSize(short, long);
  showRatio.value = false;
}

/** 菜单右侧的小示意图：按比例画出画幅轮廓（长边 18px，短边最细 5px） */
function shapeStyle(ratio: number): Record<string, string> {
  const long = 18;
  const short = Math.max(5, Math.round(long * Math.min(ratio, 1 / ratio)));
  const [width, height] = ratio >= 1 ? [long, short] : [short, long];
  return { width: `${width}px`, height: `${height}px` };
}

/** 播放栏「画质」按钮上的短文案（原画质 / 清晰 / 流畅 / 低清） */
const qualityLabel = computed(
  () => PLAYBACK_QUALITY_OPTIONS.find((item) => item.id === playbackQuality.value)?.short ?? '清晰',
);

function setPlaybackQuality(id: PlaybackQuality): void {
  playbackQuality.value = id;
  showQuality.value = false;
}

/** 读取桌面端存储路径；浏览器模式返回 null，首页不显示入口 */
async function refreshStorageInfo(): Promise<void> {
  const info = await desktopStoragePaths();
  storageInfo.value = info;
  storageRootPath.value = info?.root ?? '';
}

/** 打开设置弹窗：本地数据路径与「关于」信息 */
async function openAppSettings(): Promise<void> {
  storageMessage.value = '';
  showAppSettings.value = true;
  await refreshStorageInfo();
  const info = await window.framecut?.appInfo?.();
  appVersion.value = info?.version ?? '';
}

/** 更换草稿根目录：写入设置，重启后生效（不做自动搬迁，避免大文件长时间卡住） */
async function pickStorageRoot(): Promise<void> {
  if (storageBusy.value) return;
  storageBusy.value = true;
  try {
    const root = await chooseDesktopStorageRoot();
    if (!root) return;
    await setDesktopStorageRoot(root);
    storageMessage.value = '已切换目录，重启应用后生效；已有草稿仍留在原目录。';
    await refreshStorageInfo();
  } finally {
    storageBusy.value = false;
  }
}

async function openStorageFolder(): Promise<void> {
  await openDesktopStorageRoot();
}

function openExportDialog(): void {
  if (duration.value <= 0) {
    exportNote.value = '工程里没有可导出的片段';
    return;
  }
  stopPlayback();
  exportNote.value = '';
  // 标题跟随草稿：换过草稿后重新取该草稿的名字
  // 按草稿 id 判断而不是 project.id：示例工程的 project.id 是固定的，重新打开也会被当成同一工程
  if (exportTitleFor.value !== activeId.value || !exportTitle.value) {
    exportTitle.value = project.value.name;
    exportTitleFor.value = activeId.value;
  }
  exportCoverName.value = '';
  exportCoverCustom.value = false;
  captureCoverFrame();
  showExport.value = true;
  if (desktopExport && !exportDefaultDir.value) {
    window.framecut?.appInfo().then((info) => {
      if (info.downloads) exportDefaultDir.value = info.downloads;
    });
  }
}

/** 封面直接截预览画布的当前帧（素材已在预览里解码好，不用再合成一次），画布被污染时留空占位 */
function captureCoverFrame(): void {
  const canvas = stageFrame.value?.querySelector('canvas') ?? null;
  exportCover.value = '';
  if (canvas && canvas.width > 0 && canvas.height > 0) {
    try {
      exportCover.value = canvas.toDataURL('image/jpeg', 0.85);
    } catch {
      /* 画布被污染时留空占位 */
    }
  }
}

/** 「封面选择」弹层确定：换成本次选中的封面（视频帧或本地图片） */
function onCoverConfirm(payload: { cover: string; name: string }): void {
  exportCover.value = payload.cover;
  exportCoverName.value = payload.name;
  exportCoverCustom.value = true;
  showCoverPicker.value = false;
}

/** 桌面端：弹原生目录选择框，选定后作为本次导出目录 */
async function chooseExportDir(): Promise<void> {
  if (!desktopExport) return;
  const picked = await window.framecut?.chooseExportDir();
  if (picked?.ok && picked.path) exportDir.value = picked.path;
}

/**
 * 导出 MP4。
 * - 桌面端：渲染进程逐帧合成，主进程把 RGBA 帧灌进本机 FFmpeg，按标题落到所选目录（默认下载目录）；
 * - 浏览器：WebCodecs 编码后触发下载。
 * 两条路径共用同一套时间线求值与合成逻辑，进度都走任务中心。
 */
async function exportVideo(): Promise<void> {
  if (exporting.value) return;
  if (duration.value <= 0) {
    exportNote.value = '工程里没有可导出的片段';
    return;
  }
  if (!exportCanSubmit.value) {
    exportNote.value = '请至少勾选视频导出或音频导出';
    return;
  }
  showExport.value = false;
  stopPlayback();
  exporting.value = true;
  exportNote.value = '';
  exportPath.value = '';
  const snapshot = project.value;
  const height = exportHeight.value || undefined;
  const bitrate = exportBitrate.value || undefined;
  const fps = exportFps.value;
  const fileName = exportFileName.value;
  const label = `导出视频 · ${snapshot.name}`;
  try {
    if (desktopExport) {
      const result = await enqueueTask(
        label,
        (report, signal) =>
          exportProjectWithDesktop(snapshot, {
            height,
            bitrate,
            fps,
            codec: exportCodec.value,
            directory: exportDir.value || undefined,
            fileName,
            video: exportVideoOn.value,
            audioFile: exportAudioOn.value,
            cover: exportCover.value,
            signal,
            onProgress: (progress) => report(progress.progress),
          }),
        { cancellable: true },
      );
      exportPath.value = result.output;
      const summary = result.width
        ? `导出完成 · ${result.width}×${result.height} · ${formatBytes(result.size)}` +
          `${result.hasAudio ? '' : ' · 无音频'}` +
          `${exportCover.value && exportVideoOn.value ? ' · 含封面' : ''}`
        : `导出完成 · 音频 ${formatBytes(result.size)}`;
      exportNote.value =
        result.audioOutput && result.audioOutput !== result.output
          ? `${summary} · 另存音频 ${result.audioOutput}`
          : summary;
      return;
    }

    const result = await enqueueTask(
      label,
      (report, signal) =>
        exportProjectToMp4(snapshot, {
          height,
          bitrate,
          fps,
          signal,
          onProgress: (progress) => report(progress.progress),
        }),
      { cancellable: true },
    );

    const url = URL.createObjectURL(result.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${fileName}.mp4`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);

    exportNote.value =
      `导出完成 · ${result.width}×${result.height} · ${formatBytes(result.blob.size)}` +
      `${result.hasAudio ? '' : ' · 无音频'}` +
      `${exportCover.value ? ' · 封面仅桌面端支持' : ''}`;
  } catch (error) {
    const cancelled =
      (error instanceof DOMException && error.name === 'AbortError') ||
      (error instanceof Error && (error.name === 'TaskCancelledError' || error.message === '任务已取消'));
    exportNote.value = cancelled
      ? '导出已取消'
      : `导出失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    exporting.value = false;
  }
}

async function onProjectFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const next = parseProjectFile(await file.text());
    stopPlayback();
    projectError.value = '';
    playhead.value = 0;
    history.commit(next, { select: next.tracks[0]?.clips[0]?.id ?? null });
  } catch (error) {
    projectError.value = error instanceof Error ? error.message : String(error);
  }
}

/** 时间线点击：Shift / Ctrl 追加或取消选中 */
function onTimelineSelect(payload: { clipId: string | null; additive: boolean }): void {
  selectClip(payload.clipId, payload.additive);
}

function onTimelineMove(payload: { clipId: string; trackId: string; start: number }): void {
  history.commit(
    moveClip(project.value, payload.clipId, {
      trackId: payload.trackId,
      start: payload.start,
    }),
  );
}

function onTimelineTrim(payload: { clipId: string; edge: 'start' | 'end'; time: number }): void {
  history.commit(trimClip(project.value, payload.clipId, payload.edge, payload.time));
}

function onKeydown(event: KeyboardEvent): void {
  // 首页不响应剪辑快捷键
  if (view.value !== 'editor') return;
  // 快捷键弹窗打开时由它自己处理录制与 Esc
  if (showKeymap.value) return;
  const target = event.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  ) {
    return;
  }
  // 焦点在按钮上时空格交给按钮本身，避免同一次按键触发两次
  if (event.code === 'Space' && target?.tagName === 'BUTTON') return;

  const fps = project.value.fps;

  if (event.key === 'Escape') {
    contextMenu.value = null;
    showTracks.value = false;
    showLayers.value = false;
    return;
  }
  // ? 始终用于打开快捷键设置
  if (event.key === '?' || (event.shiftKey && event.key === '/')) {
    event.preventDefault();
    showKeymap.value = true;
    return;
  }

  const binding = eventToBinding(event);
  if (!binding) return;
  const action = bindingIndex.value[binding];
  if (!action) return;

  switch (action) {
    case 'split':
      splitAtPlayhead();
      break;
    case 'delete':
      deleteSelected();
      break;
    case 'ripple-delete':
      rippleDeleteSelected();
      break;
    case 'select-all':
      selectAll();
      break;
    case 'copy':
      copySelected();
      break;
    case 'paste':
      pasteClip();
      break;
    case 'duplicate':
      duplicateSelected();
      break;
    case 'zoom-in':
      zoom(1.25);
      break;
    case 'zoom-out':
      zoom(1 / 1.25);
      break;
    case 'play-pause':
      togglePlay();
      break;
    case 'prev-frame':
      playhead.value = Math.max(0, snapToFrame(playhead.value - 1 / fps, fps));
      break;
    case 'next-frame':
      playhead.value = Math.min(duration.value, snapToFrame(playhead.value + 1 / fps, fps));
      break;
    case 'go-start':
      playhead.value = 0;
      break;
    case 'go-end':
      playhead.value = duration.value;
      break;
    case 'undo':
      undo();
      break;
    case 'redo':
      redo();
      break;
    default:
      return;
  }
  event.preventDefault();
}

/** 点击轨道菜单 / 播放栏三个下拉菜单以外的区域时收起菜单 */
function onWindowPointerDown(event: PointerEvent): void {
  const target = event.target as HTMLElement | null;
  if (showTracks.value && !target?.closest('.track-group')) showTracks.value = false;
  if (showRatio.value && !target?.closest('.ratio-pick')) {
    showRatio.value = false;
    showCustomSize.value = false;
  }
  if (showQuality.value && !target?.closest('.quality-pick')) showQuality.value = false;
  if (showCanvasColor.value && !target?.closest('.color-pick')) showCanvasColor.value = false;
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('pointerdown', onWindowPointerDown);
  void refreshMissingRefs();
  // 恢复「原片 -> 720p 代理」映射，代理文件被清掉时自动忽略
  void restoreProxies(library.value);
  // 桌面端：拿到草稿根目录，首页显示「草稿目录」入口
  void refreshStorageInfo();
  // 桌面端自绘标题栏：同步最大化状态，切换「最大化 / 还原」按钮
  if (windowBridge) {
    void windowBridge.getState().then((state) => {
      windowMaximized.value = state.maximized;
    });
    windowBridge.onStateChange((state) => {
      windowMaximized.value = state.maximized;
    });
  }
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('pointerdown', onWindowPointerDown);
  cancelAnimationFrame(raf);
  previewAudio.dispose();
});
</script>

<template>
  <!-- 线性图标集合：剪映风格的单色描边（首页与编辑器共用） -->
  <svg class="icon-sprite" aria-hidden="true" focusable="false">
      <symbol id="i-media" viewBox="0 0 24 24">
        <rect x="3" y="5" width="18" height="14" rx="2.5" />
        <path d="M8 5v14M16 5v14M3 9.5h5M3 14.5h5M16 9.5h5M16 14.5h5" />
      </symbol>
      <symbol id="i-audio" viewBox="0 0 24 24">
        <path d="M9 17.5V6l9-1.8v11.3" />
        <circle cx="6.5" cy="17.5" r="2.5" />
        <circle cx="15.5" cy="15.5" r="2.5" />
      </symbol>
      <symbol id="i-text" viewBox="0 0 24 24">
        <path d="M5 6.5h14M12 6.5V19M9 19h6" />
      </symbol>
      <symbol id="i-sticker" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="8.5" />
        <path d="M9 10v.01M15 10v.01M8.5 14.2c1 1.2 2.1 1.8 3.5 1.8s2.5-.6 3.5-1.8" />
      </symbol>
      <symbol id="i-effect" viewBox="0 0 24 24">
        <path d="M11 4.5l1.5 4L16.5 10l-4 1.5L11 15.5 9.5 11.5 5.5 10l4-1.5z" />
        <path d="M17.5 14.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" />
      </symbol>
      <symbol id="i-transition" viewBox="0 0 24 24">
        <rect x="3.5" y="6" width="6.5" height="12" rx="1.5" />
        <rect x="14" y="6" width="6.5" height="12" rx="1.5" />
        <path d="M10.5 9l2 3-2 3M13.5 9l-2 3 2 3" />
      </symbol>
      <symbol id="i-undo" viewBox="0 0 24 24">
        <path d="M8.5 6.5L4 11l4.5 4.5" />
        <path d="M4 11h9a5 5 0 0 1 0 10h-3" />
      </symbol>
      <symbol id="i-redo" viewBox="0 0 24 24">
        <path d="M15.5 6.5L20 11l-4.5 4.5" />
        <path d="M20 11h-9a5 5 0 0 0 0 10h3" />
      </symbol>
      <symbol id="i-split" viewBox="0 0 24 24">
        <circle cx="6" cy="7" r="2.4" />
        <circle cx="6" cy="17" r="2.4" />
        <path d="M8.1 8.4L19 17M8.1 15.6L19 7" />
      </symbol>
      <symbol id="i-trash" viewBox="0 0 24 24">
        <path d="M4 7h16M9.5 7V4.8h5V7M6.5 7l.9 13h9.2l.9-13M10 11v6M14 11v6" />
      </symbol>
      <symbol id="i-play" viewBox="0 0 24 24">
        <path d="M8.5 5.6v12.8L19 12z" />
      </symbol>
      <symbol id="i-pause" viewBox="0 0 24 24">
        <path d="M7.5 5.5h3.2v13H7.5zM13.3 5.5h3.2v13h-3.2z" />
      </symbol>
      <symbol id="i-prev" viewBox="0 0 24 24">
        <path d="M6 5.5v13" />
        <path d="M18 6.5L9.5 12l8.5 5.5z" />
      </symbol>
      <symbol id="i-next" viewBox="0 0 24 24">
        <path d="M18 5.5v13" />
        <path d="M6 6.5L14.5 12 6 17.5z" />
      </symbol>
      <symbol id="i-fullscreen" viewBox="0 0 24 24">
        <path d="M4 9.5V4h5.5M20 9.5V4h-5.5M4 14.5V20h5.5M20 14.5V20h-5.5" />
      </symbol>
      <symbol id="i-export" viewBox="0 0 24 24">
        <path d="M12 4v11M8.2 7.8L12 4l3.8 3.8M5 15.5V19h14v-3.5" />
      </symbol>
      <symbol id="i-close" viewBox="0 0 24 24">
        <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
      </symbol>
      <symbol id="i-folder" viewBox="0 0 24 24">
        <path d="M3.5 7.5a2 2 0 0 1 2-2h4.3l2.2 2.5h6.5a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
      </symbol>
      <symbol id="i-clock" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 7.5V12l3.2 2" />
      </symbol>
      <symbol id="i-info" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 11v5.5M12 7.8v.4" />
      </symbol>
      <symbol id="i-chevron" viewBox="0 0 24 24">
        <path d="M7 10l5 5 5-5" />
      </symbol>
      <symbol id="i-check" viewBox="0 0 24 24">
        <path d="M5.5 12.5l4.2 4.2L18.5 8" />
      </symbol>
      <symbol id="i-home" viewBox="0 0 24 24">
        <path d="M4 10.5L12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z" />
      </symbol>
      <symbol id="i-template" viewBox="0 0 24 24">
        <rect x="3.5" y="4" width="17" height="16" rx="2" />
        <path d="M3.5 9h17M9.5 9v11" />
      </symbol>
      <symbol id="i-cloud" viewBox="0 0 24 24">
        <path d="M7.5 18.5a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17.4 9.6a4.5 4.5 0 0 1 .6 8.9z" />
      </symbol>
      <symbol id="i-fire" viewBox="0 0 24 24">
        <path d="M12 3.5s5 4.2 5 9a5 5 0 0 1-10 0c0-2 1-3.4 2-4.5.5 1.6 1.5 2.3 2.3 2.3C12.6 8.7 12 6 12 3.5z" />
      </symbol>
      <symbol id="i-user" viewBox="0 0 24 24">
        <circle cx="12" cy="8.5" r="3.6" />
        <path d="M5 20c.8-3.6 3.6-5.4 7-5.4s6.2 1.8 7 5.4" />
      </symbol>
      <symbol id="i-search" viewBox="0 0 24 24">
        <circle cx="11" cy="11" r="6.2" />
        <path d="M15.6 15.6L20 20" />
      </symbol>
      <symbol id="i-plus" viewBox="0 0 24 24">
        <path d="M12 5v14M5 12h14" />
      </symbol>
      <symbol id="i-import" viewBox="0 0 24 24">
        <path d="M12 15V4M8.2 7.8L12 4l3.8 3.8M4.5 15.5V19h15v-3.5" />
      </symbol>
      <symbol id="i-pen" viewBox="0 0 24 24">
        <path d="M4 20l4.2-1 9.4-9.4a2.1 2.1 0 0 0-3-3L5.2 16z" />
      </symbol>
      <symbol id="i-copy" viewBox="0 0 24 24">
        <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
        <path d="M15.5 5.5h-9a2 2 0 0 0-2 2v9" />
      </symbol>
      <symbol id="i-spark" viewBox="0 0 24 24">
        <path d="M12 4l1.7 4.6L18 10l-4.3 1.4L12 16l-1.7-4.6L6 10l4.3-1.4z" />
        <path d="M17.5 15.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z" />
      </symbol>
      <symbol id="i-layers" viewBox="0 0 24 24">
        <path d="M12 3l9 5-9 5-9-5z" />
        <path d="M3 12.5l9 5 9-5" />
        <path d="M3 17.5l9 5 9-5" />
      </symbol>
      <symbol id="i-keyboard" viewBox="0 0 24 24">
        <rect x="2.5" y="6" width="19" height="12" rx="2" />
        <path d="M6 9.5h.01M9.5 9.5h.01M13 9.5h.01M16.5 9.5h.01M6 12.5h.01M9.5 12.5h.01M13 12.5h.01M16.5 12.5h.01M8 15.5h8" />
      </symbol>
      <symbol id="i-settings" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="3.2" />
        <path d="M19.4 14.6a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.2a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.2a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.2a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.2a1.6 1.6 0 0 0-1.4 1z" />
      </symbol>
    </svg>

  <!-- 桌面端无边框窗口：自绘标题栏（品牌 / 拖拽区 / 窗口按钮） -->
  <header v-if="windowBridge" class="titlebar">
    <div class="titlebar-brand">
      <img src="/logo.svg" alt="" />
      <span>FrameCut</span>
    </div>
    <div class="titlebar-drag"></div>
    <div class="titlebar-actions">
      <button class="win-btn settings" type="button" title="设置" @click="openAppSettings()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-settings" /></svg>
      </button>
      <button class="win-btn" type="button" title="最小化" @click="minimizeWindow()">
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 5h6" /></svg>
      </button>
      <button
        class="win-btn"
        type="button"
        :title="windowMaximized ? '还原' : '最大化'"
        @click="toggleMaximizeWindow()"
      >
        <svg v-if="windowMaximized" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M3.4 3.4V2h4.6v4.6H6.6" />
          <rect x="2" y="3.4" width="4.6" height="4.6" rx="0.4" />
        </svg>
        <svg v-else viewBox="0 0 10 10" aria-hidden="true">
          <rect x="2" y="2" width="6" height="6" rx="0.4" />
        </svg>
      </button>
      <button class="win-btn close" type="button" title="关闭" @click="closeWindow()">
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2l6 6M8 2l-6 6" /></svg>
      </button>
    </div>
  </header>

  <HomeView
    v-if="view === 'home'"
    :records="records"
    :error="projectError"
    :storage-root="storageRootPath"
    :frameless="Boolean(windowBridge)"
    @create="createProject()"
    @sample="openSampleProject()"
    @open="openRecord"
    @rename="renameRecord"
    @duplicate="duplicateRecord"
    @remove="deleteRecord"
    @import-text="importProjectText"
    @settings="openAppSettings"
  />
  <div v-else class="app-shell">

    <header class="topbar">
      <div class="topbar-left">
        <button
          v-if="windowBridge"
          class="topbar-back"
          title="返回草稿首页"
          @click="backHome"
        >
          <svg class="icon" aria-hidden="true"><use href="#i-home" /></svg>
        </button>
        <button v-else class="brand-mark brand-home" title="返回草稿首页" @click="backHome">
          <img src="/logo.svg" alt="FrameCut" />
        </button>
        <div class="project-id">
          <input
            v-if="renaming"
            ref="nameInput"
            v-model="nameDraft"
            class="project-name-input"
            maxlength="60"
            @blur="commitRename"
            @keydown.enter.prevent="commitRename"
            @keydown.esc.prevent="cancelRename"
          />
          <button v-else class="project-name" title="点击重命名工程" @click="startRename">
            {{ project.name }}
          </button>
          <span class="project-status"><i class="status-dot" />自动保存 · 本地工程</span>
        </div>
      </div>

      <div class="topbar-center">
        <span
          v-if="missingRefs.size"
          class="missing-note"
          title="素材文件不存在，可在素材卡片或选中片段处重新定位"
        >
          {{ missingRefs.size }} 个素材丢失
        </span>
        <span v-if="relinkError" class="project-error" title="点击关闭" @click="relinkError = ''">
          {{ relinkError }}
        </span>
        <span v-if="projectError" class="project-error" title="点击关闭" @click="projectError = ''">
          导入失败：{{ projectError }}
        </span>
        <span
          v-if="exportNote"
          class="export-note"
          :title="exportPath ? `${exportNote}\n${exportPath}` : '点击关闭'"
          @click="exportNote = ''; exportPath = ''"
        >
          {{ exportNote }}
        </span>
        <TaskCenter />
      </div>

      <div class="topbar-right">
        <button class="btn ghost sm" title="导入 .json 工程文件" @click="pickProjectFile">导入工程</button>
        <button class="btn ghost sm" title="把当前工程导出为 .json" @click="exportProject">导出工程</button>
        <button class="btn ghost sm" title="快捷键设置" @click="showKeymap = true">
          <svg class="icon" aria-hidden="true"><use href="#i-keyboard" /></svg>
          快捷键
        </button>
        <button
          class="btn primary export-btn"
          :disabled="exporting"
          :title="desktopExport ? '用本机 FFmpeg 导出 MP4 / MP3，保存到所选目录' : '按工程时间线导出 MP4'"
          @click="openExportDialog"
        >
          <svg class="icon" aria-hidden="true"><use href="#i-export" /></svg>
          {{ exporting ? '导出中…' : '导出' }}
        </button>
        <input
          ref="projectInput"
          class="project-input"
          type="file"
          accept="application/json,.json"
          @change="onProjectFileChange"
        />
        <input
          ref="relinkInput"
          class="project-input"
          type="file"
          accept="video/mp4,video/quicktime,audio/*,.mp4,.mov,.m4v,.mp3,.wav,.m4a,.aac,.ogg,.flac"
          @change="onRelinkFileChange"
        />
      </div>
    </header>

    <main class="workspace">
      <nav class="rail" aria-label="编辑模块">
        <button
          class="rail-item"
          :class="{ active: railTab === 'media' }"
          title="媒体"
          @click="railTab = 'media'"
        >
          <svg class="icon" aria-hidden="true"><use href="#i-media" /></svg>
          <span>媒体</span>
        </button>
        <button
          class="rail-item"
          :class="{ active: railTab === 'audio' }"
          title="音频"
          @click="railTab = 'audio'"
        >
          <svg class="icon" aria-hidden="true"><use href="#i-audio" /></svg>
          <span>音频</span>
        </button>
        <span class="rail-divider" />
        <button
          class="rail-item"
          :class="{ active: railTab === 'text' }"
          title="文本"
          @click="railTab = 'text'"
        >
          <svg class="icon" aria-hidden="true"><use href="#i-text" /></svg>
          <span>文本</span>
        </button>
        <button
          class="rail-item"
          :class="{ active: railTab === 'sticker' }"
          title="贴纸"
          @click="railTab = 'sticker'"
        >
          <svg class="icon" aria-hidden="true"><use href="#i-sticker" /></svg>
          <span>贴纸</span>
        </button>
        <button
          class="rail-item"
          :class="{ active: railTab === 'effect' }"
          title="特效"
          @click="railTab = 'effect'"
        >
          <svg class="icon" aria-hidden="true"><use href="#i-effect" /></svg>
          <span>特效</span>
        </button>
        <button
          class="rail-item"
          :class="{ active: railTab === 'transition' }"
          title="转场"
          @click="railTab = 'transition'"
        >
          <svg class="icon" aria-hidden="true"><use href="#i-transition" /></svg>
          <span>转场</span>
        </button>
      </nav>

      <MediaLibrary
        v-if="railTab === 'media' || railTab === 'audio'"
        v-model:assets="library"
        :missing-refs="missingRefs"
        :variant="railTab === 'audio' ? 'audio' : 'media'"
        @add="onAssetAdd"
        @relink-request="requestRelink($event.ref, $event.kind)"
      />
      <InsertPanel
        v-else
        :mode="railTab"
        :project="project"
        :selected-id="selectedId"
        @add-text="addText"
        @apply-font="updateTextStyle({ fontFamily: $event })"
        @add-sticker="addSticker"
        @apply-effect="applyEffect"
        @clear-effect="clearEffect"
        @apply-transition="applyTransition"
        @clear-transition="clearTransition"
      />

      <section class="stage-panel">
        <div class="stage-viewport">
          <div ref="stageFrame" class="stage-frame">
            <PreviewStage :project="project" :playhead="playhead" :playing="playing" />
            <StageOverlay
              :project="project"
              :playhead="playhead"
              :selected-id="selectedId"
              @select="selectClip"
              @transform="onStageTransform"
            />
            <div class="stage-hud hud-top">
              <span class="hud-pill">{{ project.width }} × {{ project.height }}</span>
            </div>
            <div v-if="!hasClips" class="stage-empty">
              <strong>还没有素材</strong>
              <span>从左侧导入视频 / 音频，拖到下方时间线开始创作</span>
            </div>
          </div>
        </div>

        <div class="player-bar">
          <!-- 左：已播放时间 / 总时长（当前帧图层在时间线工具栏的按钮里查看） -->
          <div class="player-group start">
            <span class="player-time">
              <b class="time-current">{{ currentTimeLabel }}</b>
              / {{ totalTimeLabel }}
            </span>
          </div>

          <div class="player-group center">
            <button class="tool" title="上一帧 ←" @click="stepFrame(-1)">
              <svg class="icon" aria-hidden="true"><use href="#i-prev" /></svg>
            </button>
            <button class="play-btn" :title="playing ? '暂停 Space' : '播放 Space'" @click="togglePlay">
              <svg class="icon fill" aria-hidden="true">
                <use :href="playing ? '#i-pause' : '#i-play'" />
              </svg>
            </button>
            <button class="tool" title="下一帧 →" @click="stepFrame(1)">
              <svg class="icon" aria-hidden="true"><use href="#i-next" /></svg>
            </button>
          </div>

          <!-- 右：预览画质 + 画幅比例 + 全屏（参考剪映，两个菜单都向上弹出） -->
          <div class="player-group end">
            <div class="pick quality-pick">
              <button class="pick-btn" title="预览画质（只影响预览，不影响导出）" @click.stop="showRatio = false; showCanvasColor = false; showQuality = !showQuality">
                {{ qualityLabel }}
                <svg class="icon chevron" :class="{ open: showQuality }" aria-hidden="true"><use href="#i-chevron" /></svg>
              </button>
              <div v-if="showQuality" class="pick-menu quality-menu" @pointerdown.stop>
                <button
                  v-for="item in PLAYBACK_QUALITY_OPTIONS"
                  :key="item.id"
                  class="pick-item stacked"
                  :class="{ active: playbackQuality === item.id }"
                  @click="setPlaybackQuality(item.id)"
                >
                  <span class="pick-check"><svg class="icon" aria-hidden="true"><use href="#i-check" /></svg></span>
                  <span class="pick-text">
                    <span class="pick-title">{{ item.label }}</span>
                    <span class="pick-desc">{{ item.desc }}</span>
                  </span>
                </button>
              </div>
            </div>
            <div class="pick ratio-pick">
              <button class="pick-btn" title="画幅比例" @click.stop="showQuality = false; showCanvasColor = false; showCustomSize = false; showRatio = !showRatio">
                {{ isFitOriginal ? '原始' : activeRatioLabel || '自定义' }}
                <svg class="icon chevron" :class="{ open: showRatio }" aria-hidden="true"><use href="#i-chevron" /></svg>
              </button>
              <div v-if="showRatio" class="pick-menu" @pointerdown.stop>
                <button
                  class="pick-item"
                  :class="{ active: isFitOriginal }"
                  :disabled="!originalSize"
                  title="按素材原始尺寸设置画布"
                  @click="applyOriginalRatio"
                >
                  <span class="pick-check"><svg class="icon" aria-hidden="true"><use href="#i-check" /></svg></span>
                  适应（原始）
                </button>
                <div class="pick-menu-title">自定义</div>
                <template v-for="(item, index) in RATIO_PRESETS" :key="item.label">
                  <div v-if="index === PORTRAIT_START" class="pick-menu-sep" />
                  <button
                    class="pick-item"
                    :class="{ active: !isFitOriginal && activeRatioLabel === item.label }"
                    @click="applyRatioPreset(item)"
                  >
                    <span class="ratio-label">{{ item.label }}<em v-if="item.note">（{{ item.note }}）</em></span>
                    <span class="ratio-shape" :style="shapeStyle(item.ratio)" />
                  </button>
                </template>
                <div class="pick-menu-sep" />
                <button
                  class="pick-item"
                  :class="{ active: !isFitOriginal && !activeRatioLabel }"
                  @click="toggleCustomSize"
                >
                  <span class="pick-check"><svg class="icon" aria-hidden="true"><use href="#i-check" /></svg></span>
                  自定义…
                </button>
                <div v-if="showCustomSize" class="size-form" @pointerdown.stop @click.stop>
                  <input v-model.number="customSizeDraft.width" class="number-input" type="number" min="160" max="7680" step="2" title="宽度" @keydown.enter="applyCustomSize" />
                  <span>×</span>
                  <input v-model.number="customSizeDraft.height" class="number-input" type="number" min="160" max="7680" step="2" title="高度" @keydown.enter="applyCustomSize" />
                  <button class="btn sm" @click="applyCustomSize">确定</button>
                </div>
              </div>
            </div>
            <div class="pick color-pick">
              <button class="pick-btn" title="画布颜色" @click.stop="showRatio = false; showQuality = false; showCanvasColor = !showCanvasColor">
                <span class="color-dot" :style="{ background: project.background }" />
                画布颜色
                <svg class="icon chevron" :class="{ open: showCanvasColor }" aria-hidden="true"><use href="#i-chevron" /></svg>
              </button>
              <div v-if="showCanvasColor" class="pick-menu color-menu" @pointerdown.stop>
                <div class="color-grid">
                  <button
                    v-for="color in CANVAS_COLORS"
                    :key="color"
                    class="color-swatch"
                    :class="{ active: project.background.toLowerCase() === color }"
                    :style="{ background: color }"
                    :title="color"
                    @click="applyCanvasColor(color)"
                  />
                </div>
                <div class="pick-menu-sep" />
                <label class="color-custom">
                  <input v-model="canvasColorDraft" class="color-input" type="color" />
                  <code>{{ canvasColorDraft }}</code>
                  <button class="btn sm" @click="applyCanvasColor(canvasColorDraft)">确定</button>
                </label>
              </div>
            </div>
            <button class="tool" title="全屏预览" @click="toggleFullscreen">
              <svg class="icon" aria-hidden="true"><use href="#i-fullscreen" /></svg>
            </button>
          </div>
        </div>
      </section>

      <aside class="inspector">
        <header class="inspector-head">
          <span>{{ selected ? '片段属性' : '工程参数' }}</span>
          <button v-if="selected" class="icon-btn" title="取消选中" @click="selectedId = null">
            <svg class="icon" aria-hidden="true"><use href="#i-close" /></svg>
          </button>
        </header>

        <div class="inspector-body">
          <template v-if="selected">
            <div class="clip-hero">
              <span
                class="clip-kind"
                :class="textStyle ? 'text' : selected.track.kind"
              >
                {{
                  textStyle
                    ? textStyle.preset === 'sticker'
                      ? '贴纸'
                      : '文字'
                    : selected.track.kind === 'audio'
                      ? '音频'
                      : '视频'
                }}
              </span>
              <strong :title="selected.clip.text?.content || selected.clip.source.name">
                {{ selected.clip.text?.content || selected.clip.source.name }}
              </strong>
              <span class="clip-sub">{{ selected.track.name }} · {{ selected.clip.duration.toFixed(2) }} s</span>
            </div>

            <section class="prop-group">
              <h3>基础</h3>
              <dl class="prop-list">
                <div>
                  <dt>起点</dt>
                  <dd>
                    <input
                      class="number-input"
                      type="number"
                      step="0.1"
                      min="0"
                      :value="Number(selected.clip.start.toFixed(2))"
                      @change="setClipStart(Number(($event.target as HTMLInputElement).value))"
                    />
                  </dd>
                </div>
                <div>
                  <dt>入点</dt>
                  <dd>
                    <input
                      class="number-input"
                      type="number"
                      step="0.1"
                      min="0"
                      :value="Number(selected.clip.in.toFixed(2))"
                      @change="setClipIn(Number(($event.target as HTMLInputElement).value))"
                    />
                  </dd>
                </div>
                <div>
                  <dt>时长</dt>
                  <dd>
                    <input
                      class="number-input"
                      type="number"
                      step="0.1"
                      :min="MIN_CLIP_DURATION"
                      :value="Number(selected.clip.duration.toFixed(2))"
                      @change="setClipDuration(Number(($event.target as HTMLInputElement).value))"
                    />
                  </dd>
                </div>
                <div>
                  <dt>倍速</dt>
                  <dd>
                    <input
                      class="number-input"
                      type="number"
                      step="0.25"
                      min="0.25"
                      max="4"
                      :value="selected.clip.speed"
                      @change="setClipSpeed(Number(($event.target as HTMLInputElement).value))"
                    />
                  </dd>
                </div>
                <div><dt>关键帧</dt><dd>{{ selected.clip.keyframes.length }} 个</dd></div>
              </dl>

              <label class="prop-field">
                <span>不透明度 <em>{{ Math.round(selected.clip.opacity * 100) }}%</em></span>
                <input
                  class="range-input"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  :value="Math.round(selected.clip.opacity * 100)"
                  @input="updateSelectedClip({ opacity: Number(($event.target as HTMLInputElement).value) / 100 })"
                />
              </label>

              <label class="prop-field">
                <span>混合模式</span>
                <select
                  class="select-input"
                  :value="selected.clip.blendMode"
                  @change="updateSelectedClip({ blendMode: ($event.target as HTMLSelectElement).value as BlendMode })"
                >
                  <option v-for="item in BLEND_OPTIONS" :key="item.id" :value="item.id">{{ item.name }}</option>
                </select>
              </label>

              <template v-if="!textStyle">
                <label class="prop-field">
                  <span>音量 <em>{{ Math.round(selected.clip.volume * 100) }}%</em></span>
                  <input
                    class="range-input"
                    type="range"
                    min="0"
                    max="200"
                    step="1"
                    :value="Math.round(selected.clip.volume * 100)"
                    @input="updateSelectedClip({ volume: Number(($event.target as HTMLInputElement).value) / 100 })"
                  />
                </label>
                <div class="prop-row">
                  <label class="prop-field grow">
                    <span>淡入 <em>{{ selected.clip.fadeIn.toFixed(1) }}s</em></span>
                    <input
                      class="range-input"
                      type="range"
                      min="0"
                      :max="fadeLimit"
                      step="0.1"
                      :value="selected.clip.fadeIn"
                      @input="updateSelectedClip({ fadeIn: Math.min(Number(($event.target as HTMLInputElement).value), fadeLimit) })"
                    />
                  </label>
                  <label class="prop-field grow">
                    <span>淡出 <em>{{ selected.clip.fadeOut.toFixed(1) }}s</em></span>
                    <input
                      class="range-input"
                      type="range"
                      min="0"
                      :max="fadeLimit"
                      step="0.1"
                      :value="selected.clip.fadeOut"
                      @input="updateSelectedClip({ fadeOut: Math.min(Number(($event.target as HTMLInputElement).value), fadeLimit) })"
                    />
                  </label>
                </div>
              </template>

              <label v-if="selected.clip.transition" class="prop-field">
                <span>
                  转场 · {{ transitionName(selected.clip.transition.type) }}
                  <em>{{ selected.clip.transition.duration.toFixed(2) }}s</em>
                </span>
                <input
                  class="range-input"
                  type="range"
                  min="0.1"
                  max="1.5"
                  step="0.05"
                  :value="selected.clip.transition.duration"
                  @input="setTransitionDuration(Number(($event.target as HTMLInputElement).value))"
                />
              </label>
            </section>

            <!-- 变换：视频 / 音频 / 文字通用 -->
            <section class="prop-group">
              <h3>变换</h3>
              <dl class="prop-list">
                <div>
                  <dt>位置 X</dt>
                  <dd>
                    <input
                      class="number-input"
                      type="number"
                      step="10"
                      :value="Math.round(selected.clip.transform.x)"
                      @change="updateTransform({ x: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </dd>
                </div>
                <div>
                  <dt>位置 Y</dt>
                  <dd>
                    <input
                      class="number-input"
                      type="number"
                      step="10"
                      :value="Math.round(selected.clip.transform.y)"
                      @change="updateTransform({ y: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </dd>
                </div>
                <div>
                  <dt>缩放</dt>
                  <dd>
                    <input
                      class="number-input"
                      type="number"
                      step="0.05"
                      min="0.1"
                      max="4"
                      :value="Number(selected.clip.transform.scale.toFixed(2))"
                      @change="updateTransform({ scale: clampNumber(Number(($event.target as HTMLInputElement).value), 0.1, 4) })"
                    />
                  </dd>
                </div>
                <div>
                  <dt>旋转</dt>
                  <dd>
                    <input
                      class="number-input"
                      type="number"
                      step="5"
                      :value="Math.round(selected.clip.transform.rotation)"
                      @change="updateTransform({ rotation: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </dd>
                </div>
              </dl>
              <div class="prop-row">
                <button class="btn sm" title="重置位置 / 缩放 / 旋转" @click="updateTransform({ x: 0, y: 0, scale: 1, rotation: 0 })">
                  重置变换
                </button>
              </div>
            </section>

            <!-- 关键帧：在播放头记录六类属性的动画 -->
            <section class="prop-group">
              <h3>关键帧</h3>
              <p class="prop-note">播放头在片段内 {{ clipLocalTime.toFixed(2) }} s，点「＋」记录当前值。</p>
              <div v-for="prop in KEYFRAME_PROPS" :key="prop.id" class="kf-add">
                <span>{{ prop.name }}</span>
                <em>{{ keyframeDisplay(prop.id, keyframeValueAt(selected.clip, prop.id)) }}</em>
                <button class="icon-btn" :title="`在播放头添加${prop.name}关键帧`" @click="addKeyframe(prop.id)">＋</button>
              </div>
              <div v-if="sortedKeyframes.length" class="kf-list">
                <div
                  v-for="item in sortedKeyframes"
                  :key="`${item.keyframe.property}-${item.index}`"
                  class="kf-row"
                >
                  <span class="kf-prop">{{ keyframePropName(item.keyframe.property) }}</span>
                  <input
                    class="number-input sm"
                    type="number"
                    step="0.05"
                    min="0"
                    :max="selected.clip.duration"
                    title="关键帧时间（秒）"
                    :value="item.keyframe.time"
                    @change="setKeyframeTime(item.index, Number(($event.target as HTMLInputElement).value))"
                  />
                  <input
                    class="number-input sm"
                    type="number"
                    step="0.01"
                    title="关键帧数值"
                    :value="item.keyframe.value"
                    @change="
                      setKeyframeValue(
                        item.index,
                        item.keyframe.property,
                        Number(($event.target as HTMLInputElement).value),
                      )
                    "
                  />
                  <button class="icon-btn" title="删除关键帧" @click="removeKeyframe(item.index)">✕</button>
                </div>
              </div>
              <p v-else class="prop-note">还没有关键帧，用上面的「＋」在播放头记录动画。</p>
            </section>

            <!-- 特效强度：逐条调整已应用的特效参数 -->
            <section v-if="selected.clip.effects.length" class="prop-group">
              <h3>特效强度</h3>
              <div v-for="(effect, index) in selected.clip.effects" :key="`${effect.type}-${index}`" class="effect-row">
                <label class="prop-field grow">
                  <span>{{ EFFECT_META[effect.type].name }} <em>{{ effect.value.toFixed(2) }}</em></span>
                  <input
                    class="range-input"
                    type="range"
                    :min="EFFECT_META[effect.type].min"
                    :max="EFFECT_META[effect.type].max"
                    :step="EFFECT_META[effect.type].step"
                    :value="effect.value"
                    @input="updateEffectValue(index, Number(($event.target as HTMLInputElement).value))"
                  />
                </label>
                <button class="icon-btn" title="移除该特效" @click="removeEffect(index)">
                  <svg class="icon" aria-hidden="true"><use href="#i-close" /></svg>
                </button>
              </div>
            </section>

            <!-- 文字 / 贴纸：内容、字号、颜色与描边 -->
            <section v-if="textStyle" class="prop-group">
              <h3>{{ textStyle.preset === 'sticker' ? '贴纸' : '文字' }}</h3>
              <label class="prop-field">
                <span>内容</span>
                <textarea
                  class="text-area"
                  rows="2"
                  :value="textStyle.content"
                  @change="updateTextStyle({ content: ($event.target as HTMLTextAreaElement).value })"
                />
              </label>
              <label class="prop-field">
                <span>字体</span>
                <select
                  class="select-input"
                  :value="textStyle.fontFamily"
                  @change="updateTextStyle({ fontFamily: ($event.target as HTMLSelectElement).value })"
                >
                  <option v-for="font in FONT_OPTIONS" :key="font.id" :value="font.stack">
                    {{ font.name }}
                  </option>
                </select>
              </label>
              <label class="prop-field">
                <span>字号 <em>{{ Math.round(textStyle.fontSize) }}</em></span>
                <input
                  class="range-input"
                  type="range"
                  min="24"
                  max="320"
                  step="2"
                  :value="textStyle.fontSize"
                  @input="updateTextStyle({ fontSize: Number(($event.target as HTMLInputElement).value) })"
                />
              </label>
              <div class="prop-row">
                <label class="color-field">
                  <span>文字颜色</span>
                  <input
                    class="color-input"
                    type="color"
                    :value="toHex(textStyle.color)"
                    @input="updateTextStyle({ color: ($event.target as HTMLInputElement).value })"
                  />
                </label>
                <label class="color-field">
                  <span>背景色</span>
                  <input
                    class="color-input"
                    type="color"
                    :value="toHex(textStyle.backgroundColor, '#000000')"
                    @input="updateTextStyle({ backgroundColor: ($event.target as HTMLInputElement).value })"
                  />
                </label>
              </div>
              <div class="prop-row">
                <button
                  class="btn sm"
                  :class="{ on: hasBackground(textStyle.backgroundColor) }"
                  title="切换文字背景"
                  @click="
                    updateTextStyle({
                      backgroundColor: hasBackground(textStyle.backgroundColor)
                        ? 'rgba(0,0,0,0)'
                        : 'rgba(0,0,0,0.5)',
                    })
                  "
                >
                  背景
                </button>
                <button
                  class="btn sm"
                  :class="{ on: textStyle.bold }"
                  title="加粗"
                  @click="updateTextStyle({ bold: !textStyle.bold })"
                >
                  B
                </button>
                <button
                  class="btn sm"
                  :class="{ on: textStyle.italic }"
                  title="斜体"
                  @click="updateTextStyle({ italic: !textStyle.italic })"
                >
                  I
                </button>
                <button
                  v-for="align in (['left', 'center', 'right'] as const)"
                  :key="align"
                  class="btn sm"
                  :class="{ on: textStyle.align === align }"
                  :title="align === 'left' ? '左对齐' : align === 'center' ? '居中' : '右对齐'"
                  @click="updateTextStyle({ align })"
                >
                  {{ align === 'left' ? '左' : align === 'center' ? '中' : '右' }}
                </button>
              </div>
              <label class="prop-field">
                <span>描边 <em>{{ Math.round(textStyle.strokeWidth) }}</em></span>
                <input
                  class="range-input"
                  type="range"
                  min="0"
                  max="20"
                  step="1"
                  :value="textStyle.strokeWidth"
                  @input="updateTextStyle({ strokeWidth: Number(($event.target as HTMLInputElement).value) })"
                />
              </label>
              <label v-if="textStyle.strokeWidth > 0" class="color-field">
                <span>描边颜色</span>
                <input
                  class="color-input"
                  type="color"
                  :value="toHex(textStyle.strokeColor, '#000000')"
                  @input="updateTextStyle({ strokeColor: ($event.target as HTMLInputElement).value })"
                />
              </label>
              <div class="prop-row">
                <label class="prop-field grow">
                  <span>入场动画</span>
                  <select
                    class="select-input"
                    :value="detectTextAnimation(selected.clip, 'in')"
                    @change="applyTextAnimation('in', ($event.target as HTMLSelectElement).value)"
                  >
                    <option v-for="item in TEXT_IN_ANIMATIONS" :key="item.id" :value="item.id">
                      {{ item.name }}
                    </option>
                  </select>
                </label>
                <label class="prop-field grow">
                  <span>出场动画</span>
                  <select
                    class="select-input"
                    :value="detectTextAnimation(selected.clip, 'out')"
                    @change="applyTextAnimation('out', ($event.target as HTMLSelectElement).value)"
                  >
                    <option v-for="item in TEXT_OUT_ANIMATIONS" :key="item.id" :value="item.id">
                      {{ item.name }}
                    </option>
                  </select>
                </label>
              </div>
              <p class="prop-note">
                动画用不透明度 / 缩放 / 位置 Y 关键帧实现，应用会覆盖入场或出场窗口内的这三类关键帧。
              </p>
            </section>

            <section class="prop-group">
              <h3>操作</h3>
              <div class="prop-actions">
                <button class="btn sm" @click="splitAtPlayhead">分割</button>
                <button class="btn sm" @click="deleteSelected">删除</button>
              </div>
              <div
                v-if="!textStyle && missingRefs.has(selected.clip.source.ref)"
                class="missing-box"
              >
                <span>素材文件已丢失，替换后可恢复预览与导出</span>
                <button
                  class="btn sm"
                  @click="requestRelink(
                    selected.clip.source.ref,
                    selected.clip.source.kind === 'audio' ? 'audio' : 'video',
                  )"
                >
                  重新定位
                </button>
              </div>
            </section>

            <section class="prop-group">
              <h3>素材</h3>
              <dl class="prop-list">
                <div>
                  <dt>类型</dt>
                  <dd>
                    {{
                      textStyle
                        ? textStyle.preset === 'sticker'
                          ? '贴纸'
                          : '文字'
                        : selected.clip.source.kind === 'audio'
                          ? '音频'
                          : '视频'
                    }}
                  </dd>
                </div>
                <template v-if="!textStyle">
                  <div><dt>引用</dt><dd :title="selected.clip.source.ref">{{ selected.clip.source.ref }}</dd></div>
                  <div><dt>丢失</dt><dd>{{ missingRefs.has(selected.clip.source.ref) ? '是' : '否' }}</dd></div>
                </template>
              </dl>
            </section>
          </template>

          <template v-else>
            <div class="clip-hero empty">
              <strong>未选择片段</strong>
              <span>在时间线上单击片段，查看并调整属性</span>
            </div>

            <section class="prop-group">
              <h3>工程</h3>
              <dl class="prop-list">
                <div><dt>名称</dt><dd>{{ project.name }}</dd></div>
                <div><dt>分辨率</dt><dd>{{ project.width }} × {{ project.height }}</dd></div>
                <div><dt>时长</dt><dd>{{ duration.toFixed(2) }} s</dd></div>
                <div><dt>轨道</dt><dd>{{ project.tracks.length }} 条</dd></div>
                <div><dt>播放头</dt><dd>{{ playhead.toFixed(2) }} s</dd></div>
              </dl>
            </section>

            <section class="prop-group">
              <h3>素材</h3>
              <dl class="prop-list">
                <div><dt>素材库</dt><dd>{{ library.length }} 个</dd></div>
                <div><dt>视频</dt><dd>{{ videoAssetCount }} 个</dd></div>
                <div><dt>音频</dt><dd>{{ audioAssetCount }} 个</dd></div>
                <div><dt>丢失</dt><dd>{{ missingRefs.size }} 个</dd></div>
              </dl>
            </section>

            <section class="prop-group">
              <h3>工程文件</h3>
              <div class="prop-actions column">
                <button class="btn sm" @click="pickProjectFile">导入工程文件</button>
                <button class="btn sm" @click="exportProject">导出工程文件</button>
                <button class="btn sm ghost" @click="resetProject">重置为示例工程</button>
              </div>
            </section>
          </template>
        </div>
      </aside>
    </main>

    <section class="timeline-panel">
      <div class="timeline-tools">
        <div class="tool-group">
          <button class="tool" :disabled="!canUndo" title="撤销 Ctrl+Z" @click="undo">
            <svg class="icon" aria-hidden="true"><use href="#i-undo" /></svg>
          </button>
          <button class="tool" :disabled="!canRedo" title="重做 Ctrl+Shift+Z" @click="redo">
            <svg class="icon" aria-hidden="true"><use href="#i-redo" /></svg>
          </button>
          <span class="tool-sep" />
          <button class="tool" title="在播放头分割 Ctrl+B" @click="splitAtPlayhead">
            <svg class="icon" aria-hidden="true"><use href="#i-split" /></svg>
          </button>
          <button class="tool" :disabled="!selected" title="删除选中片段 Del" @click="deleteSelected">
            <svg class="icon" aria-hidden="true"><use href="#i-close" /></svg>
          </button>
          <button class="tool" :disabled="!selected" title="复制片段 Ctrl+C" @click="copySelected">
            <svg class="icon" aria-hidden="true"><use href="#i-copy" /></svg>
          </button>
          <button class="tool" :disabled="!clipboard" title="在播放头粘贴 Ctrl+V" @click="pasteClip">
            <svg class="icon" aria-hidden="true"><use href="#i-import" /></svg>
          </button>
          <button class="tool" :disabled="!selected" title="复制一份放到片段后面 Ctrl+D" @click="duplicateSelected">
            <svg class="icon" aria-hidden="true"><use href="#i-plus" /></svg>
          </button>
          <button class="tool" :disabled="!selected" title="波纹删除 Shift+Del" @click="rippleDeleteSelected()">
            <svg class="icon" aria-hidden="true"><use href="#i-trash" /></svg>
          </button>
          <span class="tool-sep" />
          <!-- 当前帧图层：点开弹窗列出该时刻参与合成的所有图层 -->
          <button
            class="tool layer-btn"
            :class="{ on: showLayers }"
            :disabled="!activeLayers.length"
            :title="activeLayers.length ? `当前帧图层（${activeLayers.length} 层）` : '当前帧没有图层'"
            @click.stop="showLayers = true"
          >
            <svg class="icon" aria-hidden="true"><use href="#i-layers" /></svg>
            <em v-if="activeLayers.length" class="tool-badge">{{ activeLayers.length }}</em>
          </button>
          <div class="track-group">
            <button
              class="tool"
              :class="{ on: showTracks }"
              title="添加轨道（排序 / 删除空轨在轨道头）"
              @click.stop="showTracks = !showTracks"
            >
              <svg class="icon" aria-hidden="true"><use href="#i-plus" /></svg>
            </button>
            <div v-if="showTracks" class="track-menu add-menu" @pointerdown.stop>
              <div class="track-menu-head">
                <span>添加轨道</span>
                <button class="icon-btn" title="关闭" @click="showTracks = false">✕</button>
              </div>
              <div class="track-menu-foot">
                <button class="btn sm" @click="addTrack('video')">＋ 视频轨</button>
                <button class="btn sm" @click="addTrack('audio')">＋ 音频轨</button>
              </div>
            </div>
          </div>
        </div>

        <div class="tool-group end">
          <button class="icon-btn" title="缩小时间线" @click="zoom(1 / 1.25)">−</button>
          <input
            class="zoom-slider"
            type="range"
            min="0"
            max="100"
            step="0.5"
            :value="zoomSliderValue"
            title="时间线缩放"
            @input="onZoomSlider"
          />
          <button class="icon-btn" title="放大时间线" @click="zoom(1.25)">+</button>
        </div>
      </div>
      <div class="timeline-body">
        <TimelineCanvas
          v-model:playhead="playhead"
          :selected-id="selectedId"
          :selected-ids="selectedIds"
          v-model:pxPerSecond="pxPerSecond"
          :project="project"
          :missing-refs="missingRefs"
          @select="onTimelineSelect"
          @move="onTimelineMove"
          @move-many="onTimelineMoveMany"
          @trim="onTimelineTrim"
          @drop-asset="onTimelineDropAsset"
          @drop-text="onTimelineDropText"
          @context-menu="openContextMenu"
          @track-toggle="onTrackAction"
        />
        <div v-if="!hasClips" class="timeline-empty">
          <strong>素材拖拽到这里，开始你的大作吧~</strong>
          <span>从左侧素材库拖入视频或音频，也可以导入本地文件</span>
        </div>
      </div>
    </section>

    <!-- 导出弹层：封面 / 标题 / 目录 / 视频与音频参数 / 时长与估算体积 -->
    <div v-if="showExport" class="ctx-backdrop dim" @pointerdown.self="showExport = false">
      <div class="panel-dialog export-dialog" @pointerdown.stop>
        <header>
          <h3>导出</h3>
          <button class="icon-btn" title="关闭" @click="showExport = false">
            <svg class="icon" aria-hidden="true"><use href="#i-close" /></svg>
          </button>
        </header>
        <div class="dialog-body export-body">
          <div class="export-main">
            <!-- 左侧：封面入口，点击打开「封面选择」弹层（剪映式） -->
            <div class="export-cover">
              <button class="cover-picker" type="button" @click="showCoverPicker = true">
                <span class="cover-frame">
                  <img v-if="exportCover" :src="exportCover" alt="" />
                  <span v-else class="cover-empty">{{ project.name }}</span>
                  <span v-if="exportHasAudio" class="cover-badge">
                    <svg class="icon" aria-hidden="true"><use href="#i-audio" /></svg>
                    声音
                  </span>
                </span>
                <span class="cover-hint">{{ exportCoverCustom ? '自定义封面，点击更换' : '暂未自定义封面，前往选择' }}</span>
              </button>
            </div>

            <!-- 右侧：导出参数 -->
            <div class="export-form">
              <label class="export-field">
                <span>标题</span>
                <input v-model="exportTitle" class="text-input" maxlength="80" spellcheck="false" />
              </label>
              <div v-if="desktopExport" class="export-field">
                <span>导出至</span>
                <div class="export-path">
                  <input class="text-input" :value="exportTargetPath" readonly :title="exportTargetPath" />
                  <button class="icon-btn" title="选择导出目录" @click="chooseExportDir">
                    <svg class="icon" aria-hidden="true"><use href="#i-folder" /></svg>
                  </button>
                </div>
              </div>

              <!-- 视频导出 -->
              <section class="export-group">
                <button class="export-group-head" @click="exportShowVideo = !exportShowVideo">
                  <span
                    class="export-check"
                    :class="{ on: exportVideoOn }"
                    @click.stop="exportVideoOn = !exportVideoOn"
                  >
                    <svg v-if="exportVideoOn" class="icon" aria-hidden="true"><use href="#i-check" /></svg>
                  </span>
                  <span>视频导出</span>
                  <svg class="icon export-chev" :class="{ open: exportShowVideo }" aria-hidden="true">
                    <use href="#i-chevron" />
                  </svg>
                </button>
                <div v-show="exportShowVideo && exportVideoOn" class="export-group-body">
                  <label class="export-field">
                    <span>分辨率</span>
                    <select v-model.number="exportHeight" class="select-input">
                      <option v-for="item in exportHeightOptions" :key="item.value" :value="item.value">
                        {{ item.name }}
                      </option>
                    </select>
                  </label>
                  <label class="export-field">
                    <span>码率</span>
                    <select v-model.number="exportBitrate" class="select-input">
                      <option :value="0">推荐</option>
                      <option v-for="item in EXPORT_BITRATE_PRESETS" :key="item.value" :value="item.value">
                        {{ item.name }}
                      </option>
                    </select>
                  </label>
                  <label class="export-field">
                    <span>编码</span>
                    <select v-model="exportCodec" class="select-input">
                      <option value="h264">H.264</option>
                      <option value="h265" :disabled="!desktopExport">
                        H.265{{ desktopExport ? '' : '（仅桌面端）' }}
                      </option>
                    </select>
                  </label>
                  <label class="export-field">
                    <span>格式</span>
                    <select class="select-input" value="mp4">
                      <option value="mp4">mp4</option>
                    </select>
                  </label>
                  <label class="export-field">
                    <span>帧率</span>
                    <select v-model.number="exportFps" class="select-input">
                      <option v-for="item in EXPORT_FPS_PRESETS" :key="item" :value="item">{{ item }}fps</option>
                    </select>
                  </label>
                  <p class="export-hint">色彩空间：Rec.709 SDR</p>
                </div>
              </section>

              <!-- 音频导出：把混好的音轨另存为 MP3（桌面端） -->
              <section class="export-group">
                <button
                  class="export-group-head"
                  :disabled="!desktopExport"
                  :title="desktopExport ? '' : '仅桌面端支持单独导出音频'"
                  @click="exportShowAudio = !exportShowAudio"
                >
                  <span
                    class="export-check"
                    :class="{ on: exportAudioOn }"
                    @click.stop="exportAudioOn = !exportAudioOn"
                  >
                    <svg v-if="exportAudioOn" class="icon" aria-hidden="true"><use href="#i-check" /></svg>
                  </span>
                  <span>音频导出</span>
                  <svg class="icon export-chev" :class="{ open: exportShowAudio }" aria-hidden="true">
                    <use href="#i-chevron" />
                  </svg>
                </button>
                <div v-show="exportShowAudio && exportAudioOn" class="export-group-body">
                  <label class="export-field">
                    <span>格式</span>
                    <select v-model="exportAudioFormat" class="select-input">
                      <option value="mp3">MP3</option>
                    </select>
                  </label>
                  <p class="export-hint">与视频同时导出时，音轨会另存为同名 MP3</p>
                </div>
              </section>
            </div>
          </div>
          <p v-if="exportNote" class="dialog-note export-note">{{ exportNote }}</p>
        </div>
        <footer class="dialog-foot export-foot">
          <span class="export-meta">
            <svg class="icon" aria-hidden="true"><use href="#i-clock" /></svg>
            时长：{{ exportDurationLabel }}
            <i class="meta-sep" />
            大小：{{ exportSizeLabel }}（估计）
          </span>
          <span class="dialog-spacer" />
          <button class="btn sm" @click="showExport = false">取消</button>
          <button
            class="btn primary sm export-submit"
            :disabled="exporting || !exportCanSubmit"
            :title="exportCanSubmit ? '' : '请至少勾选视频导出或音频导出'"
            @click="exportVideo"
          >
            {{ exporting ? '导出中…' : '导出' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 封面选择弹层：视频帧 / 本地 -->
    <CoverPickerDialog
      v-if="showCoverPicker"
      :project="project"
      :cover="exportCover"
      :cover-name="exportCoverName"
      :playhead="playhead"
      @confirm="onCoverConfirm"
      @close="showCoverPicker = false"
    />

    <!-- 片段右键菜单 -->
    <div
      v-if="contextMenu"
      class="ctx-backdrop"
      @pointerdown.self="contextMenu = null"
      @contextmenu.prevent
    >
      <div class="ctx-menu" :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }">
        <button class="ctx-item" @click="contextAction('copy')">
          <span>复制</span><kbd>Ctrl C</kbd>
        </button>
        <button class="ctx-item" :disabled="!clipboard" @click="contextAction('paste')">
          <span>粘贴到播放头</span><kbd>Ctrl V</kbd>
        </button>
        <button
          class="ctx-item"
          :disabled="!clipSplittable(contextMenu.clipId)"
          @click="contextAction('split')"
        >
          <span>在播放头分割</span><kbd>Ctrl B</kbd>
        </button>
        <button class="ctx-item" @click="contextAction('duplicate')">
          <span>复制片段</span><kbd>Ctrl D</kbd>
        </button>
        <div class="ctx-sep" />
        <button class="ctx-item" @click="contextAction('ripple')">
          <span>波纹删除</span><kbd>Shift Del</kbd>
        </button>
        <button class="ctx-item danger" @click="contextAction('delete')">
          <span>删除</span><kbd>Del</kbd>
        </button>
      </div>
    </div>

    <!-- 快捷键设置 -->
    <div v-if="showKeymap" class="ctx-backdrop dim" @pointerdown.self="showKeymap = false">
      <ShortcutDialog
        :bindings="bindings"
        @close="showKeymap = false"
        @save="applyBindings"
        @pointerdown.stop
      />
    </div>

    <!-- 当前帧图层：列出播放头时刻参与画面合成的所有图层，点击选中对应片段 -->
    <div v-if="showLayers" class="ctx-backdrop dim" @pointerdown.self="showLayers = false">
      <section class="panel-dialog layer-dialog" @pointerdown.stop>
        <header>
          <h3>当前帧图层 · {{ activeLayers.length }} 层</h3>
          <button class="icon-btn" title="关闭 Esc" @click="showLayers = false">
            <svg class="icon" aria-hidden="true"><use href="#i-close" /></svg>
          </button>
        </header>
        <div class="dialog-body">
          <p class="dialog-note">
            {{ formatTimecode(playhead, project.fps) }} 时刻参与合成的图层，越靠上的图层越靠近画面顶层，点击可选中对应片段。
          </p>
          <p v-if="!activeLayers.length" class="dialog-note">当前帧没有可见图层。</p>
          <ul v-else class="layer-list">
            <li v-for="layer in layerRows" :key="layer.clip.id">
              <button
                class="layer-row"
                :class="[layerKind(layer.clip), { active: selectedId === layer.clip.id }]"
                :title="`${layerName(layer.clip)}（点击选中）`"
                @click="selectedId = layer.clip.id"
              >
                <i class="layer-dot" />
                <span class="layer-name">{{ layerName(layer.clip) }}</span>
                <span class="layer-type">{{ layerTypeLabel(layer.clip) }}</span>
                <em :class="{ warn: layer.opacity < 1 }" :title="`不透明度 ${Math.round(layer.opacity * 100)}%`">
                  {{ Math.round(layer.opacity * 100) }}%
                </em>
              </button>
            </li>
          </ul>
        </div>
        <footer class="dialog-foot">
          <span class="dialog-spacer" />
          <button class="btn sm primary" @click="showLayers = false">完成</button>
        </footer>
      </section>
    </div>

    <!-- 轻量提示：未选中片段等场景下点击功能时浮现 -->
    <Transition name="notice-fade">
      <div v-if="notice" class="app-notice">{{ notice }}</div>
    </Transition>
  </div>

  <!-- 从首页进入草稿的过渡遮罩：盖住编辑器初始化过程 -->
  <Transition name="loading-fade">
    <div v-if="entering" class="enter-loading">
      <span class="enter-spinner" />
      <p>正在打开项目…</p>
    </div>
  </Transition>

  <!-- 应用设置（桌面端顶栏齿轮进入）：本地数据存放与关于 -->
  <div v-if="showAppSettings" class="ctx-backdrop dim" @pointerdown.self="showAppSettings = false">
    <div class="panel-dialog settings-dialog" @pointerdown.stop>
      <header>
        <h3>设置</h3>
        <button class="icon-btn" title="关闭" @click="showAppSettings = false">
          <svg class="icon" aria-hidden="true"><use href="#i-close" /></svg>
        </button>
      </header>
      <div class="dialog-body">
        <section class="settings-group">
          <h4>本地数据</h4>
          <label class="dialog-field">
            <span>草稿根目录</span>
            <code class="storage-path">{{ storageInfo?.root || '读取中…' }}</code>
          </label>
          <label v-if="storageInfo" class="dialog-field">
            <span>素材目录</span>
            <code class="storage-path">{{ storageInfo.assets }}</code>
          </label>
          <p class="dialog-note">
            草稿工程、导入素材、编辑代理和缓存都保存在这里，可直接复制整个目录做备份。
            更换目录后需要重启应用，已有草稿不会自动搬迁。
          </p>
          <p v-if="storageMessage" class="dialog-note">{{ storageMessage }}</p>
          <div class="settings-actions">
            <button class="btn sm ghost" :disabled="storageBusy" @click="pickStorageRoot">更改目录…</button>
            <button class="btn sm ghost" @click="openStorageFolder">打开目录</button>
          </div>
        </section>
        <section class="settings-group">
          <h4>关于</h4>
          <dl class="settings-about">
            <div><dt>版本</dt><dd>{{ appVersion || '—' }}</dd></div>
            <div><dt>运行环境</dt><dd>{{ desktopExport ? '桌面版 · Electron' : '网页版' }}</dd></div>
            <div><dt>导出编码</dt><dd>{{ desktopExport ? '本机 FFmpeg' : '浏览器 WebCodecs' }}</dd></div>
          </dl>
        </section>
      </div>
      <footer class="dialog-foot">
        <span class="dialog-spacer" />
        <button class="btn sm primary" @click="showAppSettings = false">完成</button>
      </footer>
    </div>
  </div>
</template>