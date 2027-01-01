/**
 * Pure translation between Pi RPC session events (`JsonAgentSessionEvent`) and
 * Dirijen `AgentEvent[]`.
 */

import {
  checklistFromItems,
  classifyFailureMessage,
  codeBlockFromInput,
  extractTextBlocks,
  extractToolContent,
  isRecord,
  normalizeToolEvent,
  num,
  str,
  type ToolNormalizerSpec,
  type ToolPayloadFormat,
} from '@dirijen/harness-kit';
import {
  type AgentEvent,
  type ConfigOption,
  formatMcpToolName,
  isMcpToolName,
  type ToolKind,
  type ToolLocation,
  type Usage,
} from '@dirijen/protocol/adapter';
import { isInternalPiTool } from './pi-normalize.ts';

export interface PiEventState {
  turnStarted: boolean;
  emittedErrorInTurn: boolean;
  lastAssistantStopReason?: string;
  lastErrorMessage?: string;
  lastUsage?: Usage;
  contextWindow?: number;
  availableThinkingLevels: string[];
  thinkingLevel?: string;
  activeBashId?: string;
  toolCalls?: Map<string, { name: string; args?: unknown }>;
}

export function createPiEventState(init?: {
  contextWindow?: number;
  thinkingLevel?: string;
  availableThinkingLevels?: string[];
}): PiEventState {
  return {
    turnStarted: false,
    emittedErrorInTurn: false,
    ...(init?.contextWindow === undefined ? {} : { contextWindow: init.contextWindow }),
    ...(init?.thinkingLevel === undefined ? {} : { thinkingLevel: init.thinkingLevel }),
    availableThinkingLevels: init?.availableThinkingLevels ?? [],
  };
}

export function resetTurnState(state: PiEventState): void {
  state.turnStarted = false;
  state.emittedErrorInTurn = false;
  delete state.lastAssistantStopReason;
  delete state.lastErrorMessage;
  delete state.lastUsage;
}

export const classifyFailure = classifyFailureMessage;

const PI_NATIVE_TOOLS: Readonly<
  Record<
    string,
    {
      kind: ToolKind;
      operation: 'read' | 'list' | 'search' | 'edit' | 'write' | 'shell';
      label: string;
    }
  >
> = {
  read: { kind: 'read', operation: 'read', label: 'Read' },
  ls: { kind: 'read', operation: 'list', label: 'List' },
  find: { kind: 'read', operation: 'search', label: 'Find' },
  grep: { kind: 'search', operation: 'search', label: 'Search' },
  edit: { kind: 'edit', operation: 'edit', label: 'Edit' },
  write: { kind: 'edit', operation: 'write', label: 'Write' },
  bash: { kind: 'execute', operation: 'shell', label: 'Shell' },
  powershell: { kind: 'execute', operation: 'shell', label: 'Shell' },
};

export function toolKindFor(name: string): ToolKind {
  if (isInternalPiTool(name)) return 'think';
  // hasOwn, not a plain index: inherited Object.prototype keys ("toString",
  // "constructor", ...) are not tool names and must fall back to 'other'.
  const entry = Object.hasOwn(PI_NATIVE_TOOLS, name) ? PI_NATIVE_TOOLS[name] : undefined;
  return entry?.kind ?? 'other';
}

export function toolLocationsFor(args: unknown): ToolLocation[] | undefined {
  if (!isRecord(args)) return undefined;
  const path = str(args['path']);
  if (!path) return undefined;
  const line = num(args['offset']) ?? num(args['line']) ?? num(args['startLine']);
  return [line !== undefined ? { path, line } : { path }];
}

/**
 * Pi tool payload aliases. Pi's own tools use `path`, `oldText`, `newText`,
 * `content`, `offset`/`line`, `pattern`, `glob`, and `command`; keep the
 * adapter's own table so the generic harness defaults cannot change it.
 */
export const piToolFormats: readonly ToolPayloadFormat[] = [
  {
    name: 'pi',
    keys: {
      path: ['path', 'file_path'],
      oldText: ['oldText', 'old_string', 'oldString'],
      newText: ['newText', 'new_string', 'newString'],
      writeContent: ['content'],
      diffText: ['diff', 'patch', 'patchText', 'unified'],
    },
    subjectKeys: {
      path: ['path', 'file_path'],
      command: ['command'],
      query: ['pattern', 'query'],
      searchPath: ['path', 'directory'],
      glob: ['glob'],
      url: ['url'],
      agentId: ['agentId', 'agent_id', 'subagent_type'],
      agentTitle: ['description', 'title', 'prompt'],
      question: ['question'],
      questions: ['questions'],
      listPath: ['path', 'directory'],
    },
  },
];

/** Pi's native tool-name/kind mapping onto canonical tool activity. */
export const piTools: ToolNormalizerSpec = {
  formats: piToolFormats,
  classify({ name }) {
    if (isMcpToolName(name)) {
      return { operation: 'mcp', label: formatMcpToolName(name) ?? name.trim() };
    }
    if (isInternalPiTool(name)) {
      const lower = name.trim().toLowerCase();
      return { operation: 'plan', label: lower.includes('search') ? 'Tool search' : 'Plan' };
    }
    const entry = Object.hasOwn(PI_NATIVE_TOOLS, name) ? PI_NATIVE_TOOLS[name] : undefined;
    if (entry) return { operation: entry.operation, label: entry.label };
    return undefined;
  },
  describeInput(input, classified) {
    if (!isRecord(input)) return {};
    if (classified.operation === 'plan') {
      return checklistFromItems(input['todos'] ?? input['steps'] ?? input['plan'], 'Plan');
    }
    if (classified.nativeName === 'codemode') {
      return codeBlockFromInput(input, 'code', 'Code', 'javascript');
    }
    return {};
  },
};

export function extractContentText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return undefined;
  return extractTextBlocks(value['content']);
}

export function usageFromPi(raw: unknown, contextWindow?: number): Usage | undefined {
  if (!isRecord(raw)) return undefined;
  const input = num(raw['input']);
  const output = num(raw['output']);
  const cacheRead = num(raw['cacheRead']);
  const cacheWrite = num(raw['cacheWrite']);
  const cost = isRecord(raw['cost']) ? num(raw['cost']['total']) : undefined;
  if (
    input === undefined &&
    output === undefined &&
    cacheRead === undefined &&
    cacheWrite === undefined &&
    cost === undefined
  ) {
    return undefined;
  }
  const contextTokens =
    input !== undefined || cacheRead !== undefined || cacheWrite !== undefined
      ? (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0)
      : undefined;
  return {
    ...(input !== undefined ? { inputTokens: input } : {}),
    ...(output !== undefined ? { outputTokens: output } : {}),
    ...(cacheRead !== undefined ? { cachedInputTokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
    ...(cost !== undefined ? { costUsd: cost } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(contextWindow !== undefined && contextWindow > 0 ? { contextWindow } : {}),
  };
}

export function thinkingConfigOption(current: string, levels: readonly string[]): ConfigOption {
  const choices = (levels.length > 0 ? levels : [current]).map((level) => ({
    value: level,
    name: level,
  }));
  return {
    id: 'thinkingLevel',
    name: 'Thinking level',
    category: 'thought',
    type: 'select',
    current,
    choices,
  };
}

/**
 * The config options a thinking state maps to: the thought option when the
 * current model actually offers a choice, nothing when it does not.
 *
 * Pi reports `["off"]` as the level list of a model with no reasoning
 * support (and a single level generally): there is no thinking level to
 * pick, so the honest surface is no option at all — which, as a replacement
 * list, also clears whatever a previous model advertised.
 */
export function thinkingOptions(current: string, levels: readonly string[]): ConfigOption[] {
  return levels.length > 1 ? [thinkingConfigOption(current, levels)] : [];
}

function stopReasonFor(state: PiEventState, aborted: boolean): string {
  if (aborted || state.lastAssistantStopReason === 'aborted') return 'cancelled';
  if (state.lastAssistantStopReason === 'error') return 'error';
  if (state.lastAssistantStopReason === 'length') return 'length';
  return 'end_turn';
}

const SILENT_EVENTS = new Set([
  'turn_start',
  'turn_end',
  'message_start',
  'agent_end',
  'queue_update',
  'entry_appended',
  'summarization_retry_scheduled',
  'summarization_retry_attempt_start',
  'summarization_retry_finished',
]);

type PiRecordMapper = (record: Record<string, unknown>, state: PiEventState) => AgentEvent[];

const PI_RECORD_MAPPERS: Readonly<Record<string, PiRecordMapper>> = {
  agent_start: (_record, state) => {
    if (state.turnStarted) return [];
    state.turnStarted = true;
    return [{ type: 'turn.started' }];
  },

  message_update: (record, state) => {
    const update = isRecord(record['assistantMessageEvent']) ? record['assistantMessageEvent'] : undefined;
    if (!update) return [];
    const updateType = str(update['type']);
    if (updateType === 'text_delta') {
      const delta = str(update['delta']);
      return delta ? [{ type: 'text.delta', text: delta }] : [];
    }
    if (updateType === 'thinking_delta') {
      const delta = str(update['delta']);
      return delta ? [{ type: 'thinking.delta', text: delta }] : [];
    }
    if (updateType === 'error') {
      const errObj = isRecord(update['error']) ? update['error'] : undefined;
      const msg = str(errObj?.['errorMessage']) ?? str(update['reason']);
      if (msg) state.lastErrorMessage = msg;
    }
    return [];
  },

  message_end: (record, state) => {
    const message = isRecord(record['message']) ? record['message'] : undefined;
    if (message?.['role'] !== 'assistant') return [];
    const stopReason = str(message['stopReason']);
    if (stopReason) state.lastAssistantStopReason = stopReason;
    const errMsg = str(message['errorMessage']);
    if (errMsg) state.lastErrorMessage = errMsg;

    // An aborted or failed request carries pi's default/zero usage, not a
    // measurement of the conversation. Emitting it would reset the meter to 0%;
    // the reading before it still describes the context.
    if (stopReason !== 'aborted') {
      const usage = usageFromPi(message['usage'], state.contextWindow);
      if (usage && usage.contextTokens !== 0) {
        state.lastUsage = usage;
        return [{ type: 'usage', ...usage }];
      }
    }
    return [];
  },

  tool_execution_start: (record, state) => {
    const id = str(record['toolCallId']) ?? '';
    const name = str(record['toolName']) ?? 'tool';
    const locations = toolLocationsFor(record['args']);
    if (id !== '') {
      state.toolCalls ??= new Map();
      state.toolCalls.set(id, { name, ...(record['args'] !== undefined ? { args: record['args'] } : {}) });
    }
    return [
      {
        type: 'tool.call',
        id,
        name,
        ...(record['args'] !== undefined ? { input: record['args'] } : {}),
        kind: toolKindFor(name),
        ...(locations ? { locations } : {}),
      },
    ];
  },

  tool_execution_update: (record) => {
    const id = str(record['toolCallId']) ?? '';
    const output = extractContentText(record['partialResult']);
    return output ? [{ type: 'tool.progress', id, output }] : [];
  },

  tool_execution_end: (record, state) => {
    const id = str(record['toolCallId']) ?? '';
    const known = id !== '' ? state.toolCalls?.get(id) : undefined;
    if (id !== '' && known !== undefined) state.toolCalls?.delete(id);
    const isError = record['isError'] === true;
    const rawResult = record['result'];
    const text = extractContentText(rawResult);
    const hasMedia = extractToolContent(rawResult).some((item) => item.type === 'media');
    return [
      {
        type: 'tool.result',
        id,
        status: isError ? 'failed' : 'ok',
        ...(known !== undefined ? { name: known.name, kind: toolKindFor(known.name) } : {}),
        ...(known?.args !== undefined ? { input: known.args } : {}),
        ...(!hasMedia && text !== undefined
          ? { result: text }
          : rawResult !== undefined
            ? { result: rawResult }
            : {}),
      },
    ];
  },

  bash_execution_update: (record, state) => {
    const id = str(record['id']) ?? state.activeBashId ?? 'bash';
    const delta = str(record['delta']);
    return delta ? [{ type: 'tool.progress', id, output: delta }] : [];
  },

  compaction_start: () => [{ type: 'compaction', status: 'started' }],

  compaction_end: (record) => {
    const result = isRecord(record['result']) ? record['result'] : undefined;
    const aborted = record['aborted'] === true;
    const failed = aborted || !result;
    const tokensBefore = num(result?.['tokensBefore']);
    const tokensAfter = num(result?.['estimatedTokensAfter']);
    const events: AgentEvent[] = [
      {
        type: 'compaction',
        status: failed ? 'failed' : 'completed',
        ...(tokensBefore !== undefined ? { tokensBefore } : {}),
        ...(tokensAfter !== undefined ? { tokensAfter } : {}),
      },
    ];
    const errMsg = str(record['errorMessage']);
    if (failed && errMsg) {
      events.push({ type: 'error', message: errMsg, failureClass: classifyFailureMessage(errMsg) });
    }
    return events;
  },

  auto_retry_start: (record) => {
    const attempt = num(record['attempt']) ?? 1;
    const maxAttempts = num(record['maxAttempts']);
    const delayMs = num(record['delayMs']);
    const reason = str(record['errorMessage']) ?? 'retrying';
    return [
      {
        type: 'retry',
        attempt,
        ...(maxAttempts !== undefined ? { maxAttempts } : {}),
        ...(delayMs !== undefined ? { delayMs } : {}),
        reason,
        willRetry: true,
      },
    ];
  },

  auto_retry_end: (record, state) => {
    if (record['success'] === true) return [];
    const attempt = num(record['attempt']) ?? 1;
    const reason = str(record['finalError']) ?? 'retry failed';
    state.emittedErrorInTurn = true;
    return [
      { type: 'retry', attempt, reason, willRetry: false },
      { type: 'error', message: reason, failureClass: classifyFailureMessage(reason) },
    ];
  },

  session_info_changed: (record) => {
    const title = str(record['name']);
    return title ? [{ type: 'session.info', title }] : [];
  },

  thinking_level_changed: (record, state) => {
    const level = str(record['level']);
    if (!level) return [];
    state.thinkingLevel = level;
    // Levels not fetched yet (this beat the setup re-read): announcing
    // `thinkingOptions` now would emit an EMPTY replacement list, which the
    // session fold reads as "this model offers nothing" and wipes the
    // catalogue. Record the level silently; the setup announce follows.
    // A KNOWN single-level list (`['off']`) still announces `[]` on purpose.
    if (state.availableThinkingLevels.length === 0) return [];
    return [{ type: 'config', options: thinkingOptions(level, state.availableThinkingLevels) }];
  },

  extension_error: (record) => {
    const ext = str(record['extensionPath']) ?? 'extension';
    const err = str(record['error']) ?? 'unknown extension error';
    return [{ type: 'error', message: `${ext}: ${err}` }];
  },

  agent_settled: (record, state) => {
    const aborted = record['aborted'] === true;
    const stopReason = stopReasonFor(state, aborted);
    const events: AgentEvent[] = [];
    if (stopReason === 'error' && !state.emittedErrorInTurn) {
      const message = state.lastErrorMessage ?? 'pi turn failed';
      events.push({ type: 'error', message, failureClass: classifyFailureMessage(message) });
    }
    events.push({
      type: 'turn.completed',
      stopReason,
      ...(state.lastUsage ? { usage: state.lastUsage } : {}),
    });
    return events;
  },
};

/** Translate one Pi RPC session event into Dirijen `AgentEvent[]`. */
export function eventsFromPiRecord(record: Record<string, unknown>, state: PiEventState): AgentEvent[] {
  const type = str(record['type']);
  if (!type) return [];

  const mapper = Object.hasOwn(PI_RECORD_MAPPERS, type) ? PI_RECORD_MAPPERS[type] : undefined;
  if (mapper) return mapper(record, state).map((event) => normalizeToolEvent(event, piTools));
  if (SILENT_EVENTS.has(type)) return [];
  return [{ type: 'raw', transport: 'pi-rpc', payload: record }];
}
