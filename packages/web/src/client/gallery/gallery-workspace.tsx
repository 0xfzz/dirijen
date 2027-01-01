/**
 * Live workspace gallery coordinator.
 *
 * Mounts each showcase section from `gallery-workspace-sections.tsx` over a
 * declarative keyword registry so filter queries and empty states stay data-driven.
 */
import type { ReactNode } from 'react';
import { GALLERY_FILE_ENTRIES } from './gallery-fixtures.ts';
import { GalleryEmptyState } from './gallery-primitives.tsx';
import {
  AttentionInboxGallerySection,
  AttentionSection,
  ComposerSection,
  CoordinationSection,
  GalleryProviders,
  GalleryViewportFrame,
  HarnessMarksSection,
  HeadersSection,
  InspectorPanelsSection,
  InspectorSectionPreview,
  OnboardingSection,
  OpenUiSection,
  PagesSection,
  PluginsSection,
  SettingsPanesSection,
  SidebarSection,
  TranscriptMotionSection,
} from './gallery-workspace-sections.tsx';

export { GalleryViewportFrame, HarnessMarksSection };

export const HARNESS_MARKS_KEYWORDS = 'harness brand glyph badge alpha beta gamma delta epsilon agent';

export const WORKSPACE_SECTIONS: readonly {
  readonly id: string;
  readonly keywords: string;
  readonly render: () => ReactNode;
}[] = [
  {
    id: 'composer',
    keywords: 'composer references context meter autocomplete past prompts queue steer stop',
    render: () => <ComposerSection />,
  },
  {
    id: 'onboarding',
    keywords: 'onboarding new session target selectors assistant model mode pill empty',
    render: () => <OnboardingSection />,
  },
  {
    id: 'sidebar',
    keywords: 'sidebar workspace group session row pane template preview drag',
    render: () => <SidebarSection />,
  },
  {
    id: 'headers',
    keywords: 'thread header split pane bar git context panel launcher conversation actions',
    render: () => <HeadersSection />,
  },
  {
    id: 'inspector',
    keywords: 'inspector detail overview file browser git diff plugin harness settings card',
    render: () => <InspectorSectionPreview />,
  },
  {
    id: 'inspector-panels',
    keywords: 'inspector panels agents logs files changes loading error empty dialog cancel close run',
    render: () => <InspectorPanelsSection />,
  },
  {
    id: 'settings',
    keywords: 'settings general appearance harnesses agent catalog policy recall plugins shortcuts openui',
    render: () => <SettingsPanesSection />,
  },
  {
    id: 'openui',
    keywords: 'openui transcript fence rendered streaming fallback source interactive card metric',
    render: () => <OpenUiSection />,
  },
  {
    id: 'transcript-motion',
    keywords:
      'transcript motion animation shimmer thinking tool call streaming markdown live appear fade glide',
    render: () => <TranscriptMotionSection />,
  },
  {
    id: 'pages',
    keywords: 'pages sign in login command palette install listing markdown csv unsupported preview phone',
    render: () => <PagesSection />,
  },
  {
    id: 'attention',
    keywords: 'attention permission question plan form auth trust limit generic feedback',
    render: () => <AttentionSection />,
  },
  {
    id: 'attention-inbox',
    keywords: 'attention inbox needs you waiting blocked notifications',
    render: () => <AttentionInboxGallerySection />,
  },
  {
    id: 'coordination',
    keywords: 'coordination agents run roster participant delegation handoff frontier',
    render: () => <CoordinationSection />,
  },
  {
    id: 'plugins',
    keywords: 'plugins agent access auto mention mode claim job read write',
    render: () => <PluginsSection />,
  },
];

export const GALLERY_WORKSPACE_SECTIONS = WORKSPACE_SECTIONS.map((section) => section.id);
export const WORKSPACE_KEYWORDS = WORKSPACE_SECTIONS.map((section) => section.keywords).join(' ');

/** All live workspace surfaces under one deterministic provider stack. */
export function WorkspaceShowcase({
  matches,
  query = '',
  onClearFilter,
  hideEmpty = false,
}: {
  matches: (text: string) => boolean;
  /** The current filter text, shown by the empty state. */
  query?: string;
  /** Clears the gallery filter; without it the empty state is informational only. */
  onClearFilter?: (() => void) | undefined;
  hideEmpty?: boolean | undefined;
}) {
  const visible = WORKSPACE_SECTIONS.filter((section) => matches(section.keywords));

  return (
    <GalleryProviders>
      {visible.length === 0 ? (
        hideEmpty ? null : (
          <WorkspaceEmptyState query={query} onClear={onClearFilter} />
        )
      ) : (
        <div className="space-y-4">
          {visible.map((section) => (
            <div key={section.id} data-gallery-section={section.id}>
              {section.render()}
            </div>
          ))}
        </div>
      )}
    </GalleryProviders>
  );
}

/** Empty explorer state used when no workspace section matches the filter. */
export function WorkspaceEmptyState({
  query,
  onClear,
}: {
  query: string;
  onClear?: (() => void) | undefined;
}) {
  return (
    <GalleryEmptyState
      query={query}
      onClear={onClear}
      hint="Nothing in the live workspace gallery matches this filter."
    />
  );
}

/** Re-exported for the lint rule and gallery index: confirms GALLERY_FILE_ENTRIES is used. */
export const GALLERY_FIXTURE_FILE_COUNT = GALLERY_FILE_ENTRIES.length;
