import { Button } from '@dirijen/web-sdk/ui';
import { Plus, Sparkle } from '@phosphor-icons/react';
import { GallerySection } from './shared.tsx';

const BUTTON_VARIANTS = ['default', 'secondary', 'outline', 'ghost', 'destructive', 'link'] as const;
const BUTTON_SIZES = ['2xs', 'xs', 'compact', 'sm', 'default', 'lg'] as const;

export function ButtonSection() {
  return (
    <GallerySection
      id="button"
      title="Button"
      description="button.tsx — variants (incl. nav), 9 sizes (icon-xs through icon-md, compact, and the 44px touch size), responsiveTouch, align, pill shape, disabled at 60% opacity, and asChild Slot."
    >
      <div className="flex flex-wrap items-center gap-2">
        {BUTTON_VARIANTS.map((variant) => (
          <Button key={variant} type="button" variant={variant}>
            {variant}
          </Button>
        ))}
        <Button type="button" disabled>
          disabled
        </Button>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex w-56 flex-col gap-1 rounded-lg bg-sidebar p-1">
          <Button type="button" variant="nav" align="start" data-active>
            Nav active
          </Button>
          <Button type="button" variant="nav" align="start">
            Nav idle
          </Button>
        </div>
        <Button type="button" variant="outline" size="sm" responsiveTouch>
          sm responsiveTouch
        </Button>
        <Button type="button" variant="default" size="touch" responsiveTouch>
          touch, 44px always
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {BUTTON_SIZES.map((size) => (
          <Button key={size} type="button" variant="outline" size={size}>
            {`size=${size}`}
          </Button>
        ))}
        <span className="type-caption text-muted-foreground">icon / sm / xs / md</span>
        <Button type="button" variant="outline" size="icon" aria-label="Add item">
          <Plus size={15} aria-hidden="true" />
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Small action">
          <Sparkle size={14} aria-hidden="true" />
        </Button>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="Tiny action">
          <Sparkle size={12} aria-hidden="true" />
        </Button>
        <Button type="button" variant="ghost" size="icon-md" aria-label="Medium action">
          <Sparkle size={16} aria-hidden="true" />
        </Button>
        <Button type="button" variant="secondary" size="2xs">
          2xs
        </Button>
        <Button type="button" variant="default" size="touch">
          touch 44px
        </Button>
        <Button type="button" variant="outline" size="icon-touch" aria-label="Touch icon action">
          <Plus size={18} aria-hidden="true" />
        </Button>
        <Button type="button" variant="default" disabled>
          disabled primary
        </Button>
        <Button type="button" variant="default" loading>
          loading
        </Button>
        <Button type="button" variant="outline" size="compact">
          compact 26px
        </Button>
        <Button type="button" variant="secondary" shape="pill">
          pill shape
        </Button>
        <Button asChild variant="outline" size="sm">
          <a href="#button">asChild link</a>
        </Button>
      </div>
    </GallerySection>
  );
}
