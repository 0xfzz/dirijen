import { drawWater } from './render/background.ts';
import { CREATURE_DRAWERS, RENDER_ORDER } from './render/creatures.ts';
import { drawBubbles, drawMotes, drawPellets, drawRipples } from './render/effects.ts';
import type { AquariumPalette } from './render/palette.ts';
import { drawSeaPlantsLayer } from './render/plants.ts';
import type { AquariumSettings } from './shared.ts';
import type { AquariumWorld } from './simulation.ts';

export type { AquariumPalette };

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
  drawMotes(ctx, world, scaleX, scaleY, palette);

  // Rising air bubbles
  drawBubbles(ctx, world, scaleX, scaleY, palette);

  // Click ripples
  drawRipples(ctx, world, scaleX, scaleY, palette);

  // Sinking food pellets
  drawPellets(ctx, world, scaleX, scaleY, palette);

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
