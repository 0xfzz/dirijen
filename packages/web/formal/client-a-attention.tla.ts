/**
 * DIRECT — exercises the pure attention contract modules
 * `packages/web/src/client/attention/{acceptance,capabilities,contract,encoding,types}.ts`
 * (`isAccepted`, `describeAcceptance`, `failureMessage`, `gatesFor`,
 * `canOffer`, `alwaysAllowLabel`, `persistenceExplanation`,
 * `PERSISTENCE_LABEL`, `selectedBody`, `answersBody`, `submittedBody`,
 * `approvedBody`, `rejectedBody`, `cancelledBody`, `deferredBody`,
 * `intentOutcome`, `encodeIntent`, `outcomeSummary`).
 *
 * State: `lastCase` selects one of 12 contract scenarios; `caseHolds` records
 * the evaluated result in the action.
 * Actions: `checkAttentionCase`.
 * Bounds: fixed request (`s1`, generation 2), all 7 acceptance values, all 7
 * outcome types, persistence modes none/session/project/global, literal
 * options/questions contexts.
 * Properties: `attentionCasesHold` — only `accepted` is ok/success; every
 * acceptance has a distinct non-empty honest headline/body; failure messages
 * are error/non-ok; unknown capabilities are permissive for answers while
 * `structured=false` forbids every offer; declared kind/outcome lists narrow
 * supports; persistence labels/explanations are distinct and `none` never
 * allows remembering; every encoded body stamps the request sessionId +
 * generation and carries the exact payload for its intent, with outcome type
 * matching the intent; outcome summaries resolve option/question labels,
 * truncate long values to 48 + ellipsis, join multiple answers with `·`, fall
 * back to raw ids/`Answered`, and map every outcome type.
 * Exclusions: React cards/dispatcher, feedback banners, HTTP answer transport,
 * acceptance probing, CSS/toast rendering.
 */
import type { AttentionOutcome, AttentionRequest } from '@dirijen/web-sdk';
import {
  type AnswerFeedback,
  describeAcceptance,
  failureMessage,
  isAccepted,
} from '../src/client/attention/acceptance.ts';
import {
  alwaysAllowLabel,
  canOffer,
  gatesFor,
  PERSISTENCE_LABEL,
  type Persistence,
  persistenceExplanation,
} from '../src/client/attention/capabilities.ts';
import type {
  AttentionKind,
  AttentionOption,
  AttentionOutcomeType,
  Question,
} from '../src/client/attention/contract.ts';
import {
  type AnswerIntent,
  answersBody,
  approvedBody,
  cancelledBody,
  deferredBody,
  encodeIntent,
  intentOutcome,
  outcomeSummary,
  rejectedBody,
  selectedBody,
  submittedBody,
} from '../src/client/attention/encoding.ts';
import type { AttentionRequestView } from '../src/client/attention/types.ts';

type CaseId =
  | 'acceptance_partition'
  | 'failure_message'
  | 'unknown_caps_permissive'
  | 'structured_false_blocks'
  | 'declared_kinds_outcomes'
  | 'persistence_labels'
  | 'encode_all_intents'
  | 'body_shapes'
  | 'summary_selected'
  | 'summary_answers'
  | 'summary_other_outcomes'
  | 'view_shape';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const acceptances: readonly Parameters<typeof isAccepted>[0][] = [
  'accepted',
  'already_answered',
  'stale_generation',
  'unknown_request',
  'expired',
  'not_supported',
  'not_permitted',
];

const outcomes: readonly AttentionOutcomeType[] = [
  'selected',
  'answers',
  'submitted',
  'approved',
  'rejected',
  'cancelled',
  'deferred',
];

const options: AttentionOption[] = [
  { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
  { id: 'always', label: 'Always', kind: 'allow_always' },
];

const questions: Question[] = [
  {
    id: 'q1',
    header: 'Pick',
    prompt: 'Which?',
    options: [
      { id: 'a', label: 'Comfortable' },
      { id: 'b', label: 'Fast' },
    ],
  },
];

const request = {
  id: 'req_1',
  sessionId: 's1',
  generation: 2,
  kind: 'permission',
  title: 'Allow command',
  createdAt: 10,
  options,
  questions,
} as unknown as AttentionRequest;

const intents: readonly AnswerIntent[] = [
  { kind: 'option', optionId: 'allow_once' },
  { kind: 'answers', values: { q1: 'a' } },
  { kind: 'submitted', values: { field: 1 } },
  { kind: 'approved' },
  { kind: 'rejected' },
  { kind: 'cancelled' },
  { kind: 'deferred' },
];

const distinct = (values: readonly string[]): boolean => new Set(values).size === values.length;

const evaluate = (id: CaseId): boolean => {
  if (id === 'acceptance_partition') {
    for (const acceptance of acceptances) {
      const message = describeAcceptance(acceptance);
      if (isAccepted(acceptance) !== (acceptance === 'accepted')) return false;
      if (message.ok !== (acceptance === 'accepted')) return false;
      if ((message.tone === 'success') !== (acceptance === 'accepted')) return false;
      if (message.headline.trim() === '' || message.body.trim() === '') return false;
    }
    return distinct(acceptances.map((a) => describeAcceptance(a).headline));
  }
  if (id === 'failure_message') {
    const failure: AnswerFeedback = failureMessage('network down');
    return (
      failure.headline === 'Could not send' &&
      failure.tone === 'error' &&
      failure.ok === false &&
      failure.body === 'network down'
    );
  }
  if (id === 'unknown_caps_permissive') {
    const gates = gatesFor(undefined);
    return (
      gates.known === false &&
      gates.structured === true &&
      gates.kinds.length === 0 &&
      gates.outcomes.length === 7 &&
      gates.persistence === 'none' &&
      gates.canRemember === false &&
      gates.supportsKind('question') &&
      gates.supportsOutcome('approved') &&
      outcomes.every((outcome) => canOffer(gates, outcome))
    );
  }
  if (id === 'structured_false_blocks') {
    const gates = gatesFor({
      structured: false,
      kinds: ['question'],
      outcomes: ['answers'],
      persistence: 'session',
    } as never);
    return (
      gates.known === true &&
      gates.structured === false &&
      gates.supportsOutcome('answers') &&
      outcomes.every((outcome) => !canOffer(gates, outcome))
    );
  }
  if (id === 'declared_kinds_outcomes') {
    const gates = gatesFor({
      structured: true,
      kinds: ['question'],
      outcomes: ['answers', 'submitted'],
      persistence: 'project',
    } as never);
    return (
      gates.supportsKind('question') &&
      !gates.supportsKind('permission') &&
      gates.supportsOutcome('answers') &&
      gates.supportsOutcome('submitted') &&
      !gates.supportsOutcome('approved') &&
      canOffer(gates, 'answers') &&
      !canOffer(gates, 'approved') &&
      gates.canRemember === true
    );
  }
  if (id === 'persistence_labels') {
    const modes: readonly Persistence[] = ['none', 'session', 'project', 'global'];
    if (!distinct(modes.map((mode) => PERSISTENCE_LABEL[mode]))) return false;
    if (!distinct(modes.map((mode) => persistenceExplanation(mode)))) return false;
    for (const mode of modes) {
      if (PERSISTENCE_LABEL[mode].trim() === '' || persistenceExplanation(mode).trim() === '') return false;
      if (alwaysAllowLabel(mode).trim() === '') return false;
    }
    return (
      alwaysAllowLabel('session') === 'Allow for this session' &&
      alwaysAllowLabel('project') === 'Allow for this project' &&
      alwaysAllowLabel('global') === 'Always allow'
    );
  }
  if (id === 'encode_all_intents') {
    for (const intent of intents) {
      const body = encodeIntent(request, intent);
      const expectedType = intentOutcome(intent);
      if (body.type !== expectedType) return false;
      if (body.sessionId !== 's1' || body.generation !== 2) return false;
      if (!outcomes.includes(body.type)) return false;
    }
    return true;
  }
  if (id === 'body_shapes') {
    const selected = selectedBody(request, 'allow_once');
    const answers = answersBody(request, { q1: ['a', 'b'] });
    const submitted: ReturnType<typeof submittedBody> = submittedBody(request, { note: 'hi' });
    const approved = approvedBody(request);
    const rejected = rejectedBody(request);
    const cancelled = cancelledBody(request);
    const deferred = deferredBody(request);
    return (
      selected.type === 'selected' &&
      selected.optionId === 'allow_once' &&
      selected.sessionId === 's1' &&
      selected.generation === 2 &&
      answers.type === 'answers' &&
      Array.isArray(answers.values?.['q1']) &&
      submitted.type === 'submitted' &&
      submitted.values?.['note'] === 'hi' &&
      approved.type === 'approved' &&
      rejected.type === 'rejected' &&
      cancelled.type === 'cancelled' &&
      deferred.type === 'deferred' &&
      !('optionId' in approved) &&
      !('values' in cancelled) &&
      encodeIntent(request, { kind: 'option', optionId: 'x' }).type === 'selected'
    );
  }
  if (id === 'summary_selected') {
    const outcome = { type: 'selected', optionId: 'allow_once' } as AttentionOutcome;
    return (
      outcomeSummary(outcome, { options, questions }) === 'Allow once' &&
      outcomeSummary({ type: 'selected', optionId: 'missing' } as AttentionOutcome, {}) === 'missing' &&
      outcomeSummary({ type: 'selected', optionId: 'allow_once' } as AttentionOutcome) === 'allow_once'
    );
  }
  if (id === 'summary_answers') {
    const labelled = outcomeSummary({ type: 'answers', values: { q1: 'a' } } as AttentionOutcome, {
      options,
      questions,
    });
    const multi = outcomeSummary({ type: 'answers', values: { q1: ['a', 'b'] } } as AttentionOutcome, {
      options,
      questions,
    });
    const unknown = outcomeSummary({ type: 'answers', values: { q1: 'raw' } } as AttentionOutcome, {
      options,
      questions,
    });
    const longLabel = 'x'.repeat(60);
    const truncated = outcomeSummary({ type: 'answers', values: { q1: 'a' } } as AttentionOutcome, {
      questions: [
        {
          id: 'q1',
          header: 'Long',
          prompt: 'Which?',
          options: [{ id: 'a', label: longLabel }],
        },
      ],
    });
    const empty = outcomeSummary({ type: 'answers', values: {} } as AttentionOutcome, {});
    const twoQuestions = outcomeSummary(
      { type: 'answers', values: { q1: 'a', q2: 'b' } } as AttentionOutcome,
      {
        questions: [
          {
            id: 'q1',
            header: 'One',
            prompt: 'Q1?',
            options: [{ id: 'a', label: 'First' }],
          },
          {
            id: 'q2',
            header: 'Two',
            prompt: 'Q2?',
            options: [{ id: 'b', label: 'Second' }],
          },
        ],
      },
    );
    return (
      labelled === 'Comfortable' &&
      multi === 'Comfortable, Fast' &&
      unknown === 'raw' &&
      truncated === `${longLabel.slice(0, 48)}…` &&
      truncated.length === 49 &&
      empty === 'Answered' &&
      twoQuestions === 'First · Second'
    );
  }
  if (id === 'summary_other_outcomes') {
    const expected: ReadonlyArray<[AttentionOutcome, string]> = [
      [{ type: 'submitted', values: {} } as AttentionOutcome, 'Submitted'],
      [{ type: 'approved' } as AttentionOutcome, 'Approved'],
      [{ type: 'rejected' } as AttentionOutcome, 'Declined'],
      [{ type: 'cancelled' } as AttentionOutcome, 'Cancelled'],
      [{ type: 'timed_out' } as AttentionOutcome, 'Timed out (denied)'],
      [{ type: 'deferred' } as AttentionOutcome, 'Deferred'],
    ];
    for (const [outcome, label] of expected) {
      if (outcomeSummary(outcome) !== label) return false;
    }
    return true;
  }
  if (id === 'view_shape') {
    const view: AttentionRequestView = {
      ...request,
      capabilities: {
        structured: true,
        kinds: ['permission'],
        outcomes: ['approved'],
        persistence: 'session',
      } as never,
      feedback: describeAcceptance('accepted'),
    };
    return (
      view.id === request.id &&
      view.capabilities !== undefined &&
      view.feedback !== undefined &&
      view.feedback.ok === true &&
      typeof (view as { kind?: AttentionKind }).kind === 'string'
    );
  }
  return false;
};

export const checkAttentionCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const attentionCasesHold = () => lastCase === 'none' || caseHolds;
