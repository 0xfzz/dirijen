import { defineSurface } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';

export interface GlobeHorizonBackdropProps {
  readonly className?: string | undefined;
}

export const GlobeHorizonBackdrop = defineSurface('onboarding.backdrop', GlobeHorizonBackdropView);

/**
 * Ambient blue dotted globe horizon anchored to the bottom of its positioned
 * container. Pure CSS radial-gradient dot layers animate only `opacity` and
 * `transform: scale()` inside a paint-isolated wrapper, with zero JS runtime
 * overhead and automatic static fallback for reduced-motion preferences.
 */
function GlobeHorizonBackdropView({ className }: GlobeHorizonBackdropProps) {
  return (
    <div
      data-ui="globe-horizon-backdrop"
      aria-hidden="true"
      className={cn('globe-horizon pointer-events-none select-none overflow-hidden', className)}
    >
      <div className="globe-horizon-stage">
        <span className="globe-horizon-glow motion-reduce:animate-none" />
        <span className="globe-horizon-base" />
        <span className="globe-horizon-ring globe-horizon-ring-inner motion-reduce:animate-none" />
        <span className="globe-horizon-ring globe-horizon-ring-mid motion-reduce:animate-none" />
        <span className="globe-horizon-ring globe-horizon-ring-outer motion-reduce:animate-none" />
        <span className="globe-horizon-rim" />
      </div>
    </div>
  );
}
