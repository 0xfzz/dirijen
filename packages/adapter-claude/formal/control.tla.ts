/**
 * DIRECT — exercises the pure Claude control-channel seam
 * `packages/adapter-claude/src/claude-control-pure.ts` (`claudeAsk`,
 * `claudeReply`, `claudePromptFrame`, `claudeResponse`, `claudeAck`), which
 * `packages/adapter-claude/src/claude-control.ts` re-exports and assembles into
 * `claudeControl`.
 *
 * State: `scenario` selects one representative frame/draft/outcome branch.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Exclusions: stdio transport, CLI process lifecycle, stream-json parsing.
 *
 * @covers packages/adapter-claude/src/claude-control.ts packages/adapter-claude/src/claude-control-pure.ts
 */
import {
  claudeAck,
  claudeAsk,
  claudePromptFrame,
  claudeReply,
  claudeResponse,
} from '../src/claude-control-pure.ts';

type Scenario =
  | 'ask_not_control'
  | 'ask_not_can_use_tool'
  | 'ask_question'
  | 'ask_question_multi'
  | 'ask_question_empty'
  | 'ask_plan'
  | 'ask_permission_command'
  | 'ask_permission_path'
  | 'ask_permission_nb_path'
  | 'ask_permission_no_detail'
  | 'reply_q_answers'
  | 'reply_q_selected'
  | 'reply_q_cancel'
  | 'reply_q_empty_answers'
  | 'reply_q_prototype_answer'
  | 'reply_a_approved_edited'
  | 'reply_a_approved_original'
  | 'reply_a_selected_allow'
  | 'reply_a_selected_deny'
  | 'reply_a_submitted'
  | 'reply_a_cancelled'
  | 'reply_a_timed_out'
  | 'prompt_frame'
  | 'response_ok'
  | 'response_error'
  | 'response_other_id'
  | 'response_not_control'
  | 'ack_true'
  | 'ack_false';

let scenario: Scenario = 'ask_question';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface Envelope {
  type?: string;
  response?: {
    subtype?: string;
    request_id?: string;
    response?: Record<string, unknown>;
  };
}

const asEnvelope = (value: unknown): Envelope => value as Envelope;

const askFrame = () => {
  if (scenario === 'ask_not_control') return { type: 'assistant' };
  if (scenario === 'ask_not_can_use_tool') {
    return { type: 'control_request', request_id: 'r0', request: { subtype: 'interrupt' } };
  }
  if (scenario === 'ask_question') {
    return {
      type: 'control_request',
      request_id: 'r1',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'AskUserQuestion',
        input: {
          questions: [
            {
              question: 'Pick a color?',
              header: 'Color',
              multiSelect: false,
              options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue' }],
            },
          ],
        },
      },
    };
  }
  if (scenario === 'ask_question_multi') {
    return {
      type: 'control_request',
      request_id: 'r2',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'AskUserQuestion',
        input: {
          questions: [
            { question: 'One?', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] },
            { question: 'Two?' },
            { question: '' },
          ],
        },
      },
    };
  }
  if (scenario === 'ask_question_empty') {
    return {
      type: 'control_request',
      request_id: 'r3',
      request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [] } },
    };
  }
  if (scenario === 'ask_plan') {
    return {
      type: 'control_request',
      request_id: 'r4',
      request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: {} },
    };
  }
  if (scenario === 'ask_permission_command') {
    return {
      type: 'control_request',
      request_id: 'r5',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls -la' } },
    };
  }
  if (scenario === 'ask_permission_path') {
    return {
      type: 'control_request',
      request_id: 'r6',
      request: { subtype: 'can_use_tool', tool_name: 'Read', input: { file_path: '/workspace/a.ts' } },
    };
  }
  if (scenario === 'ask_permission_nb_path') {
    return {
      type: 'control_request',
      request_id: 'r7',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'NotebookEdit',
        input: { notebook_path: '/workspace/n.ipynb' },
      },
    };
  }
  return {
    type: 'control_request',
    request_id: 'r8',
    request: { subtype: 'can_use_tool', tool_name: 'Custom', input: {} },
  };
};

export const askRulesHold = () => {
  if (!scenario.startsWith('ask_')) return true;
  const draft = claudeAsk(askFrame());
  if (
    scenario === 'ask_not_control' ||
    scenario === 'ask_not_can_use_tool' ||
    scenario === 'ask_question_empty'
  ) {
    return draft === null;
  }
  if (scenario === 'ask_question') {
    return (
      draft !== null &&
      draft.kind === 'question' &&
      draft.behaviour === 'blocking' &&
      draft.title === 'Pick a color?' &&
      draft.canDefer === false &&
      draft.questions?.length === 1 &&
      draft.questions[0]?.id === 'q1' &&
      draft.questions[0]?.header === 'Color' &&
      draft.questions[0]?.multi === false &&
      draft.questions[0]?.options?.[0]?.id === 'q1o1' &&
      draft.questions[0]?.options?.[0]?.detail === 'Warm' &&
      draft.questions[0]?.options?.[1]?.id === 'q1o2' &&
      (draft.meta?.['tool'] as string) === 'AskUserQuestion'
    );
  }
  if (scenario === 'ask_question_multi') {
    return (
      draft !== null &&
      draft.questions?.length === 2 &&
      draft.questions[0]?.id === 'q1' &&
      draft.questions[0]?.multi === true &&
      draft.questions[1]?.id === 'q2' &&
      draft.questions[1]?.options === undefined
    );
  }
  if (scenario === 'ask_plan') {
    return (
      draft !== null &&
      draft.kind === 'plan' &&
      draft.title === 'Approve the plan?' &&
      draft.detail === undefined
    );
  }
  if (scenario === 'ask_permission_command') {
    return (
      draft !== null &&
      draft.kind === 'permission' &&
      draft.title === 'Allow Bash?' &&
      draft.detail === 'ls -la' &&
      draft.options?.length === 2 &&
      draft.options[0]?.id === 'allow' &&
      draft.options[1]?.id === 'deny' &&
      (draft.meta?.['command'] as string) === 'ls -la'
    );
  }
  if (scenario === 'ask_permission_path') {
    return (
      draft !== null &&
      draft.detail === '/workspace/a.ts' &&
      (draft.meta?.['path'] as string) === '/workspace/a.ts'
    );
  }
  if (scenario === 'ask_permission_nb_path') {
    return draft !== null && draft.detail === '/workspace/n.ipynb';
  }
  return (
    draft !== null &&
    draft.kind === 'permission' &&
    draft.title === 'Allow Custom?' &&
    draft.detail === undefined
  );
};

const questionDraft = () =>
  claudeAsk({
    type: 'control_request',
    request_id: 'rq',
    request: {
      subtype: 'can_use_tool',
      tool_name: 'AskUserQuestion',
      input: {
        questions: [
          { question: 'Pick a color?', options: [{ label: 'Red' }, { label: 'Blue' }] },
          { question: 'Free text?' },
        ],
      },
    },
  });

const approvalDraft = () =>
  claudeAsk({
    type: 'control_request',
    request_id: 'ra',
    request: {
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      input: { command: 'orig' },
    },
  });

export const replyRulesHold = () => {
  if (!scenario.startsWith('reply_')) return true;
  const question = questionDraft();
  const approval = approvalDraft();
  if (question === null || approval === null) return false;

  if (scenario === 'reply_q_answers') {
    const out = asEnvelope(
      claudeReply(question, {
        type: 'answers',
        values: { q1: 'Red', q2: ['free', 'text'] },
      }),
    );
    const inner = out.response?.response as Record<string, unknown> | undefined;
    const updated = inner?.['updatedInput'] as Record<string, unknown> | undefined;
    const answers = updated?.['answers'] as Record<string, string | string[]> | undefined;
    const free = answers?.['Free text?'];
    return (
      out.type === 'control_response' &&
      out.response?.subtype === 'success' &&
      out.response?.request_id === 'rq' &&
      inner?.['behavior'] === 'allow' &&
      answers?.['Pick a color?'] === 'Red' &&
      Array.isArray(free) &&
      free[0] === 'free' &&
      free[1] === 'text' &&
      Array.isArray(updated?.['questions'])
    );
  }
  if (scenario === 'reply_q_selected') {
    const out = asEnvelope(claudeReply(question, { type: 'selected', optionId: 'q1o2' }));
    const inner = out.response?.response as Record<string, unknown> | undefined;
    const updated = inner?.['updatedInput'] as Record<string, unknown> | undefined;
    const answers = updated?.['answers'] as Record<string, string> | undefined;
    return inner?.['behavior'] === 'allow' && answers?.['Pick a color?'] === 'Blue';
  }
  if (scenario === 'reply_q_cancel') {
    const out = asEnvelope(claudeReply(question, { type: 'cancelled' }));
    const inner = out.response?.response as Record<string, unknown> | undefined;
    return inner?.['behavior'] === 'deny' && typeof inner?.['message'] === 'string';
  }
  if (scenario === 'reply_q_empty_answers') {
    const out = asEnvelope(claudeReply(question, { type: 'answers', values: { nope: 'x' } }));
    const inner = out.response?.response as Record<string, unknown> | undefined;
    return inner?.['behavior'] === 'deny';
  }
  if (scenario === 'reply_q_prototype_answer') {
    const proto = claudeAsk({
      type: 'control_request',
      request_id: 'rproto',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'AskUserQuestion',
        input: { questions: [{ question: 'constructor' }] },
      },
    });
    if (proto === null) return false;
    const denied = asEnvelope(claudeReply(proto, { type: 'answers', values: {} }));
    const deniedInner = denied.response?.response as Record<string, unknown> | undefined;
    const own = asEnvelope(claudeReply(proto, { type: 'answers', values: { constructor: 'own answer' } }));
    const ownInner = own.response?.response as Record<string, unknown> | undefined;
    const updated = ownInner?.['updatedInput'] as Record<string, unknown> | undefined;
    const answers = updated?.['answers'] as Record<string, string> | undefined;
    return (
      deniedInner?.['behavior'] === 'deny' &&
      ownInner?.['behavior'] === 'allow' &&
      answers !== undefined &&
      Object.hasOwn(answers, 'constructor') &&
      answers['constructor'] === 'own answer'
    );
  }
  if (scenario === 'reply_a_approved_edited') {
    const out = asEnvelope(claudeReply(approval, { type: 'approved', input: { command: 'edited' } }));
    const inner = out.response?.response as Record<string, unknown> | undefined;
    const updated = inner?.['updatedInput'] as Record<string, unknown> | undefined;
    return inner?.['behavior'] === 'allow' && updated?.['command'] === 'edited';
  }
  if (scenario === 'reply_a_approved_original') {
    const out = asEnvelope(claudeReply(approval, { type: 'approved' }));
    const inner = out.response?.response as Record<string, unknown> | undefined;
    const updated = inner?.['updatedInput'] as Record<string, unknown> | undefined;
    return inner?.['behavior'] === 'allow' && updated?.['command'] === 'orig';
  }
  if (scenario === 'reply_a_selected_allow') {
    const out = asEnvelope(claudeReply(approval, { type: 'selected', optionId: 'allow' }));
    const inner = out.response?.response as Record<string, unknown> | undefined;
    return inner?.['behavior'] === 'allow';
  }
  if (scenario === 'reply_a_selected_deny') {
    const out = asEnvelope(claudeReply(approval, { type: 'selected', optionId: 'deny' }));
    const inner = out.response?.response as Record<string, unknown> | undefined;
    return inner?.['behavior'] === 'deny';
  }
  if (scenario === 'reply_a_submitted') {
    const out = asEnvelope(claudeReply(approval, { type: 'submitted', values: { x: '1' } }));
    const inner = out.response?.response as Record<string, unknown> | undefined;
    return inner?.['behavior'] === 'allow';
  }
  const out = asEnvelope(
    claudeReply(approval, scenario === 'reply_a_cancelled' ? { type: 'cancelled' } : { type: 'timed_out' }),
  );
  const inner = out.response?.response as Record<string, unknown> | undefined;
  return inner?.['behavior'] === 'deny';
};

export const promptAndResponseRulesHold = () => {
  if (scenario === 'prompt_frame') {
    const frame = claudePromptFrame('hello') as {
      type?: string;
      message?: { role?: string; content?: Array<{ type?: string; text?: string }> };
    };
    return (
      frame.type === 'user' &&
      frame.message?.role === 'user' &&
      frame.message?.content?.[0]?.type === 'text' &&
      frame.message?.content?.[0]?.text === 'hello'
    );
  }
  if (scenario === 'response_ok') {
    return (
      claudeResponse(
        { type: 'control_response', response: { subtype: 'success', request_id: 'r1' } },
        'r1',
      ) === true
    );
  }
  if (scenario === 'response_error') {
    return (
      claudeResponse({ type: 'control_response', response: { subtype: 'error', request_id: 'r1' } }, 'r1') ===
      false
    );
  }
  if (scenario === 'response_other_id') {
    return (
      claudeResponse(
        { type: 'control_response', response: { subtype: 'success', request_id: 'r2' } },
        'r1',
      ) === null
    );
  }
  if (scenario === 'response_not_control') return claudeResponse({ type: 'assistant' }, 'r1') === null;
  if (scenario === 'ack_true') return claudeAck({ type: 'control_response' }) === true;
  if (scenario === 'ack_false') return claudeAck({ type: 'control_request' }) === false;
  return true;
};
