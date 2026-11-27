/**
 * Web 端素材库。
 *
 * 职责：
 * 1. 把用户选择的本地视频 / 音频解析成元数据（时长 / 尺寸 / 编码）；
 * 2. 视频用 WebCodecs 解出首帧，音频用波形，生成卡片缩略图；
 * 3. 原始文件写入 OPFS，素材库里只保存 `opfs:xxx` 引用；
 * 4. 元数据与缩略图持久化到 localStorage，刷新后素材卡片仍在。
 */
import { createId, type MediaSource } from '@framecut/core';
import { parseMp4Video } from './mp4';
import { VideoSource } from './videoSource';
import { isOpfsSupported, saveOpfsFile } from './opfs';
import { extractPeaks, primeWaveform } from './waveform';
import {
  PROXY_MAX_HEIGHT,
  createProxyForFile,
  registerProxy,
  unregisterProxy,
} from './proxy';
import {
  deleteMediaFile,
  desktopLibrary,
  desktopSaveLibrary,
  desktopStorageAvailable,
  saveDesktopMedia,
} from '../storage/desktop';

/** 素材卡片拖到时间线时使用的自定义 MIME */
export const ASSET_MIME = 'application/x-framecut-asset';

/** 首版一次性读入整个文件，限制体积避免把内存打满（后续可改成流式解析） */
const MAX_FILE_BYTES = 512 * 1024 * 1024;
const VIDEO_EXT = /\.(mp4|mov|m4v)$/i;
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|weba|aiff?)$/i;
const LIBRARY_KEY = 'framecut.library.m1';

export interface LibraryAsset {
  id: string;
  name: string;
  kind: 'video' | 'audio';
  /** 工程内引用，形如 `opfs:asset-xxx.mp4` */
  ref: string;
  /** 素材时长（秒） */
  duration: number;
  /** 音频素材没有画面，宽高为 0 */
  width: number;
  height: number;
  /** 首帧缩略图（data URL），生成失败时为空串 */
  thumbnail: string;
  /** 720p 编辑代理引用，仅桌面端为高清素材生成；预览 / 胶片条读它，导出仍用原片 */
  proxyRef?: string;
  /** 原始文件字节数 */
  size: number;
  createdAt: number;
}

/** 读取素材库：桌面端来自磁盘缓存，浏览器来自 localStorage */
export function loadLibrary(): LibraryAsset[] {
  if (desktopStorageAvailable) return desktopLibrary() ?? [];
  try {
    const raw = localStorage.getItem(LIBRARY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is LibraryAsset => {
        const asset = item as LibraryAsset;
        return Boolean(asset && typeof asset.id === 'string' && typeof asset.ref === 'string');
      })
      .sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

export function saveLibrary(assets: LibraryAsset[]): void {
  if (desktopStorageAvailable) {
    desktopSaveLibrary(assets);
    return;
  }
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(assets));
  } catch {
    // 缩略图过多时可能超出配额，失败不影响当前会话使用
  }
}

/** 素材库条目 -> 工程里的素材引用 */
export function toMediaSource(asset: LibraryAsset): MediaSource {
  return {
    id: asset.id,
    kind: asset.kind,
    name: asset.name,
    ref: asset.ref,
    duration: asset.duration,
    width: asset.kind === 'video' ? asset.width : undefined,
    height: asset.kind === 'video' ? asset.height : undefined,
  };
}

/** 按扩展名 / MIME 判断素材类型；不认识的文件返回 null */
export function mediaKind(file: File): 'video' | 'audio' | null {
  if (file.type.startsWith('audio/') || AUDIO_EXT.test(file.name)) return 'audio';
  if (file.type.startsWith('video/') || VIDEO_EXT.test(file.name)) return 'video';
  return null;
}

/** 导入入口：视频走 WebCodecs 解析，音频走 decodeAudioData */
export function importMediaFile(
  file: File,
  onProgress?: (progress: number) => void,
): Promise<LibraryAsset> {
  return mediaKind(file) === 'audio'
    ? importAudioFile(file, onProgress)
    : importVideoFile(file, onProgress);
}

/** 素材字节落盘：桌面端复制进 assets/，浏览器写 OPFS */
async function persistMedia(name: string, file: File): Promise<string> {
  return desktopStorageAvailable ? saveDesktopMedia(name, file) : saveOpfsFile(name, file);
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export { formatSize };

/**
 * 用临时 VideoSource 解一帧并画成 JPEG 缩略图。
 * 解码配置不被支持时直接抛错，让导入流程明确失败，而不是留下不能播放的素材。
 */
async function makeThumbnail(file: File, duration: number): Promise<string> {
  const url = URL.createObjectURL(file);
  const source = new VideoSource(url);
  try {
    await source.load();
    if (source.status === 'error') throw new Error(source.error);
    const frame = await source.frameAt(Math.min(0.2, duration * 0.1));
    if (!frame) return '';

    const targetWidth = 320;
    const sourceWidth = frame.image.width || 16;
    const sourceHeight = frame.image.height || 9;
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = Math.max(1, Math.round((targetWidth * sourceHeight) / sourceWidth));
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(frame.image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.72);
  } finally {
    source.dispose();
    URL.revokeObjectURL(url);
  }
}

/** 导入一个本地视频文件：解析元数据 -> 生成缩略图 -> 写入 OPFS */
export async function importVideoFile(
  file: File,
  onProgress?: (progress: number) => void,
): Promise<LibraryAsset> {
  const report = onProgress ?? (() => undefined);
  if (!desktopStorageAvailable && !isOpfsSupported()) {
    throw new Error('当前浏览器不支持 OPFS，无法保存素材，请使用 Chrome / Edge');
  }
  if (typeof VideoDecoder === 'undefined') {
    throw new Error('当前浏览器不支持 WebCodecs，请使用 Chrome / Edge 114+');
  }
  if (!VIDEO_EXT.test(file.name) && !file.type.startsWith('video/')) {
    throw new Error('只支持 MP4 / MOV 视频与 MP3 / WAV / M4A 音频文件');
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`首版单个素材上限 ${formatSize(MAX_FILE_BYTES)}，可先用剪辑软件压缩`);
  }

  report(0.1);
  const buffer = await file.arrayBuffer();
  const track = await parseMp4Video(buffer);
  report(0.4);
  const thumbnail = await makeThumbnail(file, track.duration);
  report(0.7);

  const id = createId('asset');
  const ext = (file.name.match(/\.[a-z0-9]+$/i)?.[0] ?? '.mp4').toLowerCase();
  const ref = await persistMedia(`${id}${ext}`, file);
  report(0.95);

  // 桌面端额外转一份 720p 代理：预览 / 胶片条读代理，导出仍走原片
  let proxyRef: string | undefined;
  if (track.height > PROXY_MAX_HEIGHT) {
    proxyRef = (await createProxyForFile(file, id)) ?? undefined;
    if (proxyRef) registerProxy(ref, proxyRef);
  }

  return {
    id,
    name: file.name,
    kind: 'video',
    ref,
    proxyRef,
    duration: track.duration,
    width: track.width,
    height: track.height,
    thumbnail,
    size: file.size,
    createdAt: Date.now(),
  };
}

/** 把峰值画成 320×180 的波形缩略图，作为音频卡片的封面 */
function makeWaveThumbnail(peaks: Float32Array): string {
  const width = 320;
  const height = 180;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#0c0c10';
  ctx.fillRect(0, 0, width, height);

  const center = height / 2;
  const maxBar = height * 0.36;
  ctx.fillStyle = 'rgba(95,211,189,0.85)';
  for (let x = 0; x < width; x += 2) {
    const bin = Math.min(peaks.length - 1, Math.floor((x / width) * peaks.length));
    const bar = Math.max(1, peaks[bin] * maxBar);
    ctx.fillRect(x, center - bar, 2, bar * 2);
  }

  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(0, center, width, 1);
  return canvas.toDataURL('image/jpeg', 0.78);
}

/** 导入一个本地音频文件：解码取时长与峰值 -> 生成波形封面 -> 写入 OPFS */
export async function importAudioFile(
  file: File,
  onProgress?: (progress: number) => void,
): Promise<LibraryAsset> {
  const report = onProgress ?? (() => undefined);
  if (!desktopStorageAvailable && !isOpfsSupported()) {
    throw new Error('当前浏览器不支持 OPFS，无法保存素材，请使用 Chrome / Edge');
  }
  if (!AUDIO_EXT.test(file.name) && !file.type.startsWith('audio/')) {
    throw new Error('只支持 MP3 / WAV / M4A / AAC / OGG / FLAC 音频文件');
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`首版单个素材上限 ${formatSize(MAX_FILE_BYTES)}，可先压缩后再导入`);
  }

  report(0.1);
  const buffer = await file.arrayBuffer();
  report(0.25);

  let audio: AudioBuffer;
  try {
    audio = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(buffer);
  } catch {
    throw new Error('浏览器无法解码该音频，请转成 MP3 / WAV / M4A 后重试');
  }
  if (!(audio.duration > 0)) throw new Error('音频时长为 0，无法导入');

  const peaks = extractPeaks(audio);
  report(0.55);
  const thumbnail = makeWaveThumbnail(peaks);
  report(0.75);

  const id = createId('asset');
  const ext = (file.name.match(/\.[a-z0-9]+$/i)?.[0] ?? '.mp3').toLowerCase();
  const ref = await persistMedia(`${id}${ext}`, file);
  // 导入时已经解过码，峰值直接进缓存，时间线无需再分析一遍
  primeWaveform(ref, peaks);
  report(1);

  return {
    id,
    name: file.name,
    kind: 'audio',
    ref,
    duration: audio.duration,
    width: 0,
    height: 0,
    thumbnail,
    size: file.size,
    createdAt: Date.now(),
  };
}

/** 从素材库删除：先删素材字节（含代理），再移除元数据 */
export async function deleteAsset(asset: LibraryAsset): Promise<void> {
  await deleteMediaFile(asset.ref);
  await deleteMediaFile(asset.proxyRef);
  unregisterProxy(asset.ref);
}