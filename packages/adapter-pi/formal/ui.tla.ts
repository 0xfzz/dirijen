/**
 * MODELED — mirrors the Pi extension UI translation rules in
 * `packages/adapter-pi/src/pi-ui.ts` (`uiRequestDraft`, `uiNoticeEvents`,
 * `uiResponseFor`). The module imports `@dirijen/harness-kit` and protocol
 * types/Node-backed helpers that TLA-ts cannot load, so the pure translation
 * rules are replicated here.
 *
 * State: `scenario` selects one representative extension_ui_request and
 * AttentionOutcome pair.
 * Bounds: literal scenario enum; one request/outcome per state.
 * No constraints or symmetry reductions.
 * Properties: blocking drafts (confirm/select/input/editor) have exact kinds,
 * titles, options/questions, native id/method, `canDefer: false`; notify/setTitle
 * map to exact notice levels and session.info events; responses always echo the
 * request id and map approved/rejected/selected/answers/submitted/cancelled/
 * timed_out/deferred outcomes; unknown/empty ids/methods and Object.prototype
 * method names fall back to null/no-events/cancelled responses.
 * Exclusions: attention request lifecycle, RPC transport, request schema
 * validation beyond the pure mapper, protocol option rendering.
 *
 * @covers packages/adapter-pi/src/pi-ui.ts
 */
type Scenario =
  | 'draft_confirm_full'
  | 'draft_confirm_defaults'
  | 'draft_confirm_empty_strings'
  | 'draft_select_options'
  | 'draft_select_defaults'
  | 'draft_select_nonarray_options'
  | 'draft_input_full'
  | 'draft_input_prefill_fallback'
  | 'draft_input_defaults'
  | 'draft_input_nonstring_fields'
  | 'draft_editor_full'
  | 'draft_editor_defaults'
  | 'draft_unknown_method'
  | 'draft_notify_method'
  | 'draft_set_title'
  | 'draft_prototype_methods'
  | 'draft_empty_id'
  | 'draft_missing_id'
  | 'draft_missing_method'
  | 'draft_empty_method'
  | 'response_confirm_approved'
  | 'response_confirm_rejected'
  | 'response_confirm_selected_confirm'
  | 'response_confirm_selected_deny'
  | 'response_confirm_cancelled'
  | 'response_confirm_submitted'
  | 'response_select_selected'
  | 'response_select_answers_choice'
  | 'response_select_answers_fallback'
  | 'response_select_answers_empty_array'
  | 'response_select_answers_nonstring'
  | 'response_select_cancelled'
  | 'response_input_answers_text'
  | 'response_input_answers_fallback'
  | 'response_input_answers_array'
  | 'response_input_answers_empty_array'
  | 'response_input_answers_nonstring'
  | 'response_input_selected'
  | 'response_input_submitted'
  | 'response_input_timed_out'
  | 'response_editor_answers_text'
  | 'response_unknown_method'
  | 'response_prototype_method'
  | 'response_missing_id'
  | 'response_empty_method'
  | 'response_missing_method'
  | 'notice_notify_warning'
  | 'notice_notify_error'
  | 'notice_notify_info'
  | 'notice_notify_unknown_type'
  | 'notice_notify_missing_type'
  | 'notice_notify_empty_message'
  | 'notice_notify_nonstring_message'
  | 'notice_set_title'
  | 'notice_set_title_empty'
  | 'notice_set_title_missing'
  | 'notice_unknown_method'
  | 'notice_missing_method'
  | 'notice_prototype_methods'
  | 'notice_confirm_method';

let scenario: Scenario = 'draft_confirm_full';

export const chooseUiScenario = (next: Scenario) => {
  scenario = next;
};

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasExactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
  const keys = Object.keys(value);
  if (keys.length !== expected.length) return false;
  for (const key of expected) {
    if (!Object.hasOwn(value, key)) return false;
  }
  return true;
};

interface UiOutcome {
  type: string;
  optionId?: string;
  values?: Record<string, unknown>;
}

const outcomeFor = (id: string): UiOutcome => {
  if (id === 'response_confirm_approved') return { type: 'approved' };
  if (id === 'response_confirm_rejected') return { type: 'rejected' };
  if (id === 'response_confirm_selected_confirm') return { type: 'selected', optionId: 'confirm' };
  if (id === 'response_confirm_selected_deny') return { type: 'selected', optionId: 'deny' };
  if (id === 'response_confirm_cancelled') return { type: 'cancelled' };
  if (id === 'response_confirm_submitted') return { type: 'submitted', values: { text: 'x' } };
  if (id === 'response_select_selected') return { type: 'selected', optionId: 'fast' };
  if (id === 'response_select_answers_choice') {
    return { type: 'answers', values: { choice: 'fast', other: 'slow' } };
  }
  if (id === 'response_select_answers_fallback') {
    return { type: 'answers', values: { other: ['first', 'second'] } };
  }
  if (id === 'response_select_answers_empty_array') {
    return { type: 'answers', values: { choice: [] } };
  }
  if (id === 'response_select_answers_nonstring') {
    return { type: 'answers', values: { choice: 7 } };
  }
  if (id === 'response_select_cancelled') return { type: 'cancelled' };
  if (id === 'response_input_answers_text') {
    return { type: 'answers', values: { text: 'main', other: 'ignored' } };
  }
  if (id === 'response_input_answers_fallback') {
    return { type: 'answers', values: { other: 'fallback' } };
  }
  if (id === 'response_input_answers_array') {
    return { type: 'answers', values: { text: ['line1', 'line2'] } };
  }
  if (id === 'response_input_answers_empty_array') {
    return { type: 'answers', values: { text: [] } };
  }
  if (id === 'response_input_answers_nonstring') {
    return { type: 'answers', values: { text: 7 } };
  }
  if (id === 'response_input_selected') return { type: 'selected', optionId: 'saved' };
  if (id === 'response_input_submitted') return { type: 'submitted', values: { text: 'main' } };
  if (id === 'response_input_timed_out') return { type: 'timed_out' };
  if (id === 'response_editor_answers_text') {
    return { type: 'answers', values: { text: 'edited body' } };
  }
  return { type: 'approved' };
};

const requestFor = (id: string): Record<string, unknown> => {
  if (id === 'draft_confirm_full') {
    return { id: 'ui-1', method: 'confirm', title: 'Allow?', message: 'Run migration' };
  }
  if (id === 'draft_confirm_defaults') return { id: 'ui-1', method: 'confirm' };
  if (id === 'draft_confirm_empty_strings') {
    return { id: 'ui-1', method: 'confirm', title: '', message: '' };
  }
  if (id === 'draft_select_options') {
    return { id: 'ui-2', method: 'select', title: 'Pick mode', options: ['fast', 7, 'slow', null] };
  }
  if (id === 'draft_select_defaults') return { id: 'ui-2', method: 'select' };
  if (id === 'draft_select_nonarray_options') {
    return { id: 'ui-2', method: 'select', options: 'fast' };
  }
  if (id === 'draft_input_full') {
    return {
      id: 'ui-3',
      method: 'input',
      title: 'Branch?',
      placeholder: 'main',
      prefill: 'draft',
    };
  }
  if (id === 'draft_input_prefill_fallback') {
    return { id: 'ui-3', method: 'input', prefill: 'draft' };
  }
  if (id === 'draft_input_defaults') return { id: 'ui-3', method: 'input' };
  if (id === 'draft_input_nonstring_fields') {
    return { id: 'ui-3', method: 'input', title: 7, placeholder: null, prefill: ['x'] };
  }
  if (id === 'draft_editor_full') {
    return { id: 'ui-ed', method: 'editor', title: 'Edit notes', prefill: 'draft body' };
  }
  if (id === 'draft_editor_defaults') return { id: 'ui-ed', method: 'editor' };
  if (id === 'draft_unknown_method') return { id: 'u1', method: 'unknown_method' };
  if (id === 'draft_notify_method') return { id: 'n1', method: 'notify', message: 'hi' };
  if (id === 'draft_set_title') return { id: 'n2', method: 'setTitle', title: 'Pi Task' };
  if (id === 'draft_prototype_methods') return { id: 'p1', method: 'toString' };
  if (id === 'draft_empty_id') return { id: '', method: 'confirm' };
  if (id === 'draft_missing_id') return { method: 'confirm' };
  if (id === 'draft_missing_method') return { id: 'u1' };
  if (id === 'draft_empty_method') return { id: 'u1', method: '' };
  if (id === 'response_confirm_approved') return { id: 'c1', method: 'confirm' };
  if (id === 'response_confirm_rejected') return { id: 'c1', method: 'confirm' };
  if (id === 'response_confirm_selected_confirm') return { id: 'c1', method: 'confirm' };
  if (id === 'response_confirm_selected_deny') return { id: 'c1', method: 'confirm' };
  if (id === 'response_confirm_cancelled') return { id: 'c1', method: 'confirm' };
  if (id === 'response_confirm_submitted') return { id: 'c1', method: 'confirm' };
  if (id === 'response_select_selected') return { id: 's1', method: 'select' };
  if (id === 'response_select_answers_choice') return { id: 's1', method: 'select' };
  if (id === 'response_select_answers_fallback') return { id: 's1', method: 'select' };
  if (id === 'response_select_answers_empty_array') return { id: 's1', method: 'select' };
  if (id === 'response_select_answers_nonstring') return { id: 's1', method: 'select' };
  if (id === 'response_select_cancelled') return { id: 's1', method: 'select' };
  if (id === 'response_input_answers_text') return { id: 'i1', method: 'input' };
  if (id === 'response_input_answers_fallback') return { id: 'i1', method: 'input' };
  if (id === 'response_input_answers_array') return { id: 'i1', method: 'input' };
  if (id === 'response_input_answers_empty_array') return { id: 'i1', method: 'input' };
  if (id === 'response_input_answers_nonstring') return { id: 'i1', method: 'input' };
  if (id === 'response_input_selected') return { id: 'i1', method: 'input' };
  if (id === 'response_input_submitted') return { id: 'i1', method: 'input' };
  if (id === 'response_input_timed_out') return { id: 'i1', method: 'input' };
  if (id === 'response_editor_answers_text') return { id: 'e1', method: 'editor' };
  if (id === 'response_unknown_method') return { id: 'u1', method: 'unknown_method' };
  if (id === 'response_prototype_method') return { id: 'u1', method: 'constructor' };
  if (id === 'response_missing_id') return { method: 'confirm' };
  if (id === 'response_empty_method') return { id: 'u1', method: '' };
  if (id === 'response_missing_method') return { id: 'u1' };
  if (id === 'notice_notify_warning') {
    return { method: 'notify', message: 'Heads up', notifyType: 'warning' };
  }
  if (id === 'notice_notify_error') {
    return { method: 'notify', message: 'Failed', notifyType: 'error' };
  }
  if (id === 'notice_notify_info') {
    return { method: 'notify', message: 'FYI', notifyType: 'info' };
  }
  if (id === 'notice_notify_unknown_type') {
    return { method: 'notify', message: 'Debug', notifyType: 'debug' };
  }
  if (id === 'notice_notify_missing_type') return { method: 'notify', message: 'Plain' };
  if (id === 'notice_notify_empty_message') {
    return { method: 'notify', message: '', notifyType: 'warning' };
  }
  if (id === 'notice_notify_nonstring_message') {
    return { method: 'notify', message: 7, notifyType: 'error' };
  }
  if (id === 'notice_set_title') return { method: 'setTitle', title: 'Pi Task' };
  if (id === 'notice_set_title_empty') return { method: 'setTitle', title: '' };
  if (id === 'notice_set_title_missing') return { method: 'setTitle' };
  if (id === 'notice_unknown_method') return { method: 'unknown_method', message: 'x' };
  if (id === 'notice_missing_method') return { message: 'x' };
  if (id === 'notice_prototype_methods') return { method: 'valueOf', message: 'x' };
  return { method: 'confirm', message: 'x' };
};

const CONFIRM_OPTIONS: Array<Record<string, unknown>> = [
  { id: 'confirm', label: 'Confirm', kind: 'allow_once', severity: 'normal' },
  { id: 'deny', label: 'Deny', kind: 'reject_once', severity: 'dangerous' },
];

const isBlockingMethod = (method: string): boolean =>
  method === 'confirm' || method === 'select' || method === 'input' || method === 'editor';

const isNoticeMethod = (method: string): boolean => method === 'notify' || method === 'setTitle';

const draftFor = (id: string, method: string, request: Record<string, unknown>): Record<string, unknown> => {
  if (method === 'confirm') {
    const title = str(request['title']) ?? 'Confirm action';
    const detail = str(request['message']);
    return {
      kind: 'permission',
      behaviour: 'blocking',
      title,
      ...(detail ? { detail } : {}),
      options: CONFIRM_OPTIONS,
      canDefer: false,
      native: { id, method },
    };
  }
  if (method === 'select') {
    const title = str(request['title']) ?? 'Select an option';
    const rawOptions = Array.isArray(request['options']) ? request['options'] : [];
    const options: string[] = [];
    for (const opt of rawOptions) {
      if (typeof opt === 'string') options.push(opt);
    }
    const mapped: Array<Record<string, unknown>> = [];
    for (const opt of options) mapped.push({ id: opt, label: opt });
    return {
      kind: 'question',
      behaviour: 'blocking',
      title,
      questions: [{ id: 'choice', prompt: title, options: mapped }],
      canDefer: false,
      native: { id, method },
    };
  }
  const title = str(request['title']) ?? 'Input required';
  const header = str(request['placeholder']) ?? str(request['prefill']);
  return {
    kind: 'question',
    behaviour: 'blocking',
    title,
    questions: [
      {
        id: 'text',
        prompt: title,
        ...(header ? { header } : {}),
      },
    ],
    canDefer: false,
    native: { id, method },
  };
};

const uiRequestDraftMirror = (request: Record<string, unknown>): Record<string, unknown> | null => {
  const id = str(request['id']);
  const method = str(request['method']);
  if (!id || !method) return null;
  return isBlockingMethod(method) ? draftFor(id, method, request) : null;
};

const responseFor = (id: string, method: string, outcome: UiOutcome): Record<string, unknown> => {
  if (!isBlockingMethod(method)) {
    return { type: 'extension_ui_response', id, cancelled: true };
  }
  if (method === 'confirm') {
    if (outcome.type === 'approved') {
      return { type: 'extension_ui_response', id, confirmed: true };
    }
    if (outcome.type === 'selected') {
      return {
        type: 'extension_ui_response',
        id,
        confirmed: outcome.optionId === 'confirm',
      };
    }
    if (outcome.type === 'rejected') {
      return { type: 'extension_ui_response', id, confirmed: false };
    }
    return { type: 'extension_ui_response', id, cancelled: true };
  }
  if (method === 'select') {
    if (outcome.type === 'selected') {
      return { type: 'extension_ui_response', id, value: outcome.optionId };
    }
    if (outcome.type === 'answers') {
      const values = outcome.values ?? {};
      const raw = values['choice'] ?? Object.values(values)[0];
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value === 'string') {
        return { type: 'extension_ui_response', id, value };
      }
    }
    return { type: 'extension_ui_response', id, cancelled: true };
  }
  if (outcome.type === 'answers') {
    const values = outcome.values ?? {};
    const raw = values['text'] ?? Object.values(values)[0];
    const value = Array.isArray(raw) ? raw.join('\n') : raw;
    if (typeof value === 'string') {
      return { type: 'extension_ui_response', id, value };
    }
  }
  if (outcome.type === 'selected') {
    return { type: 'extension_ui_response', id, value: outcome.optionId };
  }
  return { type: 'extension_ui_response', id, cancelled: true };
};

const uiResponseForMirror = (
  request: Record<string, unknown>,
  outcome: UiOutcome,
): Record<string, unknown> => {
  const id = str(request['id']) ?? '';
  const method = str(request['method']) ?? '';
  return responseFor(id, method, outcome);
};

const noticeEventsFor = (request: Record<string, unknown>): Array<Record<string, unknown>> => {
  const method = str(request['method']);
  if (!method || !isNoticeMethod(method)) return [];
  if (method === 'notify') {
    const message = str(request['message']);
    if (!message) return [];
    const notifyType = str(request['notifyType']);
    const level = notifyType === 'warning' || notifyType === 'error' ? 'warning' : 'info';
    return [{ type: 'notice', level, message }];
  }
  const title = str(request['title']);
  return title ? [{ type: 'session.info', title }] : [];
};

const isNoticeEvent = (event: Record<string, unknown>, level: string, message: string): boolean =>
  hasExactKeys(event, ['type', 'level', 'message']) &&
  event['type'] === 'notice' &&
  event['level'] === level &&
  event['message'] === message;

const isCancelledResponse = (response: Record<string, unknown>, id: string): boolean =>
  hasExactKeys(response, ['type', 'id', 'cancelled']) &&
  response['type'] === 'extension_ui_response' &&
  response['id'] === id &&
  response['cancelled'] === true;

const isValueResponse = (response: Record<string, unknown>, id: string, value: string): boolean =>
  hasExactKeys(response, ['type', 'id', 'value']) &&
  response['type'] === 'extension_ui_response' &&
  response['id'] === id &&
  response['value'] === value;

const isConfirmedResponse = (response: Record<string, unknown>, id: string, confirmed: boolean): boolean =>
  hasExactKeys(response, ['type', 'id', 'confirmed']) &&
  response['type'] === 'extension_ui_response' &&
  response['id'] === id &&
  response['confirmed'] === confirmed;

const isConfirmDraft = (
  draft: Record<string, unknown> | null,
  id: string,
  title: string,
  detail: string | undefined,
): boolean => {
  if (draft === null) return false;
  const expectedKeys =
    detail === undefined
      ? ['kind', 'behaviour', 'title', 'options', 'canDefer', 'native']
      : ['kind', 'behaviour', 'title', 'detail', 'options', 'canDefer', 'native'];
  if (!hasExactKeys(draft, expectedKeys)) return false;
  if (draft['kind'] !== 'permission' || draft['behaviour'] !== 'blocking') return false;
  if (draft['title'] !== title || draft['canDefer'] !== false) return false;
  if (detail !== undefined && draft['detail'] !== detail) return false;
  const native = draft['native'];
  if (
    !isRecord(native) ||
    !hasExactKeys(native, ['id', 'method']) ||
    native['id'] !== id ||
    native['method'] !== 'confirm'
  ) {
    return false;
  }
  const options = draft['options'];
  if (!Array.isArray(options) || options.length !== 2) return false;
  const first = options[0];
  const second = options[1];
  return (
    isRecord(first) &&
    hasExactKeys(first, ['id', 'label', 'kind', 'severity']) &&
    first['id'] === 'confirm' &&
    first['label'] === 'Confirm' &&
    first['kind'] === 'allow_once' &&
    first['severity'] === 'normal' &&
    isRecord(second) &&
    hasExactKeys(second, ['id', 'label', 'kind', 'severity']) &&
    second['id'] === 'deny' &&
    second['label'] === 'Deny' &&
    second['kind'] === 'reject_once' &&
    second['severity'] === 'dangerous'
  );
};

const isQuestionDraft = (draft: Record<string, unknown> | null, method: string, title: string): boolean => {
  if (draft === null) return false;
  if (!hasExactKeys(draft, ['kind', 'behaviour', 'title', 'questions', 'canDefer', 'native'])) {
    return false;
  }
  if (draft['kind'] !== 'question' || draft['behaviour'] !== 'blocking') return false;
  if (draft['title'] !== title || draft['canDefer'] !== false) return false;
  const native = draft['native'];
  return (
    isRecord(native) &&
    hasExactKeys(native, ['id', 'method']) &&
    typeof native['id'] === 'string' &&
    native['method'] === method
  );
};

const questionOf = (draft: Record<string, unknown>): Record<string, unknown> | undefined => {
  const questions = draft['questions'];
  if (!Array.isArray(questions) || questions.length !== 1) return undefined;
  const q = questions[0];
  return isRecord(q) ? q : undefined;
};

export const uiDraftRulesHold = () => {
  if (!scenario.startsWith('draft_')) return true;
  const request = requestFor(scenario);
  const draft = uiRequestDraftMirror(request);

  if (scenario === 'draft_confirm_full') {
    return isConfirmDraft(draft, 'ui-1', 'Allow?', 'Run migration');
  }
  if (scenario === 'draft_confirm_defaults') {
    return isConfirmDraft(draft, 'ui-1', 'Confirm action', undefined);
  }
  if (scenario === 'draft_confirm_empty_strings') {
    return isConfirmDraft(draft, 'ui-1', 'Confirm action', undefined);
  }
  if (scenario === 'draft_select_options') {
    if (!isQuestionDraft(draft, 'select', 'Pick mode') || draft === null) return false;
    const q = questionOf(draft);
    if (q === undefined) return false;
    if (!hasExactKeys(q, ['id', 'prompt', 'options'])) return false;
    if (q['id'] !== 'choice' || q['prompt'] !== 'Pick mode') return false;
    const options = q['options'];
    if (!Array.isArray(options) || options.length !== 2) return false;
    const first = options[0];
    const second = options[1];
    return (
      isRecord(first) &&
      hasExactKeys(first, ['id', 'label']) &&
      first['id'] === 'fast' &&
      first['label'] === 'fast' &&
      isRecord(second) &&
      hasExactKeys(second, ['id', 'label']) &&
      second['id'] === 'slow' &&
      second['label'] === 'slow'
    );
  }
  if (scenario === 'draft_select_defaults' || scenario === 'draft_select_nonarray_options') {
    if (!isQuestionDraft(draft, 'select', 'Select an option') || draft === null) return false;
    const q = questionOf(draft);
    if (q === undefined) return false;
    if (!hasExactKeys(q, ['id', 'prompt', 'options'])) return false;
    if (q['id'] !== 'choice' || q['prompt'] !== 'Select an option') return false;
    const options = q['options'];
    return Array.isArray(options) && options.length === 0;
  }
  if (scenario === 'draft_input_full') {
    if (!isQuestionDraft(draft, 'input', 'Branch?') || draft === null) return false;
    const q = questionOf(draft);
    return (
      q !== undefined &&
      hasExactKeys(q, ['id', 'prompt', 'header']) &&
      q['id'] === 'text' &&
      q['prompt'] === 'Branch?' &&
      q['header'] === 'main'
    );
  }
  if (scenario === 'draft_input_prefill_fallback') {
    if (!isQuestionDraft(draft, 'input', 'Input required') || draft === null) return false;
    const q = questionOf(draft);
    return (
      q !== undefined &&
      hasExactKeys(q, ['id', 'prompt', 'header']) &&
      q['id'] === 'text' &&
      q['prompt'] === 'Input required' &&
      q['header'] === 'draft'
    );
  }
  if (scenario === 'draft_input_defaults' || scenario === 'draft_input_nonstring_fields') {
    if (!isQuestionDraft(draft, 'input', 'Input required') || draft === null) return false;
    const q = questionOf(draft);
    return (
      q !== undefined &&
      hasExactKeys(q, ['id', 'prompt']) &&
      q['id'] === 'text' &&
      q['prompt'] === 'Input required'
    );
  }
  if (scenario === 'draft_editor_full') {
    if (!isQuestionDraft(draft, 'editor', 'Edit notes') || draft === null) return false;
    const q = questionOf(draft);
    return (
      q !== undefined &&
      hasExactKeys(q, ['id', 'prompt', 'header']) &&
      q['id'] === 'text' &&
      q['prompt'] === 'Edit notes' &&
      q['header'] === 'draft body'
    );
  }
  if (scenario === 'draft_editor_defaults') {
    if (!isQuestionDraft(draft, 'editor', 'Input required') || draft === null) return false;
    const q = questionOf(draft);
    return (
      q !== undefined &&
      hasExactKeys(q, ['id', 'prompt']) &&
      q['id'] === 'text' &&
      q['prompt'] === 'Input required'
    );
  }
  if (scenario === 'draft_prototype_methods') {
    const keys = ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__'];
    for (const key of keys) {
      if (uiRequestDraftMirror({ id: 'a', method: key }) !== null) return false;
      if (noticeEventsFor({ method: key, message: 'x' }).length !== 0) return false;
      if (!isCancelledResponse(uiResponseForMirror({ id: 'a', method: key }, { type: 'approved' }), 'a')) {
        return false;
      }
    }
    return true;
  }
  if (
    scenario === 'draft_unknown_method' ||
    scenario === 'draft_notify_method' ||
    scenario === 'draft_set_title' ||
    scenario === 'draft_empty_id' ||
    scenario === 'draft_missing_id' ||
    scenario === 'draft_missing_method' ||
    scenario === 'draft_empty_method'
  ) {
    return draft === null;
  }
  return false;
};

export const uiResponseRulesHold = () => {
  if (!scenario.startsWith('response_')) return true;
  const request = requestFor(scenario);
  const outcome = outcomeFor(scenario);
  const response = uiResponseForMirror(request, outcome);

  if (scenario === 'response_confirm_approved') return isConfirmedResponse(response, 'c1', true);
  if (scenario === 'response_confirm_rejected') return isConfirmedResponse(response, 'c1', false);
  if (scenario === 'response_confirm_selected_confirm') {
    return isConfirmedResponse(response, 'c1', true);
  }
  if (scenario === 'response_confirm_selected_deny') {
    return isConfirmedResponse(response, 'c1', false);
  }
  if (
    scenario === 'response_confirm_cancelled' ||
    scenario === 'response_confirm_submitted' ||
    scenario === 'response_select_cancelled' ||
    scenario === 'response_select_answers_empty_array' ||
    scenario === 'response_select_answers_nonstring' ||
    scenario === 'response_input_answers_nonstring' ||
    scenario === 'response_input_submitted' ||
    scenario === 'response_input_timed_out'
  ) {
    if (scenario === 'response_confirm_cancelled' || scenario === 'response_confirm_submitted') {
      return isCancelledResponse(response, 'c1');
    }
    if (scenario.startsWith('response_select_')) return isCancelledResponse(response, 's1');
    return isCancelledResponse(response, 'i1');
  }
  if (scenario === 'response_select_selected') return isValueResponse(response, 's1', 'fast');
  if (scenario === 'response_select_answers_choice') return isValueResponse(response, 's1', 'fast');
  if (scenario === 'response_select_answers_fallback') return isValueResponse(response, 's1', 'first');
  if (scenario === 'response_input_answers_text') return isValueResponse(response, 'i1', 'main');
  if (scenario === 'response_input_answers_fallback') return isValueResponse(response, 'i1', 'fallback');
  if (scenario === 'response_input_answers_array') {
    return isValueResponse(response, 'i1', 'line1\nline2');
  }
  if (scenario === 'response_input_answers_empty_array') return isValueResponse(response, 'i1', '');
  if (scenario === 'response_input_selected') return isValueResponse(response, 'i1', 'saved');
  if (scenario === 'response_editor_answers_text') {
    return isValueResponse(response, 'e1', 'edited body');
  }
  if (scenario === 'response_unknown_method' || scenario === 'response_prototype_method') {
    return isCancelledResponse(response, 'u1');
  }
  if (scenario === 'response_missing_id') return isConfirmedResponse(response, '', true);
  if (scenario === 'response_empty_method' || scenario === 'response_missing_method') {
    return isCancelledResponse(response, 'u1');
  }
  return false;
};

export const uiNoticeRulesHold = () => {
  if (!scenario.startsWith('notice_')) return true;
  const request = requestFor(scenario);
  const events = noticeEventsFor(request);
  if (scenario === 'notice_notify_warning') {
    return events.length === 1 && isNoticeEvent(events[0] as Record<string, unknown>, 'warning', 'Heads up');
  }
  if (scenario === 'notice_notify_error') {
    return events.length === 1 && isNoticeEvent(events[0] as Record<string, unknown>, 'warning', 'Failed');
  }
  if (scenario === 'notice_notify_info') {
    return events.length === 1 && isNoticeEvent(events[0] as Record<string, unknown>, 'info', 'FYI');
  }
  if (scenario === 'notice_notify_unknown_type') {
    return events.length === 1 && isNoticeEvent(events[0] as Record<string, unknown>, 'info', 'Debug');
  }
  if (scenario === 'notice_notify_missing_type') {
    return events.length === 1 && isNoticeEvent(events[0] as Record<string, unknown>, 'info', 'Plain');
  }
  if (scenario === 'notice_set_title') {
    if (events.length !== 1 || events[0] === undefined) return false;
    const event = events[0];
    return (
      hasExactKeys(event, ['type', 'title']) &&
      event['type'] === 'session.info' &&
      event['title'] === 'Pi Task'
    );
  }
  if (scenario === 'notice_prototype_methods') {
    const keys = ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__'];
    for (const key of keys) {
      if (noticeEventsFor({ method: key, message: 'x', title: 'T' }).length !== 0) return false;
    }
    return true;
  }
  return events.length === 0;
};
