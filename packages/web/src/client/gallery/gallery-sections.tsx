/**
 * Declarative gallery section registry.
 *
 * Tabs, filter keywords, and the combined All view all derive from
 * `GALLERY_SECTIONS`, so adding or reordering a section is one entry here.
 * Every section's `keywords` (including the harness brand marks) participates
 * in the All-tab matcher.
 */
import { Fragment, type ReactNode } from 'react';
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
  GALLERY_WORKSPACE_SECTIONS,
  HARNESS_MARKS_KEYWORDS,
  HarnessMarksSection,
  WORKSPACE_KEYWORDS,
  WorkspaceShowcase,
} from './gallery-workspace.tsx';

export const GALLERY_PRIMITIVE_FILES = [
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
  'motion',
  'popover',
  'radio-group',
  'scroll-area',
  'select',
  'separator',
  'sheet',
  'skeleton',
  'spinner',
  'svg-canvas',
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
  'inspector-context',
  'list-frame',
  'loading-state',
  'media-stage',
  'option-item',
  'pane-heading',
  'panel-header-bar',
  'schema-settings-form',
  'search-input',
  'segmented-control',
  'standalone-page-template',
  'status-badge',
  'toast-provider',
  'workbench-alert',
  'workbench-meta-bar',
  'workbench-toolbar',
] as const;

export { GALLERY_WORKSPACE_SECTIONS } from './gallery-workspace.tsx';

export type GallerySectionId =
  | 'all'
  | 'foundations'
  | 'primitives'
  | 'components'
  | 'composed'
  | 'templates'
  | 'workspace';

export interface GallerySectionRenderContext {
  readonly matches: (text: string) => boolean;
  readonly query: string;
  readonly onClearFilter: () => void;
  readonly hideEmpty?: boolean | undefined;
}

export interface GallerySectionSpec {
  readonly id: GallerySectionId;
  readonly label: string;
  readonly keywords: string;
  readonly count?: number;
  readonly contentClassName?: string;
  readonly render: (ctx: GallerySectionRenderContext) => ReactNode;
}

const CONTENT_SECTIONS: readonly GallerySectionSpec[] = [
  {
    id: 'foundations',
    label: 'Foundations',
    keywords: `${FOUNDATIONS_KEYWORDS} ${HARNESS_MARKS_KEYWORDS}`,
    contentClassName: 'space-y-6',
    render: ({ matches, query, onClearFilter, hideEmpty }) => {
      const showFoundations = matches(FOUNDATIONS_KEYWORDS);
      const showHarnessMarks = matches(HARNESS_MARKS_KEYWORDS);
      if (!showFoundations && !showHarnessMarks) {
        return hideEmpty === true ? null : <GalleryEmptyState query={query} onClear={onClearFilter} />;
      }
      return (
        <>
          {showFoundations ? <FoundationsSection /> : null}
          {showHarnessMarks ? <HarnessMarksSection /> : null}
        </>
      );
    },
  },
  {
    id: 'primitives',
    label: 'Primitives',
    keywords: PRIMITIVES_KEYWORDS,
    count: GALLERY_PRIMITIVE_FILES.length,
    render: ({ matches, query, onClearFilter, hideEmpty }) => (
      <PrimitivesShowcase
        matches={matches}
        query={query}
        onClearFilter={onClearFilter}
        hideEmpty={hideEmpty}
      />
    ),
  },
  {
    id: 'components',
    label: 'Reusable',
    keywords: REUSABLE_KEYWORDS,
    count: GALLERY_COMPONENT_FILES.length,
    render: ({ matches, query, onClearFilter, hideEmpty }) => (
      <ReusableComponentsShowcase
        matches={matches}
        query={query}
        onClearFilter={onClearFilter}
        hideEmpty={hideEmpty}
      />
    ),
  },
  {
    id: 'composed',
    label: 'Composed',
    keywords: COMPOSED_KEYWORDS,
    render: ({ matches, query, onClearFilter, hideEmpty }) => (
      <ComposedShowcase matches={matches} query={query} onClearFilter={onClearFilter} hideEmpty={hideEmpty} />
    ),
  },
  {
    id: 'templates',
    label: 'Templates',
    keywords: TEMPLATES_KEYWORDS,
    render: ({ matches, query, onClearFilter, hideEmpty }) => (
      <TemplatesShowcase
        matches={matches}
        query={query}
        onClearFilter={onClearFilter}
        hideEmpty={hideEmpty}
      />
    ),
  },
  {
    id: 'workspace',
    label: 'Workspace',
    keywords: WORKSPACE_KEYWORDS,
    count: GALLERY_WORKSPACE_SECTIONS.length,
    render: ({ matches, query, onClearFilter, hideEmpty }) => (
      <WorkspaceShowcase
        matches={matches}
        query={query}
        onClearFilter={onClearFilter}
        hideEmpty={hideEmpty}
      />
    ),
  },
];

export const GALLERY_SECTIONS: readonly GallerySectionSpec[] = [
  {
    id: 'all',
    label: 'All',
    keywords: CONTENT_SECTIONS.map((section) => section.keywords).join(' '),
    contentClassName: 'space-y-6',
    render: ({ matches, query, onClearFilter, hideEmpty }) => {
      const visible = CONTENT_SECTIONS.filter((section) => matches(section.keywords));
      if (visible.length === 0) {
        return hideEmpty === true ? null : <GalleryEmptyState query={query} onClear={onClearFilter} />;
      }
      return (
        <>
          {visible.map((section) => (
            <Fragment key={section.id}>
              {section.render({ matches, query, onClearFilter, hideEmpty: true })}
            </Fragment>
          ))}
        </>
      );
    },
  },
  ...CONTENT_SECTIONS,
];

export function gallerySectionById(id: string): GallerySectionSpec | undefined {
  return GALLERY_SECTIONS.find((section) => section.id === id);
}

/** Tab label including its registered count, when the section declares one. */
export function gallerySectionMatchesKeywords(section: GallerySectionSpec, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle === '' || section.keywords.toLowerCase().includes(needle);
}
