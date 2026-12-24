/**
 * MODELED — mirrors the Command Code subagent lifetime marker in
 * `packages/adapter-commandcode/src/commandcode-subagents.ts`
 * (`createCommandCodeSubagentMarker`: foreground/background `agent` spawns,
 * background launch `agent_id` binding, `agent_output` wait/status/kill
 * lifecycle, native status/text precedence, `forget` cleanup, and mutable
 * spawn title/progress handling) plus the text extraction helpers it imports
 * from `commandcode-frames.ts`.
 * The modules import `@dirijen/acp`/`@dirijen/harness-kit`/`@dirijen/protocol`,
 * whose transitive Node built-ins TLA-ts cannot load, so the rules are
 * replicated.
 *
 * State: `mode` selects the marker state machine or finite rule-table checks;
 * `ruleCase` selects one representative pure/frame branch; marker mode keeps
 * bounded per-marker maps as arrays: live spawn records (`records`, slots
 * `s1..s3`), `spawnsByTool` (`byTool`), `spawnsByAgent` (`byAgent`) and
 * `outputsByTool` (`outputs`), over literal tool-call ids `c1..c3`, output ids
 * `o1..o2` and native ids `a1..a2` (+ generic `x` unknown-id bucket).
 * Bounds: 3 live spawn slots, per-map arrays ≤3, at most 3 bindings, output
 * ids 2; fixed literal frames/titles/statuses/actions.
 * No constraints or symmetry reductions.
 * Properties: agent spawn/output frame detection and output title/action/status
 * mapping; foreground start/complete cleanup and terminal replay; background
 * launch native-id bind/missing-id close; foreground move-to-background keeps
 * one lifetime; agent_output wait/status/kill native-status/text/tool-status
 * precedence and forgot cleanup; non-terminal frames stay stored/ignored;
 * marker map bounds/uniqueness/reference consistency.
 * Exclusions: ACP JSON-RPC transport and base `tool.call`/`tool.result`
 * event projection, arbitrary tool-call/agent ids outside the bounded union,
 * more than 3 concurrent spawn records (bounded no-op), real subagent
 * processes, full production title/description vocabulary, `textFromContent`
 * shapes beyond the mirrored content-block forms.
 *
 * @covers packages/adapter-commandcode/src/commandcode-subagents.ts packages/adapter-commandcode/src/commandcode-frames.ts
 */
type Mode = 'marker' | 'checks';
type SubagentStatus = 'ok' | 'failed' | 'cancelled';
type OutputAction = 'wait' | 'status' | 'kill';
type SpawnTitle = '' | 'Explore' | 'Review' | 'Renamed';
type ToolCallId = 'c1' | 'c2' | 'c3' | 'o1' | 'o2' | 'x';
type NativeId = 'a1' | 'a2' | 'x';
type AgentKey = ToolCallId | NativeId;
type SpawnSlot = 's1' | 's2' | 's3';

interface SpawnRec {
  slot: SpawnSlot;
  toolCallId: ToolCallId;
  title: SpawnTitle;
  background: boolean;
  agentId: AgentKey | '';
  nativeId: NativeId | '';
  announced: boolean;
}
interface ToolBinding {
  toolCallId: ToolCallId;
  slot: SpawnSlot;
}
interface AgentBinding {
  key: AgentKey;
  slot: SpawnSlot;
}
interface OutputRec {
  toolCallId: ToolCallId;
  agentId: AgentKey | '';
  action: OutputAction;
}
interface Snapshot {
  records: SpawnRec[];
  byTool: ToolBinding[];
  byAgent: AgentBinding[];
  outputs: OutputRec[];
}
type EventOut = Record<string, unknown>;
interface StepResult {
  snapshot: Snapshot;
  handled: boolean;
  events: EventOut[];
}

type MarkerAction =
  | 'fg_spawn_pending_c1'
  | 'bg_spawn_pending_c3'
  | 'fg_spawn_progress_title_c1'
  | 'fg_spawn_complete_c1'
  | 'bg_spawn_launch_c3_a1'
  | 'fg_spawn_detach_c1_a2'
  | 'output_wait_call_o1_a1'
  | 'output_kill_call_o2_a2'
  | 'output_wait_complete_ok_o1'
  | 'output_kill_complete_text_o2';

type RuleCase =
  | 'spawn_frame_detection'
  | 'output_frame_detection'
  | 'output_action_default_wait'
  | 'output_title_variants'
  | 'status_tool_mapping'
  | 'output_status_native_statuses'
  | 'output_status_text_rules'
  | 'output_status_tool_statuses'
  | 'background_launch_opens_with_native_id'
  | 'background_launch_missing_agent_id_closes'
  | 'background_terminal_replay_tracks'
  | 'foreground_pending_emits_started'
  | 'foreground_terminal_replay_closes'
  | 'foreground_spawn_without_title_omits_title'
  | 'foreground_spawn_progress_title_updates'
  | 'foreground_move_to_background_keeps_lifetime'
  | 'output_wait_closes_native_ok'
  | 'output_status_peek_running_keeps'
  | 'output_kill_signal_closes_cancelled'
  | 'output_status_action_complete_closes_ok'
  | 'output_unknown_agent_only_tool_call'
  | 'output_missing_agent_list_title'
  | 'output_nonterminal_stays_stored'
  | 'output_terminal_call_immediate_finish'
  | 'output_wait_cancelled_keeps'
  | 'output_still_running_keeps'
  | 'output_tool_status_failed'
  | 'output_tool_status_declined_cancelled'
  | 'terminal_failed_closes_failed'
  | 'terminal_declined_closes_cancelled'
  | 'non_tool_update_unhandled'
  | 'missing_tool_call_id_unhandled'
  | 'unrelated_tool_call_unhandled';

let mode: Mode = 'marker';
let ruleCase: RuleCase = 'spawn_frame_detection';
let records: SpawnRec[] = [];
let byTool: ToolBinding[] = [];
let byAgent: AgentBinding[] = [];
let outputs: OutputRec[] = [];

export const chooseRuleCase = (next: RuleCase) => {
  mode = 'checks';
  ruleCase = next;
  clearMarker();
};

export const resetMarker = () => {
  mode = 'marker';
  ruleCase = 'spawn_frame_detection';
  clearMarker();
};

const clearMarker = (): void => {
  records = [];
  byTool = [];
  byAgent = [];
  outputs = [];
};

const emptySnapshot = (): Snapshot => ({
  records: [],
  byTool: [],
  byAgent: [],
  outputs: [],
});

const snapshotFromState = (): Snapshot => ({ records, byTool, byAgent, outputs });

// --- mirrored helpers --------------------------------------------------------

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const textFromContent = (content: unknown): string | undefined => {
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
};

const textFromUpdate = (update: Record<string, unknown>): string | undefined => {
  const content = textFromContent(update['content']);
  if (content !== undefined) return content;
  const raw = update['rawOutput'];
  if (typeof raw === 'string') return raw === '' ? undefined : raw;
  const record = obj(raw);
  if (!record) return undefined;
  for (const key of ['output', 'stdout', 'stderr', 'error', 'text', 'message', 'result']) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
};

const isTerminalStatus = (status: string | undefined): boolean =>
  status === 'completed' ||
  status === 'failed' ||
  status === 'cancelled' ||
  status === 'canceled' ||
  status === 'declined' ||
  status === 'rejected';

const isAgentSpawnFrame = (
  title: string | undefined,
  input: Record<string, unknown> | undefined,
): boolean => {
  if (!input) return false;
  if (typeof input['prompt'] !== 'string' || typeof input['description'] !== 'string') {
    return false;
  }
  const lower = title?.toLowerCase();
  return (
    lower === 'agent' ||
    typeof input['subagent_type'] === 'string' ||
    typeof input['run_in_background'] === 'boolean'
  );
};

const isAgentOutputFrame = (title: string | undefined): boolean => title?.toLowerCase() === 'agent_output';

const outputAction = (raw: unknown): OutputAction => {
  if (raw === 'status' || raw === 'kill') return raw;
  return 'wait';
};

const outputTitle = (
  action: OutputAction,
  agentId: string | undefined,
  spawnTitle: string | undefined,
): string => {
  if (agentId === undefined) return 'List background agents';
  const verb =
    action === 'kill' ? 'Stop subagent' : action === 'status' ? 'Check subagent' : 'Wait for subagent';
  return spawnTitle !== undefined ? `${verb}: ${spawnTitle}` : `${verb} ${agentId}`;
};

const subagentStatusFromTool = (toolStatus: string): SubagentStatus => {
  if (toolStatus === 'completed') return 'ok';
  if (toolStatus === 'failed') return 'failed';
  return 'cancelled';
};

const isWordChar = (ch: string): boolean =>
  (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_';

// Extract the value of a single-line `key:\s*(\S+)\s*$` /m regex match.
const lineValue = (text: string, prefix: string): string | undefined => {
  for (const rawLine of text.split('\n')) {
    if (!rawLine.startsWith(prefix)) continue;
    const value = rawLine.slice(prefix.length).trim();
    if (value === '') continue;
    let hasSpace = false;
    for (let index = 0; index < value.length; index += 1) {
      const ch = value.charAt(index);
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
        hasSpace = true;
      }
    }
    if (!hasSpace) return value;
  }
  return undefined;
};

const outputResultStatus = (
  action: OutputAction,
  toolStatus: string,
  text: string | undefined,
): SubagentStatus | undefined => {
  const source = text ?? '';
  const trimmed = source.trim();
  const native = lineValue(source, 'status:');
  if (native !== undefined) {
    if (native === 'completed') return 'ok';
    if (native === 'failed') return 'failed';
    if (native === 'killed' || native === 'cancelled' || native === 'canceled') {
      return 'cancelled';
    }
    return undefined;
  }
  if (
    trimmed.startsWith('Wait cancelled;') ||
    trimmed.toLowerCase().includes('still running in the background')
  ) {
    return undefined;
  }
  const killPrefix = 'Kill signal sent to';
  if (trimmed.startsWith(killPrefix)) {
    const next = trimmed.length > killPrefix.length ? trimmed.charAt(killPrefix.length) : '';
    if (next === '' || !isWordChar(next)) return 'cancelled';
  }
  if (toolStatus === 'failed') return 'failed';
  if (
    toolStatus === 'declined' ||
    toolStatus === 'cancelled' ||
    toolStatus === 'canceled' ||
    toolStatus === 'rejected'
  ) {
    return 'cancelled';
  }
  if (action === 'status') return undefined;
  if (action === 'kill') return 'cancelled';
  return 'ok';
};

const normalizeToolCallId = (value: string | undefined): ToolCallId | '' => {
  if (value === undefined || value === '') return '';
  if (value === 'c1' || value === 'c2' || value === 'c3' || value === 'o1' || value === 'o2') {
    return value;
  }
  return 'x';
};

const normalizeAgentKey = (value: string | undefined): AgentKey | '' => {
  if (value === undefined || value === '') return '';
  if (
    value === 'c1' ||
    value === 'c2' ||
    value === 'c3' ||
    value === 'o1' ||
    value === 'o2' ||
    value === 'a1' ||
    value === 'a2' ||
    value === 'x'
  ) {
    return value;
  }
  return 'x';
};

const normalizeNativeId = (value: string): NativeId => {
  if (value === 'a1' || value === 'a2') return value;
  return 'x';
};

const normalizeTitle = (value: string | undefined): SpawnTitle => {
  if (value === 'Explore' || value === 'Review' || value === 'Renamed') return value;
  return '';
};

// --- snapshot helpers --------------------------------------------------------

const findRecord = (snap: Snapshot, slot: SpawnSlot): SpawnRec | undefined => {
  for (const rec of snap.records) {
    if (rec.slot === slot) return rec;
  }
  return undefined;
};

const findRecordByTool = (snap: Snapshot, toolCallId: ToolCallId): SpawnRec | undefined => {
  for (const binding of snap.byTool) {
    if (binding.toolCallId === toolCallId) return findRecord(snap, binding.slot);
  }
  return undefined;
};

const findByAgentSlot = (snap: Snapshot, key: AgentKey): SpawnSlot | undefined => {
  for (const binding of snap.byAgent) {
    if (binding.key === key) return binding.slot;
  }
  return undefined;
};

const findRecordByAgent = (snap: Snapshot, key: AgentKey): SpawnRec | undefined => {
  const slot = findByAgentSlot(snap, key);
  if (slot === undefined) return undefined;
  return findRecord(snap, slot);
};

const findOutputByTool = (snap: Snapshot, toolCallId: ToolCallId): OutputRec | undefined => {
  for (const output of snap.outputs) {
    if (output.toolCallId === toolCallId) return output;
  }
  return undefined;
};

const setRecord = (snap: Snapshot, nextRec: SpawnRec): Snapshot => {
  const nextRecords: SpawnRec[] = [];
  let found = false;
  for (const rec of snap.records) {
    if (rec.slot === nextRec.slot) {
      nextRecords.push(nextRec);
      found = true;
    } else {
      nextRecords.push(rec);
    }
  }
  if (!found) nextRecords.push(nextRec);
  return { ...snap, records: nextRecords };
};

const upsertByTool = (snap: Snapshot, toolCallId: ToolCallId, slot: SpawnSlot): Snapshot => {
  const nextByTool: ToolBinding[] = [];
  let found = false;
  for (const binding of snap.byTool) {
    if (binding.toolCallId === toolCallId) {
      nextByTool.push({ toolCallId, slot });
      found = true;
    } else {
      nextByTool.push(binding);
    }
  }
  if (!found) nextByTool.push({ toolCallId, slot });
  return { ...snap, byTool: nextByTool };
};

const upsertByAgent = (snap: Snapshot, key: AgentKey, slot: SpawnSlot): Snapshot => {
  const nextByAgent: AgentBinding[] = [];
  let found = false;
  for (const binding of snap.byAgent) {
    if (binding.key === key) {
      nextByAgent.push({ key, slot });
      found = true;
    } else {
      nextByAgent.push(binding);
    }
  }
  if (!found) nextByAgent.push({ key, slot });
  return { ...snap, byAgent: nextByAgent };
};

const upsertOutput = (snap: Snapshot, nextOutput: OutputRec): Snapshot => {
  const nextOutputs: OutputRec[] = [];
  let found = false;
  for (const output of snap.outputs) {
    if (output.toolCallId === nextOutput.toolCallId) {
      nextOutputs.push(nextOutput);
      found = true;
    } else {
      nextOutputs.push(output);
    }
  }
  if (!found) nextOutputs.push(nextOutput);
  return { ...snap, outputs: nextOutputs };
};

const removeByTool = (snap: Snapshot, toolCallId: ToolCallId): Snapshot => {
  const nextByTool: ToolBinding[] = [];
  for (const binding of snap.byTool) {
    if (binding.toolCallId !== toolCallId) nextByTool.push(binding);
  }
  return { ...snap, byTool: nextByTool };
};

const removeByAgent = (snap: Snapshot, key: AgentKey): Snapshot => {
  const nextByAgent: AgentBinding[] = [];
  for (const binding of snap.byAgent) {
    if (binding.key !== key) nextByAgent.push(binding);
  }
  return { ...snap, byAgent: nextByAgent };
};

const removeOutput = (snap: Snapshot, toolCallId: ToolCallId): Snapshot => {
  const nextOutputs: OutputRec[] = [];
  for (const output of snap.outputs) {
    if (output.toolCallId !== toolCallId) nextOutputs.push(output);
  }
  return { ...snap, outputs: nextOutputs };
};

const slotReferenced = (snap: Snapshot, slot: SpawnSlot): boolean => {
  for (const binding of snap.byTool) {
    if (binding.slot === slot) return true;
  }
  for (const binding of snap.byAgent) {
    if (binding.slot === slot) return true;
  }
  return false;
};

// Drop spawn records no map references anymore (production maps are the
// retaining roots of the Spawn objects).
const gc = (snap: Snapshot): Snapshot => {
  const nextRecords: SpawnRec[] = [];
  for (const rec of snap.records) {
    if (slotReferenced(snap, rec.slot)) nextRecords.push(rec);
  }
  return { ...snap, records: nextRecords };
};

const freeSlot = (snap: Snapshot): SpawnSlot | undefined => {
  const slots: SpawnSlot[] = ['s1', 's2', 's3'];
  for (const slot of slots) {
    if (findRecord(snap, slot) === undefined) return slot;
  }
  return undefined;
};

// forget(spawn): delete spawnsByTool[toolCallId], spawnsByAgent[agentId],
// spawnsByAgent[nativeId] by key, then drop unreferenced spawn objects.
const forgetSpawn = (snap: Snapshot, rec: SpawnRec): Snapshot => {
  let next = removeByTool(snap, rec.toolCallId);
  if (rec.agentId !== '') next = removeByAgent(next, rec.agentId);
  if (rec.nativeId !== '') next = removeByAgent(next, rec.nativeId);
  return gc(next);
};

// --- marker rules ------------------------------------------------------------

const ensureStarted = (
  snap: Snapshot,
  slot: SpawnSlot,
  fallbackId: AgentKey,
): { snapshot: Snapshot; event?: EventOut } => {
  let next = snap;
  let rec = findRecord(next, slot);
  if (!rec) return { snapshot: next };
  if (rec.agentId === '') {
    rec = { ...rec, agentId: fallbackId };
    next = setRecord(next, rec);
    next = upsertByAgent(next, fallbackId, slot);
  }
  if (rec.announced) return { snapshot: next };
  rec = { ...rec, announced: true };
  next = setRecord(next, rec);
  const event: EventOut = {
    type: 'subagent.started',
    agentId: rec.agentId,
    parentToolId: rec.toolCallId,
    ...(rec.title !== '' ? { title: rec.title } : {}),
  };
  return { snapshot: next, event };
};

const finishSpawn = (
  snap: Snapshot,
  slot: SpawnSlot,
  toolStatus: string,
  text: string | undefined,
): StepResult => {
  let next = snap;
  let rec = findRecord(next, slot);
  if (!rec) return { snapshot: next, handled: true, events: [] };
  const source = text ?? '';
  const trimmed = source.trim();
  const prefix =
    trimmed.startsWith('Background agent launched.') ||
    trimmed.startsWith('The user moved this agent to the background.');
  const rawNative = lineValue(source, 'agent_id:');
  const backgroundLaunch = prefix && rawNative !== undefined;
  let native: NativeId | '' = '';
  if (backgroundLaunch && rawNative !== undefined) {
    native = normalizeNativeId(rawNative);
    rec = { ...rec, nativeId: native };
    next = setRecord(next, rec);
    next = upsertByAgent(next, native, slot);
  }
  const fallback: AgentKey = native !== '' ? native : rec.toolCallId;
  const started = ensureStarted(next, slot, fallback);
  next = started.snapshot;
  const events: EventOut[] = [];
  if (started.event) events.push(started.event);
  if (backgroundLaunch) return { snapshot: next, handled: true, events };
  const current = findRecord(next, slot) ?? rec;
  const finishAgentId = current.agentId !== '' ? current.agentId : current.toolCallId;
  events.push({
    type: 'subagent.finished',
    agentId: finishAgentId,
    status: subagentStatusFromTool(toolStatus),
  });
  next = forgetSpawn(next, current);
  return { snapshot: next, handled: true, events };
};

const finishOutput = (
  snap: Snapshot,
  output: OutputRec,
  toolStatus: string,
  text: string | undefined,
): StepResult => {
  if (output.agentId === '') return { snapshot: snap, handled: true, events: [] };
  const rec = findRecordByAgent(snap, output.agentId);
  if (!rec) return { snapshot: snap, handled: true, events: [] };
  const resultStatus = outputResultStatus(output.action, toolStatus, text);
  if (resultStatus === undefined) return { snapshot: snap, handled: true, events: [] };
  const agentId = rec.agentId !== '' ? rec.agentId : output.agentId;
  return {
    snapshot: forgetSpawn(snap, rec),
    handled: true,
    events: [{ type: 'subagent.finished', agentId, status: resultStatus }],
  };
};

const noChange = (snap: Snapshot, handled: boolean): StepResult => ({
  snapshot: snap,
  handled,
  events: [],
});

const stepFrameRaw = (snap: Snapshot, update: Record<string, unknown>): StepResult => {
  const kind = str(update['sessionUpdate']);
  if (kind !== 'tool_call' && kind !== 'tool_call_update') return noChange(snap, false);
  const rawToolCallId = str(update['toolCallId']);
  if (!rawToolCallId) return noChange(snap, false);
  const toolCallId = normalizeToolCallId(rawToolCallId);
  if (toolCallId === '') return noChange(snap, false);
  const title = str(update['title']);
  const input = obj(update['rawInput']);
  const status = str(update['status']);
  const terminal = isTerminalStatus(status);

  if (kind === 'tool_call') {
    if (isAgentSpawnFrame(title, input)) {
      const slot = freeSlot(snap);
      if (slot === undefined) return noChange(snap, true);
      const description = str(input?.['description']);
      const background = input?.['run_in_background'] === true;
      const rec: SpawnRec = {
        slot,
        toolCallId,
        title: normalizeTitle(description),
        background,
        agentId: '',
        nativeId: '',
        announced: false,
      };
      let next = setRecord(snap, rec);
      next = upsertByTool(next, toolCallId, slot);
      if (terminal) return finishSpawn(next, slot, status ?? '', textFromUpdate(update));
      if (background) return { snapshot: next, handled: true, events: [] };
      const started = ensureStarted(next, slot, toolCallId);
      const events: EventOut[] = [];
      if (started.event) events.push(started.event);
      return { snapshot: started.snapshot, handled: true, events };
    }
    if (!isAgentOutputFrame(title)) return noChange(snap, false);
    const rawAgentId = str(input?.['agent_id']);
    const agentId = normalizeAgentKey(rawAgentId);
    const action = outputAction(input?.['action']);
    const spawnRec = agentId !== '' ? findRecordByAgent(snap, agentId) : undefined;
    const spawnTitle =
      spawnRec === undefined ? undefined : spawnRec.title !== '' ? spawnRec.title : undefined;
    const events: EventOut[] = [
      {
        type: 'tool.call',
        id: toolCallId,
        name: 'agent_output',
        title: outputTitle(action, agentId !== '' ? agentId : undefined, spawnTitle),
        ...(input !== undefined ? { input } : {}),
        kind: 'other',
      },
    ];
    const output: OutputRec = { toolCallId, agentId, action };
    if (terminal) {
      const result = finishOutput(snap, output, status ?? '', textFromUpdate(update));
      for (const event of result.events) events.push(event);
      return { snapshot: result.snapshot, handled: true, events };
    }
    return { snapshot: upsertOutput(snap, output), handled: true, events };
  }

  const rec = findRecordByTool(snap, toolCallId);
  if (rec !== undefined) {
    if (!terminal) {
      const description = str(input?.['description']);
      if (rec.title === '' && description !== undefined) {
        return {
          snapshot: setRecord(snap, { ...rec, title: normalizeTitle(description) }),
          handled: false,
          events: [],
        };
      }
      return noChange(snap, false);
    }
    return finishSpawn(snap, rec.slot, status ?? '', textFromUpdate(update));
  }
  const output = findOutputByTool(snap, toolCallId);
  if (output !== undefined) {
    if (!terminal) return noChange(snap, false);
    const without = removeOutput(snap, toolCallId);
    return finishOutput(without, output, status ?? '', textFromUpdate(update));
  }
  return noChange(snap, false);
};

// Canonicalize after each step: production's maps are the retaining roots for
// Spawn objects, so overwritten/unreferenced records are dropped.
const stepFrame = (snap: Snapshot, update: Record<string, unknown>): StepResult => {
  const result = stepFrameRaw(snap, update);
  return { ...result, snapshot: gc(result.snapshot) };
};

// --- frame fixtures ----------------------------------------------------------

const launchText = (nativeId: string): string =>
  ['Background agent launched.', `agent_id: ${nativeId}`, 'The agent is working in the background.'].join(
    '\n',
  );

const movedText = (nativeId: string): string =>
  [
    'The user moved this agent to the background.',
    `agent_id: ${nativeId}`,
    'The agent is still running in the background.',
  ].join('\n');

const describeText = (nativeId: string, status: string): string =>
  [`agent_id: ${nativeId}`, 'agent: general', `status: ${status}`, 'done'].join('\n');

const spawnCall = (
  toolCallId: ToolCallId,
  description: string,
  background: boolean | undefined,
  status: string | undefined,
  content: unknown,
): Record<string, unknown> => ({
  sessionUpdate: 'tool_call',
  toolCallId,
  title: 'agent',
  ...(status === undefined ? {} : { status }),
  rawInput: {
    prompt: 'Do the work.',
    description,
    ...(background === undefined ? {} : { run_in_background: background }),
    ...(background === true ? {} : { subagent_type: 'general' }),
  },
  ...(content === undefined ? {} : { content }),
});

const spawnUpdate = (
  toolCallId: ToolCallId,
  status: string | undefined,
  content: unknown,
  input: Record<string, unknown> | undefined,
): Record<string, unknown> => ({
  sessionUpdate: 'tool_call_update',
  toolCallId,
  ...(status === undefined ? {} : { status }),
  ...(content === undefined ? {} : { content }),
  ...(input === undefined ? {} : { rawInput: input }),
});

const outputCall = (
  toolCallId: ToolCallId,
  input: Record<string, unknown>,
  status: string | undefined,
  content: unknown,
): Record<string, unknown> => ({
  sessionUpdate: 'tool_call',
  toolCallId,
  title: 'agent_output',
  ...(status === undefined ? {} : { status }),
  rawInput: input,
  ...(content === undefined ? {} : { content }),
});

const frameFor = (action: MarkerAction): Record<string, unknown> => {
  if (action === 'fg_spawn_pending_c1') {
    return spawnCall('c1', 'Explore', undefined, 'pending', undefined);
  }
  if (action === 'bg_spawn_pending_c3') {
    return spawnCall('c3', 'Explore', true, 'pending', undefined);
  }
  if (action === 'fg_spawn_progress_title_c1') {
    return spawnUpdate('c1', 'in_progress', undefined, { description: 'Renamed' });
  }
  if (action === 'fg_spawn_complete_c1') {
    return spawnUpdate('c1', 'completed', 'Final answer.', undefined);
  }
  if (action === 'bg_spawn_launch_c3_a1') {
    return spawnUpdate('c3', 'completed', launchText('a1'), undefined);
  }
  if (action === 'fg_spawn_detach_c1_a2') {
    return spawnUpdate('c1', 'completed', movedText('a2'), undefined);
  }
  if (action === 'output_wait_call_o1_a1') {
    return outputCall('o1', { agent_id: 'a1' }, 'pending', undefined);
  }
  if (action === 'output_kill_call_o2_a2') {
    return outputCall('o2', { agent_id: 'a2', action: 'kill' }, 'pending', undefined);
  }
  if (action === 'output_wait_complete_ok_o1') {
    return spawnUpdate('o1', 'completed', describeText('a1', 'completed'), undefined);
  }
  return spawnUpdate('o2', 'completed', 'Kill signal sent to a2.', undefined);
};

export const markerStep = (action: MarkerAction) => {
  if (mode !== 'marker') return;
  const snap = snapshotFromState();
  const result = stepFrame(snap, frameFor(action));
  records = result.snapshot.records;
  byTool = result.snapshot.byTool;
  byAgent = result.snapshot.byAgent;
  outputs = result.snapshot.outputs;
};

// --- invariants --------------------------------------------------------------

export const markerStateValid = () => {
  if (records.length > 3 || byTool.length > 3 || byAgent.length > 3 || outputs.length > 3) {
    return false;
  }
  const seenSlots: SpawnSlot[] = [];
  for (const rec of records) {
    if (seenSlots.includes(rec.slot)) return false;
    seenSlots.push(rec.slot);
  }
  const seenTools: ToolCallId[] = [];
  for (const binding of byTool) {
    if (seenTools.includes(binding.toolCallId)) return false;
    seenTools.push(binding.toolCallId);
    if (!seenSlots.includes(binding.slot)) return false;
  }
  const seenAgents: AgentKey[] = [];
  for (const binding of byAgent) {
    if (seenAgents.includes(binding.key)) return false;
    seenAgents.push(binding.key);
    if (!seenSlots.includes(binding.slot)) return false;
  }
  const seenOutputs: ToolCallId[] = [];
  for (const output of outputs) {
    if (seenOutputs.includes(output.toolCallId)) return false;
    seenOutputs.push(output.toolCallId);
  }
  for (const rec of records) {
    if (!slotReferenced(snapshotFromState(), rec.slot)) return false;
  }
  return true;
};

const firstEvent = (result: StepResult, index: number): EventOut | undefined => result.events[index];

export const subagentRuleTableValid = () => {
  if (mode !== 'checks') return true;

  if (ruleCase === 'spawn_frame_detection') {
    return (
      isAgentSpawnFrame('agent', { prompt: 'p', description: 'd' }) &&
      isAgentSpawnFrame('AGENT', { prompt: '', description: '' }) &&
      isAgentSpawnFrame('tool', { prompt: 'p', description: 'd', subagent_type: 'general' }) &&
      isAgentSpawnFrame('tool', { prompt: 'p', description: 'd', run_in_background: false }) &&
      !isAgentSpawnFrame('tool', { prompt: 'p' }) &&
      !isAgentSpawnFrame('tool', { prompt: 'p', description: 7, subagent_type: 'general' }) &&
      !isAgentSpawnFrame('tool', { prompt: 'p', description: 'd' }) &&
      !isAgentSpawnFrame('read_file', undefined)
    );
  }
  if (ruleCase === 'output_frame_detection') {
    return (
      isAgentOutputFrame('agent_output') &&
      isAgentOutputFrame('AGENT_OUTPUT') &&
      !isAgentOutputFrame('agent_outputs') &&
      !isAgentOutputFrame(undefined)
    );
  }
  if (ruleCase === 'output_action_default_wait') {
    return (
      outputAction('status') === 'status' &&
      outputAction('kill') === 'kill' &&
      outputAction('wait') === 'wait' &&
      outputAction(undefined) === 'wait' &&
      outputAction('weird') === 'wait'
    );
  }
  if (ruleCase === 'output_title_variants') {
    return (
      outputTitle('wait', undefined, undefined) === 'List background agents' &&
      outputTitle('wait', 'a1', undefined) === 'Wait for subagent a1' &&
      outputTitle('status', 'a1', 'Explore') === 'Check subagent: Explore' &&
      outputTitle('kill', 'a2', 'Review') === 'Stop subagent: Review'
    );
  }
  if (ruleCase === 'status_tool_mapping') {
    return (
      subagentStatusFromTool('completed') === 'ok' &&
      subagentStatusFromTool('failed') === 'failed' &&
      subagentStatusFromTool('cancelled') === 'cancelled' &&
      subagentStatusFromTool('declined') === 'cancelled' &&
      subagentStatusFromTool('pending') === 'cancelled'
    );
  }
  if (ruleCase === 'output_status_native_statuses') {
    return (
      outputResultStatus('wait', 'completed', describeText('a1', 'completed')) === 'ok' &&
      outputResultStatus('wait', 'completed', describeText('a1', 'failed')) === 'failed' &&
      outputResultStatus('wait', 'completed', describeText('a1', 'killed')) === 'cancelled' &&
      outputResultStatus('wait', 'completed', describeText('a1', 'cancelled')) === 'cancelled' &&
      outputResultStatus('wait', 'completed', describeText('a1', 'canceled')) === 'cancelled' &&
      outputResultStatus('wait', 'completed', describeText('a1', 'running')) === undefined &&
      outputResultStatus('wait', 'completed', describeText('a1', 'odd')) === undefined
    );
  }
  if (ruleCase === 'output_status_text_rules') {
    return (
      outputResultStatus('wait', 'completed', 'Wait cancelled; still running') === undefined &&
      outputResultStatus('wait', 'completed', 'The child is STILL RUNNING in the background') === undefined &&
      outputResultStatus('wait', 'completed', 'Kill signal sent to a1.') === 'cancelled' &&
      outputResultStatus('wait', 'completed', 'Kill signal sent to') === 'cancelled' &&
      outputResultStatus('wait', 'completed', 'Kill signal sent together') === 'ok'
    );
  }
  if (ruleCase === 'output_status_tool_statuses') {
    return (
      outputResultStatus('status', 'completed', '') === undefined &&
      outputResultStatus('kill', 'completed', '') === 'cancelled' &&
      outputResultStatus('wait', 'completed', '') === 'ok' &&
      outputResultStatus('wait', 'failed', '') === 'failed' &&
      outputResultStatus('wait', 'declined', '') === 'cancelled' &&
      outputResultStatus('wait', 'cancelled', '') === 'cancelled' &&
      outputResultStatus('wait', 'rejected', '') === 'cancelled'
    );
  }
  if (ruleCase === 'background_launch_opens_with_native_id') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', true, 'pending', undefined));
    const launched = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', launchText('a1'), undefined));
    const started = firstEvent(launched, 0);
    return (
      pending.handled &&
      pending.events.length === 0 &&
      pending.snapshot.records.length === 1 &&
      pending.snapshot.byAgent.length === 0 &&
      launched.handled &&
      launched.events.length === 1 &&
      started?.['type'] === 'subagent.started' &&
      started['agentId'] === 'a1' &&
      started['parentToolId'] === 'c1' &&
      started['title'] === 'Explore' &&
      launched.snapshot.records.length === 1 &&
      findRecordByTool(launched.snapshot, 'c1') !== undefined &&
      findRecordByAgent(launched.snapshot, 'a1') !== undefined
    );
  }
  if (ruleCase === 'background_launch_missing_agent_id_closes') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c3', 'Explore', true, 'pending', undefined));
    const result = stepFrame(
      pending.snapshot,
      spawnUpdate('c3', 'completed', 'Background agent launched.\nno id line', undefined),
    );
    return (
      result.handled &&
      result.events.length === 2 &&
      firstEvent(result, 0)?.['type'] === 'subagent.started' &&
      firstEvent(result, 0)?.['agentId'] === 'c3' &&
      firstEvent(result, 1)?.['type'] === 'subagent.finished' &&
      firstEvent(result, 1)?.['status'] === 'ok' &&
      result.snapshot.records.length === 0 &&
      result.snapshot.byTool.length === 0 &&
      result.snapshot.byAgent.length === 0
    );
  }
  if (ruleCase === 'background_terminal_replay_tracks') {
    const result = stepFrame(emptySnapshot(), spawnCall('c2', 'Review', true, 'completed', launchText('a2')));
    return (
      result.handled &&
      result.events.length === 1 &&
      firstEvent(result, 0)?.['type'] === 'subagent.started' &&
      firstEvent(result, 0)?.['agentId'] === 'a2' &&
      result.snapshot.records.length === 1 &&
      findRecordByAgent(result.snapshot, 'a2') !== undefined
    );
  }
  if (ruleCase === 'foreground_pending_emits_started') {
    const result = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', undefined, 'pending', undefined));
    const started = firstEvent(result, 0);
    return (
      result.handled &&
      result.events.length === 1 &&
      started?.['type'] === 'subagent.started' &&
      started['agentId'] === 'c1' &&
      started['parentToolId'] === 'c1' &&
      started['title'] === 'Explore' &&
      result.snapshot.records.length === 1 &&
      findRecordByAgent(result.snapshot, 'c1') !== undefined
    );
  }
  if (ruleCase === 'foreground_terminal_replay_closes') {
    const result = stepFrame(
      emptySnapshot(),
      spawnCall('c1', 'Explore', undefined, 'completed', 'Finished.'),
    );
    return (
      result.handled &&
      result.events.length === 2 &&
      firstEvent(result, 0)?.['type'] === 'subagent.started' &&
      firstEvent(result, 1)?.['type'] === 'subagent.finished' &&
      firstEvent(result, 1)?.['status'] === 'ok' &&
      firstEvent(result, 1)?.['agentId'] === 'c1' &&
      result.snapshot.records.length === 0 &&
      result.snapshot.byAgent.length === 0
    );
  }
  if (ruleCase === 'foreground_spawn_without_title_omits_title') {
    const result = stepFrame(emptySnapshot(), spawnCall('c1', '', undefined, 'pending', undefined));
    const started = firstEvent(result, 0);
    return (
      result.events.length === 1 &&
      started?.['type'] === 'subagent.started' &&
      started['agentId'] === 'c1' &&
      started['title'] === undefined &&
      findRecordByTool(result.snapshot, 'c1')?.title === ''
    );
  }
  if (ruleCase === 'foreground_spawn_progress_title_updates') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', '', undefined, 'pending', undefined));
    const progress = stepFrame(
      pending.snapshot,
      spawnUpdate('c1', 'in_progress', undefined, { description: 'Renamed' }),
    );
    const rec = findRecordByTool(progress.snapshot, 'c1');
    return (
      progress.handled === false &&
      progress.events.length === 0 &&
      rec?.title === 'Renamed' &&
      rec?.announced === true &&
      progress.snapshot.records.length === 1
    );
  }
  if (ruleCase === 'foreground_move_to_background_keeps_lifetime') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', undefined, 'pending', undefined));
    const detached = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', movedText('a2'), undefined));
    const outputCallResult = stepFrame(
      detached.snapshot,
      outputCall('o1', { agent_id: 'a2' }, 'pending', undefined),
    );
    const finished = stepFrame(
      outputCallResult.snapshot,
      spawnUpdate('o1', 'completed', describeText('a2', 'completed'), undefined),
    );
    const rec = findRecordByTool(detached.snapshot, 'c1');
    return (
      detached.handled &&
      detached.events.length === 0 &&
      rec?.agentId === 'c1' &&
      rec?.nativeId === 'a2' &&
      detached.snapshot.records.length === 1 &&
      findRecordByAgent(detached.snapshot, 'c1') !== undefined &&
      findRecordByAgent(detached.snapshot, 'a2') !== undefined &&
      outputCallResult.events.length === 1 &&
      firstEvent(outputCallResult, 0)?.['title'] === 'Wait for subagent: Explore' &&
      finished.handled &&
      finished.events.length === 1 &&
      firstEvent(finished, 0)?.['type'] === 'subagent.finished' &&
      firstEvent(finished, 0)?.['agentId'] === 'c1' &&
      firstEvent(finished, 0)?.['status'] === 'ok' &&
      finished.snapshot.records.length === 0
    );
  }
  if (ruleCase === 'output_wait_closes_native_ok') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', true, 'pending', undefined));
    const launched = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', launchText('a1'), undefined));
    const waitCall = stepFrame(launched.snapshot, outputCall('o1', { agent_id: 'a1' }, 'pending', undefined));
    const finished = stepFrame(
      waitCall.snapshot,
      spawnUpdate('o1', 'completed', describeText('a1', 'completed'), undefined),
    );
    return (
      waitCall.events.length === 1 &&
      firstEvent(waitCall, 0)?.['type'] === 'tool.call' &&
      firstEvent(waitCall, 0)?.['name'] === 'agent_output' &&
      firstEvent(waitCall, 0)?.['title'] === 'Wait for subagent: Explore' &&
      waitCall.snapshot.outputs.length === 1 &&
      finished.handled &&
      finished.events.length === 1 &&
      firstEvent(finished, 0)?.['type'] === 'subagent.finished' &&
      firstEvent(finished, 0)?.['agentId'] === 'a1' &&
      firstEvent(finished, 0)?.['status'] === 'ok' &&
      finished.snapshot.records.length === 0 &&
      finished.snapshot.outputs.length === 0
    );
  }
  if (ruleCase === 'output_status_peek_running_keeps') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', true, 'pending', undefined));
    const launched = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', launchText('a1'), undefined));
    const peekCall = stepFrame(
      launched.snapshot,
      outputCall('o1', { agent_id: 'a1', action: 'status' }, 'pending', undefined),
    );
    const peekDone = stepFrame(
      peekCall.snapshot,
      spawnUpdate('o1', 'completed', describeText('a1', 'running'), undefined),
    );
    const laterCall = stepFrame(
      peekDone.snapshot,
      outputCall('o1', { agent_id: 'a1', action: 'status' }, 'pending', undefined),
    );
    const laterDone = stepFrame(
      laterCall.snapshot,
      spawnUpdate('o1', 'completed', describeText('a1', 'completed'), undefined),
    );
    return (
      firstEvent(peekCall, 0)?.['title'] === 'Check subagent: Explore' &&
      peekDone.handled &&
      peekDone.events.length === 0 &&
      peekDone.snapshot.outputs.length === 0 &&
      peekDone.snapshot.records.length === 1 &&
      findRecordByAgent(peekDone.snapshot, 'a1') !== undefined &&
      laterDone.events.length === 1 &&
      firstEvent(laterDone, 0)?.['status'] === 'ok' &&
      laterDone.snapshot.records.length === 0
    );
  }
  if (ruleCase === 'output_kill_signal_closes_cancelled') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', true, 'pending', undefined));
    const launched = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', launchText('a1'), undefined));
    const killCall = stepFrame(
      launched.snapshot,
      outputCall('o2', { agent_id: 'a1', action: 'kill' }, 'pending', undefined),
    );
    const killed = stepFrame(
      killCall.snapshot,
      spawnUpdate('o2', 'completed', 'Kill signal sent to a1.', undefined),
    );
    return (
      firstEvent(killCall, 0)?.['title'] === 'Stop subagent: Explore' &&
      killed.handled &&
      killed.events.length === 1 &&
      firstEvent(killed, 0)?.['type'] === 'subagent.finished' &&
      firstEvent(killed, 0)?.['agentId'] === 'a1' &&
      firstEvent(killed, 0)?.['status'] === 'cancelled' &&
      killed.snapshot.records.length === 0 &&
      killed.snapshot.outputs.length === 0
    );
  }
  if (ruleCase === 'output_status_action_complete_closes_ok') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', true, 'pending', undefined));
    const launched = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', launchText('a1'), undefined));
    const peek = stepFrame(
      launched.snapshot,
      outputCall('o1', { agent_id: 'a1', action: 'status' }, 'pending', undefined),
    );
    const done = stepFrame(
      peek.snapshot,
      spawnUpdate('o1', 'completed', describeText('a1', 'completed'), undefined),
    );
    return (
      done.events.length === 1 &&
      firstEvent(done, 0)?.['type'] === 'subagent.finished' &&
      firstEvent(done, 0)?.['status'] === 'ok' &&
      done.snapshot.records.length === 0
    );
  }
  if (ruleCase === 'output_unknown_agent_only_tool_call') {
    const call = stepFrame(emptySnapshot(), outputCall('o1', { agent_id: 'x' }, 'pending', undefined));
    const done = stepFrame(
      call.snapshot,
      spawnUpdate('o1', 'completed', describeText('x', 'completed'), undefined),
    );
    return (
      call.handled &&
      call.events.length === 1 &&
      firstEvent(call, 0)?.['type'] === 'tool.call' &&
      firstEvent(call, 0)?.['title'] === 'Wait for subagent x' &&
      call.snapshot.outputs.length === 1 &&
      done.handled &&
      done.events.length === 0 &&
      done.snapshot.outputs.length === 0 &&
      done.snapshot.records.length === 0
    );
  }
  if (ruleCase === 'output_missing_agent_list_title') {
    const call = stepFrame(emptySnapshot(), outputCall('o1', {}, 'pending', undefined));
    const done = stepFrame(call.snapshot, spawnUpdate('o1', 'completed', 'anything', undefined));
    return (
      call.events.length === 1 &&
      firstEvent(call, 0)?.['title'] === 'List background agents' &&
      call.snapshot.outputs.length === 1 &&
      call.snapshot.outputs[0]?.agentId === '' &&
      done.handled &&
      done.events.length === 0 &&
      done.snapshot.outputs.length === 0
    );
  }
  if (ruleCase === 'output_nonterminal_stays_stored') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', true, 'pending', undefined));
    const launched = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', launchText('a1'), undefined));
    const call = stepFrame(launched.snapshot, outputCall('o1', { agent_id: 'a1' }, 'pending', undefined));
    const progress = stepFrame(call.snapshot, spawnUpdate('o1', 'in_progress', 'still working', undefined));
    return (
      progress.handled === false &&
      progress.events.length === 0 &&
      progress.snapshot.outputs.length === 1 &&
      progress.snapshot.records.length === 1
    );
  }
  if (ruleCase === 'output_terminal_call_immediate_finish') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', true, 'pending', undefined));
    const launched = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', launchText('a1'), undefined));
    const result = stepFrame(
      launched.snapshot,
      outputCall('o2', { agent_id: 'a1', action: 'kill' }, 'completed', 'Kill signal sent to a1.'),
    );
    return (
      result.handled &&
      result.events.length === 2 &&
      firstEvent(result, 0)?.['type'] === 'tool.call' &&
      firstEvent(result, 0)?.['title'] === 'Stop subagent: Explore' &&
      firstEvent(result, 1)?.['type'] === 'subagent.finished' &&
      firstEvent(result, 1)?.['status'] === 'cancelled' &&
      result.snapshot.records.length === 0 &&
      result.snapshot.outputs.length === 0
    );
  }
  if (ruleCase === 'output_wait_cancelled_keeps') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', true, 'pending', undefined));
    const launched = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', launchText('a1'), undefined));
    const call = stepFrame(launched.snapshot, outputCall('o1', { agent_id: 'a1' }, 'pending', undefined));
    const result = stepFrame(
      call.snapshot,
      spawnUpdate('o1', 'completed', 'Wait cancelled; still running', undefined),
    );
    return (
      result.handled &&
      result.events.length === 0 &&
      result.snapshot.outputs.length === 0 &&
      result.snapshot.records.length === 1 &&
      findRecordByAgent(result.snapshot, 'a1') !== undefined
    );
  }
  if (ruleCase === 'output_still_running_keeps') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', true, 'pending', undefined));
    const launched = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', launchText('a1'), undefined));
    const call = stepFrame(
      launched.snapshot,
      outputCall('o1', { agent_id: 'a1', action: 'status' }, 'pending', undefined),
    );
    const result = stepFrame(
      call.snapshot,
      spawnUpdate('o1', 'completed', 'still running in the background', undefined),
    );
    return (
      result.events.length === 0 &&
      result.snapshot.outputs.length === 0 &&
      result.snapshot.records.length === 1
    );
  }
  if (ruleCase === 'output_tool_status_failed') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', true, 'pending', undefined));
    const launched = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', launchText('a1'), undefined));
    const call = stepFrame(launched.snapshot, outputCall('o1', { agent_id: 'a1' }, 'pending', undefined));
    const done = stepFrame(call.snapshot, spawnUpdate('o1', 'failed', '', undefined));
    return (
      done.events.length === 1 &&
      firstEvent(done, 0)?.['status'] === 'failed' &&
      done.snapshot.records.length === 0
    );
  }
  if (ruleCase === 'output_tool_status_declined_cancelled') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', true, 'pending', undefined));
    const launched = stepFrame(pending.snapshot, spawnUpdate('c1', 'completed', launchText('a1'), undefined));
    const call = stepFrame(launched.snapshot, outputCall('o1', { agent_id: 'a1' }, 'pending', undefined));
    const done = stepFrame(call.snapshot, spawnUpdate('o1', 'declined', '', undefined));
    return (
      done.events.length === 1 &&
      firstEvent(done, 0)?.['status'] === 'cancelled' &&
      done.snapshot.records.length === 0
    );
  }
  if (ruleCase === 'terminal_failed_closes_failed') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', undefined, 'pending', undefined));
    const done = stepFrame(pending.snapshot, spawnUpdate('c1', 'failed', 'boom', undefined));
    return (
      done.handled &&
      done.events.length === 1 &&
      firstEvent(done, 0)?.['type'] === 'subagent.finished' &&
      firstEvent(done, 0)?.['status'] === 'failed' &&
      done.snapshot.records.length === 0
    );
  }
  if (ruleCase === 'terminal_declined_closes_cancelled') {
    const pending = stepFrame(emptySnapshot(), spawnCall('c1', 'Explore', undefined, 'pending', undefined));
    const done = stepFrame(pending.snapshot, spawnUpdate('c1', 'declined', '', undefined));
    return (
      done.handled &&
      done.events.length === 1 &&
      firstEvent(done, 0)?.['status'] === 'cancelled' &&
      done.snapshot.records.length === 0
    );
  }
  if (ruleCase === 'non_tool_update_unhandled') {
    const result = stepFrame(emptySnapshot(), { sessionUpdate: 'agent_message_chunk' });
    return result.handled === false && result.events.length === 0;
  }
  if (ruleCase === 'missing_tool_call_id_unhandled') {
    const result = stepFrame(emptySnapshot(), {
      sessionUpdate: 'tool_call',
      title: 'agent',
    });
    return result.handled === false && result.events.length === 0;
  }
  if (ruleCase === 'unrelated_tool_call_unhandled') {
    const result = stepFrame(emptySnapshot(), {
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      title: 'read_file',
      rawInput: { path: 'a.txt' },
    });
    return result.handled === false && result.events.length === 0 && result.snapshot.records.length === 0;
  }
  return false;
};
