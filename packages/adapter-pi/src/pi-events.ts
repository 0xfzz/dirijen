/**
 * Pure translation between Pi RPC records (`JsonAgentSessionEvent` and
 * `RpcExtensionUIRequest`) and Dirijen `AgentEvent` / `AttentionRequestDraft`.
 */
import type {
  AgentEvent,
  AttentionOutcome,
  AttentionRequestDraft,
  ConfigOption,
  FailureClass,
  ToolKind,
  ToolLocation,
  Usage,
} from '@dirijen/core/adapter';
import { isRecord, num, str } from '@dirijen/exec';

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
}

export function createPiEventState(init?: {
  contextWindow?: number;
  thinkingLevel?: string;
  availableThinkingLevels?: string[];
}): PiEventState {
  return {
    turnStarted: false,
    emittedErrorInTurn: false,
    contextWindow: init?.contextWindow,
    thinkingLevel: init?.thinkingLevel,
    availableThinkingLevels: init?.availableThinkingLevels ?? [],
  };
}

export function resetTurnState(state: PiEventState): void {
  state.turnStarted = false;
  state.emittedErrorInTurn = false;
  state.lastAssistantStopReason = undefined;
  state.lastErrorMessage = undefined;
  state.lastUsage = undefined;
}

export function classifyFailure(message: string | undefined): FailureClass {
  if (!message) return 'provider_error';
  if (/rate[\s_-]*limit|429|too many requests/i.test(message)) return 'rate_limit';
  if (/usage|quota|credit|billing/i.test(message)) return 'usage_limit';
  if (/auth|unauthori|api[\s_-]*key|token|credential|login|401|403/i.test(message)) return 'auth';
  if (/network|econn|etimedout|socket|transport/i.test(message)) return 'transport_error';
  return 'provider_error';
}

export function toolKindFor(name: string): ToolKind {
  switch (name) {
    case 'read':
    case 'ls':
    case 'find':
      return 'read';
    case 'grep':
      return 'search';
    case 'edit':
    case 'write':
      return 'edit';
    case 'bash':
    case 'powershell':
      return 'execute';
    default:
      return 'other';
  }
}

export function toolLocationsFor(args: unknown): ToolLocation[] | undefined {
  if (!isRecord(args)) return undefined;
  const path = str(args.path);
  if (!path) return undefined;
  const line = num(args.offset) ?? num(args.line) ?? num(args.startLine);
  return [line !== undefined ? { path, line } : { path }];
}

export function extractContentText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return undefined;
  const content = value.content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    if (!isRecord(item)) continue;
    if (item.type === 'text') {
      const text = str(item.text);
      if (text !== undefined) parts.push(text);
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

export function usageFromPi(raw: unknown, contextWindow?: number): Usage | undefined {
  if (!isRecord(raw)) return undefined;
  const input = num(raw.input);
  const output = num(raw.output);
  const cacheRead = num(raw.cacheRead);
  const cacheWrite = num(raw.cacheWrite);
  const cost = isRecord(raw.cost) ? num(raw.cost.total) : undefined;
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

/** Translate one Pi RPC session event into Dirijen `AgentEvent[]`. */
export function eventsFromPiRecord(record: Record<string, unknown>, state: PiEventState): AgentEvent[] {
  const type = str(record.type);
  if (!type) return [];

  switch (type) {
    case 'agent_start': {
      if (state.turnStarted) return [];
      state.turnStarted = true;
      return [{ type: 'turn.started' }];
    }

    case 'message_update': {
      const update = isRecord(record.assistantMessageEvent) ? record.assistantMessageEvent : undefined;
      if (!update) return [];
      const updateType = str(update.type);
      if (updateType === 'text_delta') {
        const delta = str(update.delta);
        return delta ? [{ type: 'text.delta', text: delta }] : [];
      }
      if (updateType === 'thinking_delta') {
        const delta = str(update.delta);
        return delta ? [{ type: 'thinking.delta', text: delta }] : [];
      }
      if (updateType === 'error') {
        const errObj = isRecord(update.error) ? update.error : undefined;
        const msg = str(errObj?.errorMessage) ?? str(update.reason);
        if (msg) state.lastErrorMessage = msg;
      }
      return [];
    }

    case 'message_end': {
      const message = isRecord(record.message) ? record.message : undefined;
      if (message?.role !== 'assistant') return [];
      const stopReason = str(message.stopReason);
      if (stopReason) state.lastAssistantStopReason = stopReason;
      const errMsg = str(message.errorMessage);
      if (errMsg) state.lastErrorMessage = errMsg;

      const usage = usageFromPi(message.usage, state.contextWindow);
      if (usage) {
        state.lastUsage = usage;
        return [{ type: 'usage', ...usage }];
      }
      return [];
    }

    case 'tool_execution_start': {
      const id = str(record.toolCallId) ?? '';
      const name = str(record.toolName) ?? 'tool';
      const locations = toolLocationsFor(record.args);
      return [
        {
          type: 'tool.call',
          id,
          name,
          ...(record.args !== undefined ? { input: record.args } : {}),
          kind: toolKindFor(name),
          ...(locations ? { locations } : {}),
        },
      ];
    }

    case 'tool_execution_update': {
      const id = str(record.toolCallId) ?? '';
      const output = extractContentText(record.partialResult);
      if (!output) return [];
      return [{ type: 'tool.progress', id, output }];
    }

    case 'tool_execution_end': {
      const id = str(record.toolCallId) ?? '';
      const isError = record.isError === true;
      const text = extractContentText(record.result);
      return [
        {
          type: 'tool.result',
          id,
          status: isError ? 'failed' : 'ok',
          ...(text !== undefined
            ? { result: text }
            : record.result !== undefined
              ? { result: record.result }
              : {}),
        },
      ];
    }

    case 'bash_execution_update': {
      const id = str(record.id) ?? state.activeBashId ?? 'bash';
      const delta = str(record.delta);
      return delta ? [{ type: 'tool.progress', id, output: delta }] : [];
    }

    case 'compaction_start':
      return [{ type: 'compaction', status: 'started' }];

    case 'compaction_end': {
      const result = isRecord(record.result) ? record.result : undefined;
      const aborted = record.aborted === true;
      const failed = aborted || !result;
      const tokensBefore = num(result?.tokensBefore);
      const tokensAfter = num(result?.estimatedTokensAfter);
      const events: AgentEvent[] = [
        {
          type: 'compaction',
          status: failed ? 'failed' : 'completed',
          ...(tokensBefore !== undefined ? { tokensBefore } : {}),
          ...(tokensAfter !== undefined ? { tokensAfter } : {}),
        },
      ];
      const errMsg = str(record.errorMessage);
      if (failed && errMsg) {
        events.push({ type: 'error', message: errMsg, failureClass: classifyFailure(errMsg) });
      }
      return events;
    }

    case 'auto_retry_start': {
      const attempt = num(record.attempt) ?? 1;
      const maxAttempts = num(record.maxAttempts);
      const delayMs = num(record.delayMs);
      const reason = str(record.errorMessage) ?? 'retrying';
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
    }

    case 'auto_retry_end': {
      if (record.success === true) return [];
      const attempt = num(record.attempt) ?? 1;
      const reason = str(record.finalError) ?? 'retry failed';
      state.emittedErrorInTurn = true;
      return [
        { type: 'retry', attempt, reason, willRetry: false },
        { type: 'error', message: reason, failureClass: classifyFailure(reason) },
      ];
    }

    case 'session_info_changed': {
      const title = str(record.name);
      return title ? [{ type: 'session.info', title }] : [];
    }

    case 'thinking_level_changed': {
      const level = str(record.level);
      if (!level) return [];
      state.thinkingLevel = level;
      return [{ type: 'config', options: [thinkingConfigOption(level, state.availableThinkingLevels)] }];
    }

    case 'extension_error': {
      const ext = str(record.extensionPath) ?? 'extension';
      const err = str(record.error) ?? 'unknown extension error';
      return [{ type: 'error', message: `${ext}: ${err}` }];
    }

    case 'agent_settled': {
      const aborted = record.aborted === true;
      const stopReason = stopReasonFor(state, aborted);
      const events: AgentEvent[] = [];
      if (stopReason === 'error' && !state.emittedErrorInTurn) {
        const message = state.lastErrorMessage ?? 'pi turn failed';
        events.push({ type: 'error', message, failureClass: classifyFailure(message) });
      }
      events.push({
        type: 'turn.completed',
        stopReason,
        ...(state.lastUsage ? { usage: state.lastUsage } : {}),
      });
      return events;
    }

    default:
      if (SILENT_EVENTS.has(type)) return [];
      return [{ type: 'raw', transport: 'pi-rpc', payload: record }];
  }
}

const CONFIRM_OPTIONS = [
  { id: 'confirm', label: 'Confirm', kind: 'allow_once' as const, severity: 'normal' as const },
  { id: 'deny', label: 'Deny', kind: 'reject_once' as const, severity: 'dangerous' as const },
];

/** Map a blocking `extension_ui_request` into an `AttentionRequestDraft`, or `null` if fire-and-forget. */
export function uiRequestDraft(request: Record<string, unknown>): AttentionRequestDraft | null {
  const id = str(request.id);
  const method = str(request.method);
  if (!id || !method) return null;

  switch (method) {
    case 'confirm': {
      const title = str(request.title) ?? 'Confirm action';
      const detail = str(request.message);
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

    case 'select': {
      const title = str(request.title) ?? 'Select an option';
      const rawOptions = Array.isArray(request.options) ? request.options : [];
      const options = rawOptions.filter((opt): opt is string => typeof opt === 'string');
      return {
        kind: 'question',
        behaviour: 'blocking',
        title,
        questions: [
          {
            id: 'choice',
            prompt: title,
            options: options.map((opt) => ({ id: opt, label: opt })),
          },
        ],
        canDefer: false,
        native: { id, method },
      };
    }

    case 'input':
    case 'editor': {
      const title = str(request.title) ?? 'Input required';
      const header = str(request.placeholder) ?? str(request.prefill);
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
    }

    default:
      return null;
  }
}

/** Map a fire-and-forget `extension_ui_request` into non-blocking `AgentEvent[]`. */
export function uiNoticeEvents(request: Record<string, unknown>): AgentEvent[] {
  const method = str(request.method);
  switch (method) {
    case 'notify': {
      const message = str(request.message);
      if (!message) return [];
      const notifyType = str(request.notifyType);
      const level = notifyType === 'warning' || notifyType === 'error' ? 'warning' : 'info';
      return [{ type: 'notice', level, message }];
    }
    case 'setTitle': {
      const title = str(request.title);
      return title ? [{ type: 'session.info', title }] : [];
    }
    default:
      return [];
  }
}

/** Convert a Dirijen `AttentionOutcome` back into a Pi `extension_ui_response`. */
export function uiResponseFor(
  request: Record<string, unknown>,
  outcome: AttentionOutcome,
): Record<string, unknown> {
  const id = str(request.id) ?? '';
  const method = str(request.method) ?? '';

  if (method === 'confirm') {
    if (outcome.type === 'approved') {
      return { type: 'extension_ui_response', id, confirmed: true };
    }
    if (outcome.type === 'selected') {
      return { type: 'extension_ui_response', id, confirmed: outcome.optionId === 'confirm' };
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
      const raw = outcome.values.choice ?? Object.values(outcome.values)[0];
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value === 'string') {
        return { type: 'extension_ui_response', id, value };
      }
    }
    return { type: 'extension_ui_response', id, cancelled: true };
  }

  if (method === 'input' || method === 'editor') {
    if (outcome.type === 'answers') {
      const raw = outcome.values.text ?? Object.values(outcome.values)[0];
      const value = Array.isArray(raw) ? raw.join('\n') : raw;
      if (typeof value === 'string') {
        return { type: 'extension_ui_response', id, value };
      }
    }
    if (outcome.type === 'selected') {
      return { type: 'extension_ui_response', id, value: outcome.optionId };
    }
    return { type: 'extension_ui_response', id, cancelled: true };
  }

  return { type: 'extension_ui_response', id, cancelled: true };
}
