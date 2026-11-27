<script setup lang="ts">
/**
 * 后台任务指示器：导入素材、分析波形等任务共用同一条队列。
 * 没有任务时完全不占位；失败任务保留 6 秒方便查看原因。
 */
import { cancelTask, mediaTasks, type MediaTask } from '../media/taskQueue';

function stateText(task: MediaTask): string {
  if (task.status === 'pending') return '等待';
  if (task.status === 'running') return `${Math.round(task.progress * 100)}%`;
  if (task.status === 'done') return '完成';
  if (task.status === 'cancelled') return '已取消';
  return '失败';
}

function canCancel(task: MediaTask): boolean {
  return task.cancellable && (task.status === 'pending' || task.status === 'running');
}
</script>

<template>
  <div v-if="mediaTasks.length" class="task-center">
    <div v-for="task in mediaTasks" :key="task.id" class="task" :class="task.status">
      <div class="task-line">
        <span class="task-label" :title="task.label">{{ task.label }}</span>
        <span class="task-state">{{ stateText(task) }}</span>
        <button
          v-if="canCancel(task)"
          class="task-cancel"
          title="取消任务"
          @click="cancelTask(task.id)"
        >
          取消
        </button>
      </div>
      <div class="task-bar">
        <span :style="{ width: `${Math.round(task.progress * 100)}%` }" />
      </div>
      <span v-if="task.error" class="task-error" :title="task.error">{{ task.error }}</span>
    </div>
  </div>
</template>

<style scoped>
.task-center {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 208px;
  max-height: 132px;
  overflow-y: auto;
}

.task {
  padding: 5px 7px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-2);
  font-size: 10px;
}

.task-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.task-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #d8dbe3;
}

.task-state {
  flex: none;
  color: var(--text-dim);
  font-variant-numeric: tabular-nums;
}

.task-bar {
  height: 3px;
  margin-top: 5px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}

.task-bar span {
  display: block;
  height: 100%;
  width: 0;
  border-radius: 2px;
  background: var(--accent);
  transition: width 0.2s;
}

.task.done .task-bar span {
  background: #35c46b;
}

.task.error .task-bar span {
  background: #ff4d4f;
}

.task.cancelled .task-bar span {
  background: #6f7684;
}

.task.cancelled .task-state {
  color: var(--text-faint);
}

.task-cancel {
  flex: none;
  padding: 0 4px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 4px;
  background: transparent;
  color: var(--text-dim);
  font-size: 10px;
  line-height: 15px;
  cursor: pointer;
}

.task-cancel:hover {
  color: #ff9c9e;
  border-color: rgba(255, 77, 79, 0.5);
}

.task.error .task-state {
  color: #ff9c9e;
}

.task-error {
  display: block;
  margin-top: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #ff9c9e;
}
</style>