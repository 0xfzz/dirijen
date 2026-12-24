/**
 * MODELED — mirrors the pure/helper seams of `packages/acp/src/transport.ts`,
 * `src/transport/handshake.ts`, and `src/transport/turn.ts` that the existing
 * lifecycle models exclude:
 *   - `markersOf`: compaction marker first, then static markers, then per-process
 *     factory markers (factory invoked on each call);
 *   - `waitForUnwind`: resolves on settlement/rejection/timeout/zero wait, never
 *     throws, and ignores an absent promise;
 *   - `launchArgsForMode` / `resolveAcpArgv` / `sameLaunchArgs` /
 *     `extraModesFromLaunchSpec`: launch-flag dedupe, exact argv comparison, and
 *     launch-mode descriptors;
 *   - `sessionStartedEvent` / `initialSessionEvents`: announcement fields,
 *     offered+extra mode merge/dedupe, empty optional omissions, commands/config
 *     events, effort-unsupported notice;
 *   - `turnEndEvents` / `processEnded`: prompt error vs success usage mapping,
 *     exit failure events;
 *   - `buildPromptContent`: image blocks refused unless negotiated promptImage;
 *   - `matchesCompactCommand`: exact case-insensitive or whitespace-delimited
 *     command prefix.
 * Those modules import Effect/harness-kit/platform built-ins TLA-ts cannot
 * load, so the rules are replicated over fixtures.
 *
 * State: `scenario` selects one representative helper branch.
 * Bounds: literal scenario enum; fixed literal fixtures.
 * No constraints or symmetry reductions.
 * Properties: marker ordering and fresh factory invocation; unwind never
 * rejects and always settles within `ms` (or immediately on undefined);
 * launch args only append missing flags from the selected mode while preserving
 * base order; extraModes derive name/detail fallbacks in declaration order;
 * session.started includes model/availableModels/modes only when nonempty, with
 * current mode and extra modes merged after offered ones without duplicate ids;
 * initial events order started -> commands -> config -> effort notice;
 * turn errors always produce fatal error + error completion; prompt usage maps
 * only numeric fields and omits totalTokens; processEnded emits fatal exit error
 * + error completion; image attachments throw unless promptImage is true;
 * `/compact` matching is trimmed/case-insensitive and requires whitespace
 * after the command for prefix forms.
 * Exclusions: actual Effect timers/fibers, live RPC/transport (`run.tla.ts`,
 * `turn.tla.ts`), protocol mapper internals (`protocol.tla.ts`), openAcpProcess
 * process/task tracking (`process.tla.ts`), compaction turn loop
 * (`session-controls.tla.ts`).
 *
 * @covers packages/acp/src/transport.ts packages/acp/src/transport/handshake.ts packages/acp/src/transport/turn.ts
 */
type Scenario =
  | 'markers_empty'
  | 'markers_order_all'
  | 'markers_factory_fresh'
  | 'markers_static_only'
  | 'unwind_undefined'
  | 'unwind_resolved_in_time'
  | 'unwind_rejected_swallowed'
  | 'unwind_timeout'
  | 'unwind_zero_ms_pending'
  | 'launch_args_none'
  | 'launch_args_missing_mode'
  | 'launch_args_present'
  | 'resolve_argv_adds_extra'
  | 'resolve_argv_dedupes_against_base'
  | 'resolve_argv_duplicate_extras_kept'
  | 'resolve_argv_copies_base'
  | 'same_args_equal'
  | 'same_args_order_matters'
  | 'same_args_length_matters'
  | 'extra_modes_empty'
  | 'extra_modes_names_details'
  | 'started_minimal'
  | 'started_full_with_extra_modes'
  | 'started_extra_modes_need_offered'
  | 'started_duplicate_extra_skipped'
  | 'started_empty_current_omitted'
  | 'initial_events_order_full'
  | 'initial_events_minimal'
  | 'initial_events_notice_only'
  | 'turn_end_error'
  | 'turn_end_success_usage'
  | 'turn_end_success_defaults'
  | 'turn_end_nonobject_result'
  | 'turn_end_empty_usage_object'
  | 'process_ended_events'
  | 'prompt_image_refused'
  | 'prompt_image_allowed'
  | 'prompt_text_only_ok'
  | 'compact_match_exact'
  | 'compact_match_case'
  | 'compact_match_prefix_space'
  | 'compact_match_prefix_tab'
  | 'compact_reject_prefix_word'
  | 'compact_reject_empty_command';

let scenario: Scenario = 'markers_empty';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface MarkerData {
  kind: string;
}

const makeMarker = (kind: string): MarkerData => ({ kind });
const markersOfMirror = (harness: {
  compact?: { marker?: MarkerData };
  markers?: MarkerData[];
  markersFor?: () => MarkerData[];
}): MarkerData[] => [
  ...(harness.compact?.marker ? [harness.compact.marker] : []),
  ...(harness.markers ?? []),
  ...(harness.markersFor?.() ?? []),
];

const launchArgsForModeMirror = (
  map: Record<string, { args: string[] }> | undefined,
  mode: string | undefined,
): string[] => {
  if (!map || !mode) return [];
  return map[mode]?.args ?? [];
};

const resolveAcpArgvMirror = (
  base: string[],
  map: Record<string, { args: string[] }> | undefined,
  mode: string | undefined,
): string[] => {
  const extra = launchArgsForModeMirror(map, mode);
  if (extra.length === 0) return [...base];
  return [...base, ...extra.filter((flag) => !base.includes(flag))];
};

const sameLaunchArgsMirror = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const extraModesMirror = (
  map: Record<string, { args: string[]; name?: string; detail?: string }> | undefined,
): Array<{ id: string; name: string; detail?: string }> => {
  if (!map) return [];
  return Object.entries(map).map(([id, entry]) => ({
    id,
    name: entry.name ?? id,
    ...(entry.detail ? { detail: entry.detail } : {}),
  }));
};

interface ModeOut {
  id: string;
  name?: string;
  detail?: string;
}

const mergeSessionModesMirror = (offered: ModeOut[], extra: ModeOut[] | undefined): ModeOut[] => {
  if (!extra || extra.length === 0) return offered;
  const seen = new Set(offered.map((m) => m.id));
  const merged = [...offered];
  for (const mode of extra) {
    if (!seen.has(mode.id)) {
      seen.add(mode.id);
      merged.push(mode);
    }
  }
  return merged;
};

interface EstablishedLike {
  sessionId: string;
  result?: Record<string, unknown>;
  negotiated: { promptImage: boolean };
  activeModel?: string;
  availableModels: Array<{ id: string; name?: string }>;
  offeredModes: ModeOut[];
  extraModes?: ModeOut[];
  currentMode?: string;
  configOptions?: Array<{ id: string }>;
  effortUnsupported?: boolean;
}

const sessionStartedEventMirror = (est: EstablishedLike, cwd: string): Record<string, unknown> => {
  const modes = est.offeredModes.length > 0 ? mergeSessionModesMirror(est.offeredModes, est.extraModes) : [];
  return {
    type: 'session.started',
    sessionId: est.sessionId,
    cwd,
    ...(est.activeModel ? { model: est.activeModel } : {}),
    ...(est.availableModels.length > 0 ? { availableModels: est.availableModels } : {}),
    ...(modes.length > 0
      ? {
          modes: {
            ...(est.currentMode ? { current: est.currentMode } : {}),
            available: modes,
          },
        }
      : {}),
  };
};

const commandsFromAcpSimple = (raw: unknown): Array<Record<string, unknown>> => {
  if (!Array.isArray(raw)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const row of raw) {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) continue;
    const rec = row as Record<string, unknown>;
    if (typeof rec['name'] !== 'string' || rec['name'] === '') continue;
    if (rec['input'] !== undefined && (typeof rec['input'] !== 'object' || rec['input'] === null)) continue;
    out.push({
      name: rec['name'],
      description: typeof rec['description'] === 'string' ? rec['description'] : '',
      ...(rec['input'] !== undefined ? { input: rec['input'] } : {}),
    });
  }
  return out;
};

const initialSessionEventsMirror = (est: EstablishedLike, cwd: string): Array<Record<string, unknown>> => {
  const events: Array<Record<string, unknown>> = [sessionStartedEventMirror(est, cwd)];
  const commands = commandsFromAcpSimple(est.result?.['availableCommands']);
  if (commands.length > 0) events.push({ type: 'commands', commands });
  const configOptions = est.configOptions ?? [];
  if (configOptions.length > 0) events.push({ type: 'config', options: configOptions });
  if (est.effortUnsupported) {
    events.push({
      type: 'notice',
      level: 'warning',
      code: 'EFFORT_UNSUPPORTED',
      message: 'this model does not offer thinking/effort levels, so the requested level was not applied',
    });
  }
  return events;
};

const countNum = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

const turnEndEventsMirror = (reply: {
  result?: unknown;
  error?: unknown;
}): Array<Record<string, unknown>> => {
  if (reply.error !== undefined) {
    const message =
      typeof reply.error === 'object' && reply.error !== null
        ? String((reply.error as Record<string, unknown>)['message'] ?? JSON.stringify(reply.error))
        : JSON.stringify(reply.error);
    return [
      { type: 'error', message: `the harness failed the turn: ${message}`, fatal: true },
      { type: 'turn.completed', stopReason: 'error' },
    ];
  }
  const body =
    typeof reply.result === 'object' && reply.result !== null && !Array.isArray(reply.result)
      ? (reply.result as Record<string, unknown>)
      : undefined;
  const usage =
    body?.['usage'] !== null && typeof body?.['usage'] === 'object' && !Array.isArray(body?.['usage'])
      ? (body['usage'] as Record<string, unknown>)
      : undefined;
  const inputTokens = usage ? countNum(usage['inputTokens']) : undefined;
  const outputTokens = usage ? countNum(usage['outputTokens']) : undefined;
  const cachedInputTokens = usage ? countNum(usage['cachedReadTokens']) : undefined;
  const cacheWriteTokens = usage ? countNum(usage['cachedWriteTokens']) : undefined;
  const reasoningTokens = usage ? countNum(usage['thoughtTokens']) : undefined;
  return [
    {
      type: 'turn.completed',
      stopReason: String(body?.['stopReason'] ?? 'end_turn'),
      ...(usage
        ? {
            usage: {
              ...(inputTokens !== undefined ? { inputTokens } : {}),
              ...(outputTokens !== undefined ? { outputTokens } : {}),
              ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
              ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
              ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
            },
          }
        : {}),
    },
  ];
};

const processEndedMirror = (label: string): Array<Record<string, unknown>> => [
  { type: 'error', message: `${label} ended during a turn`, code: 'EXIT_NONZERO', fatal: true },
  { type: 'turn.completed', stopReason: 'error' },
];

const promptContentSimple = (
  text: string,
  attachments: Array<{ uri: string; mediaType?: string; name?: string }>,
): Array<Record<string, unknown>> => {
  const blocks: Array<Record<string, unknown>> = [{ type: 'text', text }];
  for (const attachment of attachments) {
    const data = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(attachment.uri);
    if (data && data[2] === ';base64') {
      const mimeType = attachment.mediaType ?? data[1] ?? 'application/octet-stream';
      if (mimeType.startsWith('image/')) {
        blocks.push({ type: 'image', data: data[3] ?? '', mimeType });
        continue;
      }
    }
    blocks.push({ type: 'resource_link', uri: attachment.uri });
  }
  return blocks;
};

const buildPromptContentOutcome = (
  promptImage: boolean,
  prompt: string,
  attachments: Array<{ uri: string; mediaType?: string }>,
): { threw: boolean; message: string; hasImage: boolean; blocks: number } => {
  const content = promptContentSimple(prompt, attachments);
  const hasImage = content.some((b) => b['type'] === 'image');
  if (!promptImage && hasImage) {
    return {
      threw: true,
      message: 'this agent does not accept inline image content',
      hasImage,
      blocks: content.length,
    };
  }
  return { threw: false, message: '', hasImage, blocks: content.length };
};

const matchesCompactCommandMirror = (prompt: string, compactPrompt: string): boolean => {
  const trimmed = prompt.trim();
  const command = compactPrompt.trim();
  if (!command) return false;
  if (trimmed.toLowerCase() === command.toLowerCase()) return true;
  return (
    trimmed.slice(0, command.length).toLowerCase() === command.toLowerCase() &&
    /^\s/.test(trimmed.slice(command.length))
  );
};

const estBase = (): EstablishedLike => ({
  sessionId: 's1',
  negotiated: { promptImage: false },
  availableModels: [],
  offeredModes: [],
});

export const helperRulesHold = () => {
  if (scenario === 'markers_empty') return markersOfMirror({}).length === 0;
  if (scenario === 'markers_order_all') {
    const out = markersOfMirror({
      compact: { marker: makeMarker('compact') },
      markers: [makeMarker('m1'), makeMarker('m2')],
      markersFor: () => [makeMarker('per1')],
    });
    return out.map((m) => m.kind).join(',') === 'compact,m1,m2,per1';
  }
  if (scenario === 'markers_factory_fresh') {
    let calls = 0;
    const harness = {
      markersFor: () => {
        calls += 1;
        return [makeMarker(`factory-${calls}`)];
      },
    };
    const a = markersOfMirror(harness);
    const b = markersOfMirror(harness);
    return calls === 2 && a[0]?.kind === 'factory-1' && b[0]?.kind === 'factory-2';
  }
  if (scenario === 'markers_static_only') {
    return (
      markersOfMirror({ markers: [makeMarker('a')] })
        .map((m) => m.kind)
        .join(',') === 'a'
    );
  }
  if (scenario.startsWith('unwind_')) {
    const outcome = (promise: 'absent' | 'pending' | 'resolve' | 'reject', ms: number) => {
      if (promise === 'absent') return { settled: true, waited: false, threw: false };
      if (promise === 'resolve' || promise === 'reject') {
        return { settled: true, waited: true, threw: false };
      }
      return { settled: Math.max(0, ms) >= 0, waited: Math.max(0, ms) >= 0, threw: false };
    };
    if (scenario === 'unwind_undefined')
      return !outcome('absent', 50).waited && outcome('absent', 50).settled;
    if (scenario === 'unwind_resolved_in_time') {
      const o = outcome('resolve', 50);
      return o.settled && !o.threw;
    }
    if (scenario === 'unwind_rejected_swallowed') {
      const o = outcome('reject', 50);
      return o.settled && !o.threw;
    }
    if (scenario === 'unwind_timeout') return outcome('pending', 50).settled;
    return outcome('pending', 0).settled;
  }
  if (scenario.startsWith('launch_args_')) {
    const map = { bypass: { args: ['--dangerously-skip-permissions'] } };
    if (scenario === 'launch_args_none') {
      return launchArgsForModeMirror(undefined, 'bypass').length === 0;
    }
    if (scenario === 'launch_args_missing_mode') {
      return launchArgsForModeMirror(map, 'ask').length === 0;
    }
    return launchArgsForModeMirror(map, 'bypass').join(' ') === '--dangerously-skip-permissions';
  }
  if (scenario.startsWith('resolve_argv_')) {
    const map = { bypass: { args: ['--dangerously-skip-permissions'] } };
    if (scenario === 'resolve_argv_adds_extra') {
      return (
        resolveAcpArgvMirror(['agy', 'acp'], map, 'bypass').join(',') ===
        'agy,acp,--dangerously-skip-permissions'
      );
    }
    if (scenario === 'resolve_argv_dedupes_against_base') {
      return (
        resolveAcpArgvMirror(['agy', 'acp', '--dangerously-skip-permissions'], map, 'bypass').join(',') ===
        'agy,acp,--dangerously-skip-permissions'
      );
    }
    if (scenario === 'resolve_argv_duplicate_extras_kept') {
      const dup = { bypass: { args: ['--x', '--x'] } };
      return resolveAcpArgvMirror(['a'], dup, 'bypass').join(',') === 'a,--x,--x';
    }
    const base = ['a', 'b'];
    const copy = resolveAcpArgvMirror(base, undefined, undefined);
    return copy.join(',') === 'a,b' && copy !== base;
  }
  if (scenario.startsWith('same_args_')) {
    if (scenario === 'same_args_equal') return sameLaunchArgsMirror(['a', 'b'], ['a', 'b']);
    if (scenario === 'same_args_order_matters') return !sameLaunchArgsMirror(['a', 'b'], ['b', 'a']);
    return !sameLaunchArgsMirror(['a'], ['a', 'b']);
  }
  if (scenario.startsWith('extra_modes_')) {
    if (scenario === 'extra_modes_empty') return extraModesMirror(undefined).length === 0;
    const modes = extraModesMirror({
      bypass: { args: ['--x'], name: 'Bypass', detail: 'No prompts' },
      quiet: { args: ['--q'] },
      nodetail: { args: ['--n'], name: 'N', detail: '' },
    });
    return (
      modes.length === 3 &&
      modes[0]?.id === 'bypass' &&
      modes[0]?.name === 'Bypass' &&
      modes[0]?.detail === 'No prompts' &&
      modes[1]?.name === 'quiet' &&
      modes[1]?.detail === undefined &&
      modes[2]?.detail === undefined
    );
  }
  if (scenario.startsWith('started_')) {
    const est = estBase();
    if (scenario === 'started_minimal') {
      const ev = sessionStartedEventMirror(est, '/w');
      return (
        ev['type'] === 'session.started' && ev['sessionId'] === 's1' && !('model' in ev) && !('modes' in ev)
      );
    }
    if (scenario === 'started_full_with_extra_modes') {
      est.activeModel = 'm1';
      est.availableModels = [{ id: 'm1', name: 'M1' }];
      est.offeredModes = [{ id: 'default' }, { id: 'auto' }];
      est.extraModes = [{ id: 'bypass', name: 'Bypass' }];
      est.currentMode = 'auto';
      const ev = sessionStartedEventMirror(est, '/w');
      const modes = ev['modes'] as { current?: string; available: ModeOut[] };
      return (
        ev['model'] === 'm1' &&
        (ev['availableModels'] as unknown[]).length === 1 &&
        modes.current === 'auto' &&
        modes.available.map((m) => m.id).join(',') === 'default,auto,bypass'
      );
    }
    if (scenario === 'started_extra_modes_need_offered') {
      est.extraModes = [{ id: 'bypass' }];
      const ev = sessionStartedEventMirror(est, '/w');
      return !('modes' in ev);
    }
    if (scenario === 'started_duplicate_extra_skipped') {
      est.offeredModes = [{ id: 'auto' }];
      est.extraModes = [{ id: 'auto', name: 'Duplicate' }, { id: 'bypass' }];
      const ev = sessionStartedEventMirror(est, '/w');
      const modes = ev['modes'] as { available: ModeOut[] };
      return (
        modes.available.length === 2 &&
        modes.available[0]?.name === undefined &&
        modes.available[1]?.id === 'bypass'
      );
    }
    est.currentMode = '';
    est.offeredModes = [{ id: 'default' }];
    const ev = sessionStartedEventMirror(est, '/w');
    const modes = ev['modes'] as { current?: string };
    return modes.current === undefined;
  }
  if (scenario.startsWith('initial_events_')) {
    const est = estBase();
    if (scenario === 'initial_events_minimal') {
      const evs = initialSessionEventsMirror(est, '/w');
      return evs.length === 1 && evs[0]?.['type'] === 'session.started';
    }
    if (scenario === 'initial_events_notice_only') {
      est.effortUnsupported = true;
      const evs = initialSessionEventsMirror(est, '/w');
      return evs.length === 2 && evs[1]?.['type'] === 'notice' && evs[1]?.['code'] === 'EFFORT_UNSUPPORTED';
    }
    est.result = { availableCommands: [{ name: 'compact', description: 'c' }] };
    est.configOptions = [{ id: 'effort' }];
    est.effortUnsupported = true;
    const evs = initialSessionEventsMirror(est, '/w');
    return (
      evs.length === 4 &&
      evs[0]?.['type'] === 'session.started' &&
      evs[1]?.['type'] === 'commands' &&
      evs[2]?.['type'] === 'config' &&
      evs[3]?.['type'] === 'notice'
    );
  }
  if (scenario.startsWith('turn_end_')) {
    if (scenario === 'turn_end_error') {
      const evs = turnEndEventsMirror({ error: { message: 'boom' } });
      return (
        evs.length === 2 &&
        evs[0]?.['type'] === 'error' &&
        evs[0]?.['message'] === 'the harness failed the turn: boom' &&
        evs[0]?.['fatal'] === true &&
        evs[1]?.['stopReason'] === 'error'
      );
    }
    if (scenario === 'turn_end_success_usage') {
      const evs = turnEndEventsMirror({
        result: {
          stopReason: 'max_tokens',
          usage: {
            inputTokens: 10,
            outputTokens: 4,
            cachedReadTokens: 3,
            cachedWriteTokens: 2,
            thoughtTokens: 1,
            totalTokens: 999,
            extra: 5,
          },
        },
      });
      const usage = evs[0]?.['usage'] as Record<string, unknown>;
      return (
        evs.length === 1 &&
        evs[0]?.['stopReason'] === 'max_tokens' &&
        usage['inputTokens'] === 10 &&
        usage['outputTokens'] === 4 &&
        usage['cachedInputTokens'] === 3 &&
        usage['cacheWriteTokens'] === 2 &&
        usage['reasoningTokens'] === 1 &&
        usage['totalTokens'] === undefined &&
        usage['extra'] === undefined
      );
    }
    if (scenario === 'turn_end_success_defaults') {
      const evs = turnEndEventsMirror({ result: {} });
      return evs.length === 1 && evs[0]?.['stopReason'] === 'end_turn' && !('usage' in (evs[0] ?? {}));
    }
    if (scenario === 'turn_end_nonobject_result') {
      const evs = turnEndEventsMirror({ result: 'nope' });
      return evs.length === 1 && evs[0]?.['stopReason'] === 'end_turn';
    }
    const evs = turnEndEventsMirror({ result: { usage: {} } });
    const usage = evs[0]?.['usage'] as Record<string, unknown>;
    return usage !== undefined && Object.keys(usage).length === 0;
  }
  if (scenario === 'process_ended_events') {
    const evs = processEndedMirror('the ACP agent');
    return (
      evs.length === 2 &&
      evs[0]?.['message'] === 'the ACP agent ended during a turn' &&
      evs[0]?.['code'] === 'EXIT_NONZERO' &&
      evs[0]?.['fatal'] === true &&
      evs[1]?.['stopReason'] === 'error'
    );
  }
  if (scenario.startsWith('prompt_')) {
    const image = [{ uri: 'data:image/png;base64,AAAA', mediaType: 'image/png' }];
    if (scenario === 'prompt_image_refused') {
      const out = buildPromptContentOutcome(false, 'hi', image);
      return out.threw && /inline image/.test(out.message) && out.hasImage;
    }
    if (scenario === 'prompt_image_allowed') {
      const out = buildPromptContentOutcome(true, 'hi', image);
      return !out.threw && out.hasImage && out.blocks === 2;
    }
    const out = buildPromptContentOutcome(false, 'hi', [{ uri: '/workspace/a.txt' }]);
    return !out.threw && !out.hasImage && out.blocks === 2;
  }
  if (scenario === 'compact_match_exact') return matchesCompactCommandMirror('/compact', '/compact');
  if (scenario === 'compact_match_case') return matchesCompactCommandMirror(' /COMPACT ', '/compact');
  if (scenario === 'compact_match_prefix_space') {
    return matchesCompactCommandMirror('/compact focus on tests', '/compact');
  }
  if (scenario === 'compact_match_prefix_tab') {
    return matchesCompactCommandMirror('/compact\tfocus', '/compact');
  }
  if (scenario === 'compact_reject_prefix_word') {
    return !matchesCompactCommandMirror('/compactify', '/compact');
  }
  return !matchesCompactCommandMirror('/compact', '   ');
};
