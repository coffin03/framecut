<script setup lang="ts">
/**
 * 快捷键设置弹窗：分组列表 + 点击录制 + 冲突处理，保存后由上层持久化。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import {
  SHORTCUT_ACTIONS,
  SHORTCUT_GROUPS,
  bindingTokens,
  defaultBindings,
  eventToBinding,
  type BindingMap,
  type ShortcutGroup,
} from '../shortcuts';

const props = defineProps<{ bindings: BindingMap }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'save', value: BindingMap): void;
}>();

const tab = ref<ShortcutGroup>('timeline');
const draft = reactive<BindingMap>({ ...props.bindings });
/** 正在录制的动作 id */
const capturing = ref<string | null>(null);
const notice = ref('');

const rows = computed(() => SHORTCUT_ACTIONS.filter((action) => action.group === tab.value));

function startCapture(id: string): void {
  capturing.value = id;
  notice.value = '';
}

function onKeydown(event: KeyboardEvent): void {
  if (!capturing.value) {
    if (event.key === 'Escape') emit('close');
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') {
    capturing.value = null;
    return;
  }
  const binding = eventToBinding(event);
  // 只按了修饰键：继续等待后续按键
  if (!binding) return;

  const id = capturing.value;
  const owner = SHORTCUT_ACTIONS.find((action) => action.id !== id && draft[action.id] === binding);
  if (owner) {
    draft[owner.id] = '';
    notice.value = `「${binding}」原属于「${owner.label}」，已从该动作移除`;
  }
  draft[id] = binding;
  capturing.value = null;
}

function resetDefaults(): void {
  Object.assign(draft, defaultBindings());
  capturing.value = null;
  notice.value = '已恢复默认快捷键';
}

onMounted(() => window.addEventListener('keydown', onKeydown, true));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true));
</script>

<template>
  <div class="keymap-dialog">
    <header class="keymap-head">
      <h3>快捷键</h3>
      <button class="icon-btn" title="关闭" @click="emit('close')">
        <svg class="icon" aria-hidden="true"><use href="#i-close" /></svg>
      </button>
    </header>

    <div class="keymap-tabs">
      <button
        v-for="group in SHORTCUT_GROUPS"
        :key="group.id"
        class="keymap-tab"
        :class="{ active: tab === group.id }"
        @click="tab = group.id"
      >
        {{ group.label }}
      </button>
      <span v-if="notice" class="keymap-notice">{{ notice }}</span>
    </div>

    <div class="keymap-list">
      <button
        v-for="action in rows"
        :key="action.id"
        class="keymap-row"
        :class="{ capturing: capturing === action.id }"
        @click="startCapture(action.id)"
      >
        <span class="keymap-label">{{ action.label }}</span>
        <span class="keymap-keys">
          <em v-if="capturing === action.id">按下快捷键…</em>
          <template v-else-if="draft[action.id]">
            <kbd v-for="(token, index) in bindingTokens(draft[action.id])" :key="index">{{ token }}</kbd>
          </template>
          <span v-else class="keymap-empty">未设置</span>
        </span>
      </button>
    </div>

    <footer class="keymap-foot">
      <button class="btn ghost sm" @click="resetDefaults">恢复默认值</button>
      <span class="keymap-spacer"></span>
      <button class="btn sm" @click="emit('close')">取消</button>
      <button class="btn primary sm" @click="emit('save', { ...draft })">保存</button>
    </footer>
  </div>
</template>

<style scoped>
.keymap-dialog {
  display: flex;
  flex-direction: column;
  width: 720px;
  max-width: 92vw;
  max-height: 74vh;
  border-radius: 14px;
  background: #202024;
  border: 1px solid rgba(255, 255, 255, 0.07);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6);
  overflow: hidden;
}

.keymap-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px 10px;
}

.keymap-head h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.keymap-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 14px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

.keymap-tab {
  height: 26px;
  padding: 0 12px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-dim);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.keymap-tab:hover {
  background: rgba(255, 255, 255, 0.06);
  color: var(--text);
}

.keymap-tab.active {
  background: #2f2f35;
  color: #fff;
}

.keymap-notice {
  margin-left: auto;
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #f0b45a;
  font-size: 11px;
}

.keymap-list {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 2px 12px;
  padding: 10px 14px 14px;
  overflow-y: auto;
}

.keymap-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 34px;
  padding: 6px 10px;
  border: none;
  border-radius: 7px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s;
}

.keymap-row:hover {
  background: rgba(255, 255, 255, 0.05);
}

.keymap-row.capturing {
  background: rgba(61, 123, 255, 0.14);
  box-shadow: inset 0 0 0 1px rgba(61, 123, 255, 0.5);
}

.keymap-label {
  font-size: 12px;
  color: var(--text);
}

.keymap-keys {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.keymap-keys em {
  color: var(--accent);
  font-size: 11px;
  font-style: normal;
}

.keymap-empty {
  color: var(--text-faint);
  font-size: 11px;
}

kbd {
  min-width: 20px;
  padding: 2px 6px;
  border-radius: 5px;
  background: #2c2c31;
  color: #d8dae0;
  font: 11px/1.4 system-ui, "Segoe UI", sans-serif;
  text-align: center;
}

.keymap-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  background: #1d1d21;
}

.keymap-spacer {
  flex: 1;
}
</style>