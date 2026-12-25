import { clamp } from '@dirijen/web-sdk';
import { seabedY, waterSurfaceY } from '../simulation.ts';
import type { AquariumPalette } from './palette.ts';

interface CachedGradients {
  baseTop: number;
  height: number;
  floor: number;
  waterTop: string;
  waterDeep: string;
  sunbeam: string;
  waterGrad: CanvasGradient;
  sunbeamGrad: CanvasGradient;
}

const gradientCache = new WeakMap<CanvasRenderingContext2D, CachedGradients>();

function resolveCachedGradients(
  ctx: CanvasRenderingContext2D,
  baseTop: number,
  floor: number,
  height: number,
  palette: AquariumPalette,
): { waterGrad: CanvasGradient; sunbeamGrad: CanvasGradient } {
  const cached = gradientCache.get(ctx);
  if (
    cached !== undefined &&
    cached.baseTop === baseTop &&
    cached.height === height &&
    cached.floor === floor &&
    cached.waterTop === palette.waterTop &&
    cached.waterDeep === palette.waterDeep &&
    cached.sunbeam === palette.sunbeam
  ) {
    return cached;
  }

  const waterGrad = ctx.createLinearGradient(0, baseTop, 0, height);
  waterGrad.addColorStop(0, palette.waterTop);
  waterGrad.addColorStop(1, palette.waterDeep);

  const sunbeamGrad = ctx.createLinearGradient(0, baseTop, 0, floor);
  sunbeamGrad.addColorStop(0, palette.sunbeam);
  sunbeamGrad.addColorStop(1, 'transparent');

  const next: CachedGradients = {
    baseTop,
    height,
    floor,
    waterTop: palette.waterTop,
    waterDeep: palette.waterDeep,
    sunbeam: palette.sunbeam,
    waterGrad,
    sunbeamGrad,
  };
  gradientCache.set(ctx, next);
  return next;
}

function drawSunbeams(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  baseTop: number,
  waveT: number,
  sunbeamGrad: CanvasGradient,
  waterOpacity: number,
): void {
  const beamAlpha = clamp(waterOpacity * 0.16, 0.03, 0.09);
  ctx.save();
  ctx.fillStyle = sunbeamGrad;
  const beamAnchors = [0.18, 0.52, 0.82];
  for (let i = 0; i < beamAnchors.length; i++) {
    const anchor = beamAnchors[i];
    if (anchor === undefined) continue;
    const centerX = width * anchor + Math.sin(waveT * 0.35 + i * 2.1) * 18;
    const topW = 24 + i * 8;
    const botW = 68 + i * 16;
    const skew = 22 + Math.sin(waveT * 0.4 + i) * 8;

    ctx.globalAlpha = beamAlpha * (0.85 + 0.15 * Math.sin(waveT * 0.7 + i));
    ctx.beginPath();
    ctx.moveTo(centerX - topW * 0.5, baseTop);
    ctx.lineTo(centerX + topW * 0.5, baseTop);
    ctx.lineTo(centerX + skew + botW * 0.5, height);
    ctx.lineTo(centerX + skew - botW * 0.5, height);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

export function drawWater(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  palette: AquariumPalette,
  waterOpacity: number,
  reducedMotion: boolean,
): void {
  const baseTop = waterSurfaceY(height);
  const floor = seabedY(height);
  const waveT = reducedMotion ? 0 : time;
  const stepX = Math.max(12, Math.round(width / 44));

  ctx.save();
  // Soft secondary back wave.
  ctx.beginPath();
  ctx.moveTo(0, height);
  ctx.lineTo(0, baseTop);
  for (let x = 0; x <= width + stepX; x += stepX) {
    const cx = Math.min(x, width);
    const wy = baseTop - 1.5 + Math.sin(cx * 0.022 + waveT * 1.1 + 1.4) * 2.2;
    ctx.lineTo(cx, wy);
  }
  ctx.lineTo(width, height);
  ctx.closePath();
  ctx.globalAlpha = clamp(waterOpacity * 0.35, 0.05, 0.35);
  ctx.fillStyle = palette.waterDeep;
  ctx.fill();

  // Primary translucent water body.
  ctx.beginPath();
  ctx.moveTo(0, height);
  ctx.lineTo(0, baseTop);
  for (let x = 0; x <= width + stepX; x += stepX) {
    const cx = Math.min(x, width);
    const wy = baseTop + Math.sin(cx * 0.03 + waveT * 1.55) * 2.4 + Math.cos(cx * 0.015 - waveT * 0.9) * 1.2;
    ctx.lineTo(cx, wy);
  }
  ctx.lineTo(width, height);
  ctx.closePath();

  const { waterGrad, sunbeamGrad } = resolveCachedGradients(ctx, baseTop, floor, height, palette);
  ctx.globalAlpha = clamp(waterOpacity * 0.52, 0.08, 0.45);
  ctx.fillStyle = waterGrad;
  ctx.fill();

  // Gentle sunlit caustic rays descending into the tank.
  drawSunbeams(ctx, width, height, baseTop, waveT, sunbeamGrad, waterOpacity);

  // Crisp undulating surface meniscus line.
  ctx.beginPath();
  for (let x = 0; x <= width + stepX; x += stepX) {
    const cx = Math.min(x, width);
    const wy = baseTop + Math.sin(cx * 0.03 + waveT * 1.55) * 2.4 + Math.cos(cx * 0.015 - waveT * 0.9) * 1.2;
    if (x === 0) ctx.moveTo(cx, wy);
    else ctx.lineTo(cx, wy);
  }
  ctx.globalAlpha = clamp(waterOpacity * 1.15, 0.2, 0.65);
  ctx.strokeStyle = palette.surfaceLine;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Softly contoured back sand ridge + foreground seabed strip.
  ctx.globalAlpha = clamp(waterOpacity * 0.3, 0.08, 0.22);
  ctx.fillStyle = palette.sand;
  ctx.beginPath();
  ctx.moveTo(0, height);
  ctx.lineTo(0, floor - 2);
  for (let x = 0; x <= width + stepX; x += stepX) {
    const cx = Math.min(x, width);
    const dune = Math.sin(cx * 0.016) * 2.5 + Math.cos(cx * 0.009 + 1.1) * 1.5;
    ctx.lineTo(cx, floor - 2 + dune);
  }
  ctx.lineTo(width, height);
  ctx.closePath();
  ctx.fill();

  ctx.globalAlpha = clamp(waterOpacity * 0.5, 0.14, 0.36);
  ctx.fillRect(0, floor, width, height - floor);

  // Deterministic river pebbles & small seabed stones.
  const stoneCount = Math.max(8, Math.floor(width / 54));
  ctx.fillStyle = palette.pebble;
  for (let i = 0; i < stoneCount; i++) {
    const px = ((i * 137 + 29) % Math.max(40, Math.floor(width - 16))) + 8;
    const rx = 3.5 + (i % 4) * 1.5;
    const ry = 1.6 + (i % 3) * 0.65;
    ctx.globalAlpha = clamp(waterOpacity * (0.45 + (i % 2) * 0.18), 0.14, 0.42);
    ctx.beginPath();
    ctx.ellipse(px, floor + 1.5, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
