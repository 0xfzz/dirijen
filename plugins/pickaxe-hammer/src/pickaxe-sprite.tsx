import type { SwingPhase } from './use-pickaxe-swing.ts';

/**
 * Original pixel-art diamond pickaxe.
 *
 * Drawn as inline SVG rects on a 32×32 grid (one rect = one pixel), so the
 * plugin ships no binary third-party asset: it stays a few hundred bytes,
 * scales crisply with `image-rendering: pixelated`, and can be recoloured from
 * theme tokens.
 */
const PIXEL = 1;

interface PixelRun {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly className: string;
}

/** Horizontal runs, so the pickaxe is 30 rects instead of 200. */
const RUNS: readonly PixelRun[] = [
  // Handles: dark wood with a lit edge.
  { x: 14, y: 10, width: 4, className: 'pickaxe-wood-dark' },
  ...Array.from({ length: 12 }, (_, index) => ({
    x: 15,
    y: 12 + index,
    width: 3,
    className: 'pickaxe-wood',
  })),
  ...Array.from({ length: 12 }, (_, index) => ({
    x: 15,
    y: 12 + index,
    width: 1,
    className: 'pickaxe-wood-light',
  })),

  // Diamond head: two swept arms around a centre boss.
  { x: 5, y: 5, width: 5, className: 'pickaxe-diamond-edge' },
  { x: 22, y: 5, width: 5, className: 'pickaxe-diamond-edge' },
  { x: 8, y: 7, width: 7, className: 'pickaxe-diamond' },
  { x: 17, y: 7, width: 7, className: 'pickaxe-diamond' },
  { x: 4, y: 9, width: 3, className: 'pickaxe-diamond-edge' },
  { x: 25, y: 9, width: 3, className: 'pickaxe-diamond-edge' },
  { x: 10, y: 9, width: 12, className: 'pickaxe-diamond' },
  { x: 12, y: 11, width: 8, className: 'pickaxe-diamond-dark' },
  { x: 6, y: 11, width: 4, className: 'pickaxe-diamond-dark' },
  { x: 22, y: 11, width: 4, className: 'pickaxe-diamond-dark' },

  // Highlights along the upper edges.
  { x: 6, y: 6, width: 3, className: 'pickaxe-diamond-light' },
  { x: 23, y: 6, width: 3, className: 'pickaxe-diamond-light' },
  { x: 10, y: 8, width: 3, className: 'pickaxe-diamond-light' },
  { x: 19, y: 8, width: 3, className: 'pickaxe-diamond-light' },
];

export function PickaxeSprite({
  size,
  phase,
  running,
  compact = false,
}: {
  readonly size: number;
  readonly phase: SwingPhase;
  readonly running: boolean;
  readonly compact?: boolean;
}) {
  return (
    <div
      data-slot="pickaxe-arm"
      data-phase={phase}
      data-compact={compact ? 'true' : undefined}
      className={`pickaxe-arm h-full w-full ${running ? 'opacity-100' : 'opacity-0'}`}
      style={{ width: size, height: size }}
    >
      <svg
        viewBox="0 0 32 32"
        role="presentation"
        aria-hidden="true"
        data-slot="custom-graphic"
        className="pickaxe-sprite h-full w-full"
        shapeRendering="crispEdges"
      >
        {RUNS.map((run) => (
          <rect
            key={`${run.className}:${run.x}:${run.y}`}
            x={run.x}
            y={run.y}
            width={run.width}
            height={PIXEL}
            className={run.className}
          />
        ))}
        {/* A single moving glint across the head, so the diamond reads as enchanted. */}
        <rect x={0} y={4} width={4} height={8} className="pickaxe-glint" />
      </svg>
    </div>
  );
}
