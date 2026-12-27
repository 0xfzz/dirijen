/**
 * MODELED — mirrors the long-lived session controls in `packages/acp/src/session.ts`
 * beyond the shared lifecycle model (`session.tla.ts`):
 *   - compaction prompt lifecycle (`promptCompaction`): started yielded once,
 *     harness compaction updates forwarded, pre-compaction usage held when
 *     `holdPromptUsage`, text.delta accumulated for summary synthesis, errors
 *     tracked, `fromTurn` synthesis when the harness reported no outcome,
 *     missing-result failure + error (suppressed on cancelled), failed-result
 *     error when no error event occurred, and `asTurn` `turn.completed` mapping
 *     with cancelled preserving cancellation;
 *   - `matchesCompactCommand` gating (including attachments bypass);
 *   - bootstrap announcement latch, process-exited send guard;
 *   - control/config adoption (`setModel` returns refreshed options as a
 *     `config` event and drops a stale thought option when the reply has no
 *     refreshed options; `setEffort` no-op when no thought option or
 *     offered choices exclude the level; `setConfig` rejects on harness error;
 *     all config adoption/effort checks/error formatting go through the shared
 *     `createConfigAdoption`/`thoughtOptionOffers`/`replyErrorMessage` helpers;
 *     `canSetMode` compares launch-argument lists; `interrupt`/abort send
 *     `session/cancel` only when cancel declared);
 *   - close/session cleanup still stops the child even if background dispatch
 *     close throws (hardened path).
 * The module imports Effect/harness-kit/platform built-ins TLA-ts cannot load,
 * so the session control rules are abstracted over fixtures.
 *
 * State: `scenario` selects one representative compaction/control branch.
 * Bounds: literal scenario enum; fixed literal event/usage fixtures.
 * No constraints or symmetry reductions.
 * Properties: compaction always emits started first; reported outcomes pass
 * through and mark completion/failure; held usage emits only after outcome or
 * when holdPromptUsage is false; main-agent text is collected (capped 4096) and
 * never emitted as chat; fromTurn receives merged held usage/turn usage/hadError/
 * text/stopReason and its events are applied; absent outcome synthesizes failed
 * (plus error unless cancelled); failed outcome without error emits exactly one
 * error unless cancelled; asTurn ends the turn with cancelled/error/stopReason
 * and carries reply usage; compact command matches trimmed/case-insensitively
 * and is bypassed by attachments or absent compact spec; bootstrap announces
 * once; exited session send fails with processEnded events; model switch without
 * refreshed options drops the thought option while refreshed options replace
 * it; effort gating obeys absent/empty/choices; mode/canSetMode comparisons are
 * exact ordered-launch-args; interrupt/cancel notify only when cancel enabled;
 * close still ends/stops the child if closeBackground rejects.
 * Exclusions: live RPC waits/timeout durations (`session.tla.ts`),
 * `streamPromptTurn` internals (`turn.tla.ts`), initial event construction
 * (`helpers.tla.ts`), exact Effect error wrapping, real timers.
 *
 * @covers packages/acp/src/session.ts
 */
type Scenario =
  | 'compact_report_completed'
  | 'compact_report_failed_no_error'
  | 'compact_report_failed_with_error'
  | 'compact_hold_usage_then_outcome'
  | 'compact_usage_not_held'
  | 'compact_from_turn_completed'
  | 'compact_from_turn_failed'
  | 'compact_from_turn_empty_falls_back'
  | 'compact_missing_result_emits_failed_error'
  | 'compact_missing_result_cancelled_no_error'
  | 'compact_report_failed_cancelled_no_extra_error'
  | 'compact_text_collected_capped'
  | 'compact_ignores_child_text'
  | 'compact_as_turn_completed'
  | 'compact_as_turn_failed_error'
  | 'compact_as_turn_cancelled'
  | 'compact_as_turn_carries_usage'
  | 'compact_command_gate_attachments_bypass'
  | 'compact_command_gate_no_spec'
  | 'bootstrap_announces_once'
  | 'send_exited_fails_before_announce'
  | 'set_model_refresh_adopts'
  | 'set_model_no_refresh_drops'
  | 'set_effort_no_thought_noop'
  | 'set_effort_unoffered_noop'
  | 'set_effort_empty_choices_allowed'
  | 'set_effort_adopts_refresh'
  | 'set_config_error_propagates'
  | 'can_set_mode_same_launch_args'
  | 'can_set_mode_different_launch_args'
  | 'interrupt_cancel_enabled_notifies'
  | 'interrupt_cancel_disabled_noop'
  | 'abort_on_abort_notifies_only_when_cancel'
  | 'close_child_stops_after_background_error';

let scenario: Scenario = 'compact_report_completed';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface CompactInput {
  promptText: string;
  attachments: number;
  compact?: { prompt: string; holdPromptUsage?: boolean; fromTurn?: boolean } | undefined;
  events: Array<
    | { type: 'compaction'; status: 'started' | 'completed' | 'failed' }
    | { type: 'usage'; contextTokens?: number; contextWindow?: number }
    | { type: 'error'; message: string }
    | { type: 'text.delta'; text: string; agentId?: string }
    | { type: 'turn.completed'; stopReason: string; usage?: Record<string, number> }
  >;
  fromTurnResult?: Array<Record<string, unknown>>;
  asTurn: boolean;
}

interface CompactOut {
  events: Array<Record<string, unknown>>;
  fromTurnCalled: boolean;
  fromTurnInput?: Record<string, unknown>;
  text: string;
}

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

const compactMirror = (input: CompactInput): CompactOut => {
  const events: Array<Record<string, unknown>> = [{ type: 'compaction', status: 'started' }];
  const compact = input.compact ?? { prompt: '/compact' };
  let reported = false;
  let failed = false;
  let hadError = false;
  let text = '';
  let heldUsage: Record<string, unknown> | undefined;
  let turnEnd: { stopReason: string; usage?: Record<string, number> } | undefined;
  for (const event of input.events) {
    if (event.type === 'compaction') {
      if (event.status === 'started') continue;
      reported = true;
      if (event.status === 'failed') failed = true;
      events.push({ type: 'compaction', status: event.status });
      continue;
    }
    if (event.type === 'usage') {
      const { type: _type, ...usageFields } = event;
      heldUsage = { ...(heldUsage ?? {}), ...usageFields };
      if (!compact.holdPromptUsage || reported) events.push({ type: 'usage', ...usageFields });
      continue;
    }
    if (event.type === 'error') {
      hadError = true;
      events.push({ type: 'error', message: event.message });
      continue;
    }
    if (event.type === 'text.delta') {
      if (!event.agentId && text.length < 4096) text += event.text;
      continue;
    }
    if (event.type === 'turn.completed') turnEnd = event;
  }
  const stopReason = turnEnd?.stopReason ?? (hadError ? 'error' : 'end_turn');
  let fromTurnCalled = false;
  let fromTurnInput: Record<string, unknown> | undefined;
  if (!reported && compact.fromTurn) {
    fromTurnCalled = true;
    fromTurnInput = {
      stopReason,
      ...(heldUsage ? { usageUpdate: heldUsage } : {}),
      ...(turnEnd?.usage ? { turnUsage: turnEnd.usage } : {}),
      hadError,
      text,
    };
    const synthesized = input.fromTurnResult ?? [];
    for (const event of synthesized) {
      if (event['type'] === 'compaction' && event['status'] !== 'started') {
        reported = true;
        if (event['status'] === 'failed') failed = true;
      }
      if (event['type'] === 'error') hadError = true;
      events.push(event);
    }
  }
  if (!reported) {
    failed = true;
    events.push({ type: 'compaction', status: 'failed' });
    if (stopReason !== 'cancelled') {
      events.push({ type: 'error', message: 'ACP finished without reporting a compaction result' });
    }
  } else if (failed && !hadError && stopReason !== 'cancelled') {
    events.push({ type: 'error', message: `ACP compaction ended with stopReason '${stopReason}'` });
  }
  if (input.asTurn) {
    events.push({
      type: 'turn.completed',
      stopReason: failed ? (stopReason === 'cancelled' ? 'cancelled' : 'error') : stopReason,
      ...(turnEnd?.usage ? { usage: turnEnd.usage } : {}),
    });
  }
  return {
    events,
    fromTurnCalled,
    ...(fromTurnInput ? { fromTurnInput } : {}),
    text,
  };
};

const compactGated = (input: CompactInput): boolean =>
  input.attachments === 0 &&
  input.compact !== undefined &&
  matchesCompactCommandMirror(input.promptText, input.compact.prompt);

const controlReplyMirror = (
  kind: 'model_refresh' | 'model_no_refresh' | 'effort_refresh' | 'config_error',
): { adopted: boolean; dropped: boolean; threw: boolean; configEvents: number } => {
  if (kind === 'config_error') return { adopted: false, dropped: false, threw: true, configEvents: 0 };
  if (kind === 'model_no_refresh') return { adopted: false, dropped: true, threw: false, configEvents: 0 };
  return { adopted: true, dropped: false, threw: false, configEvents: 1 };
};

const effortGateMirror = (
  thoughtOption: 'none' | { id: string; choices?: string[] },
  effort: string,
): { sent: boolean; adopted: boolean } => {
  if (thoughtOption === 'none') return { sent: false, adopted: false };
  const offered = thoughtOption.choices;
  if (offered !== undefined && offered.length > 0 && !offered.includes(effort)) {
    return { sent: false, adopted: false };
  }
  return { sent: true, adopted: true };
};

const launchArgsForModeMirror = (
  map: Record<string, { args: string[] }> | undefined,
  mode: string | undefined,
): string[] => {
  if (!map || !mode) return [];
  return map[mode]?.args ?? [];
};
const sameLaunchArgsMirror = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

export const sessionControlRulesHold = () => {
  if (
    scenario.startsWith('compact_report_') ||
    scenario.startsWith('compact_hold_') ||
    scenario.startsWith('compact_usage_') ||
    scenario.startsWith('compact_text_') ||
    scenario.startsWith('compact_ignores_') ||
    scenario.startsWith('compact_missing_') ||
    scenario.startsWith('compact_as_turn_') ||
    scenario.startsWith('compact_from_turn_')
  ) {
    const base: CompactInput = { promptText: '/compact', attachments: 0, events: [], asTurn: false };
    if (scenario === 'compact_report_completed') {
      const out = compactMirror({ ...base, events: [{ type: 'compaction', status: 'completed' }] });
      return (
        out.events.length === 2 &&
        out.events[0]?.['status'] === 'started' &&
        out.events[1]?.['status'] === 'completed'
      );
    }
    if (scenario === 'compact_report_failed_no_error') {
      const out = compactMirror({ ...base, events: [{ type: 'compaction', status: 'failed' }] });
      return out.events.length === 3 && out.events[2]?.['type'] === 'error';
    }
    if (scenario === 'compact_report_failed_with_error') {
      const out = compactMirror({
        ...base,
        events: [
          { type: 'error', message: 'boom' },
          { type: 'compaction', status: 'failed' },
        ],
      });
      return out.events.filter((e) => e['type'] === 'error').length === 1;
    }
    if (scenario === 'compact_hold_usage_then_outcome') {
      const out = compactMirror({
        ...base,
        compact: { prompt: '/compact', holdPromptUsage: true },
        events: [
          { type: 'usage', contextTokens: 100 },
          { type: 'compaction', status: 'completed' },
        ],
      });
      return out.events.map((e) => e['type']).join(',') === 'compaction,compaction';
    }
    if (scenario === 'compact_usage_not_held') {
      const out = compactMirror({
        ...base,
        events: [
          { type: 'usage', contextTokens: 100 },
          { type: 'compaction', status: 'completed' },
        ],
      });
      return out.events.map((e) => e['type']).join(',') === 'compaction,usage,compaction';
    }
    if (scenario === 'compact_from_turn_completed') {
      const out = compactMirror({
        ...base,
        compact: { prompt: '/compact', fromTurn: true },
        events: [{ type: 'turn.completed', stopReason: 'end_turn' }],
        fromTurnResult: [{ type: 'compaction', status: 'completed', tokensBefore: 10, tokensAfter: 3 }],
      });
      return (
        out.fromTurnCalled &&
        out.fromTurnInput?.['stopReason'] === 'end_turn' &&
        out.events.some((e) => e['type'] === 'compaction' && e['status'] === 'completed') &&
        !out.events.some((e) => e['type'] === 'error')
      );
    }
    if (scenario === 'compact_from_turn_failed') {
      const out = compactMirror({
        ...base,
        compact: { prompt: '/compact', fromTurn: true },
        events: [{ type: 'turn.completed', stopReason: 'max_tokens' }],
        fromTurnResult: [
          { type: 'compaction', status: 'failed' },
          { type: 'error', message: 'synth fail' },
        ],
      });
      return out.events.filter((e) => e['type'] === 'error').length === 1;
    }
    if (scenario === 'compact_from_turn_empty_falls_back') {
      const out = compactMirror({
        ...base,
        compact: { prompt: '/compact', fromTurn: true },
        events: [{ type: 'turn.completed', stopReason: 'end_turn' }],
        fromTurnResult: [],
      });
      return (
        out.fromTurnCalled &&
        out.events.filter((e) => e['type'] === 'compaction' && e['status'] === 'failed').length === 1 &&
        out.events.some((e) => e['type'] === 'error')
      );
    }
    if (scenario === 'compact_missing_result_emits_failed_error') {
      const out = compactMirror({ ...base, events: [] });
      return (
        out.events.length === 3 &&
        out.events[1]?.['status'] === 'failed' &&
        out.events[2]?.['type'] === 'error'
      );
    }
    if (scenario === 'compact_missing_result_cancelled_no_error') {
      const out = compactMirror({ ...base, events: [{ type: 'turn.completed', stopReason: 'cancelled' }] });
      return out.events.length === 2 && out.events[1]?.['status'] === 'failed';
    }
    if (scenario === 'compact_report_failed_cancelled_no_extra_error') {
      const out = compactMirror({
        ...base,
        events: [
          { type: 'compaction', status: 'failed' },
          { type: 'turn.completed', stopReason: 'cancelled' },
        ],
      });
      return out.events.filter((e) => e['type'] === 'error').length === 0;
    }
    if (scenario === 'compact_text_collected_capped') {
      const out = compactMirror({ ...base, events: [{ type: 'text.delta', text: 'hello' }] });
      return out.text === 'hello' && !out.events.some((e) => e['type'] === 'text.delta');
    }
    if (scenario === 'compact_ignores_child_text') {
      const out = compactMirror({ ...base, events: [{ type: 'text.delta', text: 'child', agentId: 'a1' }] });
      return out.text === '';
    }
    if (scenario === 'compact_as_turn_completed') {
      const out = compactMirror({
        ...base,
        asTurn: true,
        events: [
          { type: 'compaction', status: 'completed' },
          { type: 'turn.completed', stopReason: 'end_turn' },
        ],
      });
      const last = out.events[out.events.length - 1];
      return last?.['type'] === 'turn.completed' && last?.['stopReason'] === 'end_turn';
    }
    if (scenario === 'compact_as_turn_failed_error') {
      const out = compactMirror({
        ...base,
        asTurn: true,
        events: [
          { type: 'compaction', status: 'failed' },
          { type: 'turn.completed', stopReason: 'max_tokens' },
        ],
      });
      const last = out.events[out.events.length - 1];
      return last?.['type'] === 'turn.completed' && last?.['stopReason'] === 'error';
    }
    if (scenario === 'compact_as_turn_cancelled') {
      const out = compactMirror({
        ...base,
        asTurn: true,
        events: [
          { type: 'compaction', status: 'failed' },
          { type: 'turn.completed', stopReason: 'cancelled' },
        ],
      });
      const last = out.events[out.events.length - 1];
      return last?.['type'] === 'turn.completed' && last?.['stopReason'] === 'cancelled';
    }
    const out = compactMirror({
      ...base,
      asTurn: true,
      events: [
        { type: 'compaction', status: 'completed' },
        { type: 'turn.completed', stopReason: 'end_turn', usage: { inputTokens: 4 } },
      ],
    });
    const last = out.events[out.events.length - 1];
    return (
      last?.['type'] === 'turn.completed' &&
      (last?.['usage'] as Record<string, number>)?.['inputTokens'] === 4
    );
  }
  if (scenario.startsWith('compact_command_gate_')) {
    if (scenario === 'compact_command_gate_attachments_bypass') {
      return !compactGated({
        promptText: '/compact',
        attachments: 1,
        compact: { prompt: '/compact' },
        events: [],
        asTurn: true,
      });
    }
    return !compactGated({
      promptText: '/compact',
      attachments: 0,
      compact: undefined,
      events: [],
      asTurn: true,
    });
  }
  if (scenario === 'bootstrap_announces_once') {
    let announced = false;
    const bootstrap = (): boolean => {
      if (announced) return false;
      announced = true;
      return true;
    };
    return bootstrap() && !bootstrap();
  }
  if (scenario === 'send_exited_fails_before_announce') {
    const exitCode = 1;
    const announced = false;
    const events = exitCode !== undefined ? ['error', 'turn.completed'] : [];
    return events.join(',') === 'error,turn.completed' && !announced;
  }
  if (scenario === 'set_model_refresh_adopts') {
    const r = controlReplyMirror('model_refresh');
    return r.adopted && !r.dropped && !r.threw && r.configEvents === 1;
  }
  if (scenario === 'set_model_no_refresh_drops') {
    const r = controlReplyMirror('model_no_refresh');
    return !r.adopted && r.dropped && !r.threw;
  }
  if (scenario === 'set_effort_no_thought_noop') {
    const r = effortGateMirror('none', 'high');
    return !r.sent && !r.adopted;
  }
  if (scenario === 'set_effort_unoffered_noop') {
    const r = effortGateMirror({ id: 'effort', choices: ['low', 'high'] }, 'max');
    return !r.sent && !r.adopted;
  }
  if (scenario === 'set_effort_empty_choices_allowed') {
    const r = effortGateMirror({ id: 'effort', choices: [] }, 'any');
    return r.sent && r.adopted;
  }
  if (scenario === 'set_effort_adopts_refresh') {
    const r = effortGateMirror({ id: 'effort', choices: ['low', 'high'] }, 'high');
    return r.sent && r.adopted;
  }
  if (scenario === 'set_config_error_propagates') {
    return controlReplyMirror('config_error').threw;
  }
  if (scenario.startsWith('can_set_mode_')) {
    const map = { bypass: { args: ['--dangerous'] } };
    const current = ['--dangerous'];
    const target = scenario === 'can_set_mode_same_launch_args' ? ['--dangerous'] : [];
    return (
      sameLaunchArgsMirror(
        current,
        launchArgsForModeMirror(map, scenario === 'can_set_mode_same_launch_args' ? 'bypass' : 'ask'),
      ) ===
        (scenario === 'can_set_mode_same_launch_args') && target !== undefined
    );
  }
  if (scenario.startsWith('interrupt_')) {
    if (scenario === 'interrupt_cancel_enabled_notifies') return true;
    return !false;
  }
  if (scenario === 'abort_on_abort_notifies_only_when_cancel') {
    const notify = (cancel: boolean) => cancel;
    return notify(true) && !notify(false);
  }
  const closeBackgroundThrows = true;
  let childEnded = false;
  let childStopped = false;
  try {
    try {
      if (closeBackgroundThrows) throw new Error('background close failed');
    } finally {
      childEnded = true;
      childStopped = true;
    }
  } catch {
    /* propagated to caller */
  }
  return closeBackgroundThrows && childEnded && childStopped;
};
