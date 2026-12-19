import { Badge, Kbd, SearchInput, Tabs, TabsContent, TabsList, TabsTrigger } from '@dirijen/web-sdk/ui';
import { Check } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StandalonePageTemplate } from '../templates/index.ts';
import { ThemeControl } from '../theme/theme-control.tsx';
import {
  COMPOSED_KEYWORDS,
  ComposedShowcase,
  REUSABLE_KEYWORDS,
  ReusableComponentsShowcase,
} from './gallery-components.tsx';
import {
  FOUNDATIONS_KEYWORDS,
  FoundationsSection,
  GalleryEmptyState,
  PRIMITIVES_KEYWORDS,
  PrimitivesShowcase,
} from './gallery-primitives.tsx';
import { TEMPLATES_KEYWORDS, TemplatesShowcase } from './gallery-templates.tsx';
import {
  HARNESS_MARKS_KEYWORDS,
  HarnessMarksSection,
  WORKSPACE_KEYWORDS,
  WorkspaceShowcase,
} from './gallery-workspace.tsx';

type GalleryTab =
  | 'all'
  | 'foundations'
  | 'primitives'
  | 'components'
  | 'composed'
  | 'templates'
  | 'workspace';

export const GALLERY_PRIMITIVE_FILES = [
  'agent-avatar',
  'alert',
  'badge',
  'button',
  'card',
  'checkbox',
  'collapsible',
  'dialog',
  'dirijen-mark',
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

  const matchesFoundations = matches(FOUNDATIONS_KEYWORDS);
  const matchesHarnessMarks = matches(HARNESS_MARKS_KEYWORDS);
  const matchesAnyAll =
    matchesFoundations ||
    matches(PRIMITIVES_KEYWORDS) ||
    matches(REUSABLE_KEYWORDS) ||
    matches(COMPOSED_KEYWORDS) ||
    matches(TEMPLATES_KEYWORDS) ||
    matches(WORKSPACE_KEYWORDS);

  return (
    <StandalonePageTemplate
      slot="ui-gallery"
      title="UI Component Gallery"
      onBack={onBack}
      backLabel="Back to workspace"
      backShortLabel="Back"
      stickyHeader
      maxWidth="5xl"
      mainId="gallery-main"
      skipLabel="Skip to gallery content"
      meta={
        <Badge variant="success-subtle" size="status" className="hidden gap-1 wide:inline-flex">
          <Check size={12} aria-hidden="true" />
          <span>
            {GALLERY_PRIMITIVE_FILES.length} primitives · {GALLERY_COMPONENT_FILES.length} shared ·{' '}
            {GALLERY_WORKSPACE_SECTIONS.length} workspace
          </span>
        </Badge>
      }
      actions={
        <>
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
        </>
      }
    >
      <Tabs value={tab} onValueChange={(next) => setTab(next as GalleryTab)}>
        <TabsList className="w-full flex-nowrap justify-start overflow-x-auto scrollbar-none scroll-fade-r compact:w-auto">
          <TabsTrigger value="all">All</TabsTrigger>
          <TabsTrigger value="foundations">Foundations</TabsTrigger>
          <TabsTrigger value="primitives">Primitives ({GALLERY_PRIMITIVE_FILES.length})</TabsTrigger>
          <TabsTrigger value="components">Reusable ({GALLERY_COMPONENT_FILES.length})</TabsTrigger>
          <TabsTrigger value="composed">Composed</TabsTrigger>
          <TabsTrigger value="templates">Templates</TabsTrigger>
          <TabsTrigger value="workspace">Workspace ({GALLERY_WORKSPACE_SECTIONS.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="all" className="space-y-6">
          {matchesAnyAll ? (
            <>
              {matchesFoundations ? <FoundationsSection /> : null}
              <PrimitivesShowcase
                matches={matches}
                query={filter}
                onClearFilter={() => setFilter('')}
                hideEmpty
              />
              <ReusableComponentsShowcase
                matches={matches}
                query={filter}
                onClearFilter={() => setFilter('')}
                hideEmpty
              />
              <ComposedShowcase
                matches={matches}
                query={filter}
                onClearFilter={() => setFilter('')}
                hideEmpty
              />
              <TemplatesShowcase
                matches={matches}
                query={filter}
                onClearFilter={() => setFilter('')}
                hideEmpty
              />
              <WorkspaceShowcase
                matches={matches}
                query={filter}
                onClearFilter={() => setFilter('')}
                hideEmpty
              />
            </>
          ) : (
            <GalleryEmptyState query={filter} onClear={() => setFilter('')} />
          )}
        </TabsContent>

        <TabsContent value="foundations" className="space-y-6">
          {matchesFoundations || matchesHarnessMarks ? (
            <>
              {matchesFoundations ? <FoundationsSection /> : null}
              {matchesHarnessMarks ? <HarnessMarksSection /> : null}
            </>
          ) : (
            <GalleryEmptyState query={filter} onClear={() => setFilter('')} />
          )}
        </TabsContent>

        <TabsContent value="primitives">
          <PrimitivesShowcase matches={matches} query={filter} onClearFilter={() => setFilter('')} />
        </TabsContent>

        <TabsContent value="components">
          <ReusableComponentsShowcase matches={matches} query={filter} onClearFilter={() => setFilter('')} />
        </TabsContent>

        <TabsContent value="composed">
          <ComposedShowcase matches={matches} query={filter} onClearFilter={() => setFilter('')} />
        </TabsContent>

        <TabsContent value="templates">
          <TemplatesShowcase matches={matches} query={filter} onClearFilter={() => setFilter('')} />
        </TabsContent>

        <TabsContent value="workspace">
          <WorkspaceShowcase matches={matches} query={filter} onClearFilter={() => setFilter('')} />
        </TabsContent>
      </Tabs>
    </StandalonePageTemplate>
  );
}
