/**
 * 预览音频引擎。
 *
 * 预览画面由 canvas 逐帧合成，声音则交给浏览器的媒体元素播放：
 * 1. 每个参与发声的片段对应一个隐藏的 <audio> 元素（视频片段也用它播声音）；
 * 2. 播放时按播放头同步 currentTime、倍速、音量与淡入淡出；
 * 3. 轨道静音 / 片段离开播放头时立即暂停，暂停 / 拖动播放头时全部静音；
 * 4. OPFS 素材先取 File 再转成 blob URL，避免把整块数据复制进内存。
 */
import { type Clip, type Project, sampleKeyframes } from '@framecut/core';
import { readOpfsBlob } from '../media/opfs';
import { resolveSourceUrl } from '../media/videoSource';

interface Voice {
  el: HTMLAudioElement;
  /** 创建时的素材引用，引用变化（重新定位素材）时需要换源 */
  ref: string;
  ready: boolean;
  seeking: boolean;
  /** 已调用 play() 但还没真正开始出声 */
  starting: boolean;
}

/** 播放头与音频元素允许的最大偏差，超过就重新定位 */
const DRIFT_TOLERANCE = 0.28;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class PreviewAudioEngine {
  private voices = new Map<string, Voice>();
  private urls = new Map<string, Promise<string | null>>();
  private disposed = false;

  /** 当前正在发声的片段数，用于界面展示与验收 */
  get activeCount(): number {
    let count = 0;
    for (const voice of this.voices.values()) if (!voice.el.paused) count++;
    return count;
  }

  /** 把素材引用解析成媒体元素可直接播放的 URL */
  private resolveUrl(ref: string): Promise<string | null> {
    const cached = this.urls.get(ref);
    if (cached) return cached;

    const task = (async (): Promise<string | null> => {
      try {
        if (ref.startsWith('opfs:')) {
          const file = await readOpfsBlob(ref.slice('opfs:'.length));
          return URL.createObjectURL(file);
        }
        return resolveSourceUrl(ref);
      } catch {
        // 素材丢失时静默失败，画面侧会给出丢失提示
        return null;
      }
    })();
    this.urls.set(ref, task);
    return task;
  }

  /** 取出（或创建）片段对应的音频元素 */
  private ensureVoice(clip: Clip): Voice | null {
    if (!clip.source.ref) return null;
    const existing = this.voices.get(clip.id);
    if (existing) {
      if (existing.ref === clip.source.ref) return existing;
      this.release(existing);
      this.voices.delete(clip.id);
    }

    const el = new Audio();
    el.preload = 'auto';
    const voice: Voice = { el, ref: clip.source.ref, ready: false, seeking: false, starting: false };
    this.voices.set(clip.id, voice);

    void this.resolveUrl(clip.source.ref).then((url) => {
      if (this.disposed || this.voices.get(clip.id) !== voice || !url) return;
      el.src = url;
      el.addEventListener('loadedmetadata', () => {
        voice.ready = true;
      });
      el.addEventListener('seeked', () => {
        voice.seeking = false;
      });
      el.load();
    });
    return voice;
  }

  /**
   * 每帧同步一次。
   * @param project 当前工程
   * @param time 播放头位置（秒）
   * @param playing 是否正在播放
   */
  sync(project: Project, time: number, playing: boolean): void {
    if (this.disposed) return;
    const activeIds = new Set<string>();

    for (const track of project.tracks) {
      if (track.muted) continue;
      for (const clip of track.clips) {
        if (clip.source.kind === 'text') continue;
        const end = clip.start + clip.duration;
        if (time < clip.start - 0.02 || time >= end) continue;

        activeIds.add(clip.id);
        const voice = this.ensureVoice(clip);
        if (!voice) continue;

        const fadeIn = clip.fadeIn > 0 ? Math.min(1, (time - clip.start) / clip.fadeIn) : 1;
        const fadeOut = clip.fadeOut > 0 ? Math.min(1, (end - time) / clip.fadeOut) : 1;
        // 音量关键帧与视频关键帧一样按时间线秒求值，没有关键帧时用片段音量
        const volume = sampleKeyframes(clip, 'volume', time - clip.start) ?? clip.volume;
        const gain = volume * fadeIn * fadeOut;

        const el = voice.el;
        el.volume = clamp(gain, 0, 1);
        el.playbackRate = clamp(clip.speed, 0.25, 4);

        const local = clip.in + (time - clip.start) * clip.speed;
        if (playing) {
          const settled = voice.ready && !voice.seeking && !el.seeking && !voice.starting;
          if (settled && Math.abs(el.currentTime - local) > DRIFT_TOLERANCE) {
            voice.seeking = true;
            try {
              el.currentTime = Math.max(0, local);
            } catch {
              voice.seeking = false;
            }
          }
          // 暂停态下 seek 和 play() 不能挤在同一轮：Chromium 的音频渲染器会卡在
          // 「时间照走但不出声」的状态（手动调节时间点后再播放就没声了）。
          // 等 seeked 之后再 play()，play() 真正开始出声前也不再发 seek。
          if (el.paused && voice.ready && !voice.seeking && !el.seeking) {
            voice.starting = true;
            void el.play().then(
              () => {
                voice.starting = false;
              },
              () => {
                // 自动播放限制 / 解码失败：保持静音，画面继续
                voice.starting = false;
              },
            );
          }
        } else if (!el.paused) {
          el.pause();
        }
      }
    }

    // 不再参与当前帧的片段立即停止，避免声音继续往后播
    for (const [id, voice] of this.voices) {
      if (!activeIds.has(id) && !voice.el.paused) voice.el.pause();
    }
  }

  /** 立即停止所有声音（暂停、切工程、拖动播放头） */
  pause(): void {
    for (const voice of this.voices.values()) {
      if (!voice.el.paused) voice.el.pause();
    }
  }

  private release(voice: Voice): void {
    const el = voice.el;
    el.pause();
    el.removeAttribute('src');
    el.load();
  }

  /** 释放元素与 blob URL */
  dispose(): void {
    this.disposed = true;
    for (const voice of this.voices.values()) this.release(voice);
    this.voices.clear();
    for (const task of this.urls.values()) {
      void task.then((url) => {
        if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
      });
    }
    this.urls.clear();
  }
}