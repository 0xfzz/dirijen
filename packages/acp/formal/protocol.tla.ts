/**
 * MODELED — mirrors the pure ACP wire mappers in
 * `packages/acp/src/transport/protocol.ts` (`draftFromPermissionRequest`,
 * `optionForOutcome`, `commandsFromAcp`, `planFromAcp`, `mcpServersToAcp`,
 * `promptContentFrom`, `negotiatedCapabilities`, `configOptionsFromAcp`,
 * `thoughtConfigOption`, `defaultMapConfigOptions`, `modesFromSession`,
 * `replyErrorMessage`, `thoughtOptionOffers`, `adoptedConfigOptions`,
 * `createConfigAdoption`, `elicitationResult`, `acpModelConfigOption`,
 * `acpModeSetParams`, `acpModelConfigSetParams`, `textsFromAcpUpdate`,
 * `ACP_PROTOCOL_VERSION`, `ELICITATION_METHOD`). Direct import is blocked by
 * `@dirijen/harness-kit` -> `@dirijen/platform` -> `node:readline`, which
 * TLA-ts cannot load, so the mapping rules are mirrored here.
 *
 * State: `scenario` selects one representative input branch.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Properties: permission drafts preserve native option order/ids/kinds,
 * defaults, title/detail/meta fallbacks and dangerous severity; outcomes fail
 * closed for every non-permission type and pass `selected` through untouched;
 * commands drop non-invokable entries; plans filter invalid steps; MCP servers
 * and prompt blocks preserve transport/data-URL rules; capabilities require
 * declared values; config categories/options/filters map exactly; modes and
 * elicitation results preserve their contracts and constants; reply-error
 * formatting, model config-option lookup, mode/model param builders, update-text
 * extraction, effort-choice gating, and config-option adoption/drop rules match
 * the shared handshake/session helpers.
 * Exclusions: JSON-RPC transport lifecycle, `obj` helper internals, actual
 * callback closures beyond their return-value semantics, regex engine details
 * outside representative data URLs.
 *
 * @covers packages/acp/src/transport/protocol.ts
 */
type Scenario =
  // permission drafts
  | 'pd_basic_allow_reject'
  | 'pd_title_name_fallback'
  | 'pd_default_title'
  | 'pd_empty_name_title'
  | 'pd_custom_fields'
  | 'pd_custom_empty_detail'
  | 'pd_option_defaults'
  | 'pd_option_empty_strings'
  | 'pd_options_nonarray'
  | 'pd_invalid_params'
  | 'pd_toolcall_nonobject'
  | 'pd_empty_title_with_name'
  | 'pd_nonstring_title_name'
  // outcome mapping
  | 'oo_empty_approved'
  | 'oo_empty_rejected'
  | 'oo_selected_passthrough'
  | 'oo_selected_empty'
  | 'oo_approved_native_order'
  | 'oo_approved_first_fallback'
  | 'oo_rejected_first_reject'
  | 'oo_rejected_last_fallback'
  | 'oo_timed_out_refuses'
  | 'oo_cancelled_refuses'
  | 'oo_deferred_refuses'
  | 'oo_answers_refuses'
  | 'oo_submitted_refuses'
  | 'oo_unknown_refuses'
  | 'oo_reject_empty_option_id'
  | 'oo_approved_empty_option_id'
  // commands
  | 'cmd_non_array'
  | 'cmd_mixed'
  | 'cmd_nonrecord_elements'
  // plans
  | 'plan_entries_priority'
  | 'plan_steps_fallback'
  | 'plan_wrapper_fallback'
  | 'plan_entries_null_steps'
  | 'plan_entries_empty_wins'
  | 'plan_entries_nonarray_blocks'
  | 'plan_empty_record'
  | 'plan_invalid_wrapper'
  // mcp
  | 'mcp_undefined'
  | 'mcp_empty'
  | 'mcp_mixed'
  // prompt content
  | 'pc_no_attachments'
  | 'pc_empty_text_and_list'
  | 'pc_mixed'
  | 'pc_multiline_data'
  // capabilities
  | 'cap_nonobject'
  | 'cap_bare'
  | 'cap_full'
  | 'cap_strict_true'
  | 'cap_nullish_session'
  | 'cap_nonobject_nested'
  // config options
  | 'cfg_non_array'
  | 'cfg_categories'
  | 'cfg_filter_both'
  | 'cfg_filter_model_only'
  | 'cfg_filter_mode_only'
  | 'cfg_map_default'
  | 'cfg_thought_first'
  | 'cfg_thought_none'
  | 'cfg_select_invalid_choices'
  // modes
  | 'modes_nonobject'
  | 'modes_nonarray'
  | 'modes_mixed'
  | 'modes_empty'
  // elicitation
  | 'el_submitted'
  | 'el_submitted_empty'
  | 'el_answers'
  | 'el_selected'
  | 'el_approved'
  | 'el_rejected'
  | 'el_cancelled'
  | 'el_timed_out'
  | 'el_deferred'
  | 'el_unknown'
  // shared error/adoption helpers
  | 'aux_err_message'
  | 'aux_err_json_fallback'
  | 'aux_offer_absent'
  | 'aux_offer_any_no_choices'
  | 'aux_offer_listed'
  | 'aux_offer_unlisted'
  | 'aux_adopt_replacement'
  | 'aux_adopt_missing_keeps'
  | 'aux_adopt_drop_thought'
  | 'aux_model_option_id'
  | 'aux_mode_params'
  | 'aux_model_params'
  | 'aux_update_texts';

let scenario: Scenario = 'pd_basic_allow_reject';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- local mirrors of production helpers -------------------------------------

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const same = (actual: unknown, expected: unknown): boolean =>
  JSON.stringify(actual) === JSON.stringify(expected);

const ATTENTION_OPTION_KINDS = [
  'allow_once',
  'allow_always',
  'allow_session',
  'reject_once',
  'reject_always',
  'other',
];

const toAttentionOptionKind = (value: unknown): string =>
  typeof value === 'string' && ATTENTION_OPTION_KINDS.includes(value) ? value : 'other';

const ACP_PROTOCOL_VERSION = 1;
const ELICITATION_METHOD = 'elicitation/create';

function elicitationResult(outcome: { type: string; values?: Record<string, unknown> }): unknown {
  return outcome.type === 'submitted' ? { action: 'accept', content: outcome.values } : { action: 'cancel' };
}

interface PermissionFields {
  detail?: (toolCall: Record<string, unknown>) => string | undefined;
  command?: (toolCall: Record<string, unknown>) => string | undefined;
  path?: (toolCall: Record<string, unknown>) => string | undefined;
}

function draftFromPermissionRequest(
  params: unknown,
  fields?: PermissionFields,
): {
  draft: Record<string, unknown>;
  nativeOptions: Array<{ optionId: string; kind: string }>;
} {
  const record = obj(params) ?? {};
  const toolCall = obj(record['toolCall']) ?? {};

  const rawOptions = Array.isArray(record['options']) ? record['options'] : [];
  const optionRecords = rawOptions.map(obj).filter((o): o is Record<string, unknown> => o !== undefined);
  const options = optionRecords.map((option, index) => {
    const kind = String(option['kind'] ?? 'other');
    return {
      id: String(option['optionId'] ?? option['id'] ?? `opt_${index}`),
      label: String(option['name'] ?? option['optionId'] ?? `option ${index}`),
      kind: toAttentionOptionKind(kind),
      severity: kind.startsWith('reject') ? 'dangerous' : 'normal',
    };
  });

  const title =
    typeof toolCall['title'] === 'string' && toolCall['title']
      ? toolCall['title']
      : typeof toolCall['name'] === 'string'
        ? String(toolCall['name'])
        : 'The agent needs permission';

  const detail = fields?.detail?.(toolCall);
  const command = fields?.command?.(toolCall);
  const pathValue = fields?.path?.(toolCall);

  const draftDetail =
    detail ??
    (typeof toolCall['kind'] === 'string'
      ? `tool: ${String(toolCall['name'] ?? '')} (${toolCall['kind']})`
      : undefined);
  return {
    draft: {
      kind: 'permission',
      title,
      ...(draftDetail !== undefined ? { detail: draftDetail } : {}),
      ...(options.length > 0 ? { options } : {}),
      canDefer: false,
      meta: {
        ...(typeof toolCall['name'] === 'string' ? { tool: toolCall['name'] } : {}),
        ...(command !== undefined ? { command } : {}),
        ...(pathValue !== undefined ? { path: pathValue } : {}),
      },
    },
    nativeOptions: optionRecords.map((o) => ({
      optionId: String(o['optionId'] ?? ''),
      kind: String(o['kind'] ?? ''),
    })),
  };
}

function optionForOutcome(
  outcome: { type: string; optionId?: string },
  nativeOptions: Array<{ optionId: string; kind: string }>,
): { optionId: string } {
  const pick = (...kinds: string[]): string | undefined =>
    nativeOptions.find((option) => kinds.includes(option.kind))?.optionId;

  const first = nativeOptions[0]?.optionId;
  const last = nativeOptions[nativeOptions.length - 1]?.optionId;
  const refuse = (): string => pick('reject_once', 'reject_always') ?? last ?? 'deny';

  switch (outcome.type) {
    case 'selected':
      return { optionId: outcome.optionId as string };
    case 'approved':
      return { optionId: pick('allow_once', 'allow_always') ?? first ?? 'allow' };
    case 'rejected':
    case 'timed_out':
    case 'cancelled':
      return { optionId: refuse() };
    case 'deferred':
      return { optionId: refuse() };
    case 'answers':
    case 'submitted':
      return { optionId: refuse() };
    default:
      return { optionId: refuse() };
  }
}

function commandsFromAcp(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  const out: Array<Record<string, unknown>> = [];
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
  steps: Array<Record<string, unknown>>;
  title?: string;
} {
  const raw = record['entries'] ?? record['steps'] ?? obj(record['plan'])?.['entries'];
  const list = Array.isArray(raw) ? raw : [];
  const steps: Array<Record<string, unknown>> = [];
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

function mcpServersToAcp(servers: Array<Record<string, unknown>> | undefined): unknown[] {
  if (!servers || servers.length === 0) return [];
  return servers.map((server) =>
    server['transport'] === 'stdio'
      ? {
          type: 'stdio',
          name: server['name'],
          command: server['command'] ?? '',
          args: server['args'] ?? [],
          env: server['env'] ?? [],
        }
      : { type: server['transport'], name: server['name'], url: server['url'] ?? '', headers: [] },
  );
}

function promptContentFrom(
  text: string,
  attachments?: Array<{ uri: string; name?: string; mediaType?: string }>,
): unknown[] {
  const blocks: unknown[] = [{ type: 'text', text }];
  for (const attachment of attachments ?? []) {
    const data = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(attachment.uri);
    if (data && data[2] === ';base64') {
      const mimeType = attachment.mediaType ?? data[1] ?? 'application/octet-stream';
      if (mimeType.startsWith('image/')) {
        blocks.push({ type: 'image', data: data[3] ?? '', mimeType });
        continue;
      }
    }
    blocks.push({
      type: 'resource_link',
      uri: attachment.uri,
      ...(attachment.name ? { name: attachment.name } : {}),
      ...(attachment.mediaType ? { mimeType: attachment.mediaType } : {}),
    });
  }
  return blocks;
}

function negotiatedCapabilities(initResult: unknown): Record<string, boolean> {
  const caps = obj(obj(initResult)?.['agentCapabilities']) ?? {};
  const prompt = obj(caps['promptCapabilities']) ?? {};
  const mcp = obj(caps['mcpCapabilities']) ?? {};
  const session = obj(caps['sessionCapabilities']) ?? {};
  return {
    loadSession: caps['loadSession'] === true,
    canResume: session['resume'] !== undefined && session['resume'] !== null,
    canClose: session['close'] !== undefined && session['close'] !== null,
    promptImage: prompt['image'] === true,
    mcpHttp: mcp['http'] === true,
    mcpSse: mcp['sse'] === true,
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
): Array<Record<string, unknown>> {
  const raw = obj(source)?.['configOptions'];
  if (!Array.isArray(raw)) return [];
  const out: Array<Record<string, unknown>> = [];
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

function thoughtConfigOption(
  options: ReadonlyArray<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  return options.find((option) => option['category'] === 'thought');
}

function defaultMapConfigOptions(source: unknown): Array<Record<string, unknown>> {
  return configOptionsFromAcp(source);
}

const replyErrorMessage = (error: unknown): string =>
  String(obj(error)?.['message'] ?? JSON.stringify(error));

const thoughtOptionOffers = (thought: Record<string, unknown> | undefined, effort: string): boolean => {
  if (thought === undefined) return false;
  const choices = thought['choices'];
  return (
    !Array.isArray(choices) ||
    choices.length === 0 ||
    choices.some((choice) => obj(choice)?.['value'] === effort)
  );
};

const adoptedConfigOptions = (
  source: unknown,
  map: (source: unknown) => Array<Record<string, unknown>>,
): Array<Record<string, unknown>> | undefined =>
  Array.isArray(obj(source)?.['configOptions']) ? map(source) : undefined;

const createConfigAdoption = (
  map: (source: unknown) => Array<Record<string, unknown>>,
  initial: ReadonlyArray<Record<string, unknown>>,
) => {
  let options = [...initial];
  let thought = thoughtConfigOption(options);
  return {
    get options() {
      return options;
    },
    get thoughtOption() {
      return thought;
    },
    adopt(source: unknown) {
      const adopted = adoptedConfigOptions(source, map);
      if (adopted === undefined) return undefined;
      options = adopted;
      thought = thoughtConfigOption(adopted);
      return adopted;
    },
    dropThought() {
      thought = undefined;
      options = options.filter((option) => option['category'] !== 'thought');
    },
  };
};

const modesFromSession = (raw: unknown): Array<Record<string, unknown>> => {
  const list = obj(raw)?.['availableModes'];
  if (!Array.isArray(list)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const element of list) {
    const record = obj(element);
    if (!record) continue;
    const id = typeof record['id'] === 'string' ? record['id'] : '';
    if (!id) continue;
    out.push({
      id,
      name: typeof record['name'] === 'string' ? record['name'] : id,
      ...(typeof record['description'] === 'string' ? { detail: record['description'] } : {}),
    });
  }
  return out;
};

// --- scenario inputs and checks -----------------------------------------------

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

export const permissionDraftRulesHold = () => {
  if (!scenario.startsWith('pd_')) return true;
  if (scenario === 'pd_basic_allow_reject') {
    const result = draftFromPermissionRequest({
      toolCall: { title: 'Run', name: 'bash', kind: 'execute' },
      options: [
        { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
        { optionId: 'no', name: 'No', kind: 'reject_once' },
      ],
    });
    return same(result, {
      draft: {
        kind: 'permission',
        title: 'Run',
        detail: 'tool: bash (execute)',
        options: [
          { id: 'yes', label: 'Allow', kind: 'allow_once', severity: 'normal' },
          { id: 'no', label: 'No', kind: 'reject_once', severity: 'dangerous' },
        ],
        canDefer: false,
        meta: { tool: 'bash' },
      },
      nativeOptions: [
        { optionId: 'yes', kind: 'allow_once' },
        { optionId: 'no', kind: 'reject_once' },
      ],
    });
  }
  if (scenario === 'pd_title_name_fallback') {
    const result = draftFromPermissionRequest({
      toolCall: { name: 'bash', kind: 'execute' },
      options: [],
    });
    return same(result, {
      draft: {
        kind: 'permission',
        title: 'bash',
        detail: 'tool: bash (execute)',
        canDefer: false,
        meta: { tool: 'bash' },
      },
      nativeOptions: [],
    });
  }
  if (scenario === 'pd_default_title') {
    const result = draftFromPermissionRequest({ toolCall: {}, options: [] });
    return same(result, {
      draft: { kind: 'permission', title: 'The agent needs permission', canDefer: false, meta: {} },
      nativeOptions: [],
    });
  }
  if (scenario === 'pd_empty_name_title') {
    const result = draftFromPermissionRequest({ toolCall: { name: '' }, options: [] });
    return same(result, {
      draft: { kind: 'permission', title: '', canDefer: false, meta: { tool: '' } },
      nativeOptions: [],
    });
  }
  if (scenario === 'pd_custom_fields') {
    const result = draftFromPermissionRequest(
      {
        toolCall: { name: 'bash', kind: 'execute', cmd: 'ls', file: '/workspace/a.ts' },
        options: [{ optionId: 'o1', name: 'Allow', kind: 'allow_once' }],
      },
      {
        detail: () => 'custom detail',
        command: (t) => String(t['cmd'] ?? ''),
        path: (t) => String(t['file'] ?? ''),
      },
    );
    return same(result, {
      draft: {
        kind: 'permission',
        title: 'bash',
        detail: 'custom detail',
        options: [{ id: 'o1', label: 'Allow', kind: 'allow_once', severity: 'normal' }],
        canDefer: false,
        meta: { tool: 'bash', command: 'ls', path: '/workspace/a.ts' },
      },
      nativeOptions: [{ optionId: 'o1', kind: 'allow_once' }],
    });
  }
  if (scenario === 'pd_custom_empty_detail') {
    const result = draftFromPermissionRequest(
      { toolCall: { name: 'bash', kind: 'execute' }, options: [] },
      { detail: () => '', command: () => undefined, path: () => '' },
    );
    return same(result, {
      draft: {
        kind: 'permission',
        title: 'bash',
        detail: '',
        canDefer: false,
        meta: { tool: 'bash', path: '' },
      },
      nativeOptions: [],
    });
  }
  if (scenario === 'pd_option_defaults') {
    const result = draftFromPermissionRequest({
      toolCall: { title: 'Choice' },
      options: [
        null,
        { kind: 'reject_weird', optionId: 'r', name: 'Refuse' },
        { id: 'only_id', name: 'Only' },
        { optionId: 'odd', kind: 'weird', name: 'Odd' },
        'x',
        {},
      ],
    });
    return same(result, {
      draft: {
        kind: 'permission',
        title: 'Choice',
        options: [
          { id: 'r', label: 'Refuse', kind: 'other', severity: 'dangerous' },
          { id: 'only_id', label: 'Only', kind: 'other', severity: 'normal' },
          { id: 'odd', label: 'Odd', kind: 'other', severity: 'normal' },
          { id: 'opt_3', label: 'option 3', kind: 'other', severity: 'normal' },
        ],
        canDefer: false,
        meta: {},
      },
      nativeOptions: [
        { optionId: 'r', kind: 'reject_weird' },
        { optionId: '', kind: '' },
        { optionId: 'odd', kind: 'weird' },
        { optionId: '', kind: '' },
      ],
    });
  }
  if (scenario === 'pd_option_empty_strings') {
    const result = draftFromPermissionRequest({
      toolCall: { title: 'T' },
      options: [{ optionId: '', name: '', kind: 'allow_once' }],
    });
    return same(result, {
      draft: {
        kind: 'permission',
        title: 'T',
        options: [{ id: '', label: '', kind: 'allow_once', severity: 'normal' }],
        canDefer: false,
        meta: {},
      },
      nativeOptions: [{ optionId: '', kind: 'allow_once' }],
    });
  }
  if (scenario === 'pd_options_nonarray') {
    const result = draftFromPermissionRequest({ toolCall: { title: 'T' }, options: 'nope' });
    return same(result, {
      draft: { kind: 'permission', title: 'T', canDefer: false, meta: {} },
      nativeOptions: [],
    });
  }
  if (scenario === 'pd_invalid_params') {
    const result = draftFromPermissionRequest(null);
    return same(result, {
      draft: { kind: 'permission', title: 'The agent needs permission', canDefer: false, meta: {} },
      nativeOptions: [],
    });
  }
  if (scenario === 'pd_toolcall_nonobject') {
    const result = draftFromPermissionRequest({
      toolCall: 'not-an-object',
      options: [{ optionId: 'y', kind: 'allow_once' }],
    });
    return same(result, {
      draft: {
        kind: 'permission',
        title: 'The agent needs permission',
        options: [{ id: 'y', label: 'y', kind: 'allow_once', severity: 'normal' }],
        canDefer: false,
        meta: {},
      },
      nativeOptions: [{ optionId: 'y', kind: 'allow_once' }],
    });
  }
  if (scenario === 'pd_empty_title_with_name') {
    const result = draftFromPermissionRequest({ toolCall: { title: '', name: 'n' }, options: [] });
    return same(result, {
      draft: { kind: 'permission', title: 'n', canDefer: false, meta: { tool: 'n' } },
      nativeOptions: [],
    });
  }
  const result = draftFromPermissionRequest({ toolCall: { title: 7, name: 8, kind: 9 }, options: [] });
  return same(result, {
    draft: { kind: 'permission', title: 'The agent needs permission', canDefer: false, meta: {} },
    nativeOptions: [],
  });
};

const native = [
  { optionId: 'allow', kind: 'allow_once' },
  { optionId: 'reject', kind: 'reject_once' },
];

export const optionOutcomeRulesHold = () => {
  if (!scenario.startsWith('oo_')) return true;
  if (scenario === 'oo_empty_approved') {
    return same(optionForOutcome({ type: 'approved' }, []), { optionId: 'allow' });
  }
  if (scenario === 'oo_empty_rejected') {
    return same(optionForOutcome({ type: 'rejected' }, []), { optionId: 'deny' });
  }
  if (scenario === 'oo_selected_passthrough') {
    return same(optionForOutcome({ type: 'selected', optionId: 'picked' }, native), { optionId: 'picked' });
  }
  if (scenario === 'oo_selected_empty') {
    return same(optionForOutcome({ type: 'selected', optionId: '' }, native), { optionId: '' });
  }
  if (scenario === 'oo_approved_native_order') {
    const options = [
      { optionId: 'other', kind: 'other' },
      { optionId: 'aw', kind: 'allow_always' },
      { optionId: 'ao', kind: 'allow_once' },
    ];
    return same(optionForOutcome({ type: 'approved' }, options), { optionId: 'aw' });
  }
  if (scenario === 'oo_approved_first_fallback') {
    const options = [
      { optionId: 'other', kind: 'other' },
      { optionId: 'r', kind: 'reject_once' },
    ];
    return same(optionForOutcome({ type: 'approved' }, options), { optionId: 'other' });
  }
  if (scenario === 'oo_rejected_first_reject') {
    const options = [
      { optionId: 'o', kind: 'other' },
      { optionId: 'ra', kind: 'reject_always' },
      { optionId: 'ro', kind: 'reject_once' },
      { optionId: 'a', kind: 'allow_once' },
    ];
    return same(optionForOutcome({ type: 'rejected' }, options), { optionId: 'ra' });
  }
  if (scenario === 'oo_rejected_last_fallback') {
    const options = [
      { optionId: 'o', kind: 'other' },
      { optionId: 'rw', kind: 'reject_weird' },
      { optionId: 'a', kind: 'allow_once' },
    ];
    return same(optionForOutcome({ type: 'rejected' }, options), { optionId: 'a' });
  }
  if (scenario === 'oo_timed_out_refuses') {
    return same(optionForOutcome({ type: 'timed_out' }, native), { optionId: 'reject' });
  }
  if (scenario === 'oo_cancelled_refuses') {
    return same(optionForOutcome({ type: 'cancelled' }, native), { optionId: 'reject' });
  }
  if (scenario === 'oo_deferred_refuses') {
    return same(optionForOutcome({ type: 'deferred' }, native), { optionId: 'reject' });
  }
  if (scenario === 'oo_answers_refuses') {
    return same(optionForOutcome({ type: 'answers' }, native), { optionId: 'reject' });
  }
  if (scenario === 'oo_submitted_refuses') {
    return same(optionForOutcome({ type: 'submitted' }, native), { optionId: 'reject' });
  }
  if (scenario === 'oo_unknown_refuses') {
    return same(optionForOutcome({ type: 'mystery' }, native), { optionId: 'reject' });
  }
  if (scenario === 'oo_reject_empty_option_id') {
    const options = [
      { optionId: '', kind: 'reject_once' },
      { optionId: 'a', kind: 'allow_once' },
    ];
    return same(optionForOutcome({ type: 'rejected' }, options), { optionId: '' });
  }
  const options = [{ optionId: '', kind: 'allow_once' }];
  return same(optionForOutcome({ type: 'approved' }, options), { optionId: '' });
};

export const commandsRulesHold = () => {
  if (!scenario.startsWith('cmd_')) return true;
  if (scenario === 'cmd_non_array') {
    return same(commandsFromAcp({ nope: true }), []);
  }
  if (scenario === 'cmd_nonrecord_elements') {
    return same(commandsFromAcp([null, 'x', [], [1], 4]), []);
  }
  const actual = commandsFromAcp([
    null,
    { name: 'run' },
    { type: 'command', name: '  build  ', description: 'Build', input: { hint: 'target' } },
    { type: 'other', name: 'skip' },
    { type: 'command', name: 'has space' },
    { type: 'command', name: '  ' },
    { type: 'command', name: 'tab\tname' },
    { type: 'command', name: 42 },
    { name: 'hintempty', input: { hint: '' } },
    { name: 'hintnonstring', input: { hint: 5 } },
    { name: 'inputnonobject', input: 'x' },
    { name: 'descnum', description: 7 },
    { type: null, name: 'nulltype' },
    { type: 'command', name: 'trimok', input: [] },
    { name: 'hintspaces', input: { hint: ' ' } },
  ]);
  return same(actual, [
    { name: 'run', description: '' },
    { name: 'build', description: 'Build', input: { hint: 'target' } },
    { name: 'hintempty', description: '' },
    { name: 'hintnonstring', description: '' },
    { name: 'inputnonobject', description: '' },
    { name: 'descnum', description: '' },
    { name: 'trimok', description: '' },
    { name: 'hintspaces', description: '', input: { hint: ' ' } },
  ]);
};

export const planRulesHold = () => {
  if (!scenario.startsWith('plan_')) return true;
  if (scenario === 'plan_entries_priority') {
    return same(
      planFromAcp({
        entries: [
          { id: 's1', content: 'First', title: 'ignored', status: 'pending' },
          { id: 5, title: 'Second', status: 'bogus' },
        ],
        steps: [{ content: 'ignored' }],
        planId: 'p1',
        title: 'P',
      }),
      {
        id: 'p1',
        title: 'P',
        steps: [{ id: 's1', title: 'First', status: 'pending' }, { title: 'Second' }],
      },
    );
  }
  if (scenario === 'plan_steps_fallback') {
    return same(
      planFromAcp({
        steps: [
          { content: '', title: 'Fallback', status: 'pending' },
          { content: 5, title: 'Third', status: 'completed' },
          { content: 'Fourth', status: 'in_progress' },
          { id: 'w', title: '   ', status: 'pending' },
          'bad',
        ],
        planId: 3,
        title: '',
      }),
      {
        title: '',
        steps: [
          { title: 'Third', status: 'completed' },
          { title: 'Fourth', status: 'in_progress' },
          { id: 'w', title: '   ', status: 'pending' },
        ],
      },
    );
  }
  if (scenario === 'plan_wrapper_fallback') {
    return same(
      planFromAcp({
        entries: null,
        steps: undefined,
        plan: { entries: [{ content: 'Wrapped', status: 'pending' }] },
        planId: 'pid',
        title: 'T',
      }),
      { id: 'pid', title: 'T', steps: [{ title: 'Wrapped', status: 'pending' }] },
    );
  }
  if (scenario === 'plan_entries_null_steps') {
    return same(planFromAcp({ entries: null, steps: [{ content: 'From steps' }] }), {
      steps: [{ title: 'From steps' }],
    });
  }
  if (scenario === 'plan_entries_empty_wins') {
    return same(planFromAcp({ entries: [], steps: [{ content: 'Hidden' }] }), { steps: [] });
  }
  if (scenario === 'plan_entries_nonarray_blocks') {
    return same(planFromAcp({ entries: { bad: true }, steps: [{ content: 'Hidden' }] }), { steps: [] });
  }
  if (scenario === 'plan_empty_record') {
    return same(planFromAcp({}), { steps: [] });
  }
  return same(planFromAcp({ plan: 'x' }), { steps: [] });
};

export const mcpAndPromptRulesHold = () => {
  if (scenario.startsWith('mcp_')) {
    if (scenario === 'mcp_undefined') return same(mcpServersToAcp(undefined), []);
    if (scenario === 'mcp_empty') return same(mcpServersToAcp([]), []);
    return same(
      mcpServersToAcp([
        {
          name: 'local',
          transport: 'stdio',
          command: 'node',
          args: ['server.js'],
          env: [{ name: 'K', value: 'V' }],
        },
        { name: 'bare', transport: 'stdio' },
        {
          name: 'web',
          transport: 'http',
          url: 'https://example.com',
          command: 'ignored',
          args: ['x'],
          env: [{ name: 'E', value: '1' }],
        },
        { name: 'events', transport: 'sse' },
        { name: 'both', transport: 'stdio', url: 'https://ignored', command: 'x' },
      ]),
      [
        {
          type: 'stdio',
          name: 'local',
          command: 'node',
          args: ['server.js'],
          env: [{ name: 'K', value: 'V' }],
        },
        { type: 'stdio', name: 'bare', command: '', args: [], env: [] },
        { type: 'http', name: 'web', url: 'https://example.com', headers: [] },
        { type: 'sse', name: 'events', url: '', headers: [] },
        { type: 'stdio', name: 'both', command: 'x', args: [], env: [] },
      ],
    );
  }
  if (scenario.startsWith('pc_')) {
    if (scenario === 'pc_no_attachments') {
      return same(promptContentFrom('hello', undefined), [{ type: 'text', text: 'hello' }]);
    }
    if (scenario === 'pc_empty_text_and_list') {
      return same(promptContentFrom('', []), [{ type: 'text', text: '' }]);
    }
    if (scenario === 'pc_multiline_data') {
      return same(promptContentFrom('m', [{ uri: 'data:image/png;base64,AA\nBB', mediaType: 'image/png' }]), [
        { type: 'text', text: 'm' },
        { type: 'image', data: 'AA\nBB', mimeType: 'image/png' },
      ]);
    }
    return same(
      promptContentFrom('hello', [
        { uri: 'data:image/png;base64,AAAA', name: 'img.png', mediaType: 'image/png' },
        { uri: 'data:text/plain;base64,BBBB', name: 'txt.txt', mediaType: 'text/plain' },
        { uri: 'file:///workspace/a.ts', name: 'a.ts', mediaType: 'text/typescript' },
        { uri: 'data:image/png,RAW' },
        { uri: 'data:image/png;base64,CCCC', mediaType: 'text/plain' },
        { uri: 'data:text/plain;base64,DDDD', mediaType: 'image/jpeg' },
        { uri: 'data:image/png;base64,' },
        { uri: 'file:///x', name: '', mediaType: '' },
        { uri: 'data:image/png;base64,EEEE', mediaType: '' },
      ]),
      [
        { type: 'text', text: 'hello' },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        {
          type: 'resource_link',
          uri: 'data:text/plain;base64,BBBB',
          name: 'txt.txt',
          mimeType: 'text/plain',
        },
        {
          type: 'resource_link',
          uri: 'file:///workspace/a.ts',
          name: 'a.ts',
          mimeType: 'text/typescript',
        },
        { type: 'resource_link', uri: 'data:image/png,RAW' },
        { type: 'resource_link', uri: 'data:image/png;base64,CCCC', mimeType: 'text/plain' },
        { type: 'image', data: 'DDDD', mimeType: 'image/jpeg' },
        { type: 'image', data: '', mimeType: 'image/png' },
        { type: 'resource_link', uri: 'file:///x' },
        { type: 'resource_link', uri: 'data:image/png;base64,EEEE' },
      ],
    );
  }
  return true;
};

export const capabilitiesRulesHold = () => {
  if (!scenario.startsWith('cap_')) return true;
  if (scenario === 'cap_nonobject') {
    return same(negotiatedCapabilities(null), {
      loadSession: false,
      canResume: false,
      canClose: false,
      promptImage: false,
      mcpHttp: false,
      mcpSse: false,
    });
  }
  if (scenario === 'cap_bare') {
    return same(negotiatedCapabilities({ protocolVersion: 1 }), {
      loadSession: false,
      canResume: false,
      canClose: false,
      promptImage: false,
      mcpHttp: false,
      mcpSse: false,
    });
  }
  if (scenario === 'cap_full') {
    return same(
      negotiatedCapabilities({
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true },
          mcpCapabilities: { http: true, sse: true },
          sessionCapabilities: { resume: {}, close: {} },
        },
      }),
      {
        loadSession: true,
        canResume: true,
        canClose: true,
        promptImage: true,
        mcpHttp: true,
        mcpSse: true,
      },
    );
  }
  if (scenario === 'cap_strict_true') {
    return same(
      negotiatedCapabilities({
        agentCapabilities: {
          loadSession: 'true',
          promptCapabilities: { image: 1 },
          mcpCapabilities: { http: 'yes', sse: 1 },
          sessionCapabilities: { resume: false, close: 0 },
        },
      }),
      {
        loadSession: false,
        canResume: true,
        canClose: true,
        promptImage: false,
        mcpHttp: false,
        mcpSse: false,
      },
    );
  }
  if (scenario === 'cap_nullish_session') {
    return same(
      negotiatedCapabilities({
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: false },
          mcpCapabilities: { http: false, sse: true },
          sessionCapabilities: { resume: null, close: undefined },
        },
      }),
      {
        loadSession: true,
        canResume: false,
        canClose: false,
        promptImage: false,
        mcpHttp: false,
        mcpSse: true,
      },
    );
  }
  return same(
    negotiatedCapabilities({
      agentCapabilities: {
        promptCapabilities: 'x',
        mcpCapabilities: null,
        sessionCapabilities: [],
      },
    }),
    {
      loadSession: false,
      canResume: false,
      canClose: false,
      promptImage: false,
      mcpHttp: false,
      mcpSse: false,
    },
  );
};

export const configOptionsRulesHold = () => {
  if (!scenario.startsWith('cfg_')) return true;
  if (scenario === 'cfg_non_array') {
    return same(configOptionsFromAcp(null), []);
  }
  if (scenario === 'cfg_categories') {
    const actual = configOptionsFromAcp({
      configOptions: [
        { id: 'm', category: 'MODEL', type: 'select', currentValue: 'a', options: [] },
        {
          id: 'th1',
          category: 'thought_level',
          type: 'select',
          currentValue: 'high',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'high', name: 'High', description: 'H' },
          ],
        },
        { id: 'th2', category: 'THINKING', type: 'text', currentValue: 5 },
        { id: 'th3', category: 'effort', type: 'select', currentValue: null },
        {
          id: 'th4',
          category: 'Thought',
          type: 'select',
          currentValue: true,
          options: [
            { value: null, name: 'X' },
            { value: 0, name: '' },
            { name: 'NoValue' },
            { value: false, name: 'F', description: '' },
            { value: '', name: 'Empty' },
          ],
        },
        {
          id: 'mo',
          category: 'mode',
          type: 'boolean',
          currentValue: true,
          options: [{ value: 'x' }],
        },
        { id: 'sp', category: 'speED', type: 'weird', currentValue: false, name: '  ' },
        { id: 'other1', category: 'mystery', type: 'select', currentValue: 0, options: 'bad' },
        { id: 'nonstrcat', category: 123, type: 'text', currentValue: undefined, name: '' },
        { id: 'noCat', type: 'text', currentValue: true },
        { name: 'skip' },
        { id: '', name: 'skip' },
        { id: 5, name: 'skip' },
        null,
      ],
    });
    return same(actual, [
      {
        id: 'm',
        name: 'm',
        category: 'model',
        type: 'select',
        current: 'a',
      },
      {
        id: 'th1',
        name: 'th1',
        category: 'thought',
        type: 'select',
        current: 'high',
        choices: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High', detail: 'H' },
        ],
      },
      { id: 'th2', name: 'th2', category: 'thought', type: 'text', current: '5' },
      { id: 'th3', name: 'th3', category: 'thought', type: 'select', current: '' },
      {
        id: 'th4',
        name: 'th4',
        category: 'thought',
        type: 'select',
        current: 'true',
        choices: [
          { value: '0', name: '0' },
          { value: 'false', name: 'F', detail: '' },
          { value: '', name: 'Empty' },
        ],
      },
      { id: 'mo', name: 'mo', category: 'mode', type: 'boolean', current: true },
      { id: 'sp', name: '  ', category: 'speed', type: 'text', current: 'false' },
      { id: 'other1', name: 'other1', category: 'other', type: 'select', current: '0' },
      { id: 'nonstrcat', name: 'nonstrcat', type: 'text', current: '' },
      { id: 'noCat', name: 'noCat', type: 'text', current: 'true' },
    ]);
  }
  if (scenario === 'cfg_filter_both') {
    return same(
      configOptionsFromAcp(sourceWithModelMode, { excludeModel: true, excludeMode: true }).map(
        (o) => o['id'],
      ),
      ['effort', 'theme'],
    );
  }
  if (scenario === 'cfg_filter_model_only') {
    return same(
      configOptionsFromAcp(sourceWithModelMode, { excludeModel: true }).map((o) => o['id']),
      ['effort', 'mode', 'theme'],
    );
  }
  if (scenario === 'cfg_filter_mode_only') {
    return same(
      configOptionsFromAcp(sourceWithModelMode, { excludeMode: true }).map((o) => o['id']),
      ['model', 'effort', 'theme'],
    );
  }
  if (scenario === 'cfg_map_default') {
    return same(defaultMapConfigOptions(sourceWithModelMode), configOptionsFromAcp(sourceWithModelMode));
  }
  if (scenario === 'cfg_thought_first') {
    const option = thoughtConfigOption(
      configOptionsFromAcp({
        configOptions: [
          { id: 'a', category: 'thinking', type: 'text', currentValue: 'x' },
          { id: 'b', category: 'thought', type: 'text', currentValue: 'y' },
        ],
      }),
    );
    return same(option, { id: 'a', name: 'a', category: 'thought', type: 'text', current: 'x' });
  }
  if (scenario === 'cfg_thought_none') {
    return (
      thoughtConfigOption(
        configOptionsFromAcp({
          configOptions: [{ id: 'm', category: 'model', type: 'text', currentValue: 'x' }],
        }),
      ) === undefined && thoughtConfigOption([]) === undefined
    );
  }
  return same(
    configOptionsFromAcp({
      configOptions: [
        {
          id: 'sel',
          type: 'select',
          currentValue: 'v',
          options: [{ name: 'no value' }, null, { value: null }, { value: undefined }],
        },
        { id: 'emptyopts', type: 'select', currentValue: 'v', options: [] },
      ],
    }),
    [
      { id: 'sel', name: 'sel', type: 'select', current: 'v' },
      { id: 'emptyopts', name: 'emptyopts', type: 'select', current: 'v' },
    ],
  );
};

export const modesRulesHold = () => {
  if (!scenario.startsWith('modes_')) return true;
  if (scenario === 'modes_nonobject') return same(modesFromSession(null), []);
  if (scenario === 'modes_nonarray') return same(modesFromSession({ availableModes: 'x' }), []);
  if (scenario === 'modes_empty') return same(modesFromSession({ availableModes: [] }), []);
  return same(
    modesFromSession({
      availableModes: [
        null,
        'bad',
        { id: 'default', name: 'Default', description: 'Ask before edits.' },
        { id: 'no-name', description: '' },
        { id: '', name: 'skip' },
        { id: 5, name: 'skip' },
        { id: 'empty-name', name: '' },
        { id: 'nonstring-desc', name: 'Name', description: 5 },
      ],
    }),
    [
      { id: 'default', name: 'Default', detail: 'Ask before edits.' },
      { id: 'no-name', name: 'no-name', detail: '' },
      { id: 'empty-name', name: '' },
      { id: 'nonstring-desc', name: 'Name' },
    ],
  );
};

export const elicitationAndConstantsRulesHold = () => {
  if (!scenario.startsWith('el_')) {
    return ACP_PROTOCOL_VERSION === 1 && ELICITATION_METHOD === 'elicitation/create';
  }
  if (scenario === 'el_submitted') {
    return same(elicitationResult({ type: 'submitted', values: { a: 'b', c: ['x', 'y'] } }), {
      action: 'accept',
      content: { a: 'b', c: ['x', 'y'] },
    });
  }
  if (scenario === 'el_submitted_empty') {
    return same(elicitationResult({ type: 'submitted', values: {} }), { action: 'accept', content: {} });
  }
  if (scenario === 'el_answers') {
    return same(elicitationResult({ type: 'answers' }), { action: 'cancel' });
  }
  if (scenario === 'el_selected') {
    return same(elicitationResult({ type: 'selected' }), { action: 'cancel' });
  }
  if (scenario === 'el_approved') {
    return same(elicitationResult({ type: 'approved' }), { action: 'cancel' });
  }
  if (scenario === 'el_rejected') {
    return same(elicitationResult({ type: 'rejected' }), { action: 'cancel' });
  }
  if (scenario === 'el_cancelled') {
    return same(elicitationResult({ type: 'cancelled' }), { action: 'cancel' });
  }
  if (scenario === 'el_timed_out') {
    return same(elicitationResult({ type: 'timed_out' }), { action: 'cancel' });
  }
  if (scenario === 'el_deferred') {
    return same(elicitationResult({ type: 'deferred' }), { action: 'cancel' });
  }
  return same(elicitationResult({ type: 'unknown' }), { action: 'cancel' });
};

const acpModelConfigOptionMirror = (result: unknown): Record<string, unknown> | undefined => {
  const options = obj(result)?.['configOptions'];
  if (!Array.isArray(options)) return undefined;
  for (const option of options) {
    const record = obj(option);
    if (record !== undefined && (record['id'] === 'model' || record['category'] === 'model')) {
      return record;
    }
  }
  return undefined;
};

const acpModeSetParamsMirror = (vars: { session: string; mode: string }): Record<string, string> => ({
  sessionId: vars.session,
  modeId: vars.mode,
});

const acpModelConfigSetParamsMirror = (vars: { session: string; model: string }): Record<string, string> => ({
  sessionId: vars.session,
  configId: 'model',
  value: vars.model,
});

const textsFromAcpUpdateMirror = (record: Record<string, unknown>): string[] => {
  const texts: string[] = [];
  const push = (value: unknown): void => {
    if (typeof value === 'string' && value !== '') texts.push(value);
    const rec = obj(value);
    if (rec) {
      const inner = obj(rec['content']);
      const own =
        (typeof rec['text'] === 'string' && rec['text'] !== '' ? rec['text'] : undefined) ??
        (inner && typeof inner['text'] === 'string' && inner['text'] !== '' ? inner['text'] : undefined) ??
        (typeof rec['output'] === 'string' && rec['output'] !== '' ? rec['output'] : undefined);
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

export const adoptionRulesHold = () => {
  if (!scenario.startsWith('aux_')) return true;
  if (scenario === 'aux_err_message') {
    return replyErrorMessage({ code: -32602, message: 'bad params' }) === 'bad params';
  }
  if (scenario === 'aux_err_json_fallback') {
    return replyErrorMessage({ code: -32602 }) === '{"code":-32602}';
  }
  if (scenario === 'aux_model_option_id') {
    const byId = acpModelConfigOptionMirror({
      configOptions: [
        { id: 'model', options: [] },
        { id: 'other', category: 'model' },
      ],
    });
    const byCategory = acpModelConfigOptionMirror({
      configOptions: [
        { id: 'other', category: 'mode' },
        { id: 'x', category: 'model' },
      ],
    });
    return (
      byId?.['id'] === 'model' &&
      byCategory?.['id'] === 'x' &&
      acpModelConfigOptionMirror({ configOptions: 'bad' }) === undefined
    );
  }
  if (scenario === 'aux_mode_params') {
    return same(acpModeSetParamsMirror({ session: 's1', mode: 'plan' }), {
      sessionId: 's1',
      modeId: 'plan',
    });
  }
  if (scenario === 'aux_model_params') {
    return same(acpModelConfigSetParamsMirror({ session: 's1', model: 'm1' }), {
      sessionId: 's1',
      configId: 'model',
      value: 'm1',
    });
  }
  if (scenario === 'aux_update_texts') {
    return same(
      textsFromAcpUpdateMirror({
        content: ['a', { text: 'b' }, { content: { text: 'c' } }, { output: 'd' }],
        rawOutput: { text: 'e' },
      }),
      ['a', 'b', 'c', 'c', 'd', 'e'],
    );
  }
  const effort = {
    id: 'effort',
    category: 'thought',
    choices: [{ value: 'high', name: 'High' }],
  };
  if (scenario === 'aux_offer_absent') return !thoughtOptionOffers(undefined, 'high');
  if (scenario === 'aux_offer_any_no_choices') {
    return thoughtOptionOffers({ id: 'effort', category: 'thought' }, 'any');
  }
  if (scenario === 'aux_offer_listed') return thoughtOptionOffers(effort, 'high');
  if (scenario === 'aux_offer_unlisted') return !thoughtOptionOffers(effort, 'low');

  const map = (source: unknown) => configOptionsFromAcp(source, { excludeModel: true, excludeMode: true });
  const initial = map(sourceWithModelMode);
  if (scenario === 'aux_adopt_replacement') {
    const adoption = createConfigAdoption(map, initial);
    const adopted = adoption.adopt({
      configOptions: [
        {
          id: 'effort',
          category: 'thought_level',
          type: 'select',
          currentValue: 'high',
          options: [{ value: 'high', name: 'High' }],
        },
      ],
    });
    return (
      same(adoption.options, adopted) &&
      adoption.thoughtOption?.['id'] === 'effort' &&
      adoption.thoughtOption?.['current'] === 'high'
    );
  }
  if (scenario === 'aux_adopt_missing_keeps') {
    const adoption = createConfigAdoption(map, initial);
    const adopted = adoption.adopt({});
    return adopted === undefined && adoption.thoughtOption?.['id'] === 'effort';
  }
  const adoption = createConfigAdoption(map, initial);
  adoption.dropThought();
  return (
    adoption.thoughtOption === undefined &&
    adoption.options.length === 1 &&
    adoption.options[0]?.['id'] === 'theme'
  );
};
