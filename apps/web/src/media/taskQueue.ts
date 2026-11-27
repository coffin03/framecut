/**
 * 媒体后台任务队列。
 *
 * 导入 / 波形 / 缩略图 / 导出这类工作都排进同一条串行队列：
 * - 串行执行，避免多个解码器同时抢占硬件资源；
 * - 任务状态用 Vue ref 暴露，界面只读展示，不需要各自维护进度；
 * - 完成的任务短暂保留后自动消失，失败任务保留更久方便排查；
 * - 任务可取消：worker 收到 AbortSignal，长循环里自行检查并提前退出。
 */
import { ref } from 'vue';

export type TaskStatus = 'pending' | 'running' | 'done' | 'error' | 'cancelled';

export interface MediaTask {
  id: string;
  label: string;
  status: TaskStatus;
  /** 0 ~ 1 */
  progress: number;
  error?: string;
  /** 是否可取消（导出等长任务） */
  cancellable: boolean;
}

export const mediaTasks = ref<MediaTask[]>([]);

let sequence = 0;
/** 串行链：新任务等前一个结束（无论成功失败） */
let chain: Promise<unknown> = Promise.resolve();
/** 每个任务一个 AbortController，取消时统一触发 */
const controllers = new Map<string, AbortController>();

function patch(id: string, changes: Partial<MediaTask>): void {
  mediaTasks.value = mediaTasks.value.map((task) => (task.id === id ? { ...task, ...changes } : task));
}

function scheduleRemoval(id: string, delay: number): void {
  window.setTimeout(() => {
    mediaTasks.value = mediaTasks.value.filter((task) => task.id !== id);
    controllers.delete(id);
  }, delay);
}

export class TaskCancelledError extends Error {
  constructor() {
    super('任务已取消');
    this.name = 'TaskCancelledError';
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new TaskCancelledError();
}

/** 取消一个排队中或运行中的任务 */
export function cancelTask(id: string): void {
  const controller = controllers.get(id);
  if (!controller || controller.signal.aborted) return;
  controller.abort();
  patch(id, { status: 'cancelled', progress: 1, error: '已取消' });
  scheduleRemoval(id, 3000);
}

/**
 * 入队一个后台任务。
 * worker 通过 report(0~1) 上报进度；抛错会把任务标记为失败并继续执行后续任务。
 */
export function enqueueTask<T>(
  label: string,
  worker: (report: (progress: number) => void, signal: AbortSignal) => Promise<T>,
  options: { cancellable?: boolean } = {},
): Promise<T> {
  const id = `task-${++sequence}`;
  const controller = new AbortController();
  controllers.set(id, controller);
  mediaTasks.value = [
    ...mediaTasks.value,
    {
      id,
      label,
      status: 'pending',
      progress: 0,
      cancellable: options.cancellable ?? false,
    },
  ];

  const result = chain.then(async () => {
    if (controller.signal.aborted) throw new TaskCancelledError();
    patch(id, { status: 'running' });
    try {
      const value = await worker(
        (progress) => patch(id, { progress: Math.max(0, Math.min(0.99, progress)) }),
        controller.signal,
      );
      if (controller.signal.aborted) throw new TaskCancelledError();
      patch(id, { status: 'done', progress: 1 });
      scheduleRemoval(id, 2500);
      return value;
    } catch (error) {
      // 用户主动取消：保持「已取消」状态，不显示成失败
      if (controller.signal.aborted || error instanceof TaskCancelledError) {
        if (!controller.signal.aborted) controller.abort();
        patch(id, { status: 'cancelled', progress: 1, error: '已取消' });
        scheduleRemoval(id, 3000);
        throw new TaskCancelledError();
      }
      patch(id, {
        status: 'error',
        progress: 1,
        error: error instanceof Error ? error.message : String(error),
      });
      scheduleRemoval(id, 6000);
      throw error;
    }
  });

  chain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}