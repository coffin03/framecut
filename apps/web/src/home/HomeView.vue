<script setup lang="ts">
/**
 * 一级页面：草稿首页。
 *
 * 布局参考剪映：左侧账号 + 导航，右侧「开始创作」入口、快捷开始与草稿列表。
 * 所有数据操作都通过事件交给 App.vue，组件本身不直接读写 localStorage。
 */
import { computed, nextTick, ref } from 'vue';
import {
  formatBytes,
  formatClock,
  formatModified,
  projectDuration,
  projectSize,
  type ProjectRecord,
} from '../projects/store';

const props = defineProps<{
  records: ProjectRecord[];
  error: string;
  /** 桌面端草稿根目录；为空表示浏览器模式，不显示入口 */
  storageRoot?: string;
  /** 桌面端无边框窗口：品牌已画在窗口顶栏，左侧栏不再重复 logo + 名称 */
  frameless?: boolean;
}>();

const emit = defineEmits<{
  (e: 'create'): void;
  (e: 'sample'): void;
  (e: 'open', id: string): void;
  (e: 'rename', id: string, name: string): void;
  (e: 'duplicate', id: string): void;
  (e: 'remove', id: string): void;
  (e: 'import-text', text: string): void;
  (e: 'settings'): void;
}>();

const query = ref('');
const sortKey = ref<'updated' | 'name' | 'duration'>('updated');
const renamingId = ref('');
const renameDraft = ref('');
/** 重命名输入框：写在 v-for 里，用函数 ref 取当前挂载的那一个 */
let renameInput: HTMLInputElement | null = null;
/** 待确认删除的草稿 id（空串表示没有弹窗） */
const removingId = ref('');
const fileInput = ref<HTMLInputElement | null>(null);

const sorted = computed(() => {
  const keyword = query.value.trim().toLowerCase();
  const list = props.records.filter((record) => !keyword || record.name.toLowerCase().includes(keyword));
  if (sortKey.value === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  if (sortKey.value === 'duration') {
    return [...list].sort((a, b) => projectDuration(b.project) - projectDuration(a.project));
  }
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
});

const removingRecord = computed(() => props.records.find((record) => record.id === removingId.value) ?? null);

function bindRenameInput(element: unknown): void {
  renameInput = (element as HTMLInputElement | null) ?? null;
}

function startRename(record: ProjectRecord): void {
  renamingId.value = record.id;
  renameDraft.value = record.name;
  void nextTick(() => {
    renameInput?.focus();
    renameInput?.select();
  });
}

function commitRename(): void {
  const name = renameDraft.value.trim();
  if (name && renamingId.value) emit('rename', renamingId.value, name);
  renamingId.value = '';
}

function pickFile(): void {
  fileInput.value?.click();
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  emit('import-text', await file.text());
}

function thumbnail(index: number): Record<string, string> {
  const hue = (index * 47 + 210) % 360;
  return {
    background: `linear-gradient(135deg, hsl(${hue} 55% 34%), hsl(${(hue + 42) % 360} 62% 22%))`,
  };
}
</script>

<template>
  <div class="home">
    <aside class="home-side">
      <div v-if="!props.frameless" class="home-brand">
        <span class="brand-mark"><img src="/logo.svg" alt="FrameCut" /></span>
        <span class="brand-name">FrameCut</span>
      </div>

      <div class="account-card">
        <div class="account-avatar">
          <svg class="icon"><use href="#i-user" /></svg>
        </div>
        <div class="account-text">
          <strong>未登录</strong>
          <span>登录后同步草稿</span>
        </div>
      </div>

      <nav class="home-nav">
        <button class="nav-item active" type="button">
          <svg class="icon"><use href="#i-home" /></svg>
          <span>首页</span>
        </button>
        <button class="nav-item" type="button" disabled title="即将支持">
          <svg class="icon"><use href="#i-template" /></svg>
          <span>模板</span>
          <em>即将支持</em>
        </button>
        <button class="nav-item" type="button" disabled title="即将支持">
          <svg class="icon"><use href="#i-cloud" /></svg>
          <span>我的云空间</span>
          <em>即将支持</em>
        </button>
        <button class="nav-item" type="button" disabled title="即将支持">
          <svg class="icon"><use href="#i-fire" /></svg>
          <span>热门活动</span>
          <em>即将支持</em>
        </button>
        <button
          v-if="props.storageRoot"
          class="nav-item"
          type="button"
          title="本地数据存放与关于"
          @click="emit('settings')"
        >
          <svg class="icon"><use href="#i-settings" /></svg>
          <span>设置</span>
        </button>
      </nav>

      <div class="home-promo">
        <svg class="icon"><use href="#i-spark" /></svg>
        <p>{{ props.storageRoot ? '草稿与素材已保存到本地目录，可直接备份或拷走' : '下载客户端可启用桌面端 FFmpeg 加速导出' }}</p>
      </div>
    </aside>

    <main class="home-main">
      <header class="home-top">
        <h1>首页</h1>
        <div class="home-top-tools">
          <label class="home-search">
            <svg class="icon"><use href="#i-search" /></svg>
            <input v-model="query" type="text" placeholder="搜索草稿" spellcheck="false" />
          </label>
          <select v-model="sortKey" class="home-select" title="草稿排序">
            <option value="updated">最近修改</option>
            <option value="name">名称</option>
            <option value="duration">时长</option>
          </select>
        </div>
      </header>

      <button class="home-banner" type="button" @click="emit('create')">
        <span class="banner-plus">
          <svg class="icon"><use href="#i-plus" /></svg>
        </span>
        <span class="banner-text">
          <strong>开始创作</strong>
          <small>新建空白项目，导入素材即可开始剪辑</small>
        </span>
      </button>

      <div class="quick-row">
        <button class="quick-card" type="button" @click="emit('create')">
          <svg class="icon"><use href="#i-plus" /></svg>
          <strong>新建空白项目</strong>
          <span>从零开始搭建时间线</span>
        </button>
        <button class="quick-card" type="button" @click="pickFile">
          <svg class="icon"><use href="#i-import" /></svg>
          <strong>导入工程文件</strong>
          <span>打开已有的 .json 工程</span>
        </button>
        <button class="quick-card" type="button" @click="emit('sample')">
          <svg class="icon"><use href="#i-spark" /></svg>
          <strong>使用示例工程</strong>
          <span>带素材的演示项目</span>
        </button>
      </div>

      <p v-if="error" class="home-error">{{ error }}</p>

      <section class="drafts">
        <div class="drafts-head">
          <h2>草稿 <em>{{ sorted.length }}</em></h2>
        </div>

        <div v-if="sorted.length" class="draft-table">
          <div class="draft-row draft-head">
            <span class="cell-name">名称</span>
            <span class="cell-size">大小</span>
            <span class="cell-time">时长</span>
            <span class="cell-modified">最后修改时间</span>
            <span class="cell-actions"></span>
          </div>

          <div
            v-for="(record, index) in sorted"
            :key="record.id"
            class="draft-row"
            :class="{ renaming: renamingId === record.id }"
            @dblclick="emit('open', record.id)"
          >
            <div class="cell-name">
              <span class="draft-thumb" :style="thumbnail(index)">
                <svg class="icon"><use href="#i-media" /></svg>
              </span>
              <span class="draft-text">
                <input
                  v-if="renamingId === record.id"
                  :ref="bindRenameInput"
                  v-model="renameDraft"
                  class="rename-input"
                  spellcheck="false"
                  @keydown.enter.prevent="commitRename"
                  @keydown.esc.prevent="renamingId = ''"
                  @blur="commitRename"
                />
                <button v-else class="draft-title" type="button" @click="emit('open', record.id)">
                  {{ record.name }}
                </button>
                <small>{{ record.project.tracks.reduce((sum, track) => sum + track.clips.length, 0) }} 个片段</small>
              </span>
            </div>
            <span class="cell-size">{{ formatBytes(projectSize(record.project)) }}</span>
            <span class="cell-time">{{ formatClock(projectDuration(record.project)) }}</span>
            <span class="cell-modified">{{ formatModified(record.updatedAt) }}</span>
            <span class="cell-actions">
              <button class="row-action" type="button" title="重命名" @click="startRename(record)">
                <svg class="icon"><use href="#i-pen" /></svg>
              </button>
              <button class="row-action" type="button" title="复制草稿" @click="emit('duplicate', record.id)">
                <svg class="icon"><use href="#i-copy" /></svg>
              </button>
              <button class="row-action danger" type="button" title="删除草稿" @click="removingId = record.id">
                <svg class="icon"><use href="#i-trash" /></svg>
              </button>
            </span>
          </div>
        </div>

        <div v-else class="drafts-empty">
          <p>{{ query ? '没有匹配的草稿' : '还没有草稿，点击「开始创作」新建项目' }}</p>
          <button v-if="!query" class="primary-btn" type="button" @click="emit('create')">开始创作</button>
        </div>
      </section>
    </main>

    <input ref="fileInput" class="hidden-input" type="file" accept="application/json,.json" @change="onFileChange" />

    <div v-if="removingRecord" class="home-dialog-mask" @click.self="removingId = ''">
      <div class="home-dialog">
        <h3>删除草稿</h3>
        <p>确定删除「{{ removingRecord.name }}」吗？该操作不可恢复。</p>
        <div class="dialog-actions">
          <button class="ghost-btn" type="button" @click="removingId = ''">取消</button>
          <button class="danger-btn" type="button" @click="emit('remove', removingRecord.id); removingId = ''">
            删除
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.home {
  display: grid;
  grid-template-columns: 196px minmax(0, 1fr);
  gap: 8px;
  height: 100%;
  padding: 8px 10px 10px;
  background: var(--bg);
}

/* ---------- 左侧栏 ---------- */
.home-side {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 12px;
  border-radius: var(--radius);
  background: var(--panel);
  overflow-y: auto;
}

.home-brand {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 2px 6px 6px;
}

.brand-mark {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  overflow: hidden;
}

.brand-mark img {
  display: block;
  width: 100%;
  height: 100%;
}

.brand-name {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0.2px;
}

.account-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border-radius: 9px;
  background: var(--panel-2);
  border: 1px solid var(--border);
}

.account-avatar {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--panel-3);
  color: var(--text-dim);
}

.account-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.account-text strong {
  font-size: 12px;
  font-weight: 600;
}

.account-text span {
  font-size: 11px;
  color: var(--text-dim);
}

.home-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 9px 10px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-dim);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.nav-item:hover:not(:disabled) {
  background: var(--panel-2);
  color: var(--text);
}

.nav-item.active {
  background: rgba(61, 123, 255, 0.14);
  color: #9dbcff;
}

.nav-item:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.nav-item em {
  margin-left: auto;
  font-size: 10px;
  font-style: normal;
  color: var(--text-faint);
}

.home-promo {
  margin-top: auto;
  display: flex;
  gap: 8px;
  padding: 11px 10px;
  border-radius: 9px;
  background: linear-gradient(150deg, rgba(61, 123, 255, 0.18), rgba(125, 91, 255, 0.1));
  border: 1px solid var(--border);
}

.home-promo .icon {
  color: #9dbcff;
}

.home-promo p {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-dim);
}

/* ---------- 右侧主区 ---------- */
.home-main {
  overflow-y: auto;
  padding: 18px 26px 30px;
  border-radius: var(--radius);
  background: var(--panel);
}

.home-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}

.home-top h1 {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}

.home-top-tools {
  display: flex;
  align-items: center;
  gap: 8px;
}

.home-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  height: 30px;
  border-radius: 7px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  color: var(--text-dim);
}

.home-search input {
  width: 150px;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 12px;
}

.home-select {
  height: 30px;
  padding: 0 8px;
  border-radius: 7px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  color: var(--text-dim);
  font-size: 12px;
  outline: none;
}

.home-banner {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 20px 24px;
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 12px;
  background: linear-gradient(110deg, #3059ff 0%, #5851ff 50%, #8a4bf0 100%);
  color: #fff;
  text-align: left;
  cursor: pointer;
  box-shadow: 0 14px 34px rgba(88, 81, 255, 0.32);
  transition: transform 0.16s ease, background 0.16s ease;
}

.home-banner:hover {
  transform: translateY(-1px);
  background: linear-gradient(110deg, #3d66ff 0%, #655eff 50%, #9557f5 100%);
}

.banner-plus {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.18);
  border: 1px solid rgba(255, 255, 255, 0.35);
}

.banner-plus .icon {
  width: 20px;
  height: 20px;
  stroke-width: 2.2;
}

.banner-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.banner-text strong {
  font-size: 17px;
  font-weight: 600;
}

.banner-text small {
  font-size: 12px;
  opacity: 0.82;
}

.quick-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin: 14px 0 22px;
}

.quick-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--panel);
  border: 1px solid var(--border);
  color: var(--text);
  cursor: pointer;
  transition: border-color 0.16s ease, background 0.16s ease;
}

.quick-card:hover {
  background: var(--panel-2);
  border-color: var(--border-strong);
}

.quick-card .icon {
  color: #9dbcff;
  width: 19px;
  height: 19px;
}

.quick-card strong {
  font-size: 13px;
  font-weight: 600;
}

.quick-card span {
  font-size: 11px;
  color: var(--text-dim);
}

.home-error {
  margin: 0 0 14px;
  padding: 9px 12px;
  border-radius: 8px;
  background: rgba(255, 92, 94, 0.12);
  color: #ff9a9b;
  font-size: 12px;
}

/* ---------- 草稿列表 ---------- */
.drafts-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.drafts-head h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.drafts-head h2 em {
  margin-left: 4px;
  font-style: normal;
  font-size: 12px;
  color: var(--text-faint);
}

.draft-table {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--border);
}

.draft-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 90px 80px 140px 100px;
  align-items: center;
  gap: 12px;
  padding: 9px 10px;
  border-bottom: 1px solid var(--border);
  border-radius: 8px;
}

.draft-row:not(.draft-head):hover {
  background: var(--panel);
}

.draft-head {
  font-size: 11px;
  color: var(--text-faint);
  padding-top: 8px;
  padding-bottom: 8px;
}

.draft-row > .cell-size,
.draft-row > .cell-time,
.draft-row > .cell-modified {
  font-size: 12px;
  color: var(--text-dim);
  font-variant-numeric: tabular-nums;
}

.cell-name {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.draft-thumb {
  display: grid;
  place-items: center;
  width: 64px;
  height: 36px;
  flex: none;
  border-radius: 6px;
  color: rgba(255, 255, 255, 0.72);
  border: 1px solid var(--border);
}

.draft-thumb .icon {
  width: 15px;
  height: 15px;
}

.draft-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.draft-title {
  padding: 0;
  border: none;
  background: none;
  color: var(--text);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.draft-title:hover {
  color: #9dbcff;
}

.draft-text small {
  font-size: 11px;
  color: var(--text-faint);
}

.rename-input {
  width: 100%;
  max-width: 260px;
  padding: 3px 7px;
  border-radius: 6px;
  border: 1px solid var(--accent);
  background: var(--panel-2);
  color: var(--text);
  font-size: 13px;
  outline: none;
}

.cell-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.14s ease;
}

.draft-row:hover .cell-actions,
.draft-row.renaming .cell-actions {
  opacity: 1;
}

.row-action {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
}

.row-action:hover {
  background: var(--panel-3);
  color: var(--text);
}

.row-action.danger:hover {
  background: rgba(255, 92, 94, 0.16);
  color: #ff9a9b;
}

.row-action .icon {
  width: 15px;
  height: 15px;
}

.drafts-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 54px 0;
  color: var(--text-dim);
  border-top: 1px solid var(--border);
}

.drafts-empty p {
  margin: 0;
  font-size: 12px;
}

.primary-btn {
  padding: 7px 16px;
  border: none;
  border-radius: 7px;
  background: var(--accent);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}

.primary-btn:hover {
  background: #5289ff;
}

.hidden-input {
  display: none;
}

/* ---------- 删除确认 ---------- */
.home-dialog-mask {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.55);
  z-index: 40;
}

.home-dialog {
  width: 320px;
  padding: 18px;
  border-radius: 11px;
  background: var(--panel-2);
  border: 1px solid var(--border-strong);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
}

.home-dialog h3 {
  margin: 0 0 8px;
  font-size: 14px;
  font-weight: 600;
}

.home-dialog p {
  margin: 0 0 16px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-dim);
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.ghost-btn,
.danger-btn {
  padding: 6px 14px;
  border-radius: 7px;
  font-size: 12px;
  cursor: pointer;
  border: 1px solid var(--border-strong);
  background: transparent;
  color: var(--text-dim);
}

.ghost-btn:hover {
  color: var(--text);
  background: var(--panel-3);
}

.danger-btn {
  border-color: transparent;
  background: var(--danger);
  color: #fff;
}

.danger-btn:hover {
  background: #ff7072;
}
</style>