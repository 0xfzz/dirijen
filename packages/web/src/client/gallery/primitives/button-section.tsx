import { Button } from '@dirijen/web-sdk/ui';
import { Plus, Sparkle } from '@phosphor-icons/react';
import { GallerySection } from './shared.tsx';

const BUTTON_VARIANTS = ['default', 'secondary', 'outline', 'ghost', 'destructive', 'link'] as const;
const BUTTON_SIZES = ['2xs', 'xs', 'sm', 'default', 'lg'] as const;

export function ButtonSection() {
  return (
    <GallerySection
      id="button"
      title="Button"
      description="button.tsx — 6 variants, 8 sizes (including icon-xs/icon-md with coarse touch targets), pill shape, and asChild Slot."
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
