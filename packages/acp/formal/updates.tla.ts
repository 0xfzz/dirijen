/**
 * MODELED — mirrors the ACP `session/update` translation registry in
 * `packages/acp/src/transport/updates.ts` (`compactionStatus`,
 * `compactionEvents`, tool kind/location/input/result/progress helpers,
 * `textChunkHandler`, `toolMetadata`, the `UPDATE_HANDLERS` registry, and
 * `eventsFromUpdate` with marker/config-mapper composition). Direct import is
 * blocked by `@dirijen/harness-kit` -> `@dirijen/platform` -> `node:readline`,
 * so the mapping rules are mirrored here.
 *
 * State: `caseId`, `markerMode`, `mapperMode`, `processed`, `lastEvents`,
 * `lastTrace` (callback invocation order).
 * Bounds: 37 representative update inputs; marker modes `absent|null|empty|events`;
 * mapper modes `absent|empty|mapped` (37 × 4 × 3 = 444 checked combinations).
 * No constraints or symmetry reductions.
 * Properties: each update branch maps exactly (compaction lifecycle, tool
 * kinds/locations/input/result merge rules, progress, usage/cost, commands,
 * plans, session info, prototype-safe fallback, non-object drop); unknown
 * frames become raw only when no marker recognises them; markers run after the
 * generic handler/mapper and compose as `generic + vendor`, with `[]` suppressing
 * raw and `null` falling back; `onTaskUpdate`-style delivery is outside this
 * pure mapper.
 * Exclusions: Effect/process I/O, transport emission/onTaskUpdate callback,
 * marker throw handling (`composeMarkers` in `inbound.tla.ts`), JSON-RPC
 * envelope, exact ConfigOption mapper internals (mirrored here for the
 * transport's excludeModel/excludeMode shape).
 *
 * @covers packages/acp/src/transport/updates.ts
 */
type UpdateCase =
  | 'compaction_in_progress'
  | 'compaction_started'
  | 'compaction_completed'
  | 'compaction_failed_error'
  | 'compaction_failed_no_error'
  | 'compaction_cancelled_error'
  | 'compaction_canceled'
  | 'compaction_summary_chunk'
  | 'agent_text_delta'
  | 'agent_text_empty'
  | 'agent_text_nonstring'
  | 'agent_message_image'
  | 'agent_thought_delta'
  | 'agent_thought_raw'
  | 'tool_call_pending_basic'
  | 'tool_call_terminal_replay'
  | 'tool_call_terminal_failed_named'
  | 'tool_call_missing_fields'
  | 'tcu_nonterminal_metadata_progress'
  | 'tcu_nonterminal_progress_only'
  | 'tcu_nonterminal_empty'
  | 'tcu_terminal_completed_basic'
  | 'tcu_terminal_named_merge'
  | 'tcu_terminal_empty_name'
  | 'usage_update_values'
  | 'usage_update_empty'
  | 'available_commands_update'
  | 'plan_update'
  | 'plan_removed'
  | 'session_info_title'
  | 'session_info_empty'
  | 'config_options_update'
  | 'unknown_update'
  | 'missing_session_update'
  | 'prototype_constructor'
  | 'prototype_toString'
  | 'nonobject_update';

type MarkerMode = 'absent' | 'null' | 'empty' | 'events';
type MapperMode = 'absent' | 'empty' | 'mapped';
type Emitted = Record<string, unknown>;

let caseId: UpdateCase = 'compaction_in_progress';
let markerMode: MarkerMode = 'absent';
let mapperMode: MapperMode = 'absent';
let processed = false;
let lastEvents: Emitted[] = [];
let lastTrace = '';

// --- local mirrors of production helpers -------------------------------------

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const same = (actual: unknown, expected: unknown): boolean =>
  JSON.stringify(actual) === JSON.stringify(expected);

const TOOL_KINDS = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'other'];

function compactionStatus(raw: unknown): 'started' | 'completed' | 'failed' | undefined {
  switch (raw) {
    case 'in_progress':
    case 'started':
      return 'started';
    case 'completed':
      return 'completed';
    case 'failed':
    case 'cancelled':
    case 'canceled':
      return 'failed';
    default:
      return undefined;
  }
}

function compactionEvents(record: Record<string, unknown>): Emitted[] {
  const status = compactionStatus(record['status']);
  if (status === undefined) return [];
  const error = typeof record['error'] === 'string' && record['error'] ? record['error'] : undefined;
  const events: Emitted[] = [{ type: 'compaction', status }];
  if (status === 'failed' && error !== undefined) events.push({ type: 'error', message: error });
  return events;
}

function toolKindFrom(raw: unknown): string | undefined {
  return typeof raw === 'string' && TOOL_KINDS.includes(raw) ? raw : undefined;
}

function toolLocationsFrom(raw: unknown): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: Array<Record<string, unknown>> = [];
  for (const item of raw) {
    const rec = obj(item);
    if (!rec) continue;
    const path = typeof rec['path'] === 'string' ? rec['path'] : undefined;
    if (!path) continue;
    const line = typeof rec['line'] === 'number' && Number.isFinite(rec['line']) ? rec['line'] : undefined;
    out.push(line !== undefined ? { path, line } : { path });
  }
  return out.length > 0 ? out : undefined;
}

function isEmptyPlainObject(value: unknown): boolean {
  const rec = obj(value);
  return rec !== undefined && Object.keys(rec).length === 0;
}

function toolInputFrom(record: Record<string, unknown>): unknown {
  const raw = record['rawInput'] ?? record['args'];
  if (raw === undefined) return undefined;
  return isEmptyPlainObject(raw) ? undefined : raw;
}

function hasTextualRawOutput(value: unknown): boolean {
  if (typeof value === 'string') return value !== '';
  const rec = obj(value);
  if (!rec) return false;
  return ['output', 'stdout', 'stderr', 'error', 'text', 'result'].some(
    (key) => typeof rec[key] === 'string' && rec[key] !== '',
  );
}

function toolResultFrom(record: Record<string, unknown>): unknown {
  const rawOutput = record['rawOutput'];
  const content = record['content'];
  const hasStructuredDiff = Array.isArray(content) && content.some((item) => obj(item)?.['type'] === 'diff');

  if (rawOutput === undefined || (isEmptyPlainObject(rawOutput) && content !== undefined)) {
    return content;
  }
  const outRec = obj(rawOutput);
  if (content !== undefined && (!hasTextualRawOutput(rawOutput) || hasStructuredDiff)) {
    if (outRec) {
      return outRec['content'] === undefined ? { ...outRec, content } : rawOutput;
    }
    return content;
  }
  return rawOutput;
}

function toolProgressFrom(record: Record<string, unknown>): string | undefined {
  const content = record['content'];
  if (typeof content === 'string') return content === '' ? undefined : content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    const block = obj(item);
    if (!block) continue;
    if (block['type'] === 'text' && typeof block['text'] === 'string' && block['text'] !== '') {
      parts.push(block['text']);
      continue;
    }
    if (block['type'] === 'content') {
      const inner = obj(block['content']);
      if (inner?.['type'] === 'text' && typeof inner['text'] === 'string' && inner['text'] !== '') {
        parts.push(inner['text']);
      }
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

function terminalToolStatus(status: string): string | undefined {
  if (status === 'completed') return 'ok';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled' || status === 'canceled' || status === 'declined' || status === 'rejected') {
    return 'declined';
  }
  return undefined;
}

function textChunkEvents(eventType: string, record: Record<string, unknown>): Emitted[] {
  const content = obj(record['content']);
  if (content?.['type'] === 'text' && typeof content['text'] === 'string') {
    return [{ type: eventType, text: content['text'] }];
  }
  return [{ type: 'raw', transport: 'acp', payload: record }];
}

function toolMetadata(record: Record<string, unknown>): {
  id: string;
  title: string | undefined;
  explicitName: string | undefined;
  input: unknown;
  kind: string | undefined;
  locations: Array<Record<string, unknown>> | undefined;
} {
  const id = String(record['toolCallId'] ?? '');
  const title = typeof record['title'] === 'string' && record['title'] !== '' ? record['title'] : undefined;
  const explicitName =
    typeof record['name'] === 'string' && record['name'] !== '' ? record['name'] : undefined;
  const input = toolInputFrom(record);
  const kind = toolKindFrom(record['kind']);
  const locations = toolLocationsFrom(record['locations']);
  return { id, title, explicitName, input, kind, locations };
}

function toolCallEvents(record: Record<string, unknown>): Emitted[] {
  const { id, title, explicitName, input, kind, locations } = toolMetadata(record);
  const name = explicitName ?? title ?? 'tool';
  const resolvedStatus = terminalToolStatus(String(record['status'] ?? ''));
  if (resolvedStatus !== undefined) {
    const result = toolResultFrom(record);
    return [
      {
        type: 'tool.result',
        id,
        status: resolvedStatus,
        name,
        ...(result !== undefined ? { result } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(input !== undefined ? { input } : {}),
        ...(kind !== undefined ? { kind } : {}),
        ...(locations !== undefined ? { locations } : {}),
      },
    ];
  }
  return [
    {
      type: 'tool.call',
      id,
      name,
      ...(input !== undefined ? { input } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(kind !== undefined ? { kind } : {}),
      ...(locations !== undefined ? { locations } : {}),
    },
  ];
}

function toolCallUpdateEvents(record: Record<string, unknown>): Emitted[] {
  const { id, title, explicitName, input, kind, locations } = toolMetadata(record);
  const resolvedStatus = terminalToolStatus(String(record['status'] ?? ''));
  if (resolvedStatus === undefined) {
    const events: Emitted[] = [];
    if (
      explicitName !== undefined ||
      title !== undefined ||
      input !== undefined ||
      kind !== undefined ||
      locations !== undefined
    ) {
      events.push({
        type: 'tool.call',
        id,
        name: explicitName ?? title ?? 'tool',
        ...(input !== undefined ? { input } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(kind !== undefined ? { kind } : {}),
        ...(locations !== undefined ? { locations } : {}),
      });
    }
    const output = toolProgressFrom(record);
    if (output !== undefined) events.push({ type: 'tool.progress', id, output });
    return events;
  }
  const result = toolResultFrom(record);
  return [
    {
      type: 'tool.result',
      id,
      status: resolvedStatus,
      ...(result !== undefined ? { result } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(explicitName !== undefined ? { name: explicitName } : {}),
      ...(input !== undefined ? { input } : {}),
      ...(kind !== undefined ? { kind } : {}),
      ...(locations !== undefined ? { locations } : {}),
    },
  ];
}

function usageUpdateEvents(record: Record<string, unknown>): Emitted[] {
  const used = typeof record['used'] === 'number' ? record['used'] : undefined;
  const size = typeof record['size'] === 'number' ? record['size'] : undefined;
  const cost = obj(record['cost']);
  const costUsd =
    cost !== undefined &&
    typeof cost['amount'] === 'number' &&
    (cost['currency'] === undefined || cost['currency'] === 'USD')
      ? cost['amount']
      : undefined;
  if (used === undefined && size === undefined && costUsd === undefined) {
    return [{ type: 'raw', transport: 'acp', payload: record }];
  }
  return [
    {
      type: 'usage',
      ...(used === undefined ? {} : { contextTokens: used }),
      ...(size === undefined ? {} : { contextWindow: size }),
      ...(costUsd === undefined ? {} : { costUsd }),
    },
  ];
}

function commandsFromAcp(raw: unknown): Emitted[] {
  if (!Array.isArray(raw)) return [];
  const out: Emitted[] = [];
  for (const element of raw) {
    const record = obj(element);
    if (!record) continue;
    if (record['type'] !== undefined && record['type'] !== 'command') continue;
    const name = typeof record['name'] === 'string' ? record['name'].trim() : '';
    if (!name || /\s/.test(name)) continue;
    const input = obj(record['input']);
    const hint = input && typeof input['hint'] === 'string' ? input['hint'] : undefined;
    out.push({
      name,
      description: typeof record['description'] === 'string' ? record['description'] : '',
      ...(hint ? { input: { hint } } : {}),
    });
  }
  return out;
}

function planFromAcp(record: Record<string, unknown>): {
  id?: string;
  steps: Emitted[];
  title?: string;
} {
  const raw = record['entries'] ?? record['steps'] ?? obj(record['plan'])?.['entries'];
  const list = Array.isArray(raw) ? raw : [];
  const steps: Emitted[] = [];
  for (const element of list) {
    const entry = obj(element);
    if (!entry) continue;
    const title =
      typeof entry['content'] === 'string'
        ? entry['content']
        : typeof entry['title'] === 'string'
          ? entry['title']
          : '';
    if (!title) continue;
    const status = entry['status'];
    steps.push({
      ...(typeof entry['id'] === 'string' ? { id: entry['id'] } : {}),
      title,
      ...(status === 'pending' || status === 'in_progress' || status === 'completed' ? { status } : {}),
    });
  }
  return {
    ...(typeof record['planId'] === 'string' ? { id: record['planId'] } : {}),
    ...(typeof record['title'] === 'string' ? { title: record['title'] } : {}),
    steps,
  };
}

const configCategory = (raw: unknown): string | undefined => {
  const category = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (
    category === 'thought_level' ||
    category === 'thought' ||
    category === 'thinking' ||
    category === 'effort'
  ) {
    return 'thought';
  }
  if (category === 'model' || category === 'mode' || category === 'speed') return category;
  return category === '' ? undefined : 'other';
};

function configOptionsFromAcp(
  source: unknown,
  filter: { excludeModel?: boolean; excludeMode?: boolean } = {},
): Emitted[] {
  const raw = obj(source)?.['configOptions'];
  if (!Array.isArray(raw)) return [];
  const out: Emitted[] = [];
  for (const element of raw) {
    const record = obj(element);
    if (!record) continue;
    const id = typeof record['id'] === 'string' ? record['id'] : '';
    if (!id) continue;
    const category = configCategory(record['category']);
    if (filter.excludeModel && category === 'model') continue;
    if (filter.excludeMode && category === 'mode') continue;
    const type = record['type'] === 'boolean' ? 'boolean' : record['type'] === 'select' ? 'select' : 'text';
    const name = typeof record['name'] === 'string' && record['name'] !== '' ? record['name'] : id;
    const current =
      type === 'boolean'
        ? record['currentValue'] === true
        : record['currentValue'] === undefined || record['currentValue'] === null
          ? ''
          : String(record['currentValue']);
    const choices =
      type === 'select' && Array.isArray(record['options'])
        ? record['options'].flatMap((choice) => {
            const entry = obj(choice);
            if (!entry || entry['value'] === undefined || entry['value'] === null) return [];
            const value = String(entry['value']);
            return [
              {
                value,
                name: typeof entry['name'] === 'string' && entry['name'] !== '' ? entry['name'] : value,
                ...(typeof entry['description'] === 'string' ? { detail: entry['description'] } : {}),
              },
            ];
          })
        : undefined;
    out.push({
      id,
      name,
      ...(category !== undefined ? { category } : {}),
      type,
      current,
      ...(choices !== undefined && choices.length > 0 ? { choices } : {}),
    });
  }
  return out;
}

const BUILTIN_KINDS = [
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'usage_update',
  'compaction_update',
  'compaction_summary_chunk',
  'available_commands_update',
  'plan_update',
  'plan_removed',
  'session_info_update',
];

/** The built-in registry handler, if `kind` owns one; `Object.prototype` names never match. */
function builtinGeneric(kind: string, record: Record<string, unknown>): Emitted[] | undefined {
  if (!BUILTIN_KINDS.includes(kind)) return undefined;
  if (kind === 'agent_message_chunk') return textChunkEvents('text.delta', record);
  if (kind === 'agent_thought_chunk') return textChunkEvents('thinking.delta', record);
  if (kind === 'tool_call') return toolCallEvents(record);
  if (kind === 'tool_call_update') return toolCallUpdateEvents(record);
  if (kind === 'usage_update') return usageUpdateEvents(record);
  if (kind === 'compaction_update') return compactionEvents(record);
  if (kind === 'compaction_summary_chunk') return [];
  if (kind === 'available_commands_update') {
    return [{ type: 'commands', commands: commandsFromAcp(record['availableCommands']) }];
  }
  if (kind === 'plan_update') return [{ type: 'plan', ...planFromAcp(record) }];
  if (kind === 'plan_removed') return [{ type: 'raw', transport: 'acp', payload: record }];
  const title = typeof record['title'] === 'string' && record['title'] ? record['title'] : undefined;
  return title ? [{ type: 'session.info', title }] : [];
}

function eventsFromUpdateMirror(
  update: unknown,
  marker?: (record: Record<string, unknown>) => Emitted[] | null,
  mapConfigOptions?: (source: unknown) => Emitted[],
): Emitted[] {
  const record = obj(update);
  if (!record) return [];
  const kind = String(record['sessionUpdate'] ?? '');
  const handler = BUILTIN_KINDS.includes(kind) ? builtinGeneric(kind, record) : undefined;
  const generic =
    kind === 'config_options_update' && mapConfigOptions
      ? [{ type: 'config', options: mapConfigOptions(record) }]
      : handler !== undefined
        ? handler
        : undefined;
  const vendor = marker !== undefined ? (marker(record) ?? undefined) : undefined;
  if (vendor !== undefined) return [...(generic ?? []), ...vendor];
  return generic !== undefined ? generic : [{ type: 'raw', transport: 'acp', payload: record }];
}

const sourceWithModelMode = {
  configOptions: [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'prov/a',
      options: [{ value: 'prov/a', name: 'Prov / A' }],
    },
    {
      id: 'effort',
      name: 'Effort',
      category: 'thought_level',
      type: 'select',
      currentValue: 'high',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High', description: 'Think harder' },
      ],
    },
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: 'build',
      options: [{ value: 'build', name: 'build' }],
    },
    {
      id: 'theme',
      name: 'Theme',
      category: 'mystery',
      type: 'boolean',
      currentValue: true,
    },
  ],
};

const updateFor = (id: UpdateCase): unknown => {
  if (id === 'compaction_in_progress') return { sessionUpdate: 'compaction_update', status: 'in_progress' };
  if (id === 'compaction_started') return { sessionUpdate: 'compaction_update', status: 'started' };
  if (id === 'compaction_completed') return { sessionUpdate: 'compaction_update', status: 'completed' };
  if (id === 'compaction_failed_error') {
    return { sessionUpdate: 'compaction_update', status: 'failed', error: 'boom' };
  }
  if (id === 'compaction_failed_no_error') {
    return { sessionUpdate: 'compaction_update', status: 'failed', error: '' };
  }
  if (id === 'compaction_cancelled_error') {
    return { sessionUpdate: 'compaction_update', status: 'cancelled', error: 'stopped' };
  }
  if (id === 'compaction_canceled') return { sessionUpdate: 'compaction_update', status: 'canceled' };
  if (id === 'compaction_summary_chunk') {
    return { sessionUpdate: 'compaction_summary_chunk', content: { type: 'text', text: 'x' } };
  }
  if (id === 'agent_text_delta') {
    return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } };
  }
  if (id === 'agent_text_empty') {
    return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } };
  }
  if (id === 'agent_text_nonstring') {
    return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 5 } };
  }
  if (id === 'agent_message_image') {
    return { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'x' } };
  }
  if (id === 'agent_thought_delta') {
    return { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'think' } };
  }
  if (id === 'agent_thought_raw') {
    return { sessionUpdate: 'agent_thought_chunk', content: ['x'] };
  }
  if (id === 'tool_call_pending_basic') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc1',
      title: 'read',
      kind: 'read',
      status: 'pending',
      locations: [],
      rawInput: {},
    };
  }
  if (id === 'tool_call_terminal_replay') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc_replay',
      title: 'Shell: ls',
      kind: 'execute',
      status: 'completed',
      rawInput: { command: 'ls' },
      content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
    };
  }
  if (id === 'tool_call_terminal_failed_named') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc_fail',
      name: 'Explicit',
      title: 'Title',
      status: 'failed',
      rawOutput: { output: 'boom' },
    };
  }
  if (id === 'tool_call_missing_fields') return { sessionUpdate: 'tool_call' };
  if (id === 'tcu_nonterminal_metadata_progress') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_p',
      status: 'in_progress',
      title: 'read',
      kind: 'read',
      locations: [{ path: '/workspace/a', line: 2 }, { path: '/workspace/b' }],
      rawInput: { filePath: '/workspace/a' },
      content: [
        { type: 'content', content: { type: 'text', text: 'one' } },
        { type: 'text', text: 'two' },
      ],
    };
  }
  if (id === 'tcu_nonterminal_progress_only') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_prog',
      status: 'in_progress',
      content: [{ type: 'content', content: { type: 'text', text: 'grep(pattern)' } }],
    };
  }
  if (id === 'tcu_nonterminal_empty') {
    return { sessionUpdate: 'tool_call_update', toolCallId: 'tc_idle', status: 'in_progress' };
  }
  if (id === 'tcu_terminal_completed_basic') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_done',
      status: 'completed',
      title: 'work',
    };
  }
  if (id === 'tcu_terminal_named_merge') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_merge',
      name: 'Named',
      title: 'Title',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'txt' } }],
      rawOutput: { metadata: { truncated: false } },
    };
  }
  if (id === 'tcu_terminal_empty_name') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_ename',
      name: '',
      title: 'Only',
      status: 'failed',
    };
  }
  if (id === 'usage_update_values') {
    return {
      sessionUpdate: 'usage_update',
      used: 10,
      size: 100,
      cost: { amount: 0.5, currency: 'USD' },
    };
  }
  if (id === 'usage_update_empty') return { sessionUpdate: 'usage_update' };
  if (id === 'available_commands_update') {
    return {
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        { name: '  help  ' },
        { type: 'other', name: 'skip' },
        { name: 'bad name' },
        { name: 'run', description: 'Run', input: { hint: 'arg' } },
      ],
    };
  }
  if (id === 'plan_update') {
    return {
      sessionUpdate: 'plan_update',
      planId: 'p1',
      title: 'Plan',
      entries: [
        { id: 's1', content: 'One', status: 'pending' },
        { content: '', title: 'skip' },
        { title: 'Two', status: 'bogus' },
      ],
    };
  }
  if (id === 'plan_removed') return { sessionUpdate: 'plan_removed' };
  if (id === 'session_info_title') return { sessionUpdate: 'session_info_update', title: 'Renamed' };
  if (id === 'session_info_empty') return { sessionUpdate: 'session_info_update', title: '' };
  if (id === 'config_options_update') {
    return { sessionUpdate: 'config_options_update', configOptions: sourceWithModelMode.configOptions };
  }
  if (id === 'unknown_update') return { sessionUpdate: 'vendor_unknown', payload: 1 };
  if (id === 'missing_session_update') return { payload: 1 };
  if (id === 'prototype_constructor') return { sessionUpdate: 'constructor' };
  if (id === 'prototype_toString') return { sessionUpdate: 'toString' };
  return 'not-an-object';
};

function mappingFor(id: UpdateCase, mm: MarkerMode, mmap: MapperMode): { events: Emitted[]; trace: string } {
  const record = updateFor(id);
  const trace: string[] = [];
  const marker =
    mm === 'absent'
      ? undefined
      : (_rec: Record<string, unknown>): Emitted[] | null => {
          trace.push('marker');
          if (mm === 'null') return null;
          if (mm === 'empty') return [];
          return [{ type: 'notice', level: 'info', message: 'vendor' }];
        };
  const mapper =
    mmap === 'absent'
      ? undefined
      : (source: unknown): Emitted[] => {
          trace.push('mapper');
          if (mmap === 'empty') return [];
          return configOptionsFromAcp(source, { excludeModel: true, excludeMode: true });
        };
  const events = eventsFromUpdateMirror(record, marker, mapper);
  return { events, trace: trace.join('>') };
}

export const chooseCase = (next: UpdateCase) => {
  const result = mappingFor(next, markerMode, mapperMode);
  caseId = next;
  processed = true;
  lastEvents = result.events;
  lastTrace = result.trace;
};

export const chooseMarker = (next: MarkerMode) => {
  const result = mappingFor(caseId, next, mapperMode);
  markerMode = next;
  processed = true;
  lastEvents = result.events;
  lastTrace = result.trace;
};

export const chooseMapper = (next: MapperMode) => {
  const result = mappingFor(caseId, markerMode, next);
  mapperMode = next;
  processed = true;
  lastEvents = result.events;
  lastTrace = result.trace;
};

// --- stateful composition / order invariant ----------------------------------

export const compositionAndOrderHold = () => {
  if (!processed) return true;
  const update = updateFor(caseId);
  const record = obj(update);
  if (!record) {
    return lastEvents.length === 0 && lastTrace === '';
  }
  const kind = String(record['sessionUpdate'] ?? '');
  const handler = BUILTIN_KINDS.includes(kind) ? builtinGeneric(kind, record) : undefined;
  let generic: Emitted[] | undefined;
  if (kind === 'config_options_update' && mapperMode !== 'absent') {
    const options =
      mapperMode === 'empty' ? [] : configOptionsFromAcp(record, { excludeModel: true, excludeMode: true });
    generic = [{ type: 'config', options }];
  } else if (handler !== undefined) {
    generic = handler;
  }
  let vendor: Emitted[] | undefined;
  if (markerMode === 'empty') vendor = [];
  if (markerMode === 'events') vendor = [{ type: 'notice', level: 'info', message: 'vendor' }];
  const expected =
    vendor !== undefined
      ? [...(generic ?? []), ...vendor]
      : generic !== undefined
        ? generic
        : [{ type: 'raw', transport: 'acp', payload: record }];
  let expectedTrace = '';
  if (kind === 'config_options_update' && mapperMode !== 'absent') expectedTrace = 'mapper';
  if (markerMode !== 'absent') expectedTrace += `${expectedTrace ? '>' : ''}marker`;
  return same(lastEvents, expected) && lastTrace === expectedTrace;
};

// --- pure mapping invariants --------------------------------------------------

export const compactionRulesHold = () => {
  const inputs: Array<[Record<string, unknown>, Emitted[]]> = [
    [{ status: 'in_progress' }, [{ type: 'compaction', status: 'started' }]],
    [{ status: 'started' }, [{ type: 'compaction', status: 'started' }]],
    [{ status: 'completed' }, [{ type: 'compaction', status: 'completed' }]],
    [{ status: 'failed' }, [{ type: 'compaction', status: 'failed' }]],
    [
      { status: 'failed', error: 'nothing to compact' },
      [
        { type: 'compaction', status: 'failed' },
        { type: 'error', message: 'nothing to compact' },
      ],
    ],
    [{ status: 'failed', error: '' }, [{ type: 'compaction', status: 'failed' }]],
    [{ status: 'failed', error: 7 }, [{ type: 'compaction', status: 'failed' }]],
    [
      { status: 'cancelled', error: 'stopped' },
      [
        { type: 'compaction', status: 'failed' },
        { type: 'error', message: 'stopped' },
      ],
    ],
    [{ status: 'canceled' }, [{ type: 'compaction', status: 'failed' }]],
    [{ status: 'completed', error: 'ignored' }, [{ type: 'compaction', status: 'completed' }]],
    [{ status: 'unknown' }, []],
    [{}, []],
  ];
  for (const [input, expected] of inputs) {
    if (!same(compactionEvents(input), expected)) return false;
  }
  return true;
};

export const toolEventRulesHold = () => {
  // tool kind validation, location finite handling, and input fallbacks
  const pending = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc1',
    title: 'read',
    kind: 'read',
    status: 'pending',
    locations: [],
    rawInput: {},
  });
  if (!same(pending, [{ type: 'tool.call', id: 'tc1', name: 'read', title: 'read', kind: 'read' }])) {
    return false;
  }

  const missing = eventsFromUpdateMirror({ sessionUpdate: 'tool_call' });
  if (!same(missing, [{ type: 'tool.call', id: '', name: 'tool' }])) return false;

  const invalidKind = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc2',
    name: 'Explicit',
    title: 'Title',
    kind: 'bogus',
    locations: [{ path: '/a', line: 2 }, { path: '', line: 1 }, null, { path: '/b', line: Number.NaN }],
    rawInput: { x: 1 },
  });
  if (
    !same(invalidKind, [
      {
        type: 'tool.call',
        id: 'tc2',
        name: 'Explicit',
        input: { x: 1 },
        title: 'Title',
        locations: [{ path: '/a', line: 2 }, { path: '/b' }],
      },
    ])
  ) {
    return false;
  }

  const lines = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc3',
    title: 'lines',
    status: 'pending',
    locations: [
      { path: '/zero', line: 0 },
      { path: '/neg', line: -1 },
      { path: '/str', line: '2' },
      { path: '/missing' },
      { line: 4 },
    ],
  });
  if (
    !same(lines, [
      {
        type: 'tool.call',
        id: 'tc3',
        name: 'lines',
        title: 'lines',
        locations: [
          { path: '/zero', line: 0 },
          { path: '/neg', line: -1 },
          { path: '/str' },
          { path: '/missing' },
        ],
      },
    ])
  ) {
    return false;
  }

  const argsFallback = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc4',
    args: { from: 'args' },
  });
  if (!same(argsFallback, [{ type: 'tool.call', id: 'tc4', name: 'tool', input: { from: 'args' } }])) {
    return false;
  }

  const nullRawInput = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc5',
    rawInput: null,
    args: { from: 'args' },
  });
  if (!same(nullRawInput, [{ type: 'tool.call', id: 'tc5', name: 'tool', input: { from: 'args' } }])) {
    return false;
  }

  const emptyBlocksArgs = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc6',
    rawInput: {},
    args: { hidden: true },
  });
  if (!same(emptyBlocksArgs, [{ type: 'tool.call', id: 'tc6', name: 'tool' }])) return false;

  const arrayInput = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc7',
    rawInput: [1, 2],
  });
  if (!same(arrayInput, [{ type: 'tool.call', id: 'tc7', name: 'tool', input: [1, 2] }])) return false;

  // terminal replay on tool_call vs tool_call_update
  const replay = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc_replay',
    title: 'Shell: ls',
    kind: 'execute',
    status: 'completed',
    rawInput: { command: 'ls' },
    content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
  });
  if (
    !same(replay, [
      {
        type: 'tool.result',
        id: 'tc_replay',
        status: 'ok',
        name: 'Shell: ls',
        result: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
        title: 'Shell: ls',
        input: { command: 'ls' },
        kind: 'execute',
      },
    ])
  ) {
    return false;
  }

  const replayFailed = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc_fail',
    name: 'Explicit',
    title: 'Title',
    status: 'failed',
    rawOutput: { output: 'boom' },
    content: [{ type: 'content', content: { type: 'text', text: 'dup' } }],
  });
  if (
    !same(replayFailed, [
      {
        type: 'tool.result',
        id: 'tc_fail',
        status: 'failed',
        name: 'Explicit',
        result: { output: 'boom' },
        title: 'Title',
      },
    ])
  ) {
    return false;
  }

  const replayCancelled = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc_c',
    status: 'cancelled',
  });
  if (!same(replayCancelled, [{ type: 'tool.result', id: 'tc_c', status: 'declined', name: 'tool' }])) {
    return false;
  }

  const unknownStatus = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc_u',
    status: 'weird',
    title: 'T',
  });
  if (!same(unknownStatus, [{ type: 'tool.call', id: 'tc_u', name: 'T', title: 'T' }])) return false;

  const numericStatus = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc_n',
    status: 1,
  });
  if (!same(numericStatus, [{ type: 'tool.call', id: 'tc_n', name: 'tool' }])) return false;

  const emptyNames = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc_e',
    name: '',
    title: '',
  });
  if (!same(emptyNames, [{ type: 'tool.call', id: 'tc_e', name: 'tool' }])) return false;

  return true;
};

export const toolUpdateRulesHold = () => {
  const metaProgress = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_p',
    status: 'in_progress',
    title: 'read',
    kind: 'read',
    locations: [{ path: '/w/a', line: 2 }, { path: '/w/b' }],
    rawInput: { filePath: '/w/a' },
    content: [
      { type: 'content', content: { type: 'text', text: 'one' } },
      { type: 'text', text: 'two' },
    ],
  });
  if (
    !same(metaProgress, [
      {
        type: 'tool.call',
        id: 'tc_p',
        name: 'read',
        input: { filePath: '/w/a' },
        title: 'read',
        kind: 'read',
        locations: [{ path: '/w/a', line: 2 }, { path: '/w/b' }],
      },
      { type: 'tool.progress', id: 'tc_p', output: 'one\ntwo' },
    ])
  ) {
    return false;
  }

  const progressOnly = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_prog',
    status: 'in_progress',
    content: [{ type: 'content', content: { type: 'text', text: 'grep(pattern)' } }],
  });
  if (!same(progressOnly, [{ type: 'tool.progress', id: 'tc_prog', output: 'grep(pattern)' }])) {
    return false;
  }

  const silent = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_idle',
    status: 'in_progress',
  });
  if (!same(silent, [])) return false;

  const unknownStatus = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_weird',
    status: 'weird',
    title: 'Still',
  });
  if (!same(unknownStatus, [{ type: 'tool.call', id: 'tc_weird', name: 'Still', title: 'Still' }])) {
    return false;
  }

  const diffOnly = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_diff',
    status: 'in_progress',
    content: [{ type: 'diff', path: '/w/a.ts', newText: 'x' }],
  });
  if (!same(diffOnly, [])) return false;

  const stringProgress = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_s',
    status: 'in_progress',
    content: 'hello',
  });
  if (!same(stringProgress, [{ type: 'tool.progress', id: 'tc_s', output: 'hello' }])) return false;

  const emptyStringProgress = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_s2',
    status: 'in_progress',
    content: '',
  });
  if (!same(emptyStringProgress, [])) return false;

  const ignoredBlocks = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_ign',
    status: 'in_progress',
    content: [
      null,
      { type: 'text', text: '' },
      { type: 'content', content: { type: 'text', text: '' } },
      { type: 'content', content: { type: 'text', text: 5 } },
      { type: 'image', data: 'x' },
    ],
  });
  if (!same(ignoredBlocks, [])) return false;

  const missingStatus = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_m',
    content: [{ type: 'text', text: 'chunk' }],
  });
  if (!same(missingStatus, [{ type: 'tool.progress', id: 'tc_m', output: 'chunk' }])) return false;

  const terminalBasic = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_done',
    status: 'completed',
    title: 'work',
  });
  if (!same(terminalBasic, [{ type: 'tool.result', id: 'tc_done', status: 'ok', title: 'work' }])) {
    return false;
  }

  const terminalFailed = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_f',
    name: 'Named',
    title: 'Title',
    status: 'failed',
    kind: 'execute',
    locations: [{ path: '/w/x', line: 1 }],
    rawInput: { command: 'false' },
    rawOutput: { exitCode: 1 },
  });
  if (
    !same(terminalFailed, [
      {
        type: 'tool.result',
        id: 'tc_f',
        status: 'failed',
        result: { exitCode: 1 },
        title: 'Title',
        name: 'Named',
        input: { command: 'false' },
        kind: 'execute',
        locations: [{ path: '/w/x', line: 1 }],
      },
    ])
  ) {
    return false;
  }

  const terminalEmptyName = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_e',
    name: '',
    title: 'Only',
    status: 'failed',
  });
  if (!same(terminalEmptyName, [{ type: 'tool.result', id: 'tc_e', status: 'failed', title: 'Only' }])) {
    return false;
  }

  const terminalCanceled = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_ca',
    status: 'canceled',
  });
  if (!same(terminalCanceled, [{ type: 'tool.result', id: 'tc_ca', status: 'declined' }])) return false;

  const terminalDeclined = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_d',
    status: 'declined',
  });
  if (!same(terminalDeclined, [{ type: 'tool.result', id: 'tc_d', status: 'declined' }])) return false;

  const terminalRejected = eventsFromUpdateMirror({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_r',
    status: 'rejected',
  });
  if (!same(terminalRejected, [{ type: 'tool.result', id: 'tc_r', status: 'declined' }])) return false;

  return true;
};

export const resultMergeRulesHold = () => {
  const resultOf = (extra: Record<string, unknown>): unknown => {
    const events = eventsFromUpdateMirror({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc',
      status: 'completed',
      ...extra,
    });
    const event = events[0];
    return event === undefined ? undefined : event['result'];
  };
  const hasResult = (extra: Record<string, unknown>): boolean => {
    const events = eventsFromUpdateMirror({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc',
      status: 'completed',
      ...extra,
    });
    const event = events[0];
    return event !== undefined && Object.hasOwn(event, 'result');
  };
  const diff = [{ type: 'diff', path: '/workspace/a.ts', oldText: 'a', newText: 'b' }];
  const textBlock = [{ type: 'content', content: { type: 'text', text: 'txt' } }];

  if (hasResult({})) return false;
  if (!same(resultOf({ content: textBlock }), textBlock)) return false;
  if (!same(resultOf({ rawOutput: {}, content: textBlock }), textBlock)) return false;
  if (!hasResult({ rawOutput: {} }) || !same(resultOf({ rawOutput: {} }), {})) return false;
  if (
    !same(resultOf({ rawOutput: { metadata: { truncated: false } }, content: textBlock }), {
      metadata: { truncated: false },
      content: textBlock,
    })
  ) {
    return false;
  }
  if (
    !same(resultOf({ rawOutput: { content: 'old', extra: 1 }, content: diff }), {
      content: 'old',
      extra: 1,
    })
  ) {
    return false;
  }
  if (
    !same(resultOf({ rawOutput: { output: 'hi', metadata: { exit: 0 } }, content: textBlock }), {
      output: 'hi',
      metadata: { exit: 0 },
    })
  ) {
    return false;
  }
  if (
    !same(resultOf({ rawOutput: { output: 'hi' }, content: diff }), {
      output: 'hi',
      content: diff,
    })
  ) {
    return false;
  }
  if (
    !same(resultOf({ rawOutput: { output: 'hi', content: 'existing' }, content: diff }), {
      output: 'hi',
      content: 'existing',
    })
  ) {
    return false;
  }
  if (!same(resultOf({ rawOutput: 'hello', content: textBlock }), 'hello')) return false;
  if (!same(resultOf({ rawOutput: 'hello', content: diff }), diff)) return false;
  if (!same(resultOf({ rawOutput: '', content: textBlock }), textBlock)) return false;
  if (!same(resultOf({ rawOutput: 42, content: textBlock }), textBlock)) return false;
  if (!same(resultOf({ rawOutput: null, content: textBlock }), textBlock)) return false;
  if (!hasResult({ rawOutput: null }) || resultOf({ rawOutput: null }) !== null) return false;
  if (!same(resultOf({ rawOutput: [1], content: textBlock }), textBlock)) return false;
  if (
    !same(resultOf({ rawOutput: { output: '' }, content: textBlock }), {
      output: '',
      content: textBlock,
    })
  ) {
    return false;
  }
  if (
    !same(resultOf({ rawOutput: { foo: 'bar' }, content: textBlock }), {
      foo: 'bar',
      content: textBlock,
    })
  ) {
    return false;
  }
  if (
    !same(resultOf({ rawOutput: { metadata: {} }, content: null }), {
      metadata: {},
      content: null,
    })
  ) {
    return false;
  }
  return true;
};

export const usageRulesHold = () => {
  if (
    !same(eventsFromUpdateMirror({ sessionUpdate: 'usage_update' }), [
      { type: 'raw', transport: 'acp', payload: { sessionUpdate: 'usage_update' } },
    ])
  ) {
    return false;
  }
  if (
    !same(eventsFromUpdateMirror({ sessionUpdate: 'usage_update', used: 5 }), [
      { type: 'usage', contextTokens: 5 },
    ])
  ) {
    return false;
  }
  if (
    !same(eventsFromUpdateMirror({ sessionUpdate: 'usage_update', size: 9 }), [
      { type: 'usage', contextWindow: 9 },
    ])
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror({
        sessionUpdate: 'usage_update',
        used: 10,
        size: 100,
        cost: { amount: 0.5, currency: 'USD' },
      }),
      [{ type: 'usage', contextTokens: 10, contextWindow: 100, costUsd: 0.5 }],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror({
        sessionUpdate: 'usage_update',
        used: 10,
        size: 100,
        cost: { amount: 5 },
      }),
      [{ type: 'usage', contextTokens: 10, contextWindow: 100, costUsd: 5 }],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror({
        sessionUpdate: 'usage_update',
        used: 10,
        size: 100,
        cost: { amount: 5, currency: 'EUR' },
      }),
      [{ type: 'usage', contextTokens: 10, contextWindow: 100 }],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror({
        sessionUpdate: 'usage_update',
        cost: { amount: 5, currency: null },
      }),
      [
        {
          type: 'raw',
          transport: 'acp',
          payload: { sessionUpdate: 'usage_update', cost: { amount: 5, currency: null } },
        },
      ],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror({
        sessionUpdate: 'usage_update',
        used: 0,
        size: 0,
        cost: { amount: 0, currency: 'USD' },
      }),
      [{ type: 'usage', contextTokens: 0, contextWindow: 0, costUsd: 0 }],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror({
        sessionUpdate: 'usage_update',
        used: '1',
        size: true,
        cost: { amount: '5', currency: 'USD' },
      }),
      [
        {
          type: 'raw',
          transport: 'acp',
          payload: {
            sessionUpdate: 'usage_update',
            used: '1',
            size: true,
            cost: { amount: '5', currency: 'USD' },
          },
        },
      ],
    )
  ) {
    return false;
  }
  return true;
};

export const registryRulesHold = () => {
  // text chunks
  if (
    !same(
      eventsFromUpdateMirror({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '' },
      }),
      [{ type: 'text.delta', text: '' }],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'image', data: 'x' },
      }),
      [
        {
          type: 'raw',
          transport: 'acp',
          payload: { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'x' } },
        },
      ],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror({
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 't' },
      }),
      [{ type: 'thinking.delta', text: 't' }],
    )
  ) {
    return false;
  }
  if (!same(eventsFromUpdateMirror({ sessionUpdate: 'compaction_summary_chunk' }), [])) {
    return false;
  }

  // commands/plan/session info
  if (
    !same(
      eventsFromUpdateMirror({
        sessionUpdate: 'available_commands_update',
        availableCommands: [{ name: '  help  ' }, { name: 'bad name' }, { type: 'other', name: 'skip' }],
      }),
      [{ type: 'commands', commands: [{ name: 'help', description: '' }] }],
    )
  ) {
    return false;
  }
  if (
    !same(eventsFromUpdateMirror({ sessionUpdate: 'available_commands_update' }), [
      { type: 'commands', commands: [] },
    ])
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror({
        sessionUpdate: 'plan_update',
        planId: 'p1',
        title: 'P',
        entries: [
          { id: 's1', content: 'One', status: 'pending' },
          { content: '', title: 'skip' },
        ],
      }),
      [
        {
          type: 'plan',
          id: 'p1',
          title: 'P',
          steps: [{ id: 's1', title: 'One', status: 'pending' }],
        },
      ],
    )
  ) {
    return false;
  }
  if (
    !same(eventsFromUpdateMirror({ sessionUpdate: 'plan_removed' }), [
      { type: 'raw', transport: 'acp', payload: { sessionUpdate: 'plan_removed' } },
    ])
  ) {
    return false;
  }
  if (
    !same(eventsFromUpdateMirror({ sessionUpdate: 'session_info_update', title: 'Name' }), [
      { type: 'session.info', title: 'Name' },
    ])
  ) {
    return false;
  }
  if (!same(eventsFromUpdateMirror({ sessionUpdate: 'session_info_update', title: '' }), [])) {
    return false;
  }
  if (!same(eventsFromUpdateMirror({ sessionUpdate: 'session_info_update' }), [])) return false;
  if (!same(eventsFromUpdateMirror({ sessionUpdate: 'session_info_update', title: 5 }), [])) {
    return false;
  }

  // unknown, prototype names, non-object
  if (
    !same(eventsFromUpdateMirror({ sessionUpdate: 'vendor_unknown', payload: 1 }), [
      {
        type: 'raw',
        transport: 'acp',
        payload: { sessionUpdate: 'vendor_unknown', payload: 1 },
      },
    ])
  ) {
    return false;
  }
  if (
    !same(eventsFromUpdateMirror({ payload: 1 }), [
      { type: 'raw', transport: 'acp', payload: { payload: 1 } },
    ])
  ) {
    return false;
  }
  if (
    !same(eventsFromUpdateMirror({ sessionUpdate: 'constructor' }), [
      { type: 'raw', transport: 'acp', payload: { sessionUpdate: 'constructor' } },
    ])
  ) {
    return false;
  }
  if (
    !same(eventsFromUpdateMirror({ sessionUpdate: 'toString' }), [
      { type: 'raw', transport: 'acp', payload: { sessionUpdate: 'toString' } },
    ])
  ) {
    return false;
  }
  if (
    !same(eventsFromUpdateMirror({ sessionUpdate: '__proto__' }), [
      { type: 'raw', transport: 'acp', payload: { sessionUpdate: '__proto__' } },
    ])
  ) {
    return false;
  }
  if (!same(eventsFromUpdateMirror(null), [])) return false;
  if (!same(eventsFromUpdateMirror('not-an-object'), [])) return false;
  if (!same(eventsFromUpdateMirror([1, 2]), [])) return false;
  return true;
};

export const markerAndMapperRulesHold = () => {
  const notice = { type: 'notice', level: 'info', message: 'vendor' };
  const unknown = { sessionUpdate: 'vendor_unknown' };
  if (
    !same(
      eventsFromUpdateMirror(unknown, () => [notice]),
      [notice],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror(unknown, () => []),
      [],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror(unknown, () => null),
      [{ type: 'raw', transport: 'acp', payload: unknown }],
    )
  ) {
    return false;
  }
  const textUpdate = {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'hi' },
  };
  if (
    !same(
      eventsFromUpdateMirror(textUpdate, () => [notice]),
      [{ type: 'text.delta', text: 'hi' }, notice],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror(textUpdate, () => []),
      [{ type: 'text.delta', text: 'hi' }],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror(textUpdate, () => null),
      [{ type: 'text.delta', text: 'hi' }],
    )
  ) {
    return false;
  }
  const silentUpdate = { sessionUpdate: 'tool_call_update', toolCallId: 'tc', status: 'in_progress' };
  if (
    !same(
      eventsFromUpdateMirror(silentUpdate, () => []),
      [],
    )
  ) {
    return false;
  }
  const configUpdate = {
    sessionUpdate: 'config_options_update',
    configOptions: sourceWithModelMode.configOptions,
  };
  const mapped = configOptionsFromAcp(configUpdate, { excludeModel: true, excludeMode: true });
  if (
    !same(
      eventsFromUpdateMirror(
        configUpdate,
        () => [notice],
        (source) => configOptionsFromAcp(source, { excludeModel: true, excludeMode: true }),
      ),
      [{ type: 'config', options: mapped }, notice],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror(
        configUpdate,
        () => [],
        () => [],
      ),
      [{ type: 'config', options: [] }],
    )
  ) {
    return false;
  }
  if (
    !same(
      eventsFromUpdateMirror(configUpdate, undefined, () => []),
      [{ type: 'config', options: [] }],
    )
  ) {
    return false;
  }
  if (
    !same(eventsFromUpdateMirror(configUpdate), [{ type: 'raw', transport: 'acp', payload: configUpdate }])
  ) {
    return false;
  }

  // callback order: mapper (generic) before marker, and no calls for non-object
  const order: string[] = [];
  const composed = eventsFromUpdateMirror(
    configUpdate,
    () => {
      order.push('marker');
      return [notice];
    },
    (source) => {
      order.push('mapper');
      return configOptionsFromAcp(source, { excludeModel: true, excludeMode: true });
    },
  );
  if (order.join('>') !== 'mapper>marker') return false;
  if (!same(composed, [{ type: 'config', options: mapped }, notice])) return false;
  const seen: string[] = [];
  if (
    !same(
      eventsFromUpdateMirror(null, () => {
        seen.push('marker');
        return [notice];
      }),
      [],
    )
  ) {
    return false;
  }
  if (seen.length !== 0) return false;
  return true;
};
