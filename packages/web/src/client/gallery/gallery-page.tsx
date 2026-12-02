import { ArrowLeft, Check } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { SearchInput } from '@/components/search-input.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs.tsx';
import { ThemeControl } from '../theme/theme-control.tsx';
import { ComposedShowcase, ReusableComponentsShowcase } from './gallery-components.tsx';
import { FoundationsSection, PrimitivesShowcase } from './gallery-primitives.tsx';

type GalleryTab = 'all' | 'foundations' | 'primitives' | 'components' | 'composed';

export const GALLERY_PRIMITIVE_FILES = [
  'alert',
  'badge',
  'button',
  'card',
  'checkbox',
  'collapsible',
  'dialog',
  'dropdown-menu',
  'input',
  'label',
  'popover',
  'radio-group',
  'scroll-area',
  'select',
  'separator',
  'sheet',
  'skeleton',
  'switch',
  'tabs',
  'textarea',
  'toast',
  'tooltip',
] as const;

export const GALLERY_COMPONENT_FILES = [
  'choice-chips',
  'copy-button',
  'empty-state',
  'fact-list',
  'field',
  'icon-button',
  'option-item',
  'search-input',
  'segmented-control',
  'status-badge',
  'toast-provider',
] as const;

export function GalleryPage({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<GalleryTab>('all');
  const [filter, setFilter] = useState('');

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = 'UI Component Gallery · Dirijen';
    return () => {
      document.title = 'Dirijen';
    };
  }, []);

  const matches = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return (keywords: string) => query === '' || keywords.toLowerCase().includes(query);
  }, [filter]);

  return (
    <div data-slot="ui-gallery" className="flex min-h-dvh flex-col bg-background text-foreground">
      <a
        href="#gallery-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-(--z-toast) focus:rounded-md focus:border focus:border-border focus:bg-background focus:px-3 focus:py-1.5 focus:text-ui-sm focus:font-medium focus:text-foreground focus:shadow-raised focus:outline-none"
      >
        Skip to gallery content
      </a>
      <header className="sticky top-0 z-(--z-sticky) border-b border-border bg-background/95 backdrop-blur-xs">
        <div className="mx-auto flex min-h-12 w-full max-w-5xl flex-wrap items-center justify-between gap-2 px-3 py-1.5 compact:flex-nowrap compact:gap-3 compact:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2 compact:gap-2.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onBack}
              className="shrink-0 gap-1.5 touch-or-compact:min-h-8"
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span className="hidden wide:inline">Back to workspace</span>
              <span className="wide:hidden">Back</span>
            </Button>
            <h1 className="min-w-0 truncate text-ui-lg font-semibold">UI Component Gallery</h1>
            <Badge variant="success-subtle" size="sm" className="hidden gap-1 wide:inline-flex">
              <Check size={11} weight="bold" aria-hidden="true" />
              <span>
                {GALLERY_PRIMITIVE_FILES.length} primitives · {GALLERY_COMPONENT_FILES.length} shared · 100%
              </span>
            </Badge>
          </div>
          <div className="flex w-full shrink-0 items-center gap-1.5 compact:w-auto compact:gap-2">
            <SearchInput
              aria-label="Filter gallery"
              value={filter}
              onValueChange={setFilter}
              placeholder="Filter components…"
              clearLabel="Clear gallery filter"
              wrapperClassName="min-w-0 flex-1 compact:w-52 compact:flex-none"
              className="h-7.5 text-ui-xs"
            />
            <ThemeControl labelClassName="hidden wide:inline" />
          </div>
        </div>
      </header>

      <main
        id="gallery-main"
        tabIndex={-1}
        className="mx-auto w-full max-w-5xl flex-1 space-y-6 px-3 py-4 outline-none sm:px-4 sm:py-6"
      >
        <Tabs value={tab} onValueChange={(next) => setTab(next as GalleryTab)}>
          <TabsList className="flex-wrap">
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="foundations">Foundations</TabsTrigger>
            <TabsTrigger value="primitives">Primitives ({GALLERY_PRIMITIVE_FILES.length})</TabsTrigger>
            <TabsTrigger value="components">Reusable ({GALLERY_COMPONENT_FILES.length})</TabsTrigger>
            <TabsTrigger value="composed">Composed</TabsTrigger>
          </TabsList>

          <TabsContent value="all" className="space-y-6">
            <FoundationsSection />
            <PrimitivesShowcase matches={matches} />
            <ReusableComponentsShowcase matches={matches} />
            <ComposedShowcase matches={matches} />
          </TabsContent>

          <TabsContent value="foundations">
            <FoundationsSection />
          </TabsContent>

          <TabsContent value="primitives">
            <PrimitivesShowcase matches={matches} />
          </TabsContent>

          <TabsContent value="components">
            <ReusableComponentsShowcase matches={matches} />
          </TabsContent>

          <TabsContent value="composed">
            <ComposedShowcase matches={matches} />
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
