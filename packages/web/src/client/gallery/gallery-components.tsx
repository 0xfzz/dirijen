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
  OptionListItem,
  SearchInput,
  SegmentedControl,
  StatusBadge,
  StatusDot,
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
import { GallerySection } from './gallery-primitives.tsx';

const SAMPLE_BLOCKS: readonly Block[] = [
  { type: 'text', text: 'Inspecting **UI primitives** with `file:///src/client/components/ui/button.tsx`.' },
  { type: 'thinking', text: 'Checking reusable components and dark-mode contrast parity.' },
  {
    type: 'tool_call',
    id: 'tc_1',
    name: 'Read',
    kind: 'read',
    status: 'ok',
    title: 'Read packages/web/components.json',
    input: { path: 'packages/web/components.json' },
    result: { style: 'new-york', iconLibrary: 'phosphor' },
  },
  {
    type: 'tool_call',
    id: 'tc_edit',
    name: 'Edit',
    kind: 'edit',
    status: 'ok',
    title: 'Edit src/client/transcript/diff-block.tsx',
    input: {
      file_path: 'src/client/transcript/diff-block.tsx',
      old_string: 'const label = "plain";\nreturn <pre>{diff}</pre>;',
      new_string: 'const label = "highlighted";\nreturn <DiffLinesView lines={parsed} language="tsx" />;',
    },
  },
  {
    type: 'tool_call',
    id: 'tc_write',
    name: 'Write',
    kind: 'edit',
    status: 'ok',
    title: 'Write src/client/transcript/highlight.ts',
    input: {
      file_path: 'src/client/transcript/highlight.ts',
      content:
        'export function highlight(code: string): string {\n  // Pure client highlighter\n  return code;\n}\n',
    },
  },
  {
    type: 'diff',
    path: 'src/client/components/copy-button.tsx',
    change: 'edit',
    unified:
      '@@ -1,3 +1,4 @@\n import { Check } from "@phosphor-icons/react";\n-export function CopyButton() { return null; }\n+export function CopyButton({ text }: { text: string }) {\n+  return text;\n+}',
  },
  {
    type: 'plan',
    steps: [
      { title: 'Consolidate SearchInput and CopyButton', status: 'completed' },
      { title: 'Verify 100% gallery coverage', status: 'in_progress' },
    ],
  },
  { type: 'task', taskId: 'tsk_1', title: 'Run shadcn lint check', status: 'ok' },
  { type: 'subagent', agentId: 'sub_1', title: 'Primitive audit', status: 'ok' },
  { type: 'compaction', status: 'completed', tokensBefore: 64000, tokensAfter: 18500 },
  { type: 'notice', level: 'warning', message: 'Context at 82% of window.' },
  { type: 'retry', attempt: 1, willRetry: true, reason: 'Temporary rate limit' },
  { type: 'error', message: 'Sample error block rendering', code: 'E_SAMPLE', failureClass: 'rate_limit' },
  { type: 'usage', inputTokens: 1200, outputTokens: 450, costUsd: 0.0042 },
];

const SAMPLE_ATTACHMENTS: readonly AttachmentStripItem[] = [
  {
    key: 'att_img',
    name: 'architecture-diagram.png',
    mediaType: 'image/png',
    size: 48200,
    previewUrl:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  },
  {
    key: 'att_pdf',
    name: 'design-spec.pdf',
    mediaType: 'application/pdf',
    size: 245760,
  },
  {
    key: 'att_ts',
    name: 'client-state.ts',
    mediaType: 'text/typescript',
    size: 14320,
  },
];

const SAMPLE_GATES = gatesFor(undefined);

const SAMPLE_PERMISSION: AttentionRequest = {
  id: 'att_perm',
  sessionId: 'ses_gallery',
  generation: 1,
  kind: 'permission',
  title: 'Run test suite?',
  detail: 'npm --prefix packages/web test',
  canDefer: false,
  options: [
    { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
    { id: 'allow_session', label: 'Allow session', kind: 'allow_session' },
    { id: 'deny', label: 'Deny', kind: 'reject_once', severity: 'dangerous' },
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
        { label: 'Adapter', value: 'claude' },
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

export function ReusableComponentsShowcase({ matches }: { matches: (text: string) => boolean }) {
  const [search, setSearch] = useState('');
  const [segment, setSegment] = useState<'all' | 'active' | 'archived'>('all');
  const [chip, setChip] = useState('claude');
  const [optionId, setOptionId] = useState('claude-sonnet-4-6');
  const [pickedFolders, setPickedFolders] = useState<string[]>(['/home/user/projects/api']);

  return (
    <div className="space-y-4">
      {matches('field icon button copy search segmented choice chips option list') ? (
        <GallerySection
          id="reusable-controls"
          title="Reusable Host Controls"
          description="Shared components built strictly from shadcn primitives: Field, IconButton, CopyButton, SearchInput, SegmentedControl, ChoiceChipGroup, OptionListItem."
        >
          <div className="grid gap-4 sm:grid-cols-2">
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
                trailingHint={
                  <kbd className="rounded border border-border bg-muted/60 px-1 py-0.5 font-mono text-ui-2xs text-muted-foreground">
                    ⌘K
                  </kbd>
                }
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
                <CopyButton text="npm run lint:ui" label="Copy lint command" toastMessage="Copied command" />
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

              <ChoiceChipGroup
                aria-label="Assistant chips"
                selectedId={chip}
                onSelect={setChip}
                showCheckWhenSelected
                items={[
                  { id: 'claude', label: 'Claude', badge: 'T1' },
                  { id: 'codex', label: 'Codex', badge: 'T1' },
                  { id: 'repo', label: 'repo', icon: <FolderSimple size={11} aria-hidden="true" /> },
                ]}
              />

              <div className="rounded-lg border border-border p-1">
                <OptionListItem
                  label="Sonnet 4.6"
                  description="claude-sonnet-4-6"
                  descriptionMono
                  selected={optionId === 'claude-sonnet-4-6'}
                  onClick={() => setOptionId('claude-sonnet-4-6')}
                />
                <OptionListItem
                  label="Opus 4.6"
                  description="claude-opus-4-6"
                  descriptionMono
                  selected={optionId === 'claude-opus-4-6'}
                  onClick={() => setOptionId('claude-opus-4-6')}
                />
              </div>
            </div>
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
          description="status-badge.tsx, fact-list.tsx, and empty-state.tsx."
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
            <StatusDot tone="info" pulse />
            <StatusDot tone="success" />
            <StatusDot tone="warning" />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <InspectorSection title="Session facts">
              <FactList
                items={[
                  { label: 'Adapter', value: 'claude' },
                  { label: 'Model', value: 'claude-sonnet-4-6' },
                  { label: 'Folder', value: '/home/user/projects/dirijen', copyable: true },
                  { label: 'State', value: 'Idle', mono: false },
                ]}
              />
            </InspectorSection>

            <EmptyState
              size="compact"
              surface="card"
              icon={<SlidersHorizontal size={18} aria-hidden="true" />}
              title="EmptyState preview"
              hint="Centered calm empty state with card icon badge, heading, hint, and optional primary action."
            />
          </div>
        </GallerySection>
      ) : null}
    </div>
  );
}

export function ComposedShowcase({ matches }: { matches: (text: string) => boolean }) {
  return (
    <div className="space-y-4">
      {matches('transcript blocks markdown tool diff plan compaction error usage') ? (
        <GallerySection
          id="composed-transcript"
          title="Composed Transcript Blocks"
          description="Every normalized transcript block rendered together in Light or Dark mode."
        >
          <div className="space-y-3">
            {SAMPLE_BLOCKS.map((block) => (
              <BlockView key={block.type === 'tool_call' ? block.id : block.type} block={block} />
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
          <div className="grid gap-4 lg:grid-cols-2">
            <PermissionCard request={SAMPLE_PERMISSION} gates={SAMPLE_GATES} answer={() => {}} busy={false} />
            <div className="space-y-3">
              <QuestionCard request={SAMPLE_QUESTION} gates={SAMPLE_GATES} answer={() => {}} busy={false} />
              <FeedbackBanner
                feedback={{
                  ok: true,
                  tone: 'success',
                  headline: 'Accepted by core',
                  body: 'Decision recorded as allow_once.',
                }}
              />
            </div>
          </div>
        </GallerySection>
      ) : null}

      <DisplayShowcase matches={matches} />
    </div>
  );
}
