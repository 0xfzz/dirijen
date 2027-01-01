import { cn } from '@dirijen/web-sdk/ui/utils';
import { ENCHANTED_DIAMOND_PICKAXE_GIF_DATA_URI } from './enchanted-pickaxe-data.ts';
import type { SwingPhase } from './use-pickaxe-swing.ts';

/**
 * Animated Enchanted Diamond Pickaxe sprite backed by an optimized 16×16 pixel-art
 * GIF (43 frames @ 50ms, ~6.2 KB) scaled crisply with `image-rendering: pixelated`.
 */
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
      className={cn(
        'pickaxe-arm h-(--pickaxe-size) w-(--pickaxe-size)',
        running ? 'opacity-100' : 'opacity-0',
      )}
      style={{ '--pickaxe-size': `${size}px` } as React.CSSProperties}
    >
      <img
        src={ENCHANTED_DIAMOND_PICKAXE_GIF_DATA_URI}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        decoding="async"
        draggable={false}
        data-slot="custom-graphic"
        className="pickaxe-sprite h-full w-full select-none"
      />
    </div>
  );
}
