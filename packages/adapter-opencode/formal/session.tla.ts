/**
 * MODELED — mirrors wrapper-specific lifecycle/mapping behaviour in
 * `packages/adapter-opencode/src/opencode-acp.ts` beyond `rules.tla.ts`:
 *   - `opencodeChildFrame` status/update lifecycle mapping;
 *   - `compactionFromMarker`, `retryFromMarker`, `backgroundFromMarker` and
 *     `opencodeTaskPid` marker rules (including metadata/text precedence and
 *     PID/kind/status guards);
 *   - `childSessionMarker` marker cascade (compaction, then retry, then
 *     background, with empty-array marker results shadowing later markers);
 *   - `opencodeFormAsk` / `choiceAsEnum` schema conversion;
 *   - the compaction `holdPromptUsage` state machine from
 *     `packages/acp/src/session.ts` (opencode's spec sets it true, with
 *     `compactionFromMarker` as marker and no `fromTurn`).
 * TLA-ts cannot import `opencode-acp.ts` because it pulls `@dirijen/acp` /
 * `@dirijen/exec` / `@dirijen/platform` and their Node built-ins, so the rules
 * are replicated here.
 *
 * State: `childPhase`/`childPrevPhase`/`childLastEvent`/`childLastStatus`
 * model the observable subagent lifetime across frames; `compactPhase` and
 * `compactUsage` model the held-usage compaction lifecycle; `scenario` selects
 * one representative marker/form/frame/background/task-PID input branch.
 * Bounds: 6 child statuses; 3 child phases; 6 compact phases; 3 usage states;
 * bounded literal scenario enum; every array in inputs is length ≤3.
 * No constraints or symmetry reductions.
 * Exclusions: real ACP JSON-RPC transport, process liveness
 * (`isProcessAlive`), filesystem reads, complete event vocabulary outside the
 * wrapper's markers, exact error formatting beyond the mirrored fields.
 *
 * @covers packages/adapter-opencode/src/opencode-acp.ts packages/acp/src/session.ts
 */
type ChildStatus = 'created' | 'running' | 'completed' | 'failed' | 'interrupted' | 'unknown';
type ChildPhase = 'idle' | 'open' | 'closed';
type ChildEvent = 'none' | 'started' | 'finished_ok' | 'finished_failed' | 'finished_cancelled';
type CompactPhase =
  | 'open'
  | 'reported_ok'
  | 'reported_failed'
  | 'finished_reported_ok'
  | 'finished_reported_failed'
  | 'finished_no_outcome';
type CompactUsage = 'none' | 'held' | 'forwarded';
type Scenario =
  | 'state_machine'
  | 'child_missing_id'
  | 'child_non_object'
  | 'child_unknown_type'
  | 'child_update_missing'
  | 'child_update_raw'
  | 'child_update_retry'
  | 'child_update_retry_clear'
  | 'child_update_compaction'
  | 'child_update_compaction_invalid_shadows_retry'
  | 'child_status_title_present'
  | 'child_status_title_absent'
  | 'compaction_absent'
  | 'compaction_non_object_meta'
  | 'compaction_null_marker'
  | 'compaction_empty_marker'
  | 'compaction_started'
  | 'compaction_in_progress'
  | 'compaction_completed'
  | 'compaction_failed'
  | 'compaction_cancelled_with_error'
  | 'compaction_invalid_status'
  | 'retry_absent'
  | 'retry_null_clear'
  | 'retry_attempt_message'
  | 'retry_error_type_fallback'
  | 'retry_default_reason'
  | 'retry_non_number_attempt'
  | 'retry_non_object_meta'
  | 'form_null'
  | 'form_missing_schema'
  | 'form_missing_properties'
  | 'form_valid_basic'
  | 'form_default_title'
  | 'form_required_filters_nonstrings'
  | 'form_oneof_to_enum'
  | 'form_anyof_to_enum'
  | 'form_oneof_precedes_anyof'
  | 'form_partial_arm_unchanged'
  | 'form_empty_const_unchanged'
  | 'form_non_object_arm_unchanged'
  | 'form_non_string_field_unchanged'
  | 'form_no_arms_unchanged'
  | 'form_empty_properties'
  | 'marker_cascade_compaction'
  | 'marker_cascade_retry'
  | 'marker_cascade_background'
  | 'marker_cascade_shadowed'
  | 'bg_metadata_running_shell_id'
  | 'bg_text_moved_shell_id'
  | 'bg_metadata_running_no_text'
  | 'bg_metadata_completed_text_moved'
  | 'bg_metadata_exit_text_moved'
  | 'bg_metadata_exit_nonnumber_text_moved'
  | 'bg_non_execute_kind'
  | 'bg_empty_raw_kind'
  | 'bg_kind_absent_text_moved'
  | 'bg_text_moved_no_shell_id'
  | 'bg_chunk_completed'
  | 'bg_chunk_failed'
  | 'bg_chunk_finished'
  | 'bg_chunk_exited'
  | 'bg_user_chunk_failed'
  | 'bg_chunk_unrelated'
  | 'bg_in_progress_update'
  | 'pid_ok'
  | 'pid_kind_absent_ok'
  | 'pid_non_execute'
  | 'pid_status_not_completed'
  | 'pid_wrong_session_update'
  | 'pid_meta_not_running'
  | 'pid_zero'
  | 'pid_negative'
  | 'pid_float'
  | 'pid_string'
  | 'pid_missing_shell_id'
  | 'pid_empty_shell_id'
  | 'pid_exit_present_still_extracts'
  | 'pid_unsafe_integer';

let childPhase: ChildPhase = 'idle';
let childPrevPhase: ChildPhase = 'idle';
let childLastEvent: ChildEvent = 'none';
let childLastStatus: ChildStatus = 'running';
let compactPhase: CompactPhase = 'open';
let compactUsage: CompactUsage = 'none';
let compactError = false;
let scenario: Scenario = 'child_update_retry';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
  if (next === 'state_machine') return;
  // Scenario branches are pure value checks with canonical lifecycle state, so
  // independent state-machine variables do not multiply the scenario states.
  childPhase = 'idle';
  childPrevPhase = 'idle';
  childLastEvent = 'none';
  childLastStatus = 'running';
  compactPhase = 'open';
  compactUsage = 'none';
  compactError = false;
};

export const applyChildStatus = (status: ChildStatus) => {
  if (scenario !== 'state_machine') return;
  childPrevPhase = childPhase;
  childLastStatus = status;
  if (status === 'created') {
    childLastEvent = 'started';
    childPhase = 'open';
    return;
  }
  if (status === 'completed') {
    childLastEvent = 'finished_ok';
    childPhase = 'closed';
    return;
  }
  if (status === 'failed') {
    childLastEvent = 'finished_failed';
    childPhase = 'closed';
    return;
  }
  if (status === 'interrupted') {
    childLastEvent = 'finished_cancelled';
    childPhase = 'closed';
    return;
  }
  // `running` and unknown statuses are progress/ignored, never a start/finish.
  childLastEvent = 'none';
};

export const applyCompactOutcome = (status: 'completed' | 'failed') => {
  if (scenario !== 'state_machine') return;
  if (
    compactPhase === 'finished_reported_ok' ||
    compactPhase === 'finished_reported_failed' ||
    compactPhase === 'finished_no_outcome'
  ) {
    return;
  }
  if (status === 'failed') {
    compactPhase = 'reported_failed';
    return;
  }
  // A prior failed outcome stays sticky: `failed` is never cleared by a later update.
  if (compactPhase === 'reported_failed') {
    compactPhase = 'reported_failed';
  } else {
    compactPhase = 'reported_ok';
  }
};

export const applyCompactUsage = () => {
  if (scenario !== 'state_machine') return;
  if (
    compactPhase === 'finished_reported_ok' ||
    compactPhase === 'finished_reported_failed' ||
    compactPhase === 'finished_no_outcome'
  ) {
    return;
  }
  if (compactPhase === 'open') {
    // holdPromptUsage: pre-outcome usage is held, never forwarded.
    compactUsage = 'held';
  } else {
    compactUsage = 'forwarded';
  }
};

export const finishCompact = (stopReason: 'end_turn' | 'cancelled' | 'error', hadError: boolean) => {
  if (scenario !== 'state_machine') return;
  if (
    compactPhase === 'finished_reported_ok' ||
    compactPhase === 'finished_reported_failed' ||
    compactPhase === 'finished_no_outcome'
  ) {
    return;
  }
  if (compactPhase === 'reported_failed') {
    compactPhase = 'finished_reported_failed';
    compactError = hadError || stopReason !== 'cancelled';
    return;
  }
  if (compactPhase === 'reported_ok') {
    compactPhase = 'finished_reported_ok';
    compactError = hadError;
    return;
  }
  // No marker outcome and no fromTurn: promptCompaction synthesizes failure and
  // emits an error unless the prompt stopped as cancelled.
  compactPhase = 'finished_no_outcome';
  compactError = hadError || stopReason !== 'cancelled';
};

// --- mirrored helpers --------------------------------------------------------

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

interface EventOut {
  type: string;
  [key: string]: unknown;
}

const compactionEvents = (record: Record<string, unknown>): EventOut[] => {
  const raw = record['status'];
  const status =
    raw === 'in_progress' || raw === 'started'
      ? 'started'
      : raw === 'completed'
        ? 'completed'
        : raw === 'failed' || raw === 'cancelled' || raw === 'canceled'
          ? 'failed'
          : undefined;
  if (status === undefined) return [];
  const error = typeof record['error'] === 'string' && record['error'] !== '' ? record['error'] : undefined;
  const events: EventOut[] = [{ type: 'compaction', status }];
  if (status === 'failed' && error !== undefined) events.push({ type: 'error', message: error });
  return events;
};

const compactionFromMarker = (update: Record<string, unknown>): EventOut[] | null => {
  const meta = obj(update['_meta']);
  const marker = meta ? obj(meta['opencode/compaction']) : undefined;
  if (!marker) return null;
  return compactionEvents(marker);
};

const retryFromMarker = (update: Record<string, unknown>): EventOut[] | null => {
  const meta = obj(update['_meta']);
  if (!meta || !('opencode/retry' in meta)) return null;
  const retry = obj(meta['opencode/retry']);
  if (!retry) return [];
  const error = obj(retry['error']);
  return [
    {
      type: 'retry',
      attempt: typeof retry['attempt'] === 'number' ? retry['attempt'] : 1,
      reason: str(error?.['message']) ?? str(error?.['type']) ?? 'the request failed',
      willRetry: true,
    },
  ];
};

const updateTexts = (record: Record<string, unknown>): string[] => {
  const texts: string[] = [];
  const push = (value: unknown): void => {
    const text = str(value);
    if (text) texts.push(text);
    const rec = obj(value);
    if (rec) {
      const own = str(rec['text']) ?? str(obj(rec['content'])?.['text']) ?? str(rec['output']);
      if (own) texts.push(own);
    }
  };
  if (Array.isArray(record['content'])) {
    for (const item of record['content']) {
      push(item);
      push(obj(item)?.['content']);
    }
  } else {
    push(record['content']);
  }
  push(record['rawOutput']);
  return texts;
};

const backgroundFromMarker = (update: Record<string, unknown>): EventOut[] | null => {
  const kind = str(update['sessionUpdate']);
  if (kind === 'tool_call_update' && str(update['status']) === 'completed') {
    if (update['kind'] !== undefined && update['kind'] !== 'execute') return null;
    const meta = obj(obj(update['rawOutput'])?.['metadata']);
    if (
      meta !== undefined &&
      ((meta['status'] !== undefined && meta['status'] !== 'running') || typeof meta['exit'] === 'number')
    ) {
      return null;
    }
    const joined = updateTexts(update).join('\n');
    const shellIdFromMeta = str(meta?.['status']) === 'running' ? str(meta?.['shellID']) : undefined;
    const match = /shell ID:\s*([A-Za-z0-9_-]+)/.exec(joined);
    const shellId = shellIdFromMeta ?? (match ? match[1] : undefined);
    if (shellId !== undefined && (shellIdFromMeta !== undefined || /moved to the background/i.test(joined))) {
      const title = str(update['title']);
      return [
        {
          type: 'task.started',
          taskId: shellId,
          kind: 'shell',
          ...(title ? { title } : {}),
        },
      ];
    }
    return null;
  }
  if (kind === 'agent_message_chunk' || kind === 'user_message_chunk') {
    const text = updateTexts(update).join('').trim();
    const match = /^Background command (completed|failed|finished|exited)\b/.exec(text);
    if (!match) return null;
    return [
      {
        type: 'task.finished',
        taskId: '',
        status: match[1] === 'failed' ? 'failed' : 'ok',
      },
    ];
  }
  return null;
};

const childSessionMarker = (update: Record<string, unknown>): EventOut[] | null =>
  compactionFromMarker(update) ?? retryFromMarker(update) ?? backgroundFromMarker(update);

const eventsFromUpdateMirror = (update: unknown): EventOut[] => {
  const record = obj(update);
  if (!record) return [];
  const kind = String(record['sessionUpdate'] ?? '');
  let generic: EventOut[] | undefined;
  if (kind === 'session_info_update') {
    const title = str(record['title']);
    generic = title ? [{ type: 'session.info', title }] : [];
  } else if (kind === 'agent_message_chunk') {
    const content = obj(record['content']);
    if (content && content['type'] === 'text' && typeof content['text'] === 'string') {
      generic = [{ type: 'text.delta', text: content['text'] }];
    } else {
      generic = [{ type: 'raw', transport: 'acp', payload: record }];
    }
  }
  const vendor = childSessionMarker(record) ?? undefined;
  if (vendor !== undefined) {
    const base = generic ?? [];
    return [...base, ...vendor];
  }
  return generic ?? [{ type: 'raw', transport: 'acp', payload: record }];
};

const opencodeChildFrame = (params: unknown): { agentId: string; events: EventOut[] } | null => {
  const frame = obj(params);
  const agentId = str(frame?.['childSessionId']);
  if (!frame || !agentId) return null;
  const title = str(frame['title']);

  if (frame['type'] === 'status') {
    const status = str(frame['status']);
    if (status === 'completed' || status === 'failed' || status === 'interrupted') {
      return {
        agentId,
        events: [
          {
            type: 'subagent.finished',
            agentId,
            status: status === 'completed' ? 'ok' : status === 'interrupted' ? 'cancelled' : 'failed',
          },
        ],
      };
    }
    if (status !== 'created') return { agentId, events: [] };
    return { agentId, events: [{ type: 'subagent.started', agentId, ...(title ? { title } : {}) }] };
  }
  if (frame['type'] !== 'update') return null;
  const update = obj(frame['update']);
  if (!update) return null;
  return { agentId, events: eventsFromUpdateMirror(update) };
};

const opencodeTaskPid = (update: Record<string, unknown>): { taskId: string; pid: number } | null => {
  if (str(update['sessionUpdate']) !== 'tool_call_update' || str(update['status']) !== 'completed') {
    return null;
  }
  if (update['kind'] !== undefined && update['kind'] !== 'execute') return null;
  const meta = obj(obj(update['rawOutput'])?.['metadata']);
  if (str(meta?.['status']) !== 'running') return null;
  const taskId = str(meta?.['shellID']);
  const pid = meta?.['pid'];
  if (!taskId || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return null;
  return { taskId, pid };
};

const choiceAsEnum = (field: unknown): unknown => {
  const record = obj(field);
  if (record?.['type'] !== 'string') return field;
  let arms: unknown[] | undefined;
  const oneOf = record['oneOf'];
  const anyOf = record['anyOf'];
  if (Array.isArray(oneOf) && oneOf.length > 0) arms = oneOf;
  else if (Array.isArray(anyOf) && anyOf.length > 0) arms = anyOf;
  if (!arms) return field;
  const values: string[] = [];
  let allOk = true;
  for (const arm of arms) {
    const value = str(obj(arm)?.['const']);
    if (value === undefined) {
      allOk = false;
    } else {
      values.push(value);
    }
  }
  return allOk && values.length === arms.length ? { ...record, enum: values } : field;
};

const opencodeFormAsk = (params: unknown): Record<string, unknown> | null => {
  const record = obj(params);
  const schema = obj(record?.['requestedSchema']);
  const properties = obj(schema?.['properties']);
  if (!record || !schema || !properties) return null;
  const required: string[] = [];
  if (Array.isArray(schema['required'])) {
    for (const key of schema['required']) {
      if (typeof key === 'string') required.push(key);
    }
  }
  const mappedProperties: Record<string, unknown> = {};
  for (const key of Object.keys(properties)) {
    mappedProperties[key] = choiceAsEnum(properties[key]);
  }
  return {
    kind: 'form',
    title: str(record['message']) ?? 'The agent needs a form',
    schema: { type: 'object', properties: mappedProperties, required },
    behaviour: 'blocking',
    canDefer: false,
    native: params,
  };
};

const eventByType = (events: EventOut[] | null, type: string): EventOut | undefined => {
  if (events === null) return undefined;
  for (const event of events) {
    if (event.type === type) return event;
  }
  return undefined;
};

const shellUpdate = (
  contentText: string,
  metadata: Record<string, unknown> | undefined,
  kind: unknown,
  status: unknown,
): Record<string, unknown> => {
  const update: Record<string, unknown> = {
    sessionUpdate: 'tool_call_update',
    status,
    content: contentText === '' ? [] : [{ type: 'content', content: { type: 'text', text: contentText } }],
  };
  if (kind !== 'absent') update['kind'] = kind;
  if (metadata !== undefined) update['rawOutput'] = { metadata };
  return update;
};

// --- invariants --------------------------------------------------------------

export const childLifecycleStateMachineValid = () => {
  if (childLastStatus === 'created') {
    return childLastEvent === 'started' && childPhase === 'open';
  }
  if (childLastStatus === 'completed') {
    return childLastEvent === 'finished_ok' && childPhase === 'closed';
  }
  if (childLastStatus === 'failed') {
    return childLastEvent === 'finished_failed' && childPhase === 'closed';
  }
  if (childLastStatus === 'interrupted') {
    return childLastEvent === 'finished_cancelled' && childPhase === 'closed';
  }
  return (
    (childLastStatus === 'running' || childLastStatus === 'unknown') &&
    childLastEvent === 'none' &&
    childPhase === childPrevPhase
  );
};

export const compactUsageHoldValid = () => {
  if (compactUsage === 'forwarded') {
    return (
      compactPhase === 'reported_ok' ||
      compactPhase === 'reported_failed' ||
      compactPhase === 'finished_reported_ok' ||
      compactPhase === 'finished_reported_failed'
    );
  }
  if (compactPhase === 'open') {
    return !compactError;
  }
  if (compactPhase === 'finished_no_outcome') {
    return true;
  }
  if (compactError) {
    return compactPhase === 'finished_reported_ok' || compactPhase === 'finished_reported_failed';
  }
  return true;
};

export const compactFailureSticky = (before: { compactPhase: CompactPhase }) => {
  const wasFailed =
    before.compactPhase === 'reported_failed' ||
    before.compactPhase === 'finished_reported_failed' ||
    before.compactPhase === 'finished_no_outcome';
  const isFailed =
    compactPhase === 'reported_failed' ||
    compactPhase === 'finished_reported_failed' ||
    compactPhase === 'finished_no_outcome';
  return !wasFailed || isFailed;
};

export const childFrameScenariosValid = () => {
  if (!scenario.startsWith('child_')) return true;
  if (scenario === 'child_missing_id') {
    return opencodeChildFrame({ type: 'status', status: 'created' }) === null;
  }
  if (scenario === 'child_non_object') return opencodeChildFrame(null) === null;
  if (scenario === 'child_unknown_type') {
    return opencodeChildFrame({ childSessionId: 'c1', type: 'mystery', status: 'created' }) === null;
  }
  if (scenario === 'child_update_missing') {
    return opencodeChildFrame({ childSessionId: 'c1', type: 'update' }) === null;
  }
  if (scenario === 'child_update_raw') {
    const frame = opencodeChildFrame({
      childSessionId: 'c1',
      type: 'update',
      update: { sessionUpdate: 'mystery' },
    });
    return (
      frame !== null && frame.agentId === 'c1' && frame.events.length === 1 && frame.events[0]?.type === 'raw'
    );
  }
  if (scenario === 'child_update_retry') {
    const frame = opencodeChildFrame({
      childSessionId: 'c1',
      type: 'update',
      update: {
        sessionUpdate: 'session_info_update',
        _meta: { 'opencode/retry': { attempt: 2, error: { message: 'rate limited' } } },
      },
    });
    const retry = eventByType(frame?.events ?? null, 'retry');
    return (
      frame !== null &&
      frame.agentId === 'c1' &&
      frame.events.length === 1 &&
      retry?.['attempt'] === 2 &&
      retry?.['reason'] === 'rate limited' &&
      retry?.['willRetry'] === true
    );
  }
  if (scenario === 'child_update_retry_clear') {
    const frame = opencodeChildFrame({
      childSessionId: 'c1',
      type: 'update',
      update: { sessionUpdate: 'session_info_update', _meta: { 'opencode/retry': null } },
    });
    return frame !== null && frame.agentId === 'c1' && frame.events.length === 0;
  }
  if (scenario === 'child_update_compaction') {
    const frame = opencodeChildFrame({
      childSessionId: 'c1',
      type: 'update',
      update: {
        sessionUpdate: 'session_info_update',
        _meta: { 'opencode/compaction': { status: 'completed' } },
      },
    });
    const compaction = eventByType(frame?.events ?? null, 'compaction');
    return frame !== null && frame.events.length === 1 && compaction?.['status'] === 'completed';
  }
  if (scenario === 'child_update_compaction_invalid_shadows_retry') {
    const frame = opencodeChildFrame({
      childSessionId: 'c1',
      type: 'update',
      update: {
        sessionUpdate: 'session_info_update',
        _meta: {
          'opencode/compaction': { status: 'nonsense' },
          'opencode/retry': { attempt: 2, error: { message: 'would be retry' } },
        },
      },
    });
    // compactionFromMarker returns [] (recognized ignore), which is non-null and
    // therefore shadows the later retry marker in childSessionMarker.
    return frame !== null && frame.events.length === 0;
  }
  if (scenario === 'child_status_title_present') {
    const frame = opencodeChildFrame({
      childSessionId: 'c1',
      type: 'status',
      status: 'created',
      title: 'Explore',
    });
    const started = eventByType(frame?.events ?? null, 'subagent.started');
    return frame !== null && frame.events.length === 1 && started?.['title'] === 'Explore';
  }
  const frame = opencodeChildFrame({
    childSessionId: 'c1',
    type: 'status',
    status: 'created',
    title: '',
  });
  return frame !== null && frame.events.length === 1 && !('title' in (frame.events[0] ?? {}));
};

export const compactionRulesValid = () => {
  if (!scenario.startsWith('compaction_')) return true;
  if (scenario === 'compaction_absent') return compactionFromMarker({}) === null;
  if (scenario === 'compaction_non_object_meta') {
    return compactionFromMarker({ _meta: 'nope' }) === null;
  }
  if (scenario === 'compaction_null_marker') {
    return compactionFromMarker({ _meta: { 'opencode/compaction': null } }) === null;
  }
  if (scenario === 'compaction_empty_marker') {
    const events = compactionFromMarker({ _meta: { 'opencode/compaction': {} } });
    return events !== null && events.length === 0;
  }
  if (scenario === 'compaction_started') {
    const events = compactionFromMarker({ _meta: { 'opencode/compaction': { status: 'started' } } });
    return events !== null && events.length === 1 && events[0]?.['status'] === 'started';
  }
  if (scenario === 'compaction_in_progress') {
    const events = compactionFromMarker({ _meta: { 'opencode/compaction': { status: 'in_progress' } } });
    return events !== null && events.length === 1 && events[0]?.['status'] === 'started';
  }
  if (scenario === 'compaction_completed') {
    const events = compactionFromMarker({ _meta: { 'opencode/compaction': { status: 'completed' } } });
    return events !== null && events.length === 1 && events[0]?.['status'] === 'completed';
  }
  if (scenario === 'compaction_failed') {
    const events = compactionFromMarker({
      _meta: { 'opencode/compaction': { status: 'failed', error: 'boom' } },
    });
    return (
      events !== null &&
      events.length === 2 &&
      events[0]?.['status'] === 'failed' &&
      events[1]?.['type'] === 'error' &&
      events[1]?.['message'] === 'boom'
    );
  }
  if (scenario === 'compaction_cancelled_with_error') {
    const events = compactionFromMarker({
      _meta: { 'opencode/compaction': { status: 'cancelled', error: 'stopped' } },
    });
    return (
      events !== null &&
      events.length === 2 &&
      events[0]?.['status'] === 'failed' &&
      events[1]?.['type'] === 'error' &&
      events[1]?.['message'] === 'stopped'
    );
  }
  const events = compactionFromMarker({ _meta: { 'opencode/compaction': { status: 'weird' } } });
  return events !== null && events.length === 0;
};

export const retryRulesValid = () => {
  if (!scenario.startsWith('retry_')) return true;
  if (scenario === 'retry_absent') return retryFromMarker({ _meta: {} }) === null;
  if (scenario === 'retry_null_clear') {
    const events = retryFromMarker({ _meta: { 'opencode/retry': null } });
    return events !== null && events.length === 0;
  }
  if (scenario === 'retry_non_object_meta') return retryFromMarker({ _meta: 7 }) === null;
  if (scenario === 'retry_attempt_message') {
    const events = retryFromMarker({
      _meta: { 'opencode/retry': { attempt: 3, error: { message: 'busy', type: 'rate' } } },
    });
    return (
      events !== null &&
      events.length === 1 &&
      events[0]?.['type'] === 'retry' &&
      events[0]?.['attempt'] === 3 &&
      events[0]?.['reason'] === 'busy' &&
      events[0]?.['willRetry'] === true
    );
  }
  if (scenario === 'retry_error_type_fallback') {
    const events = retryFromMarker({
      _meta: { 'opencode/retry': { attempt: 1.5, error: { message: '', type: 'timeout' } } },
    });
    return events !== null && events[0]?.['reason'] === 'timeout' && events[0]?.['attempt'] === 1.5;
  }
  if (scenario === 'retry_default_reason') {
    const events = retryFromMarker({ _meta: { 'opencode/retry': { attempt: 0 } } });
    return events !== null && events[0]?.['reason'] === 'the request failed' && events[0]?.['attempt'] === 0;
  }
  const events = retryFromMarker({ _meta: { 'opencode/retry': { attempt: '2' } } });
  return events !== null && events[0]?.['attempt'] === 1;
};

export const formRulesValid = () => {
  if (!scenario.startsWith('form_')) return true;
  if (scenario === 'form_null') return opencodeFormAsk(null) === null;
  if (scenario === 'form_missing_schema') return opencodeFormAsk({ message: 'x' }) === null;
  if (scenario === 'form_missing_properties') {
    return opencodeFormAsk({ requestedSchema: { type: 'object' } }) === null;
  }
  if (scenario === 'form_valid_basic') {
    const draft = opencodeFormAsk({
      mode: 'form',
      message: 'Questions',
      requestedSchema: {
        type: 'object',
        required: ['q0'],
        properties: { q0: { type: 'string', title: 'Name' }, other: { type: 'string' } },
      },
    });
    const schema = obj(draft?.['schema']);
    const props = obj(schema?.['properties']);
    return (
      draft !== null &&
      draft['kind'] === 'form' &&
      draft['title'] === 'Questions' &&
      draft['behaviour'] === 'blocking' &&
      draft['canDefer'] === false &&
      schema?.['type'] === 'object' &&
      props?.['q0'] !== undefined &&
      props?.['other'] !== undefined
    );
  }
  if (scenario === 'form_default_title') {
    const draft = opencodeFormAsk({ requestedSchema: { type: 'object', properties: {} } });
    return draft !== null && draft['title'] === 'The agent needs a form';
  }
  if (scenario === 'form_required_filters_nonstrings') {
    const draft = opencodeFormAsk({
      requestedSchema: { type: 'object', properties: {}, required: ['q0', 7, '', 'q1'] },
    });
    const schema = obj(draft?.['schema']);
    const required = schema?.['required'];
    return Array.isArray(required) && required.length === 3;
  }
  if (scenario === 'form_oneof_to_enum') {
    const draft = opencodeFormAsk({
      requestedSchema: {
        type: 'object',
        properties: {
          color: {
            type: 'string',
            title: 'Color',
            oneOf: [{ const: 'red', title: 'Red' }, { const: 'blue' }],
          },
        },
      },
    });
    const props = obj(obj(draft?.['schema'])?.['properties']);
    const field = obj(props?.['color']);
    const values = field?.['enum'];
    return (
      Array.isArray(values) &&
      values.length === 2 &&
      values[0] === 'red' &&
      values[1] === 'blue' &&
      field?.['title'] === 'Color'
    );
  }
  if (scenario === 'form_anyof_to_enum') {
    const draft = opencodeFormAsk({
      requestedSchema: {
        type: 'object',
        properties: { mode: { type: 'string', anyOf: [{ const: 'a' }, { const: 'b' }] } },
      },
    });
    const props = obj(obj(draft?.['schema'])?.['properties']);
    const values = obj(props?.['mode'])?.['enum'];
    return Array.isArray(values) && values.length === 2 && values[1] === 'b';
  }
  if (scenario === 'form_oneof_precedes_anyof') {
    const draft = opencodeFormAsk({
      requestedSchema: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            oneOf: [{ const: 'x' }],
            anyOf: [{ const: 'y' }, { const: 'z' }],
          },
        },
      },
    });
    const props = obj(obj(draft?.['schema'])?.['properties']);
    const values = obj(props?.['mode'])?.['enum'];
    return Array.isArray(values) && values.length === 1 && values[0] === 'x';
  }
  if (scenario === 'form_partial_arm_unchanged') {
    const draft = opencodeFormAsk({
      requestedSchema: {
        type: 'object',
        properties: {
          size: {
            type: 'string',
            oneOf: [{ const: 's' }, { type: 'string', minLength: 3 }],
          },
        },
      },
    });
    const props = obj(obj(draft?.['schema'])?.['properties']);
    const field = obj(props?.['size']);
    const oneOf = field?.['oneOf'];
    return field?.['enum'] === undefined && Array.isArray(oneOf) && oneOf.length === 2;
  }
  if (scenario === 'form_empty_const_unchanged') {
    const draft = opencodeFormAsk({
      requestedSchema: {
        type: 'object',
        properties: { empty: { type: 'string', oneOf: [{ const: '' }] } },
      },
    });
    const props = obj(obj(draft?.['schema'])?.['properties']);
    const field = obj(props?.['empty']);
    return field?.['enum'] === undefined && field?.['oneOf'] !== undefined;
  }
  if (scenario === 'form_non_object_arm_unchanged') {
    const draft = opencodeFormAsk({
      requestedSchema: {
        type: 'object',
        properties: { weird: { type: 'string', oneOf: ['x'] } },
      },
    });
    const props = obj(obj(draft?.['schema'])?.['properties']);
    return obj(props?.['weird'])?.['enum'] === undefined;
  }
  if (scenario === 'form_non_string_field_unchanged') {
    const draft = opencodeFormAsk({
      requestedSchema: {
        type: 'object',
        properties: { count: { type: 'number', oneOf: [{ const: '1' }] } },
      },
    });
    const props = obj(obj(draft?.['schema'])?.['properties']);
    const field = obj(props?.['count']);
    return field?.['enum'] === undefined && field?.['oneOf'] !== undefined;
  }
  if (scenario === 'form_no_arms_unchanged') {
    const draft = opencodeFormAsk({
      requestedSchema: {
        type: 'object',
        properties: { free: { type: 'string', title: 'Free' } },
      },
    });
    const props = obj(obj(draft?.['schema'])?.['properties']);
    const field = obj(props?.['free']);
    return field?.['enum'] === undefined && field?.['title'] === 'Free';
  }
  const draft = opencodeFormAsk({
    requestedSchema: {
      type: 'object',
      properties: { free: { type: 'string', oneOf: [], anyOf: [] } },
    },
  });
  const props = obj(obj(draft?.['schema'])?.['properties']);
  return draft !== null && obj(props?.['free'])?.['enum'] === undefined;
};

export const markerCascadeAndBackgroundValid = () => {
  if (scenario.startsWith('marker_cascade_')) {
    if (scenario === 'marker_cascade_compaction') {
      const events = childSessionMarker({
        _meta: {
          'opencode/compaction': { status: 'completed' },
          'opencode/retry': { attempt: 2, error: { message: 'r' } },
        },
      });
      return events !== null && events.length === 1 && events[0]?.['type'] === 'compaction';
    }
    if (scenario === 'marker_cascade_retry') {
      const events = childSessionMarker({
        _meta: { 'opencode/retry': { attempt: 2, error: { message: 'r' } } },
        content: { type: 'text', text: 'Command moved to the background (shell ID: sh1).' },
      });
      return events !== null && events.length === 1 && events[0]?.['type'] === 'retry';
    }
    if (scenario === 'marker_cascade_background') {
      const events = childSessionMarker({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        content: { type: 'text', text: 'Command moved to the background (shell ID: sh1).' },
      });
      return events !== null && events.length === 1 && events[0]?.['type'] === 'task.started';
    }
    const events = childSessionMarker({
      _meta: { 'opencode/compaction': { status: 'unknown' }, 'opencode/retry': { attempt: 2 } },
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: { type: 'text', text: 'Command moved to the background (shell ID: sh1).' },
    });
    return events !== null && events.length === 0;
  }
  if (!scenario.startsWith('bg_')) return true;
  if (scenario === 'bg_metadata_running_shell_id') {
    const events = backgroundFromMarker({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      kind: 'execute',
      rawOutput: { metadata: { status: 'running', shellID: 'sh1', pid: 42 } },
    });
    return (
      events !== null &&
      events.length === 1 &&
      events[0]?.['taskId'] === 'sh1' &&
      events[0]?.['kind'] === 'shell'
    );
  }
  if (scenario === 'bg_text_moved_shell_id') {
    const events = backgroundFromMarker(
      shellUpdate('Command moved to the background (shell ID: sh2).', undefined, 'execute', 'completed'),
    );
    return events !== null && events.length === 1 && events[0]?.['taskId'] === 'sh2';
  }
  if (scenario === 'bg_metadata_running_no_text') {
    const events = backgroundFromMarker({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      rawOutput: { metadata: { status: 'running', shellID: 'sh3' } },
    });
    return events !== null && events.length === 1 && events[0]?.['taskId'] === 'sh3';
  }
  if (scenario === 'bg_metadata_completed_text_moved') {
    return (
      backgroundFromMarker(
        shellUpdate(
          'Command moved to the background (shell ID: sh4).',
          { status: 'completed', exit: 0 },
          'execute',
          'completed',
        ),
      ) === null
    );
  }
  if (scenario === 'bg_metadata_exit_text_moved') {
    return (
      backgroundFromMarker(
        shellUpdate('Command moved to the background (shell ID: sh4).', { exit: 1 }, 'execute', 'completed'),
      ) === null
    );
  }
  if (scenario === 'bg_metadata_exit_nonnumber_text_moved') {
    const events = backgroundFromMarker(
      shellUpdate(
        'Command moved to the background (shell ID: sh5).',
        { status: 'running', exit: '1', shellID: 'sh5' },
        'execute',
        'completed',
      ),
    );
    return events !== null && events.length === 1 && events[0]?.['taskId'] === 'sh5';
  }
  if (scenario === 'bg_non_execute_kind') {
    return (
      backgroundFromMarker(
        shellUpdate('Command moved to the background (shell ID: sh6).', undefined, 'read', 'completed'),
      ) === null
    );
  }
  if (scenario === 'bg_empty_raw_kind') {
    return (
      backgroundFromMarker(
        shellUpdate('Command moved to the background (shell ID: sh6).', undefined, '', 'completed'),
      ) === null
    );
  }
  if (scenario === 'bg_kind_absent_text_moved') {
    const events = backgroundFromMarker(
      shellUpdate('Command moved to the background (shell ID: sh7).', undefined, 'absent', 'completed'),
    );
    return events !== null && events.length === 1 && events[0]?.['taskId'] === 'sh7';
  }
  if (scenario === 'bg_text_moved_no_shell_id') {
    return (
      backgroundFromMarker(
        shellUpdate('Command moved to the background.', undefined, 'execute', 'completed'),
      ) === null
    );
  }
  if (scenario === 'bg_chunk_completed') {
    const events = backgroundFromMarker({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Background command completed: done' },
    });
    return events !== null && events[0]?.['taskId'] === '' && events[0]?.['status'] === 'ok';
  }
  if (scenario === 'bg_chunk_failed') {
    const events = backgroundFromMarker({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '  Background command failed: boom' },
    });
    return events !== null && events[0]?.['status'] === 'failed';
  }
  if (scenario === 'bg_chunk_finished') {
    const events = backgroundFromMarker({
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: 'Background command finished' },
    });
    return events !== null && events[0]?.['status'] === 'ok';
  }
  if (scenario === 'bg_chunk_exited') {
    const events = backgroundFromMarker({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Background command exited with 0' },
    });
    return events !== null && events[0]?.['status'] === 'ok';
  }
  if (scenario === 'bg_user_chunk_failed') {
    const events = backgroundFromMarker({
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: 'Background command failed' },
    });
    return events !== null && events[0]?.['status'] === 'failed';
  }
  if (scenario === 'bg_chunk_unrelated') {
    return (
      backgroundFromMarker({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'background command later' },
      }) === null
    );
  }
  return (
    backgroundFromMarker(
      shellUpdate('Command moved to the background (shell ID: sh8).', undefined, 'execute', 'in_progress'),
    ) === null
  );
};

export const taskPidRulesValid = () => {
  if (!scenario.startsWith('pid_')) return true;
  if (scenario === 'pid_ok') {
    const got = opencodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      kind: 'execute',
      rawOutput: { metadata: { status: 'running', shellID: 'sh1', pid: 42 } },
    });
    return got !== null && got.taskId === 'sh1' && got.pid === 42;
  }
  if (scenario === 'pid_kind_absent_ok') {
    const got = opencodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      rawOutput: { metadata: { status: 'running', shellID: 'sh1', pid: 42 } },
    });
    return got !== null && got.pid === 42;
  }
  if (scenario === 'pid_non_execute') {
    return (
      opencodeTaskPid({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        kind: 'read',
        rawOutput: { metadata: { status: 'running', shellID: 'sh1', pid: 42 } },
      }) === null
    );
  }
  if (scenario === 'pid_status_not_completed') {
    return (
      opencodeTaskPid({
        sessionUpdate: 'tool_call_update',
        status: 'in_progress',
        kind: 'execute',
        rawOutput: { metadata: { status: 'running', shellID: 'sh1', pid: 42 } },
      }) === null
    );
  }
  if (scenario === 'pid_wrong_session_update') {
    return (
      opencodeTaskPid({
        sessionUpdate: 'tool_call',
        status: 'completed',
        kind: 'execute',
        rawOutput: { metadata: { status: 'running', shellID: 'sh1', pid: 42 } },
      }) === null
    );
  }
  if (scenario === 'pid_meta_not_running') {
    return (
      opencodeTaskPid({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        rawOutput: { metadata: { status: 'completed', shellID: 'sh1', pid: 42 } },
      }) === null
    );
  }
  if (scenario === 'pid_zero') {
    return (
      opencodeTaskPid({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: 'sh1', pid: 0 } },
      }) === null
    );
  }
  if (scenario === 'pid_negative') {
    return (
      opencodeTaskPid({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: 'sh1', pid: -1 } },
      }) === null
    );
  }
  if (scenario === 'pid_float') {
    return (
      opencodeTaskPid({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: 'sh1', pid: 1.5 } },
      }) === null
    );
  }
  if (scenario === 'pid_string') {
    return (
      opencodeTaskPid({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: 'sh1', pid: '42' } },
      }) === null
    );
  }
  if (scenario === 'pid_missing_shell_id') {
    return (
      opencodeTaskPid({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: '', pid: 42 } },
      }) === null
    );
  }
  if (scenario === 'pid_empty_shell_id') {
    return (
      opencodeTaskPid({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', pid: 42 } },
      }) === null
    );
  }
  if (scenario === 'pid_exit_present_still_extracts') {
    const got = opencodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      rawOutput: { metadata: { status: 'running', shellID: 'sh1', pid: 42, exit: 0 } },
    });
    return got !== null && got.pid === 42;
  }
  return (
    opencodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      rawOutput: {
        metadata: { status: 'running', shellID: 'sh1', pid: Number.MAX_SAFE_INTEGER + 1 },
      },
    }) === null
  );
};
