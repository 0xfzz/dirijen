/**
 * Live workspace gallery coordinator.
 *
 * Mounts each showcase section from `gallery-workspace-sections.tsx` over a
 * declarative keyword registry so filter queries and empty states stay data-driven.
 */
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dirijen/web-sdk/ui';
import type { ReactNode } from 'react';
import { GALLERY_FILE_ENTRIES } from './gallery-fixtures.ts';
import {
  AttentionSection,
  ComposerSection,
  GalleryProviders,
  GalleryViewportFrame,
  HarnessMarksSection,
  HeadersSection,
  InspectorSectionPreview,
  OnboardingSection,
  SidebarSection,
} from './gallery-workspace-sections.tsx';

export { GalleryViewportFrame, HarnessMarksSection };

const WORKSPACE_SECTIONS: readonly {
  readonly id: string;
  readonly keywords: string;
  readonly render: () => ReactNode;
}[] = [
  {
    id: 'harness-brand-marks',
    keywords: 'harness brand glyph badge alpha beta gamma delta epsilon agent',
    render: () => <HarnessMarksSection />,
  },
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
    id: 'attention',
    keywords: 'attention permission question plan form auth trust limit generic feedback',
    render: () => <AttentionSection />,
  },
];

/** All live workspace surfaces under one deterministic provider stack. */
export function WorkspaceShowcase({
  matches,
  query = '',
  onClearFilter,
}: {
  matches: (text: string) => boolean;
  /** The current filter text, shown by the empty state. */
  query?: string;
  /** Clears the gallery filter; without it the empty state is informational only. */
  onClearFilter?: (() => void) | undefined;
}) {
  const visible = WORKSPACE_SECTIONS.filter((section) => matches(section.keywords));

  return (
    <GalleryProviders>
      {visible.length === 0 ? (
        <WorkspaceEmptyState query={query} onClear={onClearFilter} />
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
    <Card>
      <CardHeader>
        <CardTitle>No workspace components match</CardTitle>
        <CardDescription>{`Nothing in the live workspace gallery matches “${query}”.`}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={onClear === undefined}
          onClick={() => onClear?.()}
        >
          Clear filter
        </Button>
      </CardContent>
    </Card>
  );
}

/** Re-exported for the lint rule and gallery index: confirms GALLERY_FILE_ENTRIES is used. */
export const GALLERY_FIXTURE_FILE_COUNT = GALLERY_FILE_ENTRIES.length;
