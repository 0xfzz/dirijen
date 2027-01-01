import {
  AttachmentStrip,
  type AttachmentStripItem,
  ChoiceChipGroup,
  CopyButton,
  EmptyState,
  FactList,
  Field,
  FolderBrowser,
  IconButton,
  Input,
  InspectorSection,
  Kbd,
  OptionListItem,
  SchemaSettingsForm,
  SearchInput,
  SegmentedControl,
  StatusBadge,
  StatusDot,
  StatusGlyph,
  sessionTone,
} from '@dirijen/web-sdk/ui';
import { FolderSimple, Plus, SlidersHorizontal, Sparkle, Terminal } from '@phosphor-icons/react';
import { useState } from 'react';
import { GALLERY_SCHEMA_FORM_ENTRIES, GalleryEmptyState, GallerySection } from './gallery-primitives.tsx';

export { COMPOSED_KEYWORDS, ComposedShowcase } from './components/composed-showcase.tsx';
export { DisplayShowcase } from './components/display-showcase.tsx';

const GALLERY_PREVIEW_SVG =
  'data:image/svg+xml;charset=utf-8,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 80 80%22><rect width=%2280%22 height=%2280%22 rx=%2212%22 fill=%22%23c7d2fe%22/><path d=%22M18 56 34 32l12 15 8-10 9 19z%22 fill=%22%234f46e5%22/><circle cx=%2258%22 cy=%2224%22 r=%226%22 fill=%22%23d97706%22/></svg>';

const SAMPLE_ATTACHMENTS: readonly AttachmentStripItem[] = [
  {
    key: 'att_img',
    name: 'architecture-diagram.svg',
    mediaType: 'image/svg+xml',
    size: 48200,
    previewUrl: GALLERY_PREVIEW_SVG,
  },
  { key: 'att_pdf', name: 'design-spec.pdf', mediaType: 'application/pdf', size: 245760 },
  { key: 'att_ts', name: 'client-state.ts', mediaType: 'text/typescript', size: 14320 },
  { key: 'att_uploading', name: 'gallery-states.png', mediaType: 'image/png', size: 91820, uploading: true },
  {
    key: 'att_error',
    name: 'broken-export.zip',
    mediaType: 'application/zip',
    size: 4096,
    error: 'Upload rejected: unsupported archive',
  },
];

export const REUSABLE_KEYWORDS = [
  'field icon button copy search segmented choice chips option list',
  'schema settings form generated json-schema',
  'attachment strip image file preview lightbox',
  'folder browser directory git worktree picker',
  'status badge dot empty state fact list inspector section',
].join(' ');

function SearchSurfaceExamples({
  value,
  onValueChange,
}: {
  readonly value: string;
  readonly onValueChange: (next: string) => void;
}) {
  return (
    <>
      <SearchInput
        value={value}
        onValueChange={onValueChange}
        aria-label="Subtle surface search"
        placeholder="surface=subtle (default)"
        size="default"
      />
      <div className="rounded-lg bg-sidebar p-2">
        <SearchInput
          value={value}
          onValueChange={onValueChange}
          aria-label="Control surface search"
          placeholder="surface=control, size=xs"
          surface="control"
          size="xs"
        />
      </div>
    </>
  );
}

function TouchDensityChips({
  selectedId,
  onSelect,
}: {
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
}) {
  return (
    <ChoiceChipGroup
      density="touch"
      aria-label="Touch density chips"
      selectedId={selectedId}
      onSelect={onSelect}
      items={[
        { id: 'alpha', label: 'Touch Alpha' },
        { id: 'beta', label: 'Touch Beta' },
      ]}
    />
  );
}

export function ReusableComponentsShowcase({
  matches,
  query = '',
  onClearFilter,
  hideEmpty = false,
}: {
  matches: (text: string) => boolean;
  query?: string | undefined;
  onClearFilter?: (() => void) | undefined;
  hideEmpty?: boolean | undefined;
}) {
  const [search, setSearch] = useState('');
  const [segment, setSegment] = useState<'all' | 'active' | 'archived'>('all');
  const [chip, setChip] = useState('alpha');
  const [optionId, setOptionId] = useState('alpha-model-1');
  const [pickedFolders, setPickedFolders] = useState<string[]>(['/home/user/projects/api']);
  const hasMatch =
    matches('field icon button copy search segmented choice chips option list') ||
    matches('schema settings form generated json-schema') ||
    matches('attachment strip image file preview lightbox') ||
    matches('folder browser directory git worktree picker') ||
    matches('status badge dot empty state fact list inspector section');
  if (!hasMatch) {
    return hideEmpty ? null : <GalleryEmptyState query={query} onClear={onClearFilter} />;
  }

  return (
    <div className="space-y-4">
      {matches('field icon button copy search segmented choice chips option list') ? (
        <GallerySection
          id="reusable-controls"
          title="Reusable Host Controls"
          description="Shared components built strictly from shadcn primitives: Field, IconButton, CopyButton, SearchInput, SegmentedControl, ChoiceChipGroup, OptionListItem."
        >
          <div className="grid gap-4 [&>*]:min-w-0 sm:grid-cols-2">
            <div className="space-y-3">
              <Field
                label="Project path (Field with hint)"
                hint="Automatically injected id and aria-describedby."
              >
                <Input defaultValue="/home/user/projects/dirijen" />
              </Field>
              <Field
                label="Validated required field (Field with hint & error)"
                required
                hint="Format: /workspace/<project-name>"
                error="Directory must exist on disk."
              >
                <Input defaultValue="/missing/dir" />
              </Field>
              <SearchInput
                aria-label="Gallery demo search"
                value={search}
                onValueChange={setSearch}
                placeholder="Search items…"
                trailingHint={<Kbd className="touch-or-compact:hidden">⌘K</Kbd>}
              />
              <SearchSurfaceExamples value={search} onValueChange={setSearch} />
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <IconButton label="Ghost icon action" variant="ghost">
                  <Sparkle size={15} aria-hidden="true" />
                </IconButton>
                <IconButton label="Outline icon action" variant="outline">
                  <Plus size={15} aria-hidden="true" />
                </IconButton>
                <IconButton label="Secondary icon action" variant="secondary" size="icon-sm">
                  <Terminal size={14} aria-hidden="true" />
                </IconButton>
                <IconButton label="Extra small icon action" variant="ghost" size="icon-xs">
                  <Plus size={12} aria-hidden="true" />
                </IconButton>
                <IconButton label="Medium icon action" variant="ghost" size="icon-md">
                  <Plus size={16} aria-hidden="true" />
                </IconButton>
                <CopyButton text="bun run lint:ui" label="Copy lint command" toastMessage="Copied command" />
              </div>

              <SegmentedControl
                aria-label="Segmented preview"
                value={segment}
                onValueChange={setSegment}
                options={[
                  { value: 'all', label: 'All (12)' },
                  { value: 'active', label: 'Active (9)' },
                  { value: 'archived', label: 'Archived (3)' },
                ]}
              />

              {/* Long labels must ellipsize inside the pill instead of spilling. */}
              <SegmentedControl
                fullWidth
                aria-label="Segmented long label"
                value={segment}
                onValueChange={setSegment}
                options={[
                  { value: 'all', label: 'All (12)' },
                  { value: 'active', label: 'Quarterly_revenue_forecast_2026_final_v3.xlsx' },
                ]}
              />

              <ChoiceChipGroup
                aria-label="Assistant chips"
                selectedId={chip}
                onSelect={setChip}
                showCheckWhenSelected
                items={[
                  { id: 'alpha', label: 'Alpha', badge: 'T1' },
                  { id: 'beta', label: 'Beta', badge: 'T1' },
                  { id: 'repo', label: 'repo', icon: <FolderSimple size={11} aria-hidden="true" /> },
                ]}
              />
              <TouchDensityChips selectedId={chip} onSelect={setChip} />
              <ChoiceChipGroup
                tone="outline"
                aria-label="Outline chips"
                selectedId={chip}
                onSelect={setChip}
                items={[
                  { id: 'alpha', label: 'Outline Alpha' },
                  { id: 'beta', label: 'Outline Beta' },
                ]}
              />

              <div className="rounded-lg border border-border p-1">
                <OptionListItem
                  label="Alpha Model 1"
                  description="alpha-model-1"
                  descriptionMono
                  selected={optionId === 'alpha-model-1'}
                  onClick={() => setOptionId('alpha-model-1')}
                />
                <OptionListItem
                  label="Alpha Model 2"
                  description="alpha-model-2"
                  descriptionMono
                  selected={optionId === 'alpha-model-2'}
                  onClick={() => setOptionId('alpha-model-2')}
                />
              </div>
            </div>
          </div>
        </GallerySection>
      ) : null}

      {matches('schema settings form generated json-schema') ? (
        <GallerySection
          id="schema-settings-form"
          title="SchemaSettingsForm"
          description="schema-settings-form.tsx — the one JSON-schema settings form shared by plugin and harness rows (string, number, integer, boolean, and enum fields)."
        >
          <div className="max-w-xl">
            <SchemaSettingsForm
              entityId="gallery-schema-form"
              entries={GALLERY_SCHEMA_FORM_ENTRIES}
              requiredKeys={['binary']}
              currentSettings={{ binary: '/opt/my-agent', extraArgs: ['--fast'] }}
              touchedSettings={{}}
              attempted={false}
              saving={false}
              saved={false}
              onSave={async () => undefined}
              onSettingChange={() => undefined}
              onSettingTouch={() => undefined}
            />
          </div>
        </GallerySection>
      ) : null}

      {matches('attachment strip image file preview lightbox') ? (
        <GallerySection
          id="attachments"
          title="AttachmentStrip"
          description="attachment-strip.tsx — image thumbnails with lightbox preview and non-image file pills."
        >
          <div className="space-y-4">
            <AttachmentStrip variant="composer" items={SAMPLE_ATTACHMENTS} onRemove={() => {}} />
            <AttachmentStrip variant="transcript" align="end" items={SAMPLE_ATTACHMENTS} />
          </div>
        </GallerySection>
      ) : null}

      {matches('folder browser directory git worktree picker') ? (
        <GallerySection
          id="folder-browser"
          title="FolderBrowser"
          description="folder-browser.tsx — directory navigation with git repo & linked worktree indicators."
        >
          <FolderBrowser
            initialPath="/home/user/projects"
            selectedPaths={pickedFolders}
            onSelect={(path) => setPickedFolders((prev) => (prev.includes(path) ? prev : [...prev, path]))}
            loadDirs={async (target = '/home/user/projects') => ({
              path: target,
              parent: '/home/user',
              home: '/home/user',
              entries: [
                { name: 'api', path: '/home/user/projects/api', isGitRepo: true, isWorktree: false },
                {
                  name: 'api--feat-auth',
                  path: '/home/user/projects/api--feat-auth',
                  isGitRepo: true,
                  isWorktree: true,
                },
                { name: 'web', path: '/home/user/projects/web', isGitRepo: true, isWorktree: false },
                { name: 'docs', path: '/home/user/projects/docs', isGitRepo: false, isWorktree: false },
              ],
            })}
          />
        </GallerySection>
      ) : null}

      {matches('status badge dot empty state fact list inspector section') ? (
        <GallerySection
          id="status-display"
          title="StatusBadge, StatusDot, FactList, InspectorSection & EmptyState"
          description="status-badge.tsx, fact-list.tsx, and empty-state.tsx — including pending glyph and dot sizes."
        >
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="neutral">Idle</StatusBadge>
            <StatusBadge tone={sessionTone('working')} pulse>
              Working
            </StatusBadge>
            <StatusBadge tone="success">Connected</StatusBadge>
            <StatusBadge tone={sessionTone('blocked')} pulse>
              Waiting
            </StatusBadge>
            <StatusBadge tone={sessionTone('errored')}>Errored</StatusBadge>
            <StatusBadge tone="pending" size="sm">
              Queued
            </StatusBadge>
            <StatusBadge tone="success" size="xs">
              Connected
            </StatusBadge>
            <StatusBadge tone="neutral" size="sm" icon={<Sparkle size={11} aria-hidden="true" />}>
              Custom icon
            </StatusBadge>
            <StatusGlyph tone="pending" />
            <StatusDot tone="info" pulse />
            <StatusDot tone="success" size="xs" />
            <StatusDot tone="warning" size="sm" />
            <span className="inline-flex items-center gap-1.5 text-ui-xs text-foreground">
              <StatusDot tone="success" size="label" />
              Label size 7px
            </span>
          </div>

          <div className="max-w-xl">
            <InspectorSection title="Session facts">
              <FactList
                items={[
                  { label: 'Adapter', value: 'alpha' },
                  { label: 'Model', value: 'alpha-model-1' },
                  { label: 'Folder', value: '/home/user/projects/dirijen', copyable: true },
                  { label: 'State', value: 'Idle', mono: false },
                ]}
              />
            </InspectorSection>
          </div>

          <div className="grid gap-4 [&>*]:min-w-0 sm:grid-cols-2">
            <div className="rounded-lg border border-border">
              <EmptyState
                icon={<SlidersHorizontal size={18} aria-hidden="true" />}
                title="Nothing here yet"
                hint="Default variant: plain surface, proportional title, one clear action."
              />
            </div>
            <div className="rounded-lg border border-border">
              <EmptyState
                variant="list"
                title='No matches for "auth"'
                hint="List variant: quiet source-list row for narrow rails and filters."
              />
            </div>
            <div className="rounded-lg border border-border bg-background">
              <EmptyState
                variant="watermark"
                icon={<SlidersHorizontal size={28} aria-hidden="true" />}
                title="Select a file to preview"
                shortcuts={[{ label: 'Mention lines in chat', keys: ['@'] }]}
              />
            </div>
            <div className="flex items-center justify-center rounded-lg border border-border p-3">
              <EmptyState
                variant="sheet"
                icon={<SlidersHorizontal size={32} aria-hidden="true" />}
                title="notes.md"
                titleMono
                hint="Sheet variant: hairline pedestal for files and first-run setup."
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground">
            <span className="font-medium">Shortcuts:</span>
            <Kbd>@</Kbd>
            <span>mention file</span>
            <Kbd>⌘K</Kbd>
            <span>search</span>
            <Kbd>⇧Tab</Kbd>
            <span>cycle mode</span>
          </div>
        </GallerySection>
      ) : null}
    </div>
  );
}
