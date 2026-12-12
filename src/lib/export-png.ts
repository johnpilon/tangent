import type { ClothColorId, CueTipState, TableBrandId } from '@/types/tangent';
import { CLOTH_COLORS, TABLE_ARTWORK, TABLE_BRANDS } from './table-spec';
import { describeCueTip, SPEED_LABELS } from './geometry';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

export const DIAGRAM_OFFSET = { padX: 48, padTop: 58 };

export interface ExportDiagramOptions {
  svgElement: SVGSVGElement;
  clothSrc: string;
  railsSrc: string;
  clothColorId: ClothColorId;
  tableBrandId: TableBrandId;
  /** Optional pocket-shape overlay (bar-box / snooker), drawn above the rails with the cloth tint */
  pocketOverlaySrc?: string | null;
  title: string;
  frameLabel?: string;
  cueTip?: CueTipState;
}

export async function renderDiagram({
  svgElement,
  clothSrc,
  railsSrc,
  clothColorId,
  tableBrandId,
  pocketOverlaySrc,
  title,
  frameLabel,
  cueTip,
}: ExportDiagramOptions): Promise<HTMLCanvasElement> {
  const { padX, padTop } = DIAGRAM_OFFSET;
  const padBottom = 64;
  const width = TABLE_ARTWORK.width + padX * 2;
  const height = TABLE_ARTWORK.height + padTop + padBottom;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  // Rich dark pool-hall backdrop
  const bg = ctx.createRadialGradient(width / 2, height * 0.48, 120, width / 2, height / 2, width * 0.65);
  bg.addColorStop(0, '#12221b');
  bg.addColorStop(1, '#0e0d0b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const [clothImg, railsImg] = await Promise.all([loadImage(clothSrc), loadImage(railsSrc)]);

  // Soft outer drop shadow behind table
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
  ctx.shadowBlur = 42;
  ctx.shadowOffsetY = 18;
  ctx.drawImage(railsImg, padX, padTop, TABLE_ARTWORK.width, TABLE_ARTWORK.height);
  ctx.restore();

  // Layer 1: Masked cloth with active cloth color filter
  ctx.save();
  const clothPreset = CLOTH_COLORS[clothColorId];
  ctx.filter = clothPreset.cssFilter === 'none' ? 'none' : clothPreset.cssFilter;
  ctx.drawImage(clothImg, padX, padTop, TABLE_ARTWORK.width, TABLE_ARTWORK.height);
  ctx.restore();

  // Layer 2: Wood rails, castings, diamonds, and netted pockets with active table brand finish
  ctx.save();
  const brandPreset = TABLE_BRANDS[tableBrandId];
  ctx.filter = brandPreset.railCssFilter === 'none' ? 'none' : brandPreset.railCssFilter;
  ctx.drawImage(railsImg, padX, padTop, TABLE_ARTWORK.width, TABLE_ARTWORK.height);
  ctx.restore();

  // Layer 2.5: table-specific pocket shape, tinted with the cloth
  if (pocketOverlaySrc) {
    const pocketImg = await loadImage(pocketOverlaySrc);
    ctx.save();
    ctx.filter = clothPreset.cssFilter === 'none' ? 'none' : clothPreset.cssFilter;
    ctx.drawImage(pocketImg, padX, padTop, TABLE_ARTWORK.width, TABLE_ARTWORK.height);
    ctx.restore();
  }

  // Layer 3: Live SVG overlay (grid + annotations + balls)
  const clone = svgElement.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(TABLE_ARTWORK.width));
  clone.setAttribute('height', String(TABLE_ARTWORK.height));
  // Strip any editor-only selection handles from exported PNG
  clone.querySelectorAll('[data-export-ignore="true"]').forEach((el) => el.remove());
  // Normalize portrait counter-rotations (rotate(90)) so exported landscape PNG has upright ball numbers & labels!
  clone.querySelectorAll('[transform]').forEach((el) => {
    const tf = el.getAttribute('transform');
    if (tf && tf.includes('rotate(90)')) {
      el.setAttribute('transform', tf.replace(/rotate\(90\)/g, 'rotate(0)'));
    }
  });

  const svgXml = new XMLSerializer().serializeToString(clone);
  const svgBlob = new Blob([svgXml], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);
  try {
    const svgImg = await loadImage(svgUrl);
    ctx.drawImage(svgImg, padX, padTop, TABLE_ARTWORK.width, TABLE_ARTWORK.height);
  } finally {
    URL.revokeObjectURL(svgUrl);
  }

  // Top Header Text
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 26px Barlow, -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(frameLabel ? `${title}  ·  ${frameLabel}` : title, padX + 8, 30);

  ctx.fillStyle = '#34d399';
  ctx.font = '700 20px Barlow, -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText('TANGENT', width - padX - 8, 30);

  // Bottom Footer: Cue-tip metadata if active
  ctx.textAlign = 'left';
  const footerY = height - 30;
  if (cueTip?.enabled) {
    const cx = padX + 24;
    const r = 17;
    ctx.beginPath();
    ctx.arc(cx, footerY, r, 0, Math.PI * 2);
    ctx.fillStyle = '#faf7ef';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.stroke();

    // Crosshair
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.65, footerY);
    ctx.lineTo(cx + r * 0.65, footerY);
    ctx.moveTo(cx, footerY - r * 0.65);
    ctx.lineTo(cx, footerY + r * 0.65);
    ctx.strokeStyle = 'rgba(15,23,42,0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Red contact dot
    ctx.beginPath();
    ctx.arc(cx + cueTip.tipX * r * 0.85, footerY - cueTip.tipY * r * 0.85, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = '#dc2626';
    ctx.fill();

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 18px Barlow, -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(
      `Tip: ${describeCueTip(cueTip.tipX, cueTip.tipY)}   ·   Speed: ${SPEED_LABELS[cueTip.speed]} (${cueTip.speed}/5)`,
      padX + 54,
      footerY
    );
  } else {
    ctx.fillStyle = '#64748b';
    ctx.font = '500 17px Barlow, -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText('Pool Shot Diagram  ·  Created with Tangent', padX + 8, footerY);
  }

  return canvas;
}

export async function diagramPng(canvas: HTMLCanvasElement, title: string) {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Failed to encode PNG');

  const filename = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tangent-shot'}.png`;
  return new File([blob], filename, { type: 'image/png' });
}

export function downloadFile(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
