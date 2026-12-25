import { clamp } from '@dirijen/web-sdk';
import { type Creature, type CreatureSpecies, HUNGRY_THRESHOLD } from '../simulation.ts';
import { type AquariumPalette, pickColor } from './palette.ts';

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

export const CREATURE_DRAWERS: Record<CreatureSpecies, CreatureDrawer> = {
  fish: drawFish,
  crab: drawCrab,
  jellyfish: drawJellyfish,
  seahorse: drawSeahorse,
};

export const RENDER_ORDER: readonly CreatureSpecies[] = ['jellyfish', 'seahorse', 'fish', 'crab'];
