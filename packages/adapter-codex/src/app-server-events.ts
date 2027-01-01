/**
 * Pure event and approval mapping for `codex app-server`.
 */

import {
  classifyFailureMessage,
  epochMillis,
  get,
  normalizeToolEvent,
  num,
  obj,
  quotaStatusForPercent,
  str,
} from '@dirijen/harness-kit';
import type {
  AgentEvent,
  AttentionOutcome,
  AttentionRequestDraft,
  QuotaWindow,
  ToolKind,
} from '@dirijen/protocol/adapter';
import { parseJson } from '@dirijen/protocol/adapter';
import { collabAgentEvents, subAgentActivityEvents } from './app-server-collab.ts';
import { codexTools } from './codex-tools.ts';
import type { RpcServerRequest } from './rpc.ts';

export {
  type BackgroundTerminalInfo,
  backgroundTerminalEvents,
  backgroundTerminalsFromList,
  childThreadEventFor,
  childThreadIdsFromItem,
} from './app-server-collab.ts';

/** The four answers a command or file approval accepts, in the server's own words. */
type Decision = 'accept' | 'acceptForSession' | 'decline' | 'cancel';

/** Our outcome -> the server's decision. Anything unclear is a refusal, never an approval. */
export function decisionFor(outcome: AttentionOutcome): Decision {
  if (outcome.type === 'selected') {
    const chosen = outcome.optionId;
    if (chosen === 'accept' || chosen === 'acceptForSession' || chosen === 'decline' || chosen === 'cancel') {
      return chosen;
    }
    return 'decline';
  }
  if (outcome.type === 'approved') return 'accept';
  if (outcome.type === 'cancelled' || outcome.type === 'timed_out') return 'cancel';
  return 'decline';
}

const APPROVAL_OPTIONS = [
  { id: 'accept', label: 'Allow once', kind: 'allow_once' as const, severity: 'normal' as const },
  {
    id: 'acceptForSession',
    label: 'Allow for this session',
    kind: 'allow_session' as const,
    severity: 'normal' as const,
  },
  { id: 'decline', label: 'Decline', kind: 'reject_once' as const, severity: 'dangerous' as const },
  { id: 'cancel', label: 'Cancel the turn', kind: 'other' as const, severity: 'dangerous' as const },
];

type ApprovalBuilder = (request: RpcServerRequest, params: Record<string, unknown>) => AttentionRequestDraft;

const APPROVAL_BUILDERS: Readonly<Record<string, ApprovalBuilder>> = {
  'item/commandExecution/requestApproval': (request, params) => {
    const command = str(params['command']);
    const reason = str(params['reason']);
    return {
      kind: 'permission',
      behaviour: 'blocking',
      title: 'Run a command?',
      ...(command || reason ? { detail: [command, reason].filter(Boolean).join('\n') } : {}),
      options: APPROVAL_OPTIONS,
      canDefer: false,
      meta: { tool: 'shell', ...(command === undefined ? {} : { command }) },
      native: { requestId: request.id },
    };
  },
  'item/fileChange/requestApproval': (request, params) => {
    const reason = str(params['reason']);
    return {
      kind: 'permission',
      behaviour: 'blocking',
      title: 'Apply file changes?',
      ...(reason === undefined ? {} : { detail: reason }),
      options: APPROVAL_OPTIONS,
      canDefer: false,
      meta: { tool: 'apply_patch' },
      native: { requestId: request.id },
    };
  },
};

/** A server approval request -> an attention draft, or `null` for a request we do not model. */
export function approvalDraft(request: RpcServerRequest): AttentionRequestDraft | null {
  // hasOwn, not a plain index: inherited Object.prototype keys ("valueOf",
  // "constructor", ...) must read as unmodeled methods, not as builders.
  const builder = Object.hasOwn(APPROVAL_BUILDERS, request.method)
    ? APPROVAL_BUILDERS[request.method]
    : undefined;
  return builder ? builder(request, obj(request.params) ?? {}) : null;
}

const KIND: Record<string, 'create' | 'edit' | 'delete' | 'move'> = {
  add: 'create',
  update: 'edit',
  delete: 'delete',
};

function commandText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === 'string').join(' ');
  }
  return '';
}

type ItemHandler = (item: Record<string, unknown>, id: string) => AgentEvent[];

const ITEM_START_HANDLERS: Readonly<Record<string, ItemHandler>> = {
  contextCompaction: () => [{ type: 'compaction', status: 'started' }],
  commandExecution: (item, id) => {
    const command = commandText(item['command']);
    return [{ type: 'tool.call', id, name: 'shell', input: { command }, title: command, kind: 'execute' }];
  },
  fileChange: (item, id) => {
    const changes = Array.isArray(item['changes']) ? item['changes'] : [];
    const locations = changes
      .map((change) => str(obj(change)?.['path']))
      .filter((path): path is string => path !== undefined)
      .map((path) => ({ path }));
    return [{ type: 'tool.call', id, name: 'apply_patch', kind: 'edit' as ToolKind, locations }];
  },
  mcpToolCall: (item, id) => {
    const server = str(item['server']) ?? 'mcp';
    const tool = str(item['tool']) ?? 'tool';
    return [
      {
        type: 'tool.call',
        id,
        name: `${server}/${tool}`,
        input: item['arguments'],
        kind: 'other',
        activity: {
          operation: 'mcp',
          label: `${server} / ${tool}`,
          ...(item['arguments'] !== undefined ? { input: item['arguments'] } : {}),
          facts: [
            { label: 'Server', value: server, mono: true },
            { label: 'Tool', value: tool, mono: true },
          ],
        },
      },
    ];
  },
  dynamicToolCall: (item, id) => [
    { type: 'tool.call', id, name: str(item['tool']) ?? 'tool', input: item['arguments'], kind: 'other' },
  ],
  webSearch: (item, id) => [
    { type: 'tool.call', id, name: 'web_search', input: { query: str(item['query']) }, kind: 'search' },
  ],
  collabAgentToolCall: (item, id) => collabAgentEvents(item, id, 'started'),
  subAgentActivity: (item) => subAgentActivityEvents(item),
};

/** A thread item that just STARTED -> the tool call it opens, if it is one. */
function callFromItem(item: Record<string, unknown>): AgentEvent[] {
  const type = str(item['type']);
  const handler = type && Object.hasOwn(ITEM_START_HANDLERS, type) ? ITEM_START_HANDLERS[type] : undefined;
  return handler ? handler(item, str(item['id']) ?? '') : [];
}

const closeExternalToolCall: ItemHandler = (item, id) => {
  const failed = item['error'] !== null && item['error'] !== undefined;
  const result = item['result'] ?? item['contentItems'] ?? (failed ? item['error'] : undefined);
  const isMcp = item['type'] === 'mcpToolCall';
  return [
    {
      type: 'tool.result',
      id,
      status: failed || item['success'] === false ? 'failed' : 'ok',
      activity: { operation: isMcp ? 'mcp' : 'other' },
      result,
    },
  ];
};

const ITEM_COMPLETE_HANDLERS: Readonly<Record<string, ItemHandler>> = {
  contextCompaction: () => [{ type: 'compaction', status: 'completed' }],
  commandExecution: (item, id) => {
    const exitCode = num(item['exitCode']);
    const status =
      item['status'] === 'declined'
        ? 'declined'
        : item['status'] === 'failed' || (exitCode !== undefined && exitCode !== 0)
          ? 'failed'
          : 'ok';
    return [
      {
        type: 'tool.result',
        id,
        status,
        activity: {
          operation: 'shell',
          ...(exitCode !== undefined
            ? { facts: [{ label: 'Exit code', value: String(exitCode), mono: true }] }
            : {}),
        },
        result: { exitCode, output: str(item['aggregatedOutput']) },
      },
    ];
  },
  fileChange: (item, id) => {
    const changes = Array.isArray(item['changes']) ? item['changes'] : [];
    const activityChanges = changes.flatMap((raw) => {
      const change = obj(raw) ?? {};
      const path = str(change['path']) ?? '';
      if (path === '') return [];
      const kind = str(obj(change['kind'])?.['type']) ?? 'update';
      const unified = str(change['diff']);
      return [
        {
          path,
          change: (Object.hasOwn(KIND, kind) ? KIND[kind] : undefined) ?? ('edit' as const),
          ...(unified === undefined ? {} : { unified }),
        },
      ];
    });
    const diffs: AgentEvent[] = changes.map((raw) => {
      const change = obj(raw) ?? {};
      const kind = str(obj(change['kind'])?.['type']) ?? 'update';
      const unified = str(change['diff']);
      const path = str(change['path']) ?? '';
      return {
        type: 'diff',
        toolId: id,
        path,
        change: (Object.hasOwn(KIND, kind) ? KIND[kind] : undefined) ?? 'edit',
        ...(unified === undefined ? {} : { unified }),
      };
    });
    const status = item['status'] === 'declined' ? 'declined' : item['status'] === 'failed' ? 'failed' : 'ok';
    const errDetail = item['error'] ?? str(item['reason']) ?? undefined;
    return [
      ...diffs,
      {
        type: 'tool.result',
        id,
        status,
        activity: {
          operation: 'edit',
          ...(activityChanges.length > 0 ? { changes: activityChanges } : {}),
        },
        ...(errDetail !== undefined ? { result: errDetail } : {}),
      },
    ];
  },
  mcpToolCall: closeExternalToolCall,
  dynamicToolCall: closeExternalToolCall,
  webSearch: (_item, id) => [
    { type: 'tool.result', id, status: 'ok', activity: { operation: 'web_search' } },
  ],
  collabAgentToolCall: (item, id) => collabAgentEvents(item, id, 'completed'),
  subAgentActivity: (item) => subAgentActivityEvents(item),
};

/** A thread item that just COMPLETED -> its results, diffs and closing events. */
function closeFromItem(item: Record<string, unknown>): AgentEvent[] {
  const type = str(item['type']);
  const handler =
    type && Object.hasOwn(ITEM_COMPLETE_HANDLERS, type) ? ITEM_COMPLETE_HANDLERS[type] : undefined;
  return handler ? handler(item, str(item['id']) ?? '') : [];
}

/**
 * The server sometimes wraps the provider's own error body in a JSON string; the
 * human message is inside it. Unwrap it when it is, otherwise keep the text as it is.
 */
function plainMessage(raw: unknown): string {
  const text = str(raw) ?? 'the harness reported an error';
  if (!text.startsWith('{')) return text;
  const body = obj(parseJson(text)) ?? {};
  return str(obj(body['error'])?.['message']) ?? str(body['message']) ?? text;
}

type NotificationHandler = (params: Record<string, unknown>) => AgentEvent[];

const thinkingDelta: NotificationHandler = (p) => [{ type: 'thinking.delta', text: str(p['delta']) ?? '' }];
const toolProgress: NotificationHandler = (p) => [
  { type: 'tool.progress', id: str(p['itemId']) ?? '', output: str(p['delta']) ?? '' },
];
const warningNotice: NotificationHandler = (p) => {
  const message = str(p['message']) ?? str(p['summary']);
  return message ? [{ type: 'notice', level: 'warning', message }] : [];
};

/**
 * Quota usage — the account snapshot's primary and secondary windows.
 *
 * Each window carries its own used percent and reset time. Reset times are
 * epoch seconds (an already-milliseconds value passes through), and durations
 * arrive in minutes. Shared by the `account/rateLimits/updated` notification
 * and the on-demand `account/rateLimits/read` request, which carry the same
 * snapshot shape.
 */
export function quotaWindowsFromSnapshot(snapshotValue: unknown): QuotaWindow[] {
  const snapshot = obj(snapshotValue);
  if (snapshot === undefined) return [];
  const windows: QuotaWindow[] = [];
  for (const slot of ['primary', 'secondary'] as const) {
    const raw = obj(snapshot[slot]);
    if (raw === undefined) continue;
    const usedPercent = num(raw['usedPercent']);
    const minutes = num(raw['windowDurationMins']);
    const windowSeconds = minutes === undefined ? undefined : minutes * 60;
    const resetsAt = epochMillis(raw['resetsAt']);
    const label = str(raw['limitName']) ?? str(raw['limitType']) ?? str(raw['name']);
    if (
      usedPercent === undefined &&
      resetsAt === undefined &&
      label === undefined &&
      windowSeconds === undefined
    ) {
      continue;
    }
    const window: QuotaWindow = {
      status: quotaStatusForPercent(usedPercent),
      // The slot is the fallback identity: two windows sharing a duration
      // (or neither) must not merge into one reading.
      limitType: label ?? slot,
      ...(windowSeconds !== undefined ? { windowSeconds } : {}),
      ...(usedPercent !== undefined ? { usedPercent } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    };
    windows.push(window);
  }
  return windows;
}

const quotaUpdated: NotificationHandler = (p) => {
  // The wire field keeps the server's own name; only our event is `quota`.
  return quotaWindowsFromSnapshot(get(p, 'rateLimits')).map((window) => ({
    type: 'quota' as const,
    ...window,
  }));
};

const NOTIFICATION_HANDLERS: Readonly<Record<string, NotificationHandler>> = {
  'turn/started': (p) => {
    const turnId = str(obj(p['turn'])?.['id']);
    return [{ type: 'turn.started', ...(turnId === undefined ? {} : { turnId }) }];
  },
  'turn/completed': (p) => {
    const status = str(obj(p['turn'])?.['status']);
    const stopReason = status === 'completed' ? 'end_turn' : status === 'interrupted' ? 'cancelled' : 'error';
    return [{ type: 'turn.completed', stopReason }];
  },
  'item/agentMessage/delta': (p) => [{ type: 'text.delta', text: str(p['delta']) ?? '' }],
  'item/reasoning/textDelta': thinkingDelta,
  'item/reasoning/summaryTextDelta': thinkingDelta,
  'item/commandExecution/outputDelta': toolProgress,
  'item/fileChange/outputDelta': toolProgress,
  'item/started': (p) => callFromItem(obj(p['item']) ?? {}),
  'item/completed': (p) => closeFromItem(obj(p['item']) ?? {}),
  'thread/tokenUsage/updated': (p) => {
    const usage = obj(p['tokenUsage']) ?? {};
    const last = obj(usage['last']) ?? {};
    const input = num(last['inputTokens']);
    const output = num(last['outputTokens']);
    const cached = num(last['cachedInputTokens']);
    const reasoning = num(last['reasoningOutputTokens']);
    /**
     * What the window HELD, which is this request's own total.
     *
     * `tokenUsage.total` is the session accumulator: it only grows, across every
     * request and every turn. Reading it as context occupancy made a one-word
     * turn in a long session look like a nearly full window, and the meter then
     * sat at its clamp while the real context was half empty. `last` is the most
     * recent request — the same figure codex's own auto-compaction measures.
     */
    const contextTokens =
      num(last['totalTokens']) ??
      (input === undefined && output === undefined ? undefined : (input ?? 0) + (output ?? 0));
    const modelContextWindow = num(usage['modelContextWindow']);
    return [
      {
        type: 'usage',
        // Only what the notification actually carried: an absent field must not
        // overwrite the reading an earlier one established.
        ...(input === undefined ? {} : { inputTokens: input }),
        ...(output === undefined ? {} : { outputTokens: output }),
        ...(cached === undefined ? {} : { cachedInputTokens: cached }),
        ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
        ...(contextTokens === undefined ? {} : { contextTokens }),
        ...(modelContextWindow === undefined ? {} : { contextWindow: modelContextWindow }),
      },
    ];
  },
  'thread/compacted': () => [{ type: 'compaction', status: 'completed' }],
  'thread/name/updated': (p) => {
    const title = str(p['threadName']);
    return title ? [{ type: 'session.info', title }] : [];
  },
  error: (p) => {
    const message = plainMessage(obj(p['error'])?.['message']);
    if (p['willRetry'] === true) {
      return [{ type: 'retry', attempt: 1, reason: message, willRetry: true }];
    }
    // Non-fatal: the turn's own `turn/completed` decides how it ends.
    return [{ type: 'error', message, failureClass: classifyFailureMessage(message) }];
  },
  warning: warningNotice,
  configWarning: warningNotice,
  deprecationNotice: warningNotice,
  'account/rateLimits/updated': quotaUpdated,
};

/**
 * One server notification -> the events it means, for the thread we opened. Pure, so
 * the whole mapping is testable without a process. Notifications the protocol has but
 * we do not model become `raw`, never dropped.
 */
export function eventsFromNotification(method: string, params: unknown): AgentEvent[] {
  const handler = Object.hasOwn(NOTIFICATION_HANDLERS, method) ? NOTIFICATION_HANDLERS[method] : undefined;
  const events = handler ? handler(obj(params) ?? {}) : [];
  return events.map((event) => normalizeToolEvent(event, codexTools));
}

/**
 * Newer app servers report compaction as a `contextCompaction` item and deprecate
 * `thread/compacted`. One that sends both must still report it once.
 */
export function createCompactionDedupe(): (method: string, params: unknown) => boolean {
  let sendsItems = false;
  return (method, params) => {
    if (str(obj(obj(params)?.['item'])?.['type']) === 'contextCompaction') sendsItems = true;
    return sendsItems && method === 'thread/compacted';
  };
}

/** Thread-scoped notifications this session cares about (everything else is another thread's). */
export const threadOf = (params: unknown): string | undefined => str(obj(params)?.['threadId']);

/**
 * Notifications that carry no conversation content and need no event: their absence
 * from the mapping is deliberate, so they are not reported as `raw`.
 */
export const SILENT_NOTIFICATIONS = new Set([
  'item/started',
  'item/completed',
  'item/agentMessage/delta',
  'item/reasoning/textDelta',
  'item/reasoning/summaryPartAdded',
  'thread/status/changed',
  'serverRequest/resolved',
  'rawResponseItem/completed',
  'rawResponse/completed',
  'hook/started',
  'hook/completed',
]);
