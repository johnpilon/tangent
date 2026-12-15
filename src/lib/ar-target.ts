import { BALL_META, getBallColor, getBallLabel } from './table-spec';
import { spotColor, type ArToleranceId, type BallSpotStatus } from './ar-spotter';
import type { ImagePoint } from './table-scanner';
import type { BallStyleId, BallType } from '@/types/tangent';

/** Unplaced targets remain on the table. Once matched, the halo follows the real ball. */
export function drawSpot(
  ctx: CanvasRenderingContext2D, type: BallType, target: ImagePoint, radius: number,
  status: BallSpotStatus, observed: ImagePoint | null, errorMm: number | null,
  tolerance: ArToleranceId, guide: boolean, groupOnly = false, ballStyleId?: BallStyleId
) {
  const color = spotColor(status, errorMm, tolerance);
  const done = status === 'locked';
  const ball = BALL_META[type];
  const paint = getBallColor(type, ballStyleId);
  const r = Math.max(8, radius);
  const center = done && observed ? observed : target;
  const circle = (pt: ImagePoint, size: number) => {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, size, 0, Math.PI * 2);
  };
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (guide && observed && status === 'close') {
    const dx = target.x - observed.x, dy = target.y - observed.y;
    const length = Math.hypot(dx, dy);
    if (length > r * 2.6) {
      ctx.save();
      ctx.translate(observed.x, observed.y);
      ctx.rotate(Math.atan2(dy, dx));
      const end = length - r * 1.45;
      ctx.beginPath();
      ctx.moveTo(r, 0);
      ctx.lineTo(end, 0);
      ctx.moveTo(end - 6, -5);
      ctx.lineTo(end, 0);
      ctx.lineTo(end - 6, 5);
      ctx.lineWidth = 3;
      ctx.strokeStyle = color;
      ctx.stroke();
      ctx.restore();
    }
  }
  if (!done) {
    ctx.save();
    ctx.globalAlpha = status === 'close' || status === 'wrong-ball' ? 0.5 : 0.9;
    circle(target, r);
    ctx.clip();
    ctx.translate(target.x, target.y);
    ctx.fillStyle = ball.isCue || ball.isStripe ? '#fff9e9' : paint;
    ctx.fillRect(-r, -r, r * 2, r * 2);
    if (ball.isStripe) {
      ctx.fillStyle = paint;
      ctx.fillRect(-r, -r * 0.55, r * 2, r * 1.1);
    }
    const shading = ctx.createRadialGradient(-r * 0.32, -r * 0.4, 0, 0, 0, r);
    shading.addColorStop(0, '#ffffff99');
    shading.addColorStop(0.55, '#ffffff00');
    shading.addColorStop(1, '#00000088');
    ctx.fillStyle = shading;
    ctx.fillRect(-r, -r, 2 * r, 2 * r);
    ctx.restore();
    if (!ball.isCue && Number.isFinite(Number(type))) {
      circle(target, Math.max(7, r * 0.5));
      ctx.fillStyle = '#fff9eb';
      ctx.fill();
      ctx.font = `800 ${Math.max(10, r * 0.62)}px Barlow, sans-serif`;
      ctx.fillStyle = '#161410';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (!groupOnly) ctx.fillText(getBallLabel(type), target.x, target.y);
    }
  }
  circle(center, Math.max(14, r * (done ? 1.4 : 1.28)));
  ctx.strokeStyle = '#0007';
  ctx.lineWidth = done ? 6 : 4;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = done ? 3.5 : 2;
  ctx.stroke();
  if (done || status === 'wrong-ball') {
    const badge = { x: center.x + r, y: center.y - r };
    circle(badge, 8);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.fillStyle = '#101814';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(done ? '✓' : '!', badge.x, badge.y);
  }
  ctx.restore();
}
