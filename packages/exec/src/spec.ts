/**
 * The adapter *spec* — TypeScript, not a DSL (replaces the old TOML manifest).
 *
 * A spec is plain data with **functions** where the old manifest had jq-lite path
 * strings (`.usage.input_tokens`). That is the whole point of the switch: reading a
 * field is `(line) => line.usage.input_tokens`, so it is type-checked, debuggable,
 * testable, and needs no second language, parser or path engine.
 *
 * Wrapper authors build specs using `@dirijen/exec` (`defineExecAdapter`), or bring
 * their own protocol builder (such as `@dirijen/acp`) and extend `BaseSpec`.
 */
import type {
  AttentionKind,
  AttentionRequestDraft,
  AttentionSpec,
  AuthSpec,
  BaseSpec,
  Line,
  LoginSpec,
  ModelListSpec,
  ModelsSpec,
  PermissionsSpec,
  ProbeAuthSpec,
  ProbeSpec,
  ToolNormalizerSpec,
} from '@dirijen/harness-kit';
import type { AgentEventType, Command, McpServerStatus, QuotaWindow, Usage } from '@dirijen/protocol/adapter';

export type {
  AttentionKind,
  AttentionRequestDraft,
  AttentionSpec,
  AuthSpec,
  BaseSpec,
  Line,
  LoginSpec,
  ModelListSpec,
  ModelsSpec,
  PermissionsSpec,
  ProbeAuthSpec,
  ProbeSpec,
  ToolNormalizerSpec,
};

/** A launch flag: `--flag value`, a bare literal, repeated per element, or stdin. */
export interface ArgSpec {
  flag?: string;
  /** A literal to emit instead of the caller's value (a subcommand, say). */
  value?: string;
  /** Repeat the flag once per array element. */
  repeat?: boolean;
  /** `stdin` means the prompt is piped, not passed as an argument. */
  via?: 'stdin';
  /** How to encode the payload when `via: 'stdin'`. Default `text`. */
  format?: 'text' | 'json';
  /**
   * Emit the flag ALONE — it takes no value.
   *
   * Needed for harnesses whose branch switch is an on/off flag that only means
   * something next to a resume: `tool --resume <id> --fork`. Passing the id to
   * the switch itself (which is what `{ flag: '--fork' }` does) hands it to the
   * *prompt*, and the fork silently never happens.
   *
   * A `bare` fork reuses `launch.resume` for the id, so the two flags stay one
   * intent. Every other `bare` spec emits nothing and is a spec bug.
   */
  bare?: boolean;
  /**
   * Write the payload to a temp file and pass its PATH instead of the value.
   *
   * Some CLIs take a schema or config as a file path, not inline JSON, and a
   * JSON document passed as text there fails every turn. Staging it also keeps
   * the payload out of `ps`, which matters for an MCP config (it carries env
   * secrets).
   */
  file?: 'json';
}

export interface LaunchSpec {
  /** Base argv. Element 0 SHOULD be a bare command name. */
  argv: string[];
  prompt?: ArgSpec;
  cwd?: ArgSpec;
  model?: ArgSpec;
  addDir?: ArgSpec;
  resume?: ArgSpec;
  /** Branch from a native id instead of continuing it (`--fork`). */
  fork?: ArgSpec;
  permissionMode?: ArgSpec;
  /**
   * The harness's own MCP config. The value is a JSON document
   * (`{"mcpServers":{…}}`), because every CLI that takes one inline takes JSON
   * and we hold the servers as data, not as a file to write.
   */
  mcpConfig?: ArgSpec;
  /** Files/images for the turn. `repeat` for CLIs that take one flag per file. */
  attach?: ArgSpec;
  /** A JSON Schema the final message must satisfy. Value is the schema as JSON. */
  outputSchema?: ArgSpec;
  /** A reasoning/effort level, in the harness's own vocabulary. */
  effort?: ArgSpec;
  /**
   * Raw argv that opens the interactive channel, appended only when the caller
   * can actually answer a request.
   *
   * Some harnesses strip their interactive tools from a headless session unless a
   * flag proves a consumer is present. Passing it with nobody reading makes the
   * model ask into the void and collect a refusal, so it rides on an interactive
   * caller (ch. 9 §9.3). A plain token list, because
   * these flags take fixed values the CLI spells, not the caller's.
   */
  interactive?: string[];
  /** Extra argv appended verbatim. */
  extra?: string[];
}

/**
 * One mapping rule. **First match wins**, so put narrow rules first.
 *
 *   { event: 'text.delta', when: (l) => l.type === 'message', set: { text: (l) => l.text } }
 *
 * `set` values return `undefined` to skip the field. A dotted key (`'usage.inputTokens'`)
 * builds a nested object.
 */
export interface StreamRule {
  event: AgentEventType | 'drop';
  when?: (line: Line) => boolean;
  set?: Record<string, (line: Line) => unknown>;
}

// --- attention --------------------------------------------------------------

import type { AttentionOutcome } from '@dirijen/protocol/adapter';

/**
 * An interactive control channel riding on the transcript's own pipes.
 *
 * Some headless CLIs carry asks as frames on stdout and read our answers as
 * frames on stdin. The vendor vocabulary stays in the wrapper's spec: the
 * transport only knows that a frame may be an ask, that our answer is a frame,
 * and that some frames are acks.
 */
export interface ControlSpec {
  /** A harness-native ask frame -> a draft, or `null` when it is not an ask. */
  ask: (frame: Line) => AttentionRequestDraft | null;
  /** Our answer, in the harness's own reply shape. */
  reply: (draft: AttentionRequestDraft, outcome: AttentionOutcome) => unknown;
  /** Bookkeeping we recognize and drop instead of rendering as `raw`. */
  ack?: (frame: Line) => boolean;
}

/**
 * A harness that keeps ONE process across turns, fed by frames on stdin.
 *
 * Declaring this makes the spec long-lived: core opens the process once, writes one
 * turn frame per prompt, reads until that turn ends, and keeps the process for the
 * next one. Omit it for a process per turn.
 *
 * Every control frame is the harness's own shape. The transport only writes it, and
 * for the operations that have a reply, waits for `response` to recognise the answer.
 */
export interface ExecSessionSpec {
  /** One stdin frame that starts a turn with this prompt. */
  turnFrame(prompt: string): unknown;
  /** The prompt that makes the harness compact. Omit: no compaction between turns. */
  compactPrompt?: string;
  /** The frame that asks the harness to stop its running turn. Omit: interrupt is not possible. */
  interruptFrame?(requestId: string): unknown;
  /** The frame that changes the model for future turns. Omit: a model change reopens the session. */
  setModelFrame?(requestId: string, model: string): unknown;
  /** The frame that changes the autonomy mode for future turns. Omit: a mode change reopens the session. */
  setModeFrame?(requestId: string, mode: string): unknown;
  /** The frame that stops one background task by id. Omit: stopTask is unavailable. */
  stopTaskFrame?(requestId: string, taskId: string): unknown;
  /**
   * Is `line` the harness's answer to request `requestId`?
   *
   * `true` = answered and accepted, `false` = answered and refused, `null` = not
   * the answer. Without this, an operation is sent and not awaited.
   */
  response?(line: Line, requestId: string): boolean | null;
}

/** A harness that prints one JSON object per line and reads the prompt on stdin. */
export interface ExecAdapterSpec extends BaseSpec {
  launch: LaunchSpec;
  /** The mapping rules, in order. This is the part that used to be `stream.map`. */
  rules: StreamRule[];
  /** Override the control-request reply timeout (ms). Default 10000. */
  controlTimeoutMs?: number;
  /**
   * Encode the prompt as a stdin frame, when the prompt goes over
   * `launch.prompt.via: 'stdin'` and `format: 'json'`.
   *
   * A control channel needs the prompt on the SAME pipe as the answers, and each
   * harness frames it its own way.
   */
  promptFrame?: (prompt: string) => unknown;
  /** The interactive control channel, when the harness has one. */
  control?: ControlSpec;
  /** `ndjson` (default) reads one JSON per line; `text` treats each line as raw. */
  streamFormat?: 'ndjson' | 'text';
  /**
   * Keep ONE process across turns, with frames on stdin. Omit for a process per turn.
   * See {@link ExecSessionSpec}.
   */
  session?: ExecSessionSpec;
  /**
   * A line that ADVERTISES a command catalogue, as a complete replacement list.
   *
   * Separate from `rules` on purpose: the same line often carries both the
   * session id and the commands (an init line often does), and `rules` is
   * first-match-wins, so folding commands into a rule would have swallowed one
   * or the other.
   */
  commands?: (line: Line) => Command[] | undefined;
  /** Side-band MCP status snapshot embedded in a status/init line. */
  mcp?: (line: Line) => McpServerStatus[] | undefined;
  /**
   * Live token telemetry embedded in a line that already means something else.
   *
   * The context meter is a LIVENESS feature: a reading that only lands when the
   * turn ends tells the user nothing while a long multi-step turn is filling the
   * window. Declare here which line carries this request's prompt size (and, if
   * the harness reports it separately, the model's window size), and the reading
   * streams as its own `usage` event without stealing the line's primary event.
   *
   * Return `undefined` for lines that carry no reading, and omit unreported
   * fields rather than sending zeros: a zero is a measurement, `undefined` is
   * "not reported", and core merges the latter as a no-op.
   */
  usage?: (line: Line) => Usage | undefined;
  /**
   * Billing/quota windows embedded in a line that already means something else
   * (or in a line that means nothing else at all).
   *
   * Same side-band channel as `usage`: each returned window is emitted as its
   * own `quota` event alongside the line's primary event, so a provider
   * that reports several windows at once (a short rolling window and a weekly
   * cap, say) needs no primary rule of its own. Return `undefined` for lines
   * carrying no window reading. `resetsAt` is epoch milliseconds.
   */
  quota?: (line: Line) => QuotaWindow[] | undefined;
}

/** Any exec spec accepted by `defineExecAdapter`. */
export type AdapterSpec = ExecAdapterSpec;
