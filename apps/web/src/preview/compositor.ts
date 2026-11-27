/**
 * 帧合成逻辑，预览与导出共用。
 *
 * 输入是 layersAt 求出的图层和每层取到的素材帧，输出是一张按工程分辨率
 * 画好的画布。预览用屏幕上的 canvas，导出用 OffscreenCanvas 交给编码器。
 * 文字 / 贴纸图层没有素材帧，直接按 clip.text 现场绘制。
 */
import type { BlendMode, Effect, Project, RenderLayer } from '@framecut/core';
import type { DecodedFrame } from '../media/videoSource';

const COMPOSITE: Record<BlendMode, GlobalCompositeOperation> = {
  normal: 'source-over',
  multiply: 'multiply',
  screen: 'screen',
  add: 'lighter',
  overlay: 'overlay',
};

export type CompositeCanvas = HTMLCanvasElement | OffscreenCanvas;
export type CompositeContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 把片段上的特效转成 Canvas filter 字符串；模糊半径随工程高度等比缩放 */
function effectFilter(effects: Effect[], height: number): string {
  const scale = height / 1080;
  const parts: string[] = [];
  for (const effect of effects) {
    switch (effect.type) {
      case 'brightness':
        parts.push(`brightness(${effect.value})`);
        break;
      case 'saturation':
        parts.push(`saturate(${effect.value})`);
        break;
      case 'contrast':
        parts.push(`contrast(${effect.value})`);
        break;
      case 'grayscale':
        parts.push(`grayscale(${Math.min(1, Math.max(0, effect.value))})`);
        break;
      case 'sepia':
        parts.push(`sepia(${Math.min(1, Math.max(0, effect.value))})`);
        break;
      case 'blur':
        parts.push(`blur(${Math.max(0, effect.value) * scale}px)`);
        break;
      default:
        break;
    }
  }
  return parts.length > 0 ? parts.join(' ') : 'none';
}

function roundRect(
  ctx: CompositeContext,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/** 绘制文字 / 贴纸图层：字号以 1080p 为基准，位置沿用片段 transform */
function drawTextLayer(
  ctx: CompositeContext,
  layer: RenderLayer,
  width: number,
  height: number,
): void {
  const style = layer.clip.text;
  if (!style) return;

  const base = (style.fontSize * height) / 1080;
  const size = Math.max(6, base * layer.transform.scale);
  const lines = style.content.split('\n');
  const lineHeight = size * 1.26;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity));
  ctx.globalCompositeOperation = COMPOSITE[layer.blendMode] ?? 'source-over';
  ctx.translate(width / 2 + layer.transform.x, height / 2 + layer.transform.y);
  if (layer.transform.rotation) {
    ctx.rotate((layer.transform.rotation * Math.PI) / 180);
  }

  ctx.font = `${style.italic ? 'italic ' : ''}${style.bold ? '700 ' : '400 '}${size}px ${style.fontFamily}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = style.align;

  const widths = lines.map((line) => ctx.measureText(line).width);
  const blockWidth = Math.max(size * 0.6, ...widths);
  const blockLeft = style.align === 'left' ? 0 : style.align === 'right' ? -blockWidth : -blockWidth / 2;
  const blockHeight = lines.length * lineHeight;
  const padX = size * 0.3;
  const padY = size * 0.16;

  // 底色（花字 / 字幕条）
  if (style.backgroundColor && style.backgroundColor !== 'rgba(0,0,0,0)' && style.backgroundColor !== 'transparent') {
    ctx.fillStyle = style.backgroundColor;
    ctx.shadowColor = 'transparent';
    roundRect(
      ctx,
      blockLeft - padX,
      -blockHeight / 2 - padY,
      blockWidth + padX * 2,
      blockHeight + padY * 2,
      size * 0.18,
    );
    ctx.fill();
  }

  // 无底色时用投影保证任何画面上都清晰可读
  ctx.shadowColor = 'rgba(0,0,0,0.5)';
  ctx.shadowBlur = style.preset === 'sticker' ? 0 : size * 0.14;
  ctx.shadowOffsetY = style.preset === 'sticker' ? 0 : size * 0.04;

  lines.forEach((line, index) => {
    const y = -((lines.length - 1) * lineHeight) / 2 + index * lineHeight;
    if (style.strokeWidth > 0) {
      ctx.lineWidth = (style.strokeWidth * height) / 1080;
      ctx.strokeStyle = style.strokeColor;
      ctx.lineJoin = 'round';
      ctx.strokeText(line, 0, y);
    }
    ctx.fillStyle = style.color;
    ctx.fillText(line, 0, y);
  });
  ctx.restore();
}

export function drawComposite(
  element: CompositeCanvas,
  project: Project,
  layers: RenderLayer[],
  frames: (DecodedFrame | null)[],
  output?: { width: number; height: number },
): void {
  const width = project.width;
  const height = project.height;
  // 预览可以按屏幕实际尺寸输出，导出不传 output，仍按工程分辨率
  const outWidth = Math.max(2, Math.round(output?.width ?? width));
  const outHeight = Math.max(2, Math.round(output?.height ?? height));
  if (element.width !== outWidth || element.height !== outHeight) {
    element.width = outWidth;
    element.height = outHeight;
  }
  const ctx = element.getContext('2d') as CompositeContext | null;
  if (!ctx) return;

  ctx.setTransform(outWidth / width, 0, 0, outHeight / height, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  ctx.fillStyle = project.background || '#000000';
  ctx.fillRect(0, 0, width, height);

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    if (layer.clip.text) {
      drawTextLayer(ctx, layer, width, height);
      continue;
    }
    const frame = frames[i];
    if (!frame) continue;
    const sourceWidth = frame.image.width || layer.clip.source.width || width;
    const sourceHeight = frame.image.height || layer.clip.source.height || height;
    // 先按“完整装进画面”的比例归一化，再叠加片段自身的 scale
    const fit = Math.min(width / sourceWidth, height / sourceHeight);
    const drawWidth = sourceWidth * fit * layer.transform.scale;
    const drawHeight = sourceHeight * fit * layer.transform.scale;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity));
    ctx.globalCompositeOperation = COMPOSITE[layer.blendMode] ?? 'source-over';
    ctx.filter = effectFilter(layer.clip.effects, height);
    ctx.translate(width / 2 + layer.transform.x, height / 2 + layer.transform.y);
    if (layer.transform.rotation) {
      ctx.rotate((layer.transform.rotation * Math.PI) / 180);
    }
    ctx.drawImage(frame.image, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
    ctx.restore();
  }

  ctx.filter = 'none';
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}