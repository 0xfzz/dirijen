import { type AquariumWorld, type PlantKind, type SeaPlant, seabedY, waterSurfaceY } from '../simulation.ts';
import { type AquariumPalette, pickColor } from './palette.ts';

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

export function drawSeaPlantsLayer(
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
