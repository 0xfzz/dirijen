/** The stdio attention convention and the line -> event rule engine. Pure and replayable. */
import type { AttentionRequestDraft, RunOptions } from '../../contract/adapter.ts';
import type { ControlSpec, Line, StreamRule } from '../../contract/adapter-spec.ts';
import {
  ATTENTION_KINDS,
  type AttentionOption,
  type AttentionOptionKind,
  type AttentionOutcome,
  type Question,
} from '../../contract/attention.ts';
import type { Command } from '../../contract/commands.ts';
import { validCommands } from '../../contract/commands.ts';
import type { AgentEvent } from '../../contract/events.ts';
import { isRecord } from '../../data/get.ts';

export const ATTENTION_OPTION_KINDS: readonly AttentionOptionKind[] = [
  'allow_once',
  'allow_always',
  'reject_once',
  'reject_always',
  'other',
];

export const isObject = isRecord;

function parseQuestions(raw: unknown): Question[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parsed: Question[] = [];
  for (const [index, item] of raw.entries()) {
    if (!isRecord(item)) continue;
    const rawOptions = Array.isArray(item.options) ? item.options : undefined;
    const options = rawOptions?.filter(isRecord).map((opt, optIdx) => ({
      id: String(opt.id ?? `opt_${optIdx}`),
      label: String(opt.label ?? opt.id ?? `option ${optIdx}`),
      ...(typeof opt.detail === 'string' ? { detail: opt.detail } : {}),
    }));
    parsed.push({
      id: typeof item.id === 'string' ? item.id : `q_${index}`,
      prompt: String(item.prompt ?? ''),
      ...(options && options.length > 0 ? { options } : {}),
      ...(typeof item.multi === 'boolean' ? { multi: item.multi } : {}),
      ...(typeof item.header === 'string' ? { header: item.header } : {}),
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
  const rawOptions = Array.isArray(payload.options) ? payload.options : [];
  const options: AttentionOption[] = rawOptions.filter(isObject).map((option, index) => {
    const kind = String(option.kind ?? 'other') as AttentionOptionKind;
    return {
      id: String(option.id ?? `opt_${index}`),
      label: String(option.label ?? option.id ?? `option ${index}`),
      kind: ATTENTION_OPTION_KINDS.includes(kind) ? kind : 'other',
      severity: option.severity === 'dangerous' ? 'dangerous' : 'normal',
      detail: typeof option.detail === 'string' ? option.detail : undefined,
    };
  });

  const kindValue = String(payload.kind ?? 'permission');
  const kind = (
    (ATTENTION_KINDS as readonly string[]).includes(kindValue) ? kindValue : 'permission'
  ) as AttentionRequestDraft['kind'];

  return {
    id: typeof payload.id === 'string' ? payload.id : undefined,
    kind,
    behaviour:
      payload.behaviour === 'turn-ending'
        ? 'turn-ending'
        : payload.behaviour === 'blocking'
          ? 'blocking'
          : undefined,
    questions: parseQuestions(payload.questions),
    title: String(payload.title ?? 'The agent needs you'),
    detail: typeof payload.detail === 'string' ? payload.detail : undefined,
    options: options.length > 0 ? options : undefined,
    canDefer: payload.canDefer === true,
    meta: {
      tool: typeof payload.tool === 'string' ? payload.tool : undefined,
      command: typeof payload.command === 'string' ? payload.command : undefined,
      path: typeof payload.path === 'string' ? payload.path : undefined,
    },
    native: payload,
  };
}

// --- mapping ----------------------------------------------------------------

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
    /**
     * A harness-native ask channel (a control frame on stdout). The vendor
     * vocabulary lives in the spec; this layer only knows a frame may be an ask.
     */
    control?: ControlSpec;
  },
): (line: string, reply?: (data: string) => void) => Promise<AgentEvent[]> {
  const state = { sessionId: opts.resume, cwd: opts.cwd, announced: false };

  /**
   * The catalogue rides on the SAME line as other facts (an init line
   * carries the session id and `slash_commands`), so it is emitted alongside the
   * rule's own event rather than competing with it — `rules` is first-match-wins,
   * and a second rule for one line would be unreachable.
   */
  const advertised = (payload: Line): AgentEvent[] => {
    if (!opts.commands) return [];
    const found = opts.commands(payload);
    if (!found) return [];
    return [{ type: 'commands', commands: validCommands(found) }];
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
    if (!isObject(payload)) return [{ type: 'raw', transport: 'exec', payload }];

    // The ask channel. An adapter that cannot ask must not pretend: C11 says the
    // line becomes `raw` rather than an undeliverable request.
    if (payload.type === 'permission_request' || payload.type === 'attention_request') {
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
      if (rule.event === 'drop') return [];
      if (rule.event === 'permission.request') {
        return opts.structured ? [] : [{ type: 'raw', transport: 'exec', payload }];
      }

      const event: Record<string, unknown> = { type: rule.event };
      for (const [field, read] of Object.entries(rule.set ?? {})) {
        const value = read(payload);
        if (value === undefined) continue;
        if (field.includes('.')) assignNested(event, field, value);
        else event[field] = value;
      }

      if (event.type === 'session.started') {
        // A mapper serves ONE turn, and a turn starts one session. A harness that
        // repeats its init line per step must not read as
        // several sessions starting.
        if (state.announced) return advertised(payload);
        state.announced = true;
        const id = event.sessionId;
        if (typeof id === 'string' && id) state.sessionId = id;
        else event.sessionId = state.sessionId ?? state.cwd ?? 'unknown';
        if (event.cwd === undefined) event.cwd = state.cwd;
      }
      return [event as unknown as AgentEvent, ...advertised(payload)];
    }

    // Never drop, never crash.
    return [{ type: 'raw', transport: 'exec', payload }];
  };
}

/** `usage.inputTokens` -> `{ usage: { inputTokens } }`, sharing prefixes. */
function assignNested(target: Record<string, unknown>, field: string, value: unknown): void {
  const parts = field.split('.');
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    const next = cursor[part];
    if (isObject(next)) cursor = next;
    else {
      const created: Record<string, unknown> = {};
      cursor[part] = created;
      cursor = created;
    }
  }
  cursor[parts[parts.length - 1] as string] = value;
}
