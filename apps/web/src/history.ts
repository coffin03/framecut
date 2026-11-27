/**
 * 工程编辑历史（撤销 / 重做）。
 *
 * 只保存「工程快照 + 当前选中片段」：工程本身是不可变数据，快照成本很低。
 * 所有会修改工程的入口统一调用 `commit`，撤销栈上限 100 步；
 * 新的编辑会清空重做栈，和常见剪辑软件行为一致。
 */
import { computed, ref, shallowRef, type ComputedRef, type Ref } from 'vue';
import type { Project } from '@framecut/core';

const LIMIT = 100;

interface Snapshot {
  project: Project;
  selectedId: string | null;
}

export interface ProjectHistory {
  project: Ref<Project>;
  selectedId: Ref<string | null>;
  /**
   * 提交一次编辑；`select` 用于同时更新选中片段；
   * `merge` 相同的连续提交合并成一步撤销（预览画布拖拽时每次移动都会提交）
   */
  commit: (next: Project, options?: { select?: string | null; merge?: string }) => void;
  undo: () => void;
  redo: () => void;
  /** 切换到另一个工程（打开草稿），同时清空撤销栈 */
  reset: (next: Project, selectedId: string | null) => void;
  canUndo: ComputedRef<boolean>;
  canRedo: ComputedRef<boolean>;
}

export function useProjectHistory(initial: Project, initialSelectedId: string | null): ProjectHistory {
  const project = shallowRef(initial);
  const selectedId = ref<string | null>(initialSelectedId);
  const past: Snapshot[] = [];
  const future: Snapshot[] = [];
  /** 栈变化计数，用来让 canUndo / canRedo 这类 computed 重新求值 */
  const revision = ref(0);
  /** 上一次提交的合并键：同键的连续提交不新建撤销步骤 */
  let mergeKey: string | null = null;

  function snapshot(): Snapshot {
    return { project: project.value, selectedId: selectedId.value };
  }

  function commit(next: Project, options: { select?: string | null; merge?: string } = {}): void {
    if (next === project.value) return;
    // 同一手势内的连续提交（如拖拽）只保留手势开始前的快照，撤销一次即回到拖拽前
    if (!options.merge || options.merge !== mergeKey) {
      past.push(snapshot());
      if (past.length > LIMIT) past.shift();
    }
    mergeKey = options.merge ?? null;
    future.length = 0;
    project.value = next;
    if (options.select !== undefined) selectedId.value = options.select;
    revision.value++;
  }

  function undo(): void {
    const previous = past.pop();
    if (!previous) return;
    mergeKey = null;
    future.push(snapshot());
    project.value = previous.project;
    selectedId.value = previous.selectedId;
    revision.value++;
  }

  function redo(): void {
    const next = future.pop();
    if (!next) return;
    mergeKey = null;
    past.push(snapshot());
    project.value = next.project;
    selectedId.value = next.selectedId;
    revision.value++;
  }

  function reset(next: Project, nextSelectedId: string | null): void {
    mergeKey = null;
    past.length = 0;
    future.length = 0;
    project.value = next;
    selectedId.value = nextSelectedId;
    revision.value++;
  }

  const canUndo = computed(() => {
    void revision.value;
    return past.length > 0;
  });
  const canRedo = computed(() => {
    void revision.value;
    return future.length > 0;
  });

  return { project, selectedId, commit, undo, redo, reset, canUndo, canRedo };
}