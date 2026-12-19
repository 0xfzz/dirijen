import {
  Badge,
  Button,
  Kbd,
  SearchInput,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@dirijen/web-sdk/ui';
import { ArrowLeft, Check } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ThemeControl } from '../theme/theme-control.tsx';
import { ComposedShowcase, ReusableComponentsShowcase } from './gallery-components.tsx';
import { FoundationsSection, PrimitivesShowcase } from './gallery-primitives.tsx';
import { HarnessMarksSection, WorkspaceShowcase } from './gallery-workspace.tsx';

type GalleryTab = 'all' | 'foundations' | 'primitives' | 'components' | 'composed' | 'workspace';

export const GALLERY_PRIMITIVE_FILES = [
  'agent-avatar',
  'alert',
  'badge',
  'button',
  'card',
  'checkbox',
  'collapsible',
  'dialog',
  'dropdown-menu',
  'input',
  'kbd',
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
  'attachment-strip',
  'choice-chips',
  'copy-button',
  'empty-state',
  'fact-list',
  'field',
  'folder-browser',
  'icon-button',
  'option-item',
  'schema-settings-form',
  'search-input',
  'segmented-control',
  'status-badge',
  'toast-provider',
] as const;

export const GALLERY_WORKSPACE_SECTIONS = [
  'harness-brand-marks',
  'composer',
  'onboarding',
  'sidebar',
  'headers',
  'inspector',
  'attention',
  'coordination',
] as const;

export function GalleryPage({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<GalleryTab>('all');
  const [filter, setFilter] = useState('');
  // A ref, not `document.getElementById`: the gallery owns this input, so it should
  // never depend on a global lookup that silently returns null when it re-renders.
  const filterRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = 'UI Component Gallery · Dirijen';
    return () => {
      document.title = 'Dirijen';
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const editable =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable === true;
      const modifier = event.metaKey || event.ctrlKey;

      const input = filterRef.current;
      if (modifier && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        input?.focus();
        input?.select();
        return;
      }
      if (event.key === '/' && !editable) {
        event.preventDefault();
        input?.focus();
        return;
      }
      if (event.key === 'Escape' && input !== null && document.activeElement === input) {
        event.preventDefault();
        if (filter !== '') setFilter('');
        else input.blur();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filter]);

  const matches = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return (keywords: string) => query === '' || keywords.toLowerCase().includes(query);
  }, [filter]);

  return (
    <div
      data-slot="ui-gallery"
      className="flex min-h-dvh flex-col bg-background pt-[env(safe-area-inset-top)] text-foreground"
    >
      <a
        href="#gallery-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-(--z-toast) focus:rounded-md focus:border focus:border-border focus:bg-background focus:px-3 focus:py-1.5 focus:text-ui-sm focus:font-medium focus:text-foreground focus:shadow-elev-2 focus:outline-none"
      >
        Skip to gallery content
      </a>
      <header className="sticky top-0 z-(--z-sticky) border-b border-border bg-background">
        <div className="mx-auto flex min-h-12 w-full max-w-5xl flex-wrap items-center justify-between gap-2 px-3 py-1.5 compact:flex-nowrap compact:gap-3 compact:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2 compact:gap-2.5">
            <Button type="button" variant="ghost" size="xs" onClick={onBack} className="shrink-0 gap-1.5">
              <ArrowLeft size={14} aria-hidden="true" />
              <span className="hidden wide:inline">Back to workspace</span>
              <span className="wide:hidden">Back</span>
            </Button>
            <h1 className="min-w-0 truncate text-ui-lg font-semibold">UI Component Gallery</h1>
            <Badge variant="success-subtle" size="status" className="hidden gap-1 wide:inline-flex">
              <Check size={12} aria-hidden="true" />
              <span>
                {GALLERY_PRIMITIVE_FILES.length} primitives · {GALLERY_COMPONENT_FILES.length} shared ·{' '}
                {GALLERY_WORKSPACE_SECTIONS.length} workspace
              </span>
            </Badge>
          </div>
          <div className="flex w-full shrink-0 items-center gap-1.5 compact:w-auto compact:gap-2">
            <SearchInput
              id="gallery-filter"
              ref={filterRef}
              aria-label="Filter gallery"
              value={filter}
              onValueChange={setFilter}
              placeholder="Filter components…"
              clearLabel="Clear gallery filter"
              wrapperClassName="min-w-0 flex-1 compact:w-52 compact:flex-none"
              className="h-7.5 compact:text-ui-xs touch-or-compact:h-9"
              trailingHint={<Kbd className="touch-or-compact:hidden">⌘K</Kbd>}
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
            <TabsTrigger value="workspace">Workspace ({GALLERY_WORKSPACE_SECTIONS.length})</TabsTrigger>
          </TabsList>

          <TabsContent value="all" className="space-y-6">
            <FoundationsSection />
            <PrimitivesShowcase matches={matches} query={filter} onClearFilter={() => setFilter('')} />
            <ReusableComponentsShowcase
              matches={matches}
              query={filter}
              onClearFilter={() => setFilter('')}
            />
            <ComposedShowcase matches={matches} query={filter} onClearFilter={() => setFilter('')} />
            <WorkspaceShowcase matches={matches} query={filter} onClearFilter={() => setFilter('')} />
          </TabsContent>

          <TabsContent value="foundations" className="space-y-6">
            <FoundationsSection />
            <HarnessMarksSection />
          </TabsContent>

          <TabsContent value="primitives">
            <PrimitivesShowcase matches={matches} query={filter} onClearFilter={() => setFilter('')} />
          </TabsContent>

          <TabsContent value="components">
            <ReusableComponentsShowcase
              matches={matches}
              query={filter}
              onClearFilter={() => setFilter('')}
            />
          </TabsContent>

          <TabsContent value="composed">
            <ComposedShowcase matches={matches} query={filter} onClearFilter={() => setFilter('')} />
          </TabsContent>

          <TabsContent value="workspace">
            <WorkspaceShowcase matches={matches} query={filter} onClearFilter={() => setFilter('')} />
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
