import type { AttentionRequest, Block } from '@dirijen/web-sdk';
import { gatesFor } from '../../attention/capabilities.ts';
import { FeedbackBanner } from '../../attention/feedback-banner.tsx';
import { PermissionCard } from '../../attention/permission-card.tsx';
import { QuestionCard } from '../../attention/question-card.tsx';
import { BlockView } from '../../transcript/block-view.tsx';
import { GalleryEmptyState, GallerySection } from '../gallery-primitives.tsx';
import { DisplayShowcase } from './display-showcase.tsx';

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
      activity: {
        operation: 'shell',
        nativeName: 'Bash',
        subject: { type: 'command', command: 'bun run lint:ui' },
        facts: [{ label: 'Exit code', value: '1', mono: true }],
        error: 'Coverage violation: WorkspacePaneBar',
      },
    },
  },
  {
    id: 'tool-mcp-canonical',
    block: {
      type: 'tool_call',
      id: 'tc_mcp_demo',
      name: 'call_mcp_tool',
      kind: 'execute',
      status: 'ok',
      activity: {
        operation: 'mcp',
        label: 'dirijen-recall / recall_view',
        nativeName: 'call_mcp_tool',
        subject: { type: 'text', text: 'ses_demo (full, 1-120)' },
        input: { sessionId: 'ses_demo', view: 'full', lines: '1-120' },
        facts: [
          { label: 'Server', value: 'dirijen-recall', mono: true },
          { label: 'Tool', value: 'recall_view', mono: true },
        ],
        content: [{ type: 'text', text: 'Found 3 matching turns in ses_demo.' }],
      },
    },
  },
  {
    id: 'tool-shell-fallback',
    block: {
      type: 'tool_call',
      id: 'tc_shell_fallback',
      name: 'custom_exec',
      status: 'ok',
      activity: {
        operation: 'shell',
        nativeName: 'custom_exec',
        input: { action: 'status', taskId: 'tsk_demo' },
        content: [{ type: 'text', text: 'Task is running normally.' }],
      },
    },
  },
  {
    id: 'tool-checklist-declarative',
    block: {
      type: 'tool_call',
      id: 'tc_checklist_demo',
      name: 'update_steps',
      status: 'ok',
      activity: {
        operation: 'plan',
        label: 'Steps',
        nativeName: 'update_steps',
        subject: { type: 'text', text: '1/3 done' },
        content: [
          {
            type: 'checklist',
            label: 'Steps',
            items: [
              { label: 'Unify protocol contract', status: 'done' },
              { label: 'Render declarative blocks', status: 'in_progress', detail: 'Updating web UI' },
              { label: 'Run workspace verify', status: 'pending' },
            ],
          },
        ],
      },
    },
  },
  {
    id: 'tool-code-table-declarative',
    block: {
      type: 'tool_call',
      id: 'tc_sql_demo',
      name: 'sql_query',
      status: 'ok',
      activity: {
        operation: 'other',
        label: 'Query Database',
        nativeName: 'sql_query',
        subject: { type: 'text', text: 'SELECT id, status FROM jobs LIMIT 2' },
        content: [
          {
            type: 'code',
            label: 'Query',
            language: 'sql',
            code: 'SELECT id, status FROM jobs LIMIT 2;',
          },
          {
            type: 'table',
            label: 'Rows',
            columns: ['id', 'status'],
            rows: [
              ['job_1', 'ok'],
              ['job_2', 'running'],
            ],
          },
        ],
      },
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
