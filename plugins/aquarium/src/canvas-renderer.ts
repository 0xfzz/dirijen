import type { AquariumSettings } from './shared.ts';
import {
  type AquariumWorld,
  type Creature,
  type CreatureSpecies,
  HUNGRY_THRESHOLD,
  type PlantKind,
  type SeaPlant,
  seabedY,
  waterSurfaceY,
} from './simulation.ts';

export interface AquariumPalette {
  readonly waterTop: string;
  readonly waterDeep: string;
  readonly surfaceLine: string;
  readonly sunbeam: string;
  readonly sand: string;
  readonly pebble: string;
  readonly pellet: string;
  readonly bubble: string;
  readonly eye: string;
  readonly eyePupil: string;
  readonly fishColors: readonly string[];
  readonly crabColors: readonly string[];
  readonly jellyColors: readonly string[];
  readonly seahorseColors: readonly string[];
  readonly plantColors: readonly string[];
  readonly coralColors: readonly string[];
}

function readToken(style: CSSStyleDeclaration, prop: string, fallback: string): string {
  const val = style.getPropertyValue(prop).trim();
  return val !== '' ? val : fallback;
}

export function resolveAquariumPalette(element: HTMLElement): AquariumPalette {
  const style = getComputedStyle(element);
  const fg = style.color || 'currentColor';
  const bg = readToken(style, '--background', fg);
  const border = style.borderColor || fg;
  const info = readToken(style, '--info', fg);
  const brand = readToken(style, '--brand', info);
  const success = readToken(style, '--success', readToken(style, '--code-string', info));
  const warning = readToken(style, '--warning', fg);
  const attr = readToken(style, '--code-attribute', warning);
  const tag = readToken(style, '--code-tag', attr);
  const typeColor = readToken(style, '--code-type', info);
  const keyword = readToken(style, '--code-keyword', brand);
  const strColor = readToken(style, '--code-string', success);
  const mutedFg = readToken(style, '--muted-foreground', border);

  return {
    waterTop: info,
    waterDeep: brand,
    surfaceLine: info,
    sunbeam: info,
    sand: mutedFg,
    pebble: border,
    pellet: warning,
    bubble: fg,
    eye: bg,
    eyePupil: fg,
    fishColors: [attr, brand, typeColor, warning],
    crabColors: [tag, attr],
    jellyColors: [keyword, info, strColor, attr],
    seahorseColors: [warning, attr, keyword],
    plantColors: [success, strColor, typeColor],
    coralColors: [tag, attr, keyword],
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, valueOrZero(v)));
}

function valueOrZero(v: number): number {
  return Number.isFinite(v) ? v : 0;
}

function pickColor(colors: readonly string[], index: number, fallback: string): string {
  return colors[index] ?? colors[0] ?? fallback;
}

interface CachedGradients {
  ctx: CanvasRenderingContext2D;
  baseTop: number;
  height: number;
  floor: number;
  waterTop: string;
  waterDeep: string;
  sunbeam: string;
  waterGrad: CanvasGradient;
  sunbeamGrad: CanvasGradient;
}

let cachedGradients: CachedGradients | null = null;

function resolveCachedGradients(
  ctx: CanvasRenderingContext2D,
  baseTop: number,
  floor: number,
  height: number,
  palette: AquariumPalette,
): { waterGrad: CanvasGradient; sunbeamGrad: CanvasGradient } {
  if (
    cachedGradients !== null &&
    cachedGradients.ctx === ctx &&
    cachedGradients.baseTop === baseTop &&
    cachedGradients.height === height &&
    cachedGradients.floor === floor &&
    cachedGradients.waterTop === palette.waterTop &&
    cachedGradients.waterDeep === palette.waterDeep &&
    cachedGradients.sunbeam === palette.sunbeam
  ) {
    return cachedGradients;
  }

  const waterGrad = ctx.createLinearGradient(0, baseTop, 0, height);
  waterGrad.addColorStop(0, palette.waterTop);
  waterGrad.addColorStop(1, palette.waterDeep);

  const sunbeamGrad = ctx.createLinearGradient(0, baseTop, 0, floor);
  sunbeamGrad.addColorStop(0, palette.sunbeam);
  sunbeamGrad.addColorStop(1, 'transparent');

  cachedGradients = {
    ctx,
    baseTop,
    height,
    floor,
    waterTop: palette.waterTop,
    waterDeep: palette.waterDeep,
    sunbeam: palette.sunbeam,
    waterGrad,
    sunbeamGrad,
  };
  return cachedGradients;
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

function drawWater(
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

function drawKelp(
  ctx: CanvasRenderingContext2D,
  x: number,
  floor: number,
  plantH: number,
  plant: SeaPlant,
  waveT: number,
  color: string,
  depthAlpha: number,
): void {
  const stalks = Math.min(2, Math.max(1, plant.strands));
  const segments = 5;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';

  for (let sIdx = 0; sIdx < stalks; sIdx++) {
    const rootX = x + (sIdx === 0 ? -2 : 4);
    const stalkH = plantH * (sIdx === 0 ? 1 : 0.78);
    const segH = stalkH / segments;

    let prevX = rootX;
    let prevY = floor + 1;

    for (let seg = 1; seg <= segments; seg++) {
      const tNorm = seg / segments;
      const sway = Math.sin(waveT * 1.4 + plant.phaseOffset + sIdx * 1.2 + seg * 0.85) * (2.5 + 5.2 * tNorm);
      const nextX = rootX + sway;
      const nextY = floor - seg * segH;

      ctx.lineWidth = Math.max(1.3, 2.8 - tNorm * 1.3);
      ctx.globalAlpha = 0.72 * depthAlpha;
      ctx.beginPath();
      ctx.moveTo(prevX, prevY);
      ctx.quadraticCurveTo((prevX + nextX) * 0.5 + sway * 0.2, (prevY + nextY) * 0.5, nextX, nextY);
      ctx.stroke();

      // Undulating paired kelp blade + small air bladder
      const side = (seg + sIdx) % 2 === 0 ? 1 : -1;
      const leafLen = (7.2 - tNorm * 2.2) * (0.9 + (plant.variant % 2) * 0.15);
      const leafAngle = side * 0.48 + sway * 0.025;
      ctx.globalAlpha = 0.56 * depthAlpha;
      ctx.beginPath();
      ctx.ellipse(
        nextX + side * (leafLen * 0.65),
        nextY + segH * 0.25,
        leafLen,
        2.7,
        leafAngle,
        0,
        Math.PI * 2,
      );
      ctx.fill();

      if (seg < segments) {
        ctx.globalAlpha = 0.78 * depthAlpha;
        ctx.beginPath();
        ctx.arc(nextX + side * 1.8, nextY + segH * 0.18, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }

      prevX = nextX;
      prevY = nextY;
    }
  }
}

function drawSeagrass(
  ctx: CanvasRenderingContext2D,
  x: number,
  floor: number,
  plantH: number,
  plant: SeaPlant,
  waveT: number,
  color: string,
  depthAlpha: number,
): void {
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';

  const count = plant.strands;
  for (let i = 0; i < count; i++) {
    const spread = (i - (count - 1) / 2) * 3.4;
    const heightScale = 0.68 + ((i + plant.variant) % 3) * 0.15;
    const h = plantH * heightScale;
    const sway = Math.sin(waveT * 1.65 + plant.phaseOffset + i * 0.65) * 6.2 + spread * 0.65;

    ctx.lineWidth = i % 2 === 0 ? 2.4 : 1.75;
    ctx.globalAlpha = (i % 2 === 0 ? 0.68 : 0.52) * depthAlpha;
    ctx.beginPath();
    ctx.moveTo(x + spread * 0.45, floor + 1);
    ctx.quadraticCurveTo(x + spread + sway * 0.38, floor - h * 0.52, x + spread + sway, floor - h);
    ctx.stroke();
  }
}

function drawCoral(
  ctx: CanvasRenderingContext2D,
  x: number,
  floor: number,
  plantH: number,
  plant: SeaPlant,
  waveT: number,
  color: string,
  depthAlpha: number,
): void {
  const sway = Math.sin(waveT * 0.65 + plant.phaseOffset) * 1.1;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';

  if (plant.variant % 2 === 1) {
    // Rounded reef mound / brain coral cluster
    ctx.globalAlpha = 0.66 * depthAlpha;
    ctx.beginPath();
    ctx.ellipse(x, floor + 1, 10.5, plantH * 0.55, 0, Math.PI, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.78 * depthAlpha;
    ctx.beginPath();
    ctx.ellipse(x - 6, floor + 1, 6.2, plantH * 0.38, 0, Math.PI, Math.PI * 2);
    ctx.ellipse(x + 6.5, floor + 1, 5.5, plantH * 0.34, 0, Math.PI, Math.PI * 2);
    ctx.fill();
    return;
  }

  // Staghorn branching coral
  ctx.globalAlpha = 0.72 * depthAlpha;
  ctx.lineWidth = 3.2;
  const trunkTopY = floor - plantH * 0.42;
  ctx.beginPath();
  ctx.moveTo(x, floor + 1);
  ctx.lineTo(x + sway * 0.25, trunkTopY);
  ctx.stroke();

  const branches = [-1.15, -0.45, 0.45, 1.15];
  for (let i = 0; i < branches.length; i++) {
    const b = branches[i];
    if (b === undefined) continue;
    const tipX = x + b * 10.5 + sway * (0.55 + Math.abs(b) * 0.2);
    const tipY = floor - plantH * (i === 1 || i === 2 ? 1.0 : 0.78);
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    ctx.moveTo(x + sway * 0.25, trunkTopY);
    ctx.quadraticCurveTo(x + b * 6, trunkTopY - plantH * 0.24, tipX, tipY);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(tipX, tipY, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawAnemone(
  ctx: CanvasRenderingContext2D,
  x: number,
  floor: number,
  plantH: number,
  plant: SeaPlant,
  waveT: number,
  color: string,
  depthAlpha: number,
): void {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.1;
  ctx.lineCap = 'round';

  const count = plant.strands;
  ctx.globalAlpha = 0.66 * depthAlpha;
  for (let i = 0; i < count; i++) {
    const spread = (i - (count - 1) / 2) * 3.1;
    const tipX = x + spread * 1.45 + Math.sin(waveT * 2.0 + plant.phaseOffset + i * 0.75) * 3.3;
    const tipY = floor - plantH * (0.76 + (i % 2) * 0.24);
    ctx.beginPath();
    ctx.moveTo(x + spread * 0.38, floor + 1);
    ctx.quadraticCurveTo(x + spread, floor - plantH * 0.46, tipX, tipY);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(tipX, tipY, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.globalAlpha = 0.76 * depthAlpha;
  ctx.beginPath();
  ctx.ellipse(x, floor + 1, 8.4, 3.4, 0, Math.PI, Math.PI * 2);
  ctx.fill();
}

function drawFan(
  ctx: CanvasRenderingContext2D,
  x: number,
  floor: number,
  plantH: number,
  plant: SeaPlant,
  waveT: number,
  color: string,
  depthAlpha: number,
): void {
  const sway = Math.sin(waveT * 1.15 + plant.phaseOffset) * 4.5;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';

  // Gorgonian main fan stem
  ctx.lineWidth = 2.0;
  ctx.globalAlpha = 0.68 * depthAlpha;
  ctx.beginPath();
  ctx.moveTo(x, floor + 1);
  ctx.quadraticCurveTo(x + sway * 0.35, floor - plantH * 0.5, x + sway, floor - plantH);
  ctx.stroke();

  // Delicate lattice side fronds
  const ribs = 4;
  ctx.lineWidth = 1.25;
  ctx.globalAlpha = 0.5 * depthAlpha;
  for (let r = 1; r <= ribs; r++) {
    const t = r / (ribs + 0.5);
    const ry = floor - plantH * t;
    const rx = x + sway * t;
    const span = (1 - Math.abs(t - 0.55) * 0.75) * 14;
    for (let side = -1; side <= 1; side += 2) {
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.quadraticCurveTo(rx + side * span * 0.55, ry - 4, rx + side * span + sway * 0.15, ry - 11);
      ctx.stroke();
    }
  }
}

function drawMossRock(
  ctx: CanvasRenderingContext2D,
  x: number,
  floor: number,
  plantH: number,
  plant: SeaPlant,
  waveT: number,
  color: string,
  depthAlpha: number,
  palette: AquariumPalette,
): void {
  // Smooth river boulder base
  ctx.fillStyle = palette.pebble;
  ctx.globalAlpha = 0.52 * depthAlpha;
  ctx.beginPath();
  ctx.ellipse(x, floor + 1, 13, Math.max(6, plantH * 0.48), 0, Math.PI, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.42 * depthAlpha;
  ctx.beginPath();
  ctx.ellipse(x + 9, floor + 1, 7.5, Math.max(4, plantH * 0.34), 0, Math.PI, Math.PI * 2);
  ctx.fill();

  // Velvety java-moss cushion & micro-fronds on top
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  ctx.globalAlpha = 0.72 * depthAlpha;
  const rockTop = floor - Math.max(5, plantH * 0.44);
  ctx.beginPath();
  ctx.ellipse(x, rockTop + 2, 10.2, 3.2, 0, Math.PI, Math.PI * 2);
  ctx.fill();

  const tufts = Math.min(5, Math.max(3, plant.strands));
  for (let i = 0; i < tufts; i++) {
    const ox = (i - (tufts - 1) / 2) * 3.6;
    const sway = Math.sin(waveT * 1.9 + plant.phaseOffset + i) * 2.2;
    ctx.beginPath();
    ctx.moveTo(x + ox, rockTop + 1);
    ctx.quadraticCurveTo(x + ox + sway * 0.5, rockTop - 5, x + ox + sway, rockTop - 9);
    ctx.stroke();
  }
}

type PlantDrawer = (
  ctx: CanvasRenderingContext2D,
  x: number,
  floor: number,
  plantH: number,
  plant: SeaPlant,
  waveT: number,
  color: string,
  depthAlpha: number,
  palette: AquariumPalette,
) => void;

const PLANT_DRAWERS: Record<PlantKind, PlantDrawer> = {
  kelp: drawKelp,
  seagrass: drawSeagrass,
  coral: drawCoral,
  anemone: drawAnemone,
  fan: drawFan,
  mossrock: drawMossRock,
};

function drawSeaPlantsLayer(
  ctx: CanvasRenderingContext2D,
  world: AquariumWorld,
  viewWidth: number,
  viewHeight: number,
  palette: AquariumPalette,
  reducedMotion: boolean,
  targetLayer: 0 | 1,
): void {
  if (world.plants.length === 0) return;
  const top = waterSurfaceY(viewHeight);
  const floor = seabedY(viewHeight);
  const depth = Math.max(24, floor - top);
  const waveT = reducedMotion ? 0 : world.time;
  const depthAlpha = targetLayer === 0 ? 0.72 : 1.0;

  ctx.save();
  for (const plant of world.plants) {
    const plantLayer: 0 | 1 = plant.layer === 1 ? 1 : 0;
    if (plantLayer !== targetLayer) continue;

    const px = plant.xNorm * viewWidth;
    const plantH = depth * plant.heightRatio;
    const isCoralPalette = plant.kind === 'coral' || plant.kind === 'anemone' || plant.kind === 'fan';
    const colors = isCoralPalette ? palette.coralColors : palette.plantColors;
    const offset = plant.kind === 'seagrass' || plant.kind === 'anemone' ? 1 : 0;
    const color = pickColor(colors, (plant.variant + offset) % colors.length, palette.eye);

    PLANT_DRAWERS[plant.kind](ctx, px, floor, plantH, plant, waveT, color, depthAlpha, palette);
  }
  ctx.restore();
}

function drawHungerCue(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  time: number,
  palette: AquariumPalette,
): void {
  const bob = Math.sin(time * 3.4 + x * 0.05) * 1.6;
  ctx.save();
  ctx.globalAlpha = 0.78;
  ctx.fillStyle = palette.pellet;
  ctx.beginPath();
  ctx.arc(x, y - 4 + bob * 0.4, 1.3, 0, Math.PI * 2);
  ctx.arc(x + 2.8, y - 8.2 + bob * 0.7, 1.7, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = palette.pellet;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(x + 5.8, y - 13.5 + bob, 3.4, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawFish(
  ctx: CanvasRenderingContext2D,
  c: Creature,
  drawX: number,
  drawY: number,
  palette: AquariumPalette,
  showHunger: boolean,
  time: number,
): void {
  const s = c.size;
  const color = pickColor(palette.fishColors, c.variant % palette.fishColors.length, palette.eye);
  const accent = pickColor(palette.fishColors, (c.variant + 2) % palette.fishColors.length, palette.eye);
  const tailWag = Math.sin(c.phase) * 4.5 * s;
  const tilt = clamp(c.vy * 0.006, -0.35, 0.35);
  const eatScale = c.state === 'eating' ? 1 + Math.abs(Math.sin(c.phase * 2)) * 0.14 : 1;
  const breed = c.variant % 4;

  ctx.save();
  ctx.translate(drawX, drawY);
  ctx.scale(c.facing * eatScale, eatScale);
  ctx.rotate(tilt * c.facing);

  if (breed === 1) {
    // Angelfish / Discus silhouette: tall diamond body + flowing vertical fins
    ctx.globalAlpha = 0.88;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-7.5 * s, 0);
    ctx.lineTo(-14.5 * s, -4.6 * s + tailWag * 0.65);
    ctx.lineTo(-12.5 * s, tailWag * 0.35);
    ctx.lineTo(-14.5 * s, 4.6 * s + tailWag * 0.65);
    ctx.closePath();
    ctx.fill();

    ctx.globalAlpha = 0.78;
    ctx.beginPath();
    ctx.moveTo(-2 * s, -4.5 * s);
    ctx.quadraticCurveTo(-7 * s, -15 * s, 2 * s, -6.5 * s);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(-2 * s, 4.5 * s);
    ctx.quadraticCurveTo(-7 * s, 14.5 * s, 2.5 * s, 6.2 * s);
    ctx.closePath();
    ctx.fill();

    ctx.globalAlpha = 0.96;
    ctx.beginPath();
    ctx.ellipse(0, 0, 9.2 * s, 8.2 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    // Vertical reef stripe
    ctx.globalAlpha = 0.32;
    ctx.fillStyle = accent;
    ctx.fillRect(-2.5 * s, -6.5 * s, 2.4 * s, 13 * s);
  } else if (breed === 3) {
    // Fancy Guppy / Veiltail: sleek body + billowing veil tail
    ctx.globalAlpha = 0.78;
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.moveTo(-8 * s, 0);
    ctx.quadraticCurveTo(-16 * s, -9.5 * s + tailWag * 0.9, -22 * s, -4.8 * s + tailWag);
    ctx.quadraticCurveTo(-18 * s, tailWag * 0.5, -22 * s, 5.2 * s + tailWag);
    ctx.quadraticCurveTo(-16 * s, 9.5 * s + tailWag * 0.9, -8 * s, 0);
    ctx.fill();

    ctx.globalAlpha = 0.75;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-3 * s, -4.4 * s);
    ctx.quadraticCurveTo(0.5 * s, -9.8 * s, 3.8 * s, -4.2 * s);
    ctx.closePath();
    ctx.fill();

    ctx.globalAlpha = 0.96;
    ctx.beginPath();
    ctx.ellipse(0.5 * s, 0, 10.4 * s, 5.5 * s, 0, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Variant 0 (Tetra) & Variant 2 (Clownfish)
    ctx.globalAlpha = 0.92;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-9 * s, 0);
    ctx.lineTo(-18.5 * s, -6.2 * s + tailWag * 0.7);
    ctx.lineTo(-15.5 * s, tailWag * 0.4);
    ctx.lineTo(-18.5 * s, 6.2 * s + tailWag * 0.7);
    ctx.closePath();
    ctx.fill();

    // Dorsal + ventral fins
    ctx.globalAlpha = 0.76;
    ctx.beginPath();
    ctx.moveTo(-3.8 * s, -5.2 * s);
    ctx.quadraticCurveTo(0, -10.8 * s, 3.8 * s, -4.8 * s);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(-1.5 * s, 5.2 * s);
    ctx.quadraticCurveTo(-3.5 * s, 8.6 * s, -5.5 * s, 4.6 * s);
    ctx.closePath();
    ctx.fill();

    // Body
    ctx.globalAlpha = 0.96;
    ctx.beginPath();
    ctx.ellipse(0, 0, 11.4 * s, 6.4 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    if (breed === 2) {
      // Clownfish vertical reef bands
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = palette.eye;
      ctx.beginPath();
      ctx.ellipse(-4.2 * s, 0, 1.5 * s, 5.4 * s, 0, 0, Math.PI * 2);
      ctx.ellipse(2.2 * s, 0, 1.4 * s, 5.8 * s, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Neon luminous lateral stripe
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.ellipse(0.4 * s, -0.4 * s, 7.6 * s, 1.5 * s, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Belly sheen
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = palette.eye;
  ctx.beginPath();
  ctx.ellipse(1.0 * s, 2.2 * s, 6.2 * s, 2.0 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  // Pectoral fin flutter
  ctx.globalAlpha = 0.45;
  ctx.beginPath();
  ctx.ellipse(-0.8 * s, 1.4 * s, 3.2 * s, 1.7 * s, 0.35 + Math.sin(c.phase * 0.85) * 0.28, 0, Math.PI * 2);
  ctx.fill();

  // Eye
  const eyeX = breed === 1 ? 4.4 * s : 5.8 * s;
  ctx.globalAlpha = 0.96;
  ctx.fillStyle = palette.eye;
  ctx.beginPath();
  ctx.arc(eyeX, -1.2 * s, 2.05 * s, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = palette.eyePupil;
  ctx.beginPath();
  ctx.arc(eyeX + 0.5 * s, -1.2 * s, 1.05 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  if (showHunger && c.hunger >= HUNGRY_THRESHOLD && c.state !== 'eating') {
    drawHungerCue(ctx, drawX, drawY - 9 * s, time, palette);
  }
}

function drawCrab(
  ctx: CanvasRenderingContext2D,
  c: Creature,
  drawX: number,
  drawY: number,
  palette: AquariumPalette,
  showHunger: boolean,
  time: number,
): void {
  const s = c.size;
  const color = pickColor(palette.crabColors, c.variant % palette.crabColors.length, palette.eye);
  const scuttle = Math.abs(c.vx) > 2 ? Math.sin(c.phase) : Math.sin(c.phase * 0.35) * 0.25;
  const clawSnap =
    c.state === 'eating'
      ? Math.abs(Math.sin(c.phase * 1.8)) * 3.4 * s
      : c.state === 'hungry'
        ? Math.abs(Math.sin(c.phase * 1.1)) * 2.2 * s
        : Math.max(0, Math.sin(time * 2.2 + c.id)) * 1.6 * s;

  ctx.save();
  ctx.translate(drawX, drawY);
  ctx.globalAlpha = 0.94;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.0 * s;
  ctx.lineCap = 'round';

  for (let side = -1; side <= 1; side += 2) {
    for (let leg = 0; leg < 3; leg++) {
      const legWave = scuttle * (leg % 2 === 0 ? 1 : -1) * 2.4 * s;
      const ox = side * (5.2 + leg * 2.8) * s;
      ctx.beginPath();
      ctx.moveTo(ox, 1.4 * s);
      ctx.lineTo(ox + side * 3.6 * s, 3.2 * s);
      ctx.lineTo(ox + side * 4.8 * s + legWave * 0.45, 6.2 * s - Math.abs(legWave) * 0.3);
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.moveTo(side * 7.6 * s, -1.4 * s);
    ctx.lineTo(side * 11.4 * s, -6.5 * s - clawSnap * 0.55);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(side * 12.0 * s, -7.8 * s - clawSnap * 0.55, 3.2 * s, 0.3, Math.PI * 1.75);
    ctx.fill();
  }

  ctx.beginPath();
  ctx.ellipse(0, 0, 10.2 * s, 6.1 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.24;
  ctx.fillStyle = palette.eye;
  ctx.beginPath();
  ctx.ellipse(0, -1.6 * s, 6.2 * s, 2.2 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.94;
  ctx.fillStyle = color;
  for (let side = -1; side <= 1; side += 2) {
    ctx.beginPath();
    ctx.moveTo(side * 3.2 * s, -4.8 * s);
    ctx.lineTo(side * 3.8 * s, -8.4 * s);
    ctx.stroke();

    ctx.fillStyle = palette.eye;
    ctx.beginPath();
    ctx.arc(side * 3.8 * s, -8.8 * s, 1.75 * s, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = palette.eyePupil;
    ctx.beginPath();
    ctx.arc(side * 3.8 * s, -8.8 * s, 0.85 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = color;
  }

  ctx.restore();

  if (showHunger && c.hunger >= HUNGRY_THRESHOLD && c.state !== 'eating') {
    drawHungerCue(ctx, drawX, drawY - 11.5 * s, time, palette);
  }
}

function drawJellyfish(
  ctx: CanvasRenderingContext2D,
  c: Creature,
  drawX: number,
  drawY: number,
  palette: AquariumPalette,
  showHunger: boolean,
  time: number,
): void {
  const s = c.size;
  const color = pickColor(palette.jellyColors, c.variant % palette.jellyColors.length, palette.eye);
  const bellW = (10.6 - 2.1 * c.pulseEnergy) * s;
  const bellH = (8.0 + 2.5 * c.pulseEnergy) * s;
  const driftTilt = clamp(c.vx * 0.008, -0.22, 0.22);

  ctx.save();
  ctx.translate(drawX, drawY);
  ctx.rotate(driftTilt);

  // Trailing wavy tentacles + inner oral arms
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.65 * s;
  ctx.lineCap = 'round';
  ctx.globalAlpha = 0.65;
  for (let i = 0; i < 5; i++) {
    const offset = ((i - 2) / 2) * bellW * 0.65;
    const sway1 = Math.sin(c.phase + i * 1.1) * 3.4 * s;
    const sway2 = Math.cos(c.phase * 0.9 + i * 1.3) * 4.4 * s;
    ctx.beginPath();
    ctx.moveTo(offset, 0.8 * s);
    ctx.quadraticCurveTo(offset + sway1, 8.2 * s, offset + sway2, 16.0 * s);
    ctx.stroke();
  }

  // Translucent dome bell
  ctx.globalAlpha = c.state === 'eating' ? 0.9 : 0.76;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-bellW, 0.8 * s);
  ctx.bezierCurveTo(-bellW, -bellH * 1.25, bellW, -bellH * 1.25, bellW, 0.8 * s);
  ctx.quadraticCurveTo(0, 3.2 * s, -bellW, 0.8 * s);
  ctx.closePath();
  ctx.fill();

  // Inner bioluminescent crest
  ctx.globalAlpha = 0.38;
  ctx.fillStyle = palette.eye;
  ctx.beginPath();
  ctx.ellipse(-bellW * 0.22, -bellH * 0.38, bellW * 0.38, bellH * 0.22, -0.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  if (showHunger && c.hunger >= HUNGRY_THRESHOLD && c.state !== 'eating') {
    drawHungerCue(ctx, drawX, drawY - bellH - 4, time, palette);
  }
}

function drawSeahorse(
  ctx: CanvasRenderingContext2D,
  c: Creature,
  drawX: number,
  drawY: number,
  palette: AquariumPalette,
  showHunger: boolean,
  time: number,
): void {
  const s = c.size;
  const color = pickColor(palette.seahorseColors, c.variant % palette.seahorseColors.length, palette.eye);
  const bobTilt = clamp(c.vx * 0.008, -0.18, 0.18);
  const finFlutter = Math.sin(c.phase * 2.4) * 2.1 * s;
  const tailCurl = Math.sin(c.phase * 0.6) * 1.2 * s;

  ctx.save();
  ctx.translate(drawX, drawY);
  ctx.scale(c.facing, 1);
  ctx.rotate(bobTilt * c.facing);

  // Fluttering translucent dorsal fin on back
  ctx.fillStyle = palette.eye;
  ctx.globalAlpha = 0.45;
  ctx.beginPath();
  ctx.moveTo(-2.5 * s, -2 * s);
  ctx.quadraticCurveTo(-7.2 * s + finFlutter * 0.5, -1.0 * s, -2.5 * s, 3.2 * s);
  ctx.closePath();
  ctx.fill();

  // Curled prehensile tail & S-curved torso
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.globalAlpha = 0.94;
  ctx.lineWidth = 3.0 * s;
  ctx.beginPath();
  ctx.moveTo(0.8 * s, -5.8 * s);
  ctx.bezierCurveTo(4.2 * s, -1.5 * s, 3.5 * s, 3.8 * s, -0.5 * s, 7.8 * s);
  ctx.bezierCurveTo(-4.2 * s, 11.2 * s, -5.2 * s + tailCurl, 13.8 * s, -1.8 * s + tailCurl, 13.5 * s);
  ctx.stroke();

  // Torso belly bulge
  ctx.beginPath();
  ctx.ellipse(1.2 * s, 0.8 * s, 3.6 * s, 5.2 * s, -0.15, 0, Math.PI * 2);
  ctx.fill();

  // Crowned head + tubular snout
  ctx.beginPath();
  ctx.arc(0.5 * s, -7.2 * s, 3.3 * s, 0, Math.PI * 2);
  ctx.fill();

  ctx.lineWidth = 2.0 * s;
  ctx.beginPath();
  ctx.moveTo(2.4 * s, -7.2 * s);
  ctx.lineTo(7.4 * s, -6.5 * s);
  ctx.stroke();

  // Tiny coronet spikes
  ctx.lineWidth = 1.4 * s;
  ctx.beginPath();
  ctx.moveTo(-0.8 * s, -9.8 * s);
  ctx.lineTo(-1.4 * s, -12.0 * s);
  ctx.moveTo(0.8 * s, -10.1 * s);
  ctx.lineTo(1.1 * s, -12.2 * s);
  ctx.stroke();

  // Eye
  ctx.fillStyle = palette.eye;
  ctx.beginPath();
  ctx.arc(1.5 * s, -7.6 * s, 1.3 * s, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = palette.eyePupil;
  ctx.beginPath();
  ctx.arc(1.8 * s, -7.6 * s, 0.7 * s, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  if (showHunger && c.hunger >= HUNGRY_THRESHOLD && c.state !== 'eating') {
    drawHungerCue(ctx, drawX, drawY - 12 * s, time, palette);
  }
}

type CreatureDrawer = (
  ctx: CanvasRenderingContext2D,
  c: Creature,
  drawX: number,
  drawY: number,
  palette: AquariumPalette,
  showHunger: boolean,
  time: number,
) => void;

const CREATURE_DRAWERS: Record<CreatureSpecies, CreatureDrawer> = {
  fish: drawFish,
  crab: drawCrab,
  jellyfish: drawJellyfish,
  seahorse: drawSeahorse,
};

const RENDER_ORDER: readonly CreatureSpecies[] = ['jellyfish', 'seahorse', 'fish', 'crab'];

export function renderAquariumWorld(
  ctx: CanvasRenderingContext2D,
  world: AquariumWorld,
  viewWidth: number,
  viewHeight: number,
  palette: AquariumPalette,
  settings: AquariumSettings,
  reducedMotion: boolean,
): void {
  ctx.clearRect(0, 0, viewWidth, viewHeight);

  const scaleX = viewWidth / Math.max(1, world.width);
  const scaleY = viewHeight / Math.max(1, world.height);

  drawWater(ctx, viewWidth, viewHeight, world.time, palette, settings.waterOpacity, reducedMotion);
  drawSeaPlantsLayer(ctx, world, viewWidth, viewHeight, palette, reducedMotion, 0);
  drawSeaPlantsLayer(ctx, world, viewWidth, viewHeight, palette, reducedMotion, 1);

  // Peaceful drifting plankton motes
  if (world.motes.length > 0) {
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

  // Rising air bubbles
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

  // Click ripples
  if (world.ripples.length > 0) {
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

  // Sinking food pellets
  if (world.pellets.length > 0) {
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

  // Creatures ordered cleanly in front of flora: jellyfish -> seahorse -> fish -> crabs.
  const showHunger = settings.showHungerIndicators;
  for (const species of RENDER_ORDER) {
    const drawCreature = CREATURE_DRAWERS[species];
    for (const c of world.creatures) {
      if (c.species === species) {
        drawCreature(ctx, c, c.x * scaleX, c.y * scaleY, palette, showHunger, world.time);
      }
    }
  }
}
