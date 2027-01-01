/**
 * Delegation surfaces in each state: the drop zones, the chip row with its
 * Delegate/Recall switch, the task card, and a message another agent sent.
 */
import type { DelegationDto, PromptReference } from '@dirijen/web-sdk';
import { DelegationCard } from '../../delegation/delegation-card.tsx';
import { SessionDropZones } from '../../delegation/drop-zones.tsx';
import { BUILTIN_SESSION_DROP_ACTIONS } from '../../delegation/session-drop-actions.ts';
import { SessionReferenceChoices } from '../../delegation/session-reference-choices.tsx';
import { MessageRow } from '../../thread/transcript-message-row.tsx';

const task = (over: Partial<DelegationDto>): DelegationDto => ({
  id: `dlg_${over.state ?? 'working'}`,
  sourceSessionId: 'ses_gallery',
  targetSessionId: 'ses_review',
  clientRequestId: 'gallery',
  brief: 'Check the token refresh path and list any races.',
  includeContext: true,
  state: 'working',
  turnId: 'turn_1',
  turnSeq: 0,
  resultSummary: null,
  resultTruncated: false,
  error: null,
  consumedAt: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

const LONG_BRIEF =
  'PRD: passkey login.\nGoal: sign in without a password.\nScope: registration, sign in, recovery.\nOut of scope: social login.';

const CARDS: readonly DelegationDto[] = [
  task({ state: 'planned', brief: '', turnId: null }),
  task({ state: 'submitted', brief: LONG_BRIEF }),
  task({ state: 'working' }),
  task({ state: 'input_required' }),
  task({
    state: 'completed',
    resultSummary:
      'Found 2 races in the refresh path.\n1. Two tabs can rotate the token at once.\n2. A retry can reuse the spent token.\n3. The lock is released before the write lands.',
  }),
  task({ state: 'failed', error: 'The turn was interrupted.' }),
  task({ state: 'rejected', error: 'The target chat is archived.' }),
  task({ state: 'canceled' }),
];

const chip = (over: Partial<PromptReference>): PromptReference => ({
  id: 'gallery-delegate',
  kind: 'agent-session',
  name: 'Auth module review',
  detail: 'ses_review',
  token: '@agent:Auth-module-review',
  path: 'ses_review',
  serialized: '@agent:Auth-module-review',
  sessionId: 'ses_review',
  adapterId: 'demo',
  data: { includeContext: true, cwd: '/workspace/api' },
  ...over,
});

const noop = (): void => undefined;

export function DelegationShowcase() {
  return (
    <div className="space-y-3">
      <div className="relative h-20">
        <SessionDropZones
          actions={BUILTIN_SESSION_DROP_ACTIONS}
          source={{
            sessionId: 'ses_review',
            adapterId: 'demo',
            title: 'Auth module review',
            current: false,
            archived: false,
          }}
          onDropAction={noop}
        />
      </div>
      <div className="overflow-hidden rounded-xl border border-border">
        <SessionReferenceChoices
          references={[chip({})]}
          currentSessionId="ses_gallery"
          cwd="/workspace/repo"
          text="@agent:Auth-module-review"
          plan={{ kind: 'blocked', message: 'Write what to do' }}
          onUpdate={noop}
          onRemove={noop}
          onInsert={noop}
        />
      </div>
      {CARDS.map((delegation) => (
        <DelegationCard
          key={delegation.id}
          delegation={delegation}
          targetTitle="Auth module review"
          elapsedMs={72_000}
          onOpen={noop}
          onCancel={noop}
          onRetry={noop}
          onContinue={noop}
        />
      ))}
      <MessageRow
        message={{
          id: 'msg_from_agent',
          sessionId: 'ses_gallery',
          seq: 1,
          at: 0,
          role: 'user',
          blocks: [{ type: 'text', text: '[message from agent:p_root] Check the token refresh path.' }],
        }}
      />
      {/* A mention inside the prompt, then the wake-up its agent's result produced. */}
      <MessageRow
        message={{
          id: 'msg_spawn_mention',
          sessionId: 'ses_gallery',
          seq: 2,
          at: 0,
          role: 'user',
          blocks: [{ type: 'text', text: '@spawn:reviewer check the token refresh path' }],
          coordinationTargets: [
            {
              referenceId: 'ref-reviewer',
              kind: 'agent-profile',
              label: 'reviewer',
              name: 'reviewer',
              profileId: 'reviewer',
              adapterId: 'alpha',
            },
          ],
        }}
      />
      <MessageRow
        message={{
          id: 'msg_wakeup_done',
          sessionId: 'ses_gallery',
          seq: 3,
          at: 0,
          role: 'user',
          blocks: [
            {
              type: 'text',
              text: '<dirijen_coordination_wakeup kind="lifecycle">\n<event>\nreviewer completed: The refresh path handles an expired token.\n</event>\n<instructions>\nCall `agent_status({})`, then finish your turn.\n</instructions>\n</dirijen_coordination_wakeup>',
            },
          ],
        }}
      />
      {/* Every kind of mention: in the sentence, and listed when the text does not name it. */}
      <MessageRow
        message={{
          id: 'msg_mentions_inline',
          sessionId: 'ses_gallery',
          seq: 4,
          at: 0,
          role: 'user',
          blocks: [{ type: 'text', text: 'compare @src/auth.ts with @session:ses_review please' }],
          sessionMentions: [{ sessionId: 'ses_review', title: 'Token review', adapterId: 'alpha' }],
          promptReferences: [
            { id: 'ref-file', kind: 'file', name: 'src/auth.ts', path: 'src/auth.ts', detail: 'src/auth.ts' },
          ],
        }}
      />
      <MessageRow
        message={{
          id: 'msg_mentions_listed',
          sessionId: 'ses_gallery',
          seq: 5,
          at: 0,
          role: 'user',
          blocks: [{ type: 'text', text: 'use these for context' }],
          sessionMentions: [{ sessionId: 'ses_review', title: 'Token review', adapterId: 'alpha' }],
          promptReferences: [
            {
              id: 'ref-diff',
              kind: 'git-diff',
              name: 'auth.ts',
              path: 'src/auth.ts',
              detail: 'auth.ts diff',
            },
          ],
        }}
      />
      {/* A settled group with a failure: the same quiet line as any other, plus its badge. */}
      <MessageRow
        autoOpenFailed={false}
        message={{
          id: 'msg_failed_group',
          sessionId: 'ses_gallery',
          seq: 2,
          at: 0,
          role: 'assistant',
          blocks: [
            { type: 'thinking', text: 'Hand the task over.' },
            { type: 'tool_call', id: 'tc_group_failed', name: 'agent_delegate', status: 'failed' },
            { type: 'text', text: 'The hand-over is not available here.' },
          ],
        }}
      />
    </div>
  );
}
