import type { AttentionRequest, Block } from '@dirijen/web-sdk';
import type { DisplayInput, DisplayUnit } from '@dirijen/web-sdk/display';
import { createDisplayAdapter } from '@dirijen/web-sdk/display';
import {
  AttachmentStrip,
  type AttachmentStripItem,
  Badge,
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
import { gatesFor } from '../attention/capabilities.ts';
import { FeedbackBanner } from '../attention/feedback-banner.tsx';
import { PermissionCard } from '../attention/permission-card.tsx';
import { QuestionCard } from '../attention/question-card.tsx';
import { DisplayAdapterProvider, DisplayTarget, defaultDisplayAdapter } from '../display/adapter.tsx';
import { DisplayRenderer } from '../display/renderer.tsx';
import { BlockView } from '../transcript/block-view.tsx';
import { GALLERY_SCHEMA_FORM_ENTRIES, GalleryEmptyState, GallerySection } from './gallery-primitives.tsx';

const SAMPLE_BLOCKS: ReadonlyArray<{ id: string; block: Block }> = [
  {
    id: 'turn-user',
    block: { type: 'text', text: 'Inspecting **UI primitives** across light and dark surfaces.' },
  },
  {
    id: 'thinking-complete',
    block: {
      type: 'thinking',
      text: 'Completed: checked reusable components and dark-mode contrast parity.',
    },
  },
  { id: 'thinking-streaming', block: { type: 'thinking', text: 'Mapping the remaining transcript states…' } },
  {
    id: 'tool-pending',
    block: {
      type: 'tool_call',
      id: 'tc_pending',
      name: 'Bash',
      kind: 'execute',
      status: 'pending',
      title: 'Execute: bun run test',
      input: { command: 'bun run test' },
    },
  },
  {
    id: 'tool-running',
    block: {
      type: 'tool_call',
      id: 'tc_running',
      name: 'Grep',
      kind: 'search',
      status: 'in_progress',
      title: 'Search: **/*.tsx',
      input: { pattern: 'workspace', glob: '**/*.tsx' },
    },
  },
  {
    id: 'tool-read',
    block: {
      type: 'tool_call',
      id: 'tc_read',
      name: 'Read',
      kind: 'read',
      status: 'ok',
      title: 'Read packages/web/components.json',
      input: { path: 'packages/web/components.json' },
      result: { style: 'new-york', iconLibrary: 'phosphor' },
    },
  },
  {
    id: 'tool-edit',
    block: {
      type: 'tool_call',
      id: 'tc_edit',
      name: 'Edit',
      kind: 'edit',
      status: 'ok',
      title: 'Edit transcript/diff-block.tsx (+4 -2)',
      input: {
        file_path: 'src/client/transcript/diff-block.tsx',
        old_string: 'const label = "plain";',
        new_string: 'const label = "highlighted";',
      },
    },
  },
  {
    id: 'tool-write',
    block: {
      type: 'tool_call',
      id: 'tc_write',
      name: 'Write',
      kind: 'edit',
      status: 'ok',
      title: 'Write transcript/highlight.ts (+8)',
      input: {
        file_path: 'src/client/transcript/highlight.ts',
        content: 'export const highlight = () => {};',
      },
    },
  },
  {
    id: 'tool-delete',
    block: {
      type: 'tool_call',
      id: 'tc_delete',
      name: 'Delete',
      kind: 'delete',
      status: 'ok',
      title: 'Delete legacy/gallery-mock.tsx',
      input: { path: 'src/client/gallery/legacy/gallery-mock.tsx' },
    },
  },
  {
    id: 'tool-declined',
    block: {
      type: 'tool_call',
      id: 'tc_declined',
      name: 'Bash',
      kind: 'execute',
      status: 'declined',
      title: 'Execute: rm -rf /tmp/gallery-cache',
      input: { command: 'rm -rf /tmp/gallery-cache' },
    },
  },
  {
    id: 'tool-failed',
    block: {
      type: 'tool_call',
      id: 'tc_failed',
      name: 'Bash',
      kind: 'execute',
      status: 'failed',
      title: 'Execute: bun run lint:ui',
      input: { command: 'bun run lint:ui' },
      result: { error: { code: 'E_SAMPLE', message: 'Coverage violation: WorkspacePaneBar' } },
    },
  },
  {
    id: 'diff',
    block: {
      type: 'diff',
      path: 'src/client/components/copy-button.tsx',
      change: 'edit',
      unified:
        '@@ -1,3 +1,4 @@\n import { Check } from "@phosphor-icons/react";\n-export function CopyButton() { return null; }\n+export function CopyButton({ text }: { text: string }) {\n+  return text;\n+}',
    },
  },
  {
    id: 'plan',
    block: {
      type: 'plan',
      steps: [
        { title: 'Consolidate SearchInput and CopyButton', status: 'completed' },
        { title: 'Verify 100% gallery coverage', status: 'in_progress' },
        { title: 'Publish gallery viewport frames', status: 'pending' },
      ],
    },
  },
  {
    id: 'task-running',
    block: {
      type: 'task',
      taskId: 'tsk_running',
      title: 'Watching test runner',
      status: 'running',
      output: '12 passing…',
    },
  },
  {
    id: 'task-ok',
    block: {
      type: 'task',
      taskId: 'tsk_ok',
      title: 'Run shadcn lint check',
      status: 'ok',
      output: '100% coverage',
    },
  },
  {
    id: 'task-cancelled',
    block: { type: 'task', taskId: 'tsk_cancelled', title: 'Long-running monitor', status: 'cancelled' },
  },
  {
    id: 'task-failed',
    block: {
      type: 'task',
      taskId: 'tsk_failed',
      title: 'Run responsive E2E',
      status: 'failed',
      output: 'Timed out waiting for sheet drawer',
    },
  },
  {
    id: 'subagent-running',
    block: { type: 'subagent', agentId: 'sub_running', title: 'Primitive audit', status: 'running' },
  },
  {
    id: 'subagent-ok',
    block: { type: 'subagent', agentId: 'sub_ok', title: 'Workspace audit', status: 'ok' },
  },
  {
    id: 'subagent-failed',
    block: { type: 'subagent', agentId: 'sub_failed', title: 'Broken audit', status: 'failed' },
  },
  {
    id: 'compaction',
    block: { type: 'compaction', status: 'completed', tokensBefore: 64000, tokensAfter: 18500 },
  },
  { id: 'notice', block: { type: 'notice', level: 'warning', message: 'Context at 82% of window.' } },
  { id: 'retry', block: { type: 'retry', attempt: 1, willRetry: true, reason: 'Temporary rate limit' } },
  {
    id: 'error',
    block: {
      type: 'error',
      message: 'Sample error block rendering',
      code: 'E_SAMPLE',
      failureClass: 'rate_limit',
    },
  },
  { id: 'usage', block: { type: 'usage', inputTokens: 1200, outputTokens: 450, costUsd: 0.0042 } },
];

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

const SAMPLE_GATES = gatesFor(undefined);

const SAMPLE_PERMISSION: AttentionRequest = {
  id: 'att_perm',
  sessionId: 'ses_gallery',
  generation: 1,
  kind: 'permission',
  title: 'Run test suite?',
  detail: 'Runs the web package tests before continuing.',
  meta: { command: 'npm --prefix packages/web test', tool: 'bash' },
  canDefer: false,
  options: [
    { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
    { id: 'allow_session', label: 'Allow session', kind: 'allow_session' },
    { id: 'deny', label: 'Deny', kind: 'reject_once' },
  ],
  createdAt: Date.now(),
};

const SAMPLE_QUESTION: AttentionRequest = {
  id: 'att_q',
  sessionId: 'ses_gallery',
  generation: 1,
  kind: 'question',
  title: 'Confirm style preset',
  canDefer: false,
  questions: [
    {
      id: 'preset',
      header: 'Design system',
      prompt: 'Which shadcn style preset should this workspace enforce?',
      options: [
        { id: 'new-york', label: 'New York', detail: 'Crisp borders and compact rhythm' },
        { id: 'default', label: 'Default', detail: 'Slightly looser spacing' },
      ],
    },
  ],
  createdAt: Date.now(),
};

/**
 * A single `DisplayUnit` exercising every `DisplayNode` variant, so the gallery
 * proves the renderer maps each one to a themed primitive.
 */
const SAMPLE_DISPLAY_UNIT: DisplayUnit = {
  id: 'gallery:display',
  sourcePluginId: 'gallery',
  title: 'Unified Display Unit',
  subtitle: 'Every declarative DisplayNode rendered with SDK ui primitives.',
  badge: { label: 'DisplayRenderer', tone: 'info' },
  collapsible: { defaultOpen: true, summary: 'Declarative body (collapsible)' },
  body: [
    { type: 'text', text: 'Plain text node — escaped React children, never innerHTML.' },
    { type: 'text', text: 'const answer = 42;', mono: true },
    {
      type: 'markdown',
      content: 'Markdown node with **bold**, `code`, and a [link](https://example.com).',
    },
    {
      type: 'code',
      code: 'export function greet(name: string): string {\n  return ["Hello", name].join(", ");\n}',
      language: 'ts',
      filename: 'greet.ts',
    },
    { type: 'diff', patch: '@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;', path: 'src/value.ts' },
    {
      type: 'facts',
      items: [
        { label: 'Adapter', value: 'alpha' },
        { label: 'Context window', value: '128k', mono: true },
      ],
    },
    {
      type: 'table',
      columns: ['Kind', 'Count'],
      rows: [
        ['text', '3'],
        ['tool_call', '1'],
      ],
    },
    { type: 'status', label: 'Streaming', tone: 'info', pulse: true },
    {
      type: 'card',
      title: 'Nested card node',
      description: 'Card children are rendered recursively.',
      children: [{ type: 'text', text: 'Card body content.' }],
    },
    {
      type: 'group',
      direction: 'row',
      gap: 'sm',
      children: [
        { type: 'status', label: 'ok', tone: 'success' },
        { type: 'status', label: 'warn', tone: 'warning' },
      ],
    },
    {
      type: 'media',
      kind: 'image',
      name: 'pixel.png',
      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    },
    { type: 'custom', render: () => <Badge variant="outline">custom node (plugin React)</Badge> },
  ],
  actions: [
    { id: 'primary', label: 'Primary action', kind: 'primary' },
    { id: 'danger', label: 'Danger action', kind: 'danger' },
  ],
};

/** A synthetic input no built-in translator claims, so a plugin translator runs. */
const SAMPLE_PLUGIN_INPUT: DisplayInput = {
  id: 'gallery:plugin',
  domain: 'plugin.gallery',
  kind: 'demo',
  surface: 'transcript',
  payload: undefined,
  context: { compact: false },
};

/** The default chain plus a plugin translator at priority 100 that runs first. */
const galleryDisplayAdapter = createDisplayAdapter([
  ...defaultDisplayAdapter.translators,
  {
    id: 'gallery:plugin-translator',
    pluginId: 'gallery-plugin',
    priority: 100,
    domains: ['plugin.gallery'],
    translate: (input, next) => {
      // A real plugin would enrich or wrap `next()`; here we show it running first.
      next();
      return {
        id: input.id,
        sourcePluginId: 'gallery-plugin',
        title: 'Plugin-translated unit',
        badge: { label: 'priority 100', tone: 'success' },
        body: [
          { type: 'text', text: 'A plugin translator ran first, then delegated via next().' },
          {
            type: 'facts',
            items: [
              { label: 'domain', value: String(input.domain), mono: true },
              { label: 'kind', value: input.kind, mono: true },
            ],
          },
        ],
      };
    },
  },
]);

export function DisplayShowcase({ matches }: { matches: (text: string) => boolean }) {
  if (!matches('display renderer adapter translator plugin unit node')) return null;
  return (
    <GallerySection
      id="composed-display"
      title="Unified Display Renderer"
      description="renderer.tsx + adapter.tsx — every DisplayNode variant, plus a plugin translator at priority 100 routed through DisplayTarget."
    >
      <div className="space-y-4">
        <DisplayRenderer unit={SAMPLE_DISPLAY_UNIT} />
        <DisplayAdapterProvider adapter={galleryDisplayAdapter}>
          <DisplayTarget input={SAMPLE_PLUGIN_INPUT} fallback={<div />} />
        </DisplayAdapterProvider>
      </div>
    </GallerySection>
  );
}

export const REUSABLE_KEYWORDS = [
  'field icon button copy search segmented choice chips option list',
  'schema settings form generated json-schema',
  'attachment strip image file preview lightbox',
  'folder browser directory git worktree picker',
  'status badge dot empty state fact list inspector section',
].join(' ');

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

export const COMPOSED_KEYWORDS = [
  'display renderer adapter translator plugin unit node',
  'transcript blocks markdown tool diff plan compaction error usage',
  'attention permission question feedback banner',
].join(' ');

export function ComposedShowcase({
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
  const hasMatch =
    matches('display renderer adapter translator plugin unit node') ||
    matches('transcript blocks markdown tool diff plan compaction error usage') ||
    matches('attention permission question feedback banner');
  if (!hasMatch) {
    return hideEmpty ? null : <GalleryEmptyState query={query} onClear={onClearFilter} />;
  }

  return (
    <div className="space-y-4">
      {matches('transcript blocks markdown tool diff plan compaction error usage') ? (
        <GallerySection
          id="composed-transcript"
          title="Composed Transcript Blocks"
          description="Every normalized transcript block rendered together in Light or Dark mode."
        >
          <div className="space-y-3">
            {SAMPLE_BLOCKS.map(({ id, block }) => (
              <BlockView key={id} block={block} />
            ))}
          </div>
        </GallerySection>
      ) : null}

      {matches('attention permission question feedback banner') ? (
        <GallerySection
          id="composed-attention"
          title="Composed Attention Cards"
          description="Permission, Question, and FeedbackBanner cards composed from Card, Alert, RadioGroup, Checkbox, and Button."
        >
          <div className="grid gap-4 [&>*]:min-w-0 lg:grid-cols-2">
            <div className="space-y-3">
              <PermissionCard
                request={SAMPLE_PERMISSION}
                gates={SAMPLE_GATES}
                answer={() => {}}
                busy={false}
              />
              <FeedbackBanner
                feedback={{
                  ok: true,
                  tone: 'success',
                  headline: 'Accepted by core',
                  body: 'Decision recorded as allow_once.',
                }}
              />
            </div>
            <div className="space-y-3">
              <QuestionCard request={SAMPLE_QUESTION} gates={SAMPLE_GATES} answer={() => {}} busy={false} />
            </div>
          </div>
        </GallerySection>
      ) : null}

      <DisplayShowcase matches={matches} />
    </div>
  );
}
