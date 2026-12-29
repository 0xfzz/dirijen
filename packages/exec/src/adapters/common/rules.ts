/** The stdio attention convention and the line -> event rule engine. Pure and replayable. */
import { isRecord, normalizeToolEvent, type ToolNormalizerSpec } from '@dirijen/harness-kit';
import {
  AGENT_EVENT_TYPES,
  type AgentEvent,
  ATTENTION_KINDS,
  type AttentionOption,
  type AttentionOutcome,
  type AttentionRequestDraft,
  type Command,
  type McpServerStatus,
  type Question,
  type QuotaWindow,
  type RunOptions,
  toAttentionOptionKind,
  type Usage,
  validCommands,
} from '@dirijen/protocol/adapter';
import type { ControlSpec, ExecAdapterSpec, Line, StreamRule } from '../../spec.ts';

function parseQuestions(raw: unknown): Question[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parsed: Question[] = [];
  for (const [index, item] of raw.entries()) {
    if (!isRecord(item)) continue;
    const rawOptions = Array.isArray(item['options']) ? item['options'] : undefined;
    const options = rawOptions?.filter(isRecord).map((opt, optIdx) => ({
      id: String(opt['id'] ?? `opt_${optIdx}`),
      label: String(opt['label'] ?? opt['id'] ?? `option ${optIdx}`),
      ...(typeof opt['detail'] === 'string' ? { detail: opt['detail'] } : {}),
    }));
    parsed.push({
      id: typeof item['id'] === 'string' ? item['id'] : `q_${index}`,
      prompt: String(item['prompt'] ?? ''),
      ...(options && options.length > 0 ? { options } : {}),
      ...(typeof item['multi'] === 'boolean' ? { multi: item['multi'] } : {}),
      ...(typeof item['header'] === 'string' ? { header: item['header'] } : {}),
    });
  }
  return parsed.length > 0 ? parsed : undefined;
}

/**
 * A `permission_request` line, in core's own NDJSON convention:
 *
 *   {"type":"permission_request","id":"..","kind":"permission","title":"..",
 *    "options":[{"id":"..","label":"..","kind":"allow_once"}],
 *    "tool":"Bash","command":"rm -rf /","behaviour":"turn-ending"}
 *
 * The harness owns its own field names in reality; this is the shape a CLI adapter
 * maps them to before handing over the draft.
 */
export function draftFromLine(payload: Record<string, unknown>): AttentionRequestDraft {
  const rawOptions = Array.isArray(payload['options']) ? payload['options'] : [];
  const options: AttentionOption[] = rawOptions.filter(isRecord).map((option, index) => {
    return {
      id: String(option['id'] ?? `opt_${index}`),
      label: String(option['label'] ?? option['id'] ?? `option ${index}`),
      kind: toAttentionOptionKind(option['kind']),
      severity: option['severity'] === 'dangerous' ? 'dangerous' : 'normal',
      ...(typeof option['detail'] === 'string' ? { detail: option['detail'] } : {}),
    };
  });

  const kindValue = String(payload['kind'] ?? 'permission');
  const kind = (
    (ATTENTION_KINDS as readonly string[]).includes(kindValue) ? kindValue : 'permission'
  ) as AttentionRequestDraft['kind'];

  const questions = parseQuestions(payload['questions']);
  const detail = typeof payload['detail'] === 'string' ? payload['detail'] : undefined;
  return {
    ...(typeof payload['id'] === 'string' ? { id: payload['id'] } : {}),
    kind,
    ...(payload['behaviour'] === 'turn-ending' || payload['behaviour'] === 'blocking'
      ? { behaviour: payload['behaviour'] }
      : {}),
    ...(questions !== undefined ? { questions } : {}),
    title: String(payload['title'] ?? 'The agent needs you'),
    ...(detail !== undefined ? { detail } : {}),
    ...(options.length > 0 ? { options } : {}),
    canDefer: payload['canDefer'] === true,
    meta: {
      ...(typeof payload['tool'] === 'string' ? { tool: payload['tool'] } : {}),
      ...(typeof payload['command'] === 'string' ? { command: payload['command'] } : {}),
      ...(typeof payload['path'] === 'string' ? { path: payload['path'] } : {}),
    },
    native: payload,
  };
}

// --- mapping ----------------------------------------------------------------

export interface CompileRulesTurnOptions {
  attention: RunOptions['attention'];
  cwd?: string;
  resume?: string;
}

/**
 * Compile one spec's rules with its declared framing, attention mode, and
 * side-band hooks.
 *
 * Every exec path (one-shot `run`, long-lived session `send`, and offline
 * `replayMapLine`) goes through this single wiring function so format and
 * side-band behavior cannot drift between them.
 */
export function compileRulesForSpec(
  spec: ExecAdapterSpec,
  turn: CompileRulesTurnOptions,
): (line: string, reply?: (data: string) => void) => Promise<AgentEvent[]> {
  return compileRules(spec.rules, {
    format: spec.streamFormat ?? 'ndjson',
    structured: spec.attention?.structured === true,
    attention: turn.attention,
    ...(turn.cwd !== undefined ? { cwd: turn.cwd } : {}),
    ...(turn.resume !== undefined ? { resume: turn.resume } : {}),
    ...(spec.commands !== undefined ? { commands: spec.commands } : {}),
    ...(spec.mcp !== undefined ? { mcp: spec.mcp } : {}),
    ...(spec.usage !== undefined ? { usage: spec.usage } : {}),
    ...(spec.quota !== undefined ? { quota: spec.quota } : {}),
    ...(spec.control !== undefined ? { control: spec.control } : {}),
    ...(spec.tools !== undefined ? { tools: spec.tools } : {}),
  });
}

/** Build the per-line mapper. Pure: no process, no filesystem, replayable. */
export function compileRules(
  rules: StreamRule[],
  opts: {
    format: 'ndjson' | 'text';
    structured: boolean;
    attention: RunOptions['attention'];
    cwd?: string;
    resume?: string;
    /** A line that advertises the command catalogue, when the harness has one. */
    commands?: (line: Line) => Command[] | undefined;
    /** Side-band MCP statuses riding on an init/status line. */
    mcp?: (line: Line) => McpServerStatus[] | undefined;
    /**
     * Live token telemetry riding on a line that already means something else.
     *
     * A line yields exactly one primary event, so a harness that reports its
     * context window on every assistant frame has nowhere to put it in `rules`
     * without losing the text or the tool call beside it. This is the same
     * side-band channel `commands` and `mcp` use: the reading is emitted as its
     * own `usage` event, whatever rule consumed the line.
     */
    usage?: (line: Line) => Usage | undefined;
    /**
     * Billing/quota windows riding on a line that already means something else
     * (token context is `usage`; this is the provider's usage LIMITS — a short
     * rolling window, a weekly cap, a monthly allowance).
     *
     * Same side-band channel as `usage`: each returned window is emitted as its
     * own `quota` event. A provider reporting several windows at once needs
     * no primary rule of its own, so the line keeps whatever primary (or `drop`)
     * it had and the windows ride along.
     */
    quota?: (line: Line) => QuotaWindow[] | undefined;
    /**
     * A harness-native ask channel (a control frame on stdout). The vendor
     * vocabulary lives in the spec; this layer only knows a frame may be an ask.
     */
    control?: ControlSpec;
    /** Canonical tool-activity mapping supplied by the adapter spec. */
    tools?: ToolNormalizerSpec;
  },
): (line: string, reply?: (data: string) => void) => Promise<AgentEvent[]> {
  const state = { sessionId: opts.resume, cwd: opts.cwd, announced: false };

  /**
   * Side-band facts ride on the SAME line as other facts (an init line carries
   * the session id, `slash_commands`, and `mcp_servers`; an assistant line
   * carries text AND this request's token count), so they emit alongside the
   * rule's primary event instead of competing with it in `rules`.
   *
   * They are line-shaped, not rule-shaped: a fact is reported whether or not a
   * rule consumed the line, which is why they are appended to the `raw` fallback
   * too. Otherwise a harness's telemetry would vanish on exactly the frames we
   * have not mapped yet.
   */
  const sidebandEvents = (payload: Line): AgentEvent[] => {
    const out: AgentEvent[] = [];
    if (opts.commands) {
      const found = opts.commands(payload);
      if (found) out.push({ type: 'commands', commands: validCommands(found) });
    }
    if (opts.mcp) {
      const servers = opts.mcp(payload);
      if (servers) out.push({ type: 'mcp.servers', servers });
    }
    if (opts.usage) {
      const reading = opts.usage(payload);
      if (reading !== undefined) out.push({ type: 'usage', ...reading });
    }
    if (opts.quota) {
      const windows = opts.quota(payload);
      if (windows) for (const window of windows) out.push({ type: 'quota', ...window });
    }
    return out;
  };

  /**
   * Route one ask through the caller and write the answer back down the pipe.
   *
   * The router already published the request, so this returns no events — the
   * request reaches consumers by that path, not by this one.
   */
  const settle = async (
    draft: AttentionRequestDraft,
    encode: (outcome: AttentionOutcome) => unknown,
    reply: (data: string) => void,
  ): Promise<AgentEvent[]> => {
    const onRequest = opts.structured && opts.attention.canAsk ? opts.attention.onRequest : undefined;
    const outcome: AttentionOutcome = onRequest
      ? await onRequest(draft)
      : // Nobody is reading. Answer with the harness's own fallback so the turn
        // never hangs on a reply we will not send (ch. 9 §9.3).
        { type: opts.attention.onNoAnswer === 'allow_once' ? 'approved' : 'rejected' };
    reply(JSON.stringify(encode(outcome)));
    return [];
  };

  return async (line, reply = () => {}) => {
    if (opts.format === 'text') {
      return line.trim() ? [{ type: 'text.delta', text: line }] : [];
    }

    let payload: unknown;
    try {
      payload = JSON.parse(line);
    } catch {
      return [{ type: 'raw', transport: 'exec', payload: line }];
    }
    if (!isRecord(payload)) return [{ type: 'raw', transport: 'exec', payload }];

    // The ask channel. An adapter that cannot ask must not pretend: C11 says the
    // line becomes `raw` rather than an undeliverable request.
    if (payload['type'] === 'permission_request' || payload['type'] === 'attention_request') {
      if (!opts.structured || !opts.attention.canAsk || !opts.attention.onRequest) {
        return [{ type: 'raw', transport: 'exec', payload }];
      }
      const draft = draftFromLine(payload);
      return settle(
        draft,
        (outcome) => ({ type: 'permission_response', id: draft.id ?? null, outcome }),
        reply,
      );
    }

    // A harness-native ask, recognised by the spec (a control frame).
    // Its vocabulary is the harness's own, so the draft AND the reply come from
    // the spec — this layer only routes the answer back down the same pipe.
    const native = opts.control?.ask(payload);
    if (native && opts.control) {
      const encoder = opts.control;
      return settle(native, (outcome) => encoder.reply(native, outcome), reply);
    }
    if (opts.control?.ack?.(payload)) return [];

    for (const rule of rules) {
      if (rule.when && !rule.when(payload)) continue;
      // A dropped line has no primary event, but its side-band facts (a quota
      // window, say) are not noise: emit them on their own.
      if (rule.event === 'drop') return sidebandEvents(payload);
      if (rule.event === 'permission.request') {
        return opts.structured ? [] : [{ type: 'raw', transport: 'exec', payload }];
      }

      const event: Record<string, unknown> = { type: rule.event };
      for (const [field, read] of Object.entries(rule.set ?? {})) {
        if (!isSafeMappedFieldName(field)) continue;
        const value = read(payload);
        if (value === undefined) continue;
        if (field.includes('.')) assignNested(event, field, value);
        else defineMappedValue(event, field, value);
      }

      if (event['type'] === 'session.started') {
        // A mapper serves ONE turn, and a turn starts one session. A harness that
        // repeats its init line per step must not read as
        // several sessions starting.
        if (state.announced) return sidebandEvents(payload);
        state.announced = true;
        const id = event['sessionId'];
        if (typeof id === 'string' && id) state.sessionId = id;
        else event['sessionId'] = state.sessionId ?? state.cwd ?? 'unknown';
        if (event['cwd'] === undefined) event['cwd'] = state.cwd;
      }
      const eventType = event['type'];
      if (typeof eventType !== 'string' || !(AGENT_EVENT_TYPES as readonly string[]).includes(eventType)) {
        return [{ type: 'raw', transport: 'exec', payload }, ...sidebandEvents(payload)];
      }
      const normalized = normalizeToolEvent(event as AgentEvent, opts.tools);
      return [normalized, ...sidebandEvents(payload)];
    }

    // Never drop, never crash.
    return [{ type: 'raw', transport: 'exec', payload }, ...sidebandEvents(payload)];
  };
}

const unsafeMappingSegments: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);

/** Reject only path segments that address inherited object machinery. */
function isSafeMappedFieldName(field: string): boolean {
  return field.split('.').every((part) => !unsafeMappingSegments.has(part));
}

function defineMappedValue(target: Record<string, unknown>, field: string, value: unknown): void {
  // defineProperty avoids the legacy __proto__ setter; validity was checked on
  // the complete path before any adapter-supplied field reader was evaluated.
  Object.defineProperty(target, field, { value, enumerable: true, configurable: true, writable: true });
}

/** `usage.inputTokens` -> `{ usage: { inputTokens } }`, sharing prefixes. */
function assignNested(target: Record<string, unknown>, field: string, value: unknown): void {
  if (!isSafeMappedFieldName(field)) return;
  const parts = field.split('.');
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    const next = Object.hasOwn(cursor, part) ? cursor[part] : undefined;
    if (isRecord(next)) cursor = next;
    else {
      const created: Record<string, unknown> = {};
      defineMappedValue(cursor, part, created);
      cursor = created;
    }
  }
  const last = parts[parts.length - 1];
  if (last !== undefined) defineMappedValue(cursor, last, value);
}
