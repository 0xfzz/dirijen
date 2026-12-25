/**
 * ACP `session/update` translation via a declarative handler registry.
 */

import { normalizeToolEvent, obj, type ToolNormalizerSpec } from '@dirijen/harness-kit';
import {
  type AgentEvent,
  type ConfigOption,
  TOOL_KINDS,
  type ToolKind,
  type ToolLocation,
  type ToolStatus,
} from '@dirijen/protocol/adapter';
import { commandsFromAcp, planFromAcp } from './protocol.ts';

const VALID_TOOL_KINDS = new Set<string>(TOOL_KINDS);

/** ACP's compaction lifecycle has more words than core's three-state block. */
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

export function compactionEvents(record: Record<string, unknown>): AgentEvent[] {
  const status = compactionStatus(record['status']);
  if (status === undefined) return [];
  const error = typeof record['error'] === 'string' && record['error'] ? record['error'] : undefined;
  const events: AgentEvent[] = [{ type: 'compaction', status }];
  if (status === 'failed' && error !== undefined) events.push({ type: 'error', message: error });
  return events;
}

function toolKindFrom(raw: unknown): ToolKind | undefined {
  return typeof raw === 'string' && VALID_TOOL_KINDS.has(raw) ? (raw as ToolKind) : undefined;
}

function toolLocationsFrom(raw: unknown): ToolLocation[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: ToolLocation[] = [];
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
  // Some ACP agents send `{}` on initial pending/final frames before/after real input arrives.
  return isEmptyPlainObject(raw) ? undefined : raw;
}

/** Whether a `rawOutput` already carries the tool's text (so `content` would only duplicate it). */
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
  // Some agents put the tool's text only in `content` and ship `rawOutput` as
  // metadata alone (e.g. `{ metadata: { truncated: false, exit: 0 } }`).
  // Returning that bare would drop the result text entirely, leaving the
  // transcript showing a metadata blob. Merge instead, so the text (and any
  // structured diff) survives alongside the metadata. A `rawOutput` that
  // already carries its text wins verbatim — unless `content` holds a
  // structured diff it cannot.
  if (content !== undefined && (!hasTextualRawOutput(rawOutput) || hasStructuredDiff)) {
    if (outRec) {
      return outRec['content'] === undefined ? { ...outRec, content } : rawOutput;
    }
    return content;
  }
  return rawOutput;
}

/** ACP tool-call content blocks that carry progress text. */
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

function terminalToolStatus(status: string): ToolStatus | undefined {
  if (status === 'completed') return 'ok';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled' || status === 'canceled' || status === 'declined' || status === 'rejected') {
    return 'declined';
  }
  return undefined;
}

function textChunkHandler(eventType: 'text.delta' | 'thinking.delta'): UpdateHandler {
  return (record) => {
    const content = obj(record['content']);
    if (content?.['type'] === 'text' && typeof content['text'] === 'string') {
      return [{ type: eventType, text: content['text'] }];
    }
    return [{ type: 'raw', transport: 'acp', payload: record }];
  };
}

function toolMetadata(record: Record<string, unknown>) {
  const id = String(record['toolCallId'] ?? '');
  const title = typeof record['title'] === 'string' && record['title'] !== '' ? record['title'] : undefined;
  const explicitName =
    typeof record['name'] === 'string' && record['name'] !== '' ? record['name'] : undefined;
  const input = toolInputFrom(record);
  const kind = toolKindFrom(record['kind']);
  const locations = toolLocationsFrom(record['locations']);
  return { id, title, explicitName, input, kind, locations };
}

type UpdateHandler = (record: Record<string, unknown>) => AgentEvent[];

const UPDATE_HANDLERS: Readonly<Record<string, UpdateHandler>> = {
  agent_message_chunk: textChunkHandler('text.delta'),
  agent_thought_chunk: textChunkHandler('thinking.delta'),

  tool_call(record) {
    const { id, title, explicitName, input, kind, locations } = toolMetadata(record);
    const name = explicitName ?? title ?? 'tool';
    // A replayed history frame may carry a terminal status (and result) on the
    // `tool_call` itself instead of a separate `tool_call_update`.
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
  },

  tool_call_update(record) {
    const { id, title, explicitName, input, kind, locations } = toolMetadata(record);
    const resolvedStatus = terminalToolStatus(String(record['status'] ?? ''));

    // Non-terminal updates (`pending`, `in_progress`) often carry the real input,
    // locations, kind, or title after an empty initial `tool_call` frame — and
    // streaming output in `content` (partial tool output, subagent progress).
    if (resolvedStatus === undefined) {
      const events: AgentEvent[] = [];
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
  },

  usage_update(record) {
    const used = typeof record['used'] === 'number' ? record['used'] : undefined;
    const size = typeof record['size'] === 'number' ? record['size'] : undefined;
    // ACP reports cost in its own currency field; only a USD amount (or an
    // amount with no currency stated) can ride the protocol's `costUsd`
    // without inventing an exchange rate.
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
  },

  // ACP's ID-addressed compaction entity. A single terminal update is enough;
  // core folds progress and outcome onto one transcript block.
  compaction_update: compactionEvents,
  // Summary chunks carry display text, not a new lifecycle event.
  compaction_summary_chunk: () => [],

  available_commands_update: (record) => [
    { type: 'commands', commands: commandsFromAcp(record['availableCommands']) },
  ],

  plan_update: (record) => [{ type: 'plan', ...planFromAcp(record) }],

  // `plan` cannot express a plan being removed rather than empty; preserve the raw frame.
  plan_removed: (record) => [{ type: 'raw', transport: 'acp', payload: record }],

  session_info_update(record) {
    const title = typeof record['title'] === 'string' && record['title'] ? record['title'] : undefined;
    return title ? [{ type: 'session.info', title }] : [];
  },
};

/**
 * A vendor's `session/update` marker, declared by its spec and never hard-coded in
 * the transport. `null` means "not mine"; an empty array means "recognised,
 * ignore".
 */
export type UpdateMarker = (update: Record<string, unknown>) => AgentEvent[] | null;

/** A marker that speaks for compaction. Same hook, named for the role. */
export type CompactionMarker = UpdateMarker;

/**
 * Map one `session/update` onto normalized events.
 *
 * `mapConfigOptions` is the spec's config-option mapper (with its model/mode
 * exclusions): a `config_options_update` becomes a `config` event only when
 * the harness declared how its options map, because emitting the unfiltered
 * list would resurrect the model/mode options the spec drives separately.
 * Without a mapper the frame keeps the generic `raw` fallback.
 */
export function eventsFromUpdate(
  update: unknown,
  marker?: CompactionMarker,
  mapConfigOptions?: (source: unknown) => ConfigOption[],
  tools?: ToolNormalizerSpec,
): AgentEvent[] {
  const record = obj(update);
  if (!record) return [];
  const kind = String(record['sessionUpdate'] ?? '');
  // hasOwn: a harness-supplied kind like "constructor" must take the generic
  // raw fallback, not an inherited Object.prototype member.
  const handler = Object.hasOwn(UPDATE_HANDLERS, kind) ? UPDATE_HANDLERS[kind] : undefined;
  const generic =
    kind === 'config_options_update' && mapConfigOptions
      ? [{ type: 'config', options: mapConfigOptions(record) } as AgentEvent]
      : handler
        ? handler(record)
        : undefined;
  const vendor = marker?.(record) ?? undefined;
  const events =
    vendor !== undefined
      ? [...(generic ?? []), ...vendor]
      : (generic ?? [{ type: 'raw', transport: 'acp', payload: record }]);
  return events.map((event) => normalizeToolEvent(event, tools));
}
