import type { AquariumWorld } from '../simulation.ts';
import type { AquariumPalette } from './palette.ts';

export function drawMotes(
  ctx: CanvasRenderingContext2D,
  world: AquariumWorld,
  scaleX: number,
  scaleY: number,
  palette: AquariumPalette,
): void {
  if (world.motes.length === 0) return;
  ctx.save();
  ctx.fillStyle = palette.bubble;
  for (const m of world.motes) {
    ctx.globalAlpha = m.alpha;
    ctx.beginPath();
    ctx.arc(m.x * scaleX, m.y * scaleY, m.radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export function drawBubbles(
  ctx: CanvasRenderingContext2D,
  world: AquariumWorld,
  scaleX: number,
  scaleY: number,
  palette: AquariumPalette,
): void {
  ctx.save();
  ctx.strokeStyle = palette.bubble;
  ctx.lineWidth = 1.05;
  for (const b of world.bubbles) {
    ctx.globalAlpha = b.alpha;
    ctx.beginPath();
    ctx.arc(b.x * scaleX, b.y * scaleY, b.radius, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawRipples(
  ctx: CanvasRenderingContext2D,
  world: AquariumWorld,
  scaleX: number,
  scaleY: number,
  palette: AquariumPalette,
): void {
  if (world.ripples.length === 0) return;
  ctx.save();
  ctx.strokeStyle = palette.surfaceLine;
  ctx.lineWidth = 1.3;
  for (const r of world.ripples) {
    ctx.globalAlpha = r.alpha;
    ctx.beginPath();
    ctx.ellipse(r.x * scaleX, r.y * scaleY, r.radius, r.radius * 0.45, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawPellets(
  ctx: CanvasRenderingContext2D,
  world: AquariumWorld,
  scaleX: number,
  scaleY: number,
  palette: AquariumPalette,
): void {
  if (world.pellets.length === 0) return;
  ctx.save();
  ctx.fillStyle = palette.pellet;
  for (const p of world.pellets) {
    const fadeOut = p.age > p.maxAge - 2 ? Math.max(0, (p.maxAge - p.age) / 2) : 1;
    const px = p.x * scaleX;
    const py = p.y * scaleY;
    ctx.globalAlpha = 0.25 * fadeOut;
    ctx.beginPath();
    ctx.arc(px, py, 4.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.96 * fadeOut;
    ctx.beginPath();
    ctx.arc(px, py, 3.0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
