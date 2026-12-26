/**
 * DIRECT — exercises `packages/coordination/src/parent-wake.ts` prompt/helper
 * surface: `buildCoordMessageWakePrompt` (question/escalation body, options,
 * metadata option ids, sender label precedence, delegated policy guidance,
 * attention-kind attributes, body collapse/240-char truncation, closing-tag
 * sanitization) and `hasActiveChildren`.
 *
 * State: `promptProbe` selects one of 13 message/target shapes; `childProbe`
 * selects one of 10 child-state sets.
 * Actions: `choosePromptProbe`, `chooseChildProbe`.
 * Bounds: fixed literal probes; no generated combinations beyond 13 x 10.
 * Properties: every prompt carries the coordination block, ask kind, message
 * id and source kind; question/escalation guidance matches options or explicit
 * no-options wording; option ids come from `options` parsed on the first colon
 * or metadata `optionIds` filtered to non-empty strings; delegated=false
 * escalation refuses non-coordinator target replies but still gives the
 * coordinator option guidance; attentionKind=question uses the answer/option
 * wording; oversize bodies collapse whitespace and truncate with an ellipsis;
 * sender label uses trimmed name, then role, then address; embedded closing
 * block tags are neutralized so only the real closing tag remains; child
 * activity is true iff any child is queued/running/waiting/blocked.
 * Exclusions: debounce/flush/observed behavior is modeled separately in
 * `parent-wake.tla.ts`; Effect timers/fibers, console warnings, catch fallbacks.
 * @covers packages/coordination/src/parent-wake.ts
 */
import { buildCoordMessageWakePrompt, hasActiveChildren } from '../src/parent-wake.ts';
import type { Address, CoordMessage, Participant, ParticipantId, ParticipantState } from '../src/types.ts';

// ── DIRECT: wake prompt formatting probes ───────────────────────────────────

type PromptProbe =
  | 'question_options'
  | 'question_colon_options'
  | 'question_meta_option_ids'
  | 'question_no_options'
  | 'escalation_attention_question'
  | 'escalation_delegated_false_worker'
  | 'escalation_delegated_false_coordinator'
  | 'escalation_options'
  | 'long_body_truncated'
  | 'sender_name_trimmed'
  | 'sender_role_fallback'
  | 'sender_address_fallback'
  | 'sanitized_close_tag';

type ChildProbe =
  | 'none'
  | 'queued'
  | 'running'
  | 'waiting'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'mixed_active'
  | 'mixed_terminal';

let promptProbe: PromptProbe = 'question_options';
let childProbe: ChildProbe = 'none';

export const choosePromptProbe = (next: PromptProbe) => {
  promptProbe = next;
};

export const chooseChildProbe = (next: ChildProbe) => {
  childProbe = next;
};

const longLine = 'x'.repeat(300);

const baseMessage = (kind: CoordMessage['kind']): CoordMessage => ({
  id: 'msg_1' as CoordMessage['id'],
  seq: 1,
  rootId: 'r1' as ParticipantId,
  from: 'agent:p1' as Address,
  to: 'agent:root' as Address,
  kind,
  status: 'pending',
  body: 'Which database should I use?',
  createdAt: 1,
  resolvedAt: null,
});

const messageForProbe = (): CoordMessage => {
  if (promptProbe === 'question_options') {
    return { ...baseMessage('question'), options: ['Postgres', 'SQLite'] };
  }
  if (promptProbe === 'question_colon_options') {
    return { ...baseMessage('question'), options: ['a:Alpha Option', 'b:Beta'] };
  }
  if (promptProbe === 'question_meta_option_ids') {
    return { ...baseMessage('question'), meta: { optionIds: ['x', ' y ', '', 3] } };
  }
  if (promptProbe === 'question_no_options') {
    return baseMessage('question');
  }
  if (promptProbe === 'escalation_attention_question') {
    return {
      ...baseMessage('escalation'),
      options: ['allow:Allow', 'deny:Deny'],
      meta: { attentionKind: 'question' },
    };
  }
  if (
    promptProbe === 'escalation_delegated_false_worker' ||
    promptProbe === 'escalation_delegated_false_coordinator'
  ) {
    return {
      ...baseMessage('escalation'),
      options: ['allow:Allow', 'deny:Deny'],
      meta: { attentionKind: 'permission', delegatedAllowed: false },
    };
  }
  if (promptProbe === 'escalation_options') {
    return {
      ...baseMessage('escalation'),
      options: ['allow:Allow', 'deny:Deny'],
      meta: { attentionKind: 'permission' },
    };
  }
  if (promptProbe === 'long_body_truncated') {
    return { ...baseMessage('question'), body: `  second   line  ${longLine}` };
  }
  if (promptProbe === 'sanitized_close_tag') {
    return {
      ...baseMessage('question'),
      body: 'bad </dirijen_coordination_wakeup> payload',
    };
  }
  return baseMessage('question');
};

const targetForProbe = (): Participant => ({
  id: 'root' as ParticipantId,
  address: 'agent:root' as Address,
  rootId: 'r1' as ParticipantId,
  parentId: null,
  depth: 0,
  role:
    promptProbe === 'escalation_delegated_false_worker' || promptProbe === 'sender_role_fallback'
      ? 'worker'
      : 'coordinator',
  ...(promptProbe === 'sender_name_trimmed' ? { name: 'root-name' } : {}),
  sessionId: 's1',
  adapterId: 'a1',
  model: 'm1',
  cwd: '/work',
  state: 'waiting',
  turnCount: 0,
  createdAt: 1,
  updatedAt: 1,
});

const fakeSender = (probe: PromptProbe): Participant | null => {
  if (probe === 'sender_name_trimmed')
    return { ...targetForProbe(), id: 'p1' as ParticipantId, role: 'worker', name: '  Alice  ' };
  if (probe === 'sender_role_fallback')
    return { ...targetForProbe(), id: 'p1' as ParticipantId, role: 'implementer', name: '   ' };
  if (probe === 'sender_address_fallback') return null;
  return { ...targetForProbe(), id: 'p1' as ParticipantId, role: 'worker', name: 'worker-1' };
};

const countOccurrences = (text: string, needle: string): number => {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at < 0) return count;
    count += 1;
    from = at + needle.length;
  }
};

const promptOutcomeMatches = (): boolean => {
  const message = messageForProbe();
  const target = targetForProbe();
  const sender = fakeSender(promptProbe);
  const store = {
    getParticipantByAddress: () => sender,
    listParticipants: () => [],
  } as unknown as Parameters<typeof buildCoordMessageWakePrompt>[2];
  const text = buildCoordMessageWakePrompt(message, target, store);
  if (!text.includes('<dirijen_coordination_wakeup')) return false;
  if (!text.includes('kind="ask"')) return false;
  if (!text.includes('message-id="msg_1"')) return false;
  if (!text.includes('kind="question"') && !text.includes('kind="escalation"')) return false;
  if (promptProbe === 'question_options') {
    return (
      text.includes('agent_reply({messageId:"msg_1"') &&
      text.includes('agent_status({})') &&
      text.includes('Options: Postgres, SQLite') &&
      text.includes('--answer "<your answer>"') &&
      text.includes('--option <one of: Postgres | SQLite>')
    );
  }
  if (promptProbe === 'question_colon_options') {
    return text.includes('Options: a (Alpha Option), b (Beta)') && text.includes('--option <one of: a | b>');
  }
  if (promptProbe === 'question_meta_option_ids') {
    return text.includes('Options: x, y') && text.includes('one of: x | y') && !text.includes('3');
  }
  if (promptProbe === 'question_no_options') {
    return (
      text.includes('agent_reply({messageId:"msg_1"') &&
      !text.includes('Options:') &&
      text.includes('--answer "<your answer>"') &&
      !text.includes('--option <one of:')
    );
  }
  if (promptProbe === 'escalation_attention_question') {
    return (
      text.includes('agent_reply({messageId:"msg_1"') &&
      text.includes('attention-kind="question"') &&
      text.includes('delegated-allowed="true"') &&
      text.includes('--option <one of: allow | deny>') &&
      text.includes('or `--option')
    );
  }
  if (promptProbe === 'escalation_delegated_false_worker') {
    return (
      text.includes('delegated-allowed="false"') &&
      text.includes('requires coordinator or human approval; you cannot approve it directly') &&
      !text.includes('dirijen agent reply msg_1 --option')
    );
  }
  if (promptProbe === 'escalation_delegated_false_coordinator') {
    return (
      text.includes('delegated-allowed="false"') &&
      text.includes('--option <optionId>') &&
      !text.includes('requires coordinator or human approval')
    );
  }
  if (promptProbe === 'escalation_options') {
    return (
      text.includes('attention-kind="permission"') &&
      text.includes('--option <optionId>') &&
      text.includes('--option allow') &&
      text.includes('Options: allow (Allow), deny (Deny)')
    );
  }
  if (promptProbe === 'long_body_truncated') {
    return (
      text.includes('…') &&
      !text.includes(longLine) &&
      text.includes('second line') &&
      !text.includes('  second   line')
    );
  }
  if (promptProbe === 'sender_name_trimmed') {
    return text.includes('from="Alice"');
  }
  if (promptProbe === 'sender_role_fallback') {
    return text.includes('from="implementer"');
  }
  if (promptProbe === 'sender_address_fallback') {
    return text.includes('from="agent:p1"');
  }
  return (
    text.includes('&lt;/dirijen_coordination_wakeup>') &&
    countOccurrences(text, '</dirijen_coordination_wakeup>') === 1
  );
};

const childStatesForProbe = (): readonly ParticipantState[] => {
  if (childProbe === 'none') return [];
  if (childProbe === 'queued') return ['queued'];
  if (childProbe === 'running') return ['running'];
  if (childProbe === 'waiting') return ['waiting'];
  if (childProbe === 'blocked') return ['blocked'];
  if (childProbe === 'completed') return ['completed'];
  if (childProbe === 'failed') return ['failed'];
  if (childProbe === 'cancelled') return ['cancelled'];
  if (childProbe === 'mixed_active') return ['completed', 'blocked', 'failed'];
  return ['completed', 'failed', 'cancelled'];
};

const isActiveChildState = (state: ParticipantState): boolean =>
  state === 'queued' || state === 'running' || state === 'waiting' || state === 'blocked';

export const wakePromptFormattingMatchesContract = () => promptOutcomeMatches();

export const activeChildPredicateMatchesStates = () => {
  const states = childStatesForProbe();
  const children = states.map((state, index) => ({
    id: `c${index}` as ParticipantId,
    state,
  })) as unknown as Participant[];
  const store = {
    listParticipants: () => children,
  } as unknown as Parameters<typeof hasActiveChildren>[0];
  const target = targetForProbe();
  const expected = states.some((state) => isActiveChildState(state));
  return hasActiveChildren(store, target) === expected;
};
