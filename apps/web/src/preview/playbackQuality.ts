/**
 * 预览画质（参考剪映）：只影响编辑时的预览合成，不影响导出。
 * - original：画布始终按工程分辨率合成，视频读原片
 * - high（默认）：画布跟随窗口显示大小，视频读 720p 代理
 * - smooth / low：在 high 的基础上把画布长边压到 720 / 360 以内，减轻特效与合成的像素开销
 */
import { ref, watch } from 'vue';

export type PlaybackQuality = 'original' | 'high' | 'smooth' | 'low';

export interface PlaybackQualityOption {
  id: PlaybackQuality;
  label: string;
  /** 播放栏按钮上的短文案 */
  short: string;
  desc: string;
  /** 画布长边上限，0 表示不限制 */
  cap: number;
}

export const PLAYBACK_QUALITY_OPTIONS: PlaybackQualityOption[] = [
  { id: 'original', label: '原画质', short: '原画质', desc: '保持片段原画质', cap: 0 },
  { id: 'high', label: '清晰画质', short: '清晰', desc: '播放流畅，不影响导出画质', cap: 0 },
  { id: 'smooth', label: '流畅画质', short: '流畅', desc: '播放更流畅，不影响导出画质', cap: 720 },
  { id: 'low', label: '低清画质', short: '低清', desc: '播放超流畅，不影响导出画质', cap: 360 },
];

const STORAGE_KEY = 'framecut.playbackQuality.v1';

function load(): PlaybackQuality {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (PLAYBACK_QUALITY_OPTIONS.some((item) => item.id === raw)) return raw as PlaybackQuality;
  } catch {
    /* 存储不可用时用默认值 */
  }
  return 'high';
}

/** 当前预览画质，改动后自动持久化 */
export const playbackQuality = ref<PlaybackQuality>(load());

watch(playbackQuality, (value) => {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    /* 存储不可用时只在本次会话生效 */
  }
});

/** 当前档位的画布长边上限，0 表示不限制 */
export function playbackQualityCap(): number {
  return PLAYBACK_QUALITY_OPTIONS.find((item) => item.id === playbackQuality.value)?.cap ?? 0;
}
