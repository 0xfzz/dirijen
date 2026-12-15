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
  AgentEventType,
  AttentionKind,
  AttentionOutcome,
  AttentionRequestDraft,
  AuthMode,
  AuthState,
  Capabilities,
  Command,
  EffortLevel,
  McpServerStatus,
  Model,
  NativeHistoryPage,
  NativeHistoryRequest,
  NativeSessionInfo,
  QuotaWindow,
  Usage,
} from '@dirijen/core/adapter';

/** A line/payload as parsed from the harness. Deliberately `unknown`-ish: it is untrusted JSON. */
export type Line = Record<string, unknown>;

export type ProbeAuthSpec =
  | { kind: 'none' }
  | { kind: 'env'; name?: string; names?: readonly string[]; mode?: AuthMode }
  | {
      kind: 'file';
      path: string;
      configDirEnv?: string;
      nonEmptyJson?: boolean;
      mode?: AuthMode;
    }
  | {
      kind: 'command';
      args: readonly string[];
      timeoutMs?: number;
      parse: (result: { stdout: string; stderr: string; exitCode: number }) => AuthState | null;
    }
  | { kind: 'anyOf'; checks: readonly ProbeAuthSpec[] };

export interface ProbeSpec {
  /** A bare command name (resolved on PATH) or a path. */
  binary: string;
  /** How to read a version, e.g. `{ args: ['--version'], regex: /(\d+\.\d+\.\d+)/ }`. */
  version?: { args: string[]; regex: RegExp };
  auth?: ProbeAuthSpec;
}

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

export interface PermissionsSpec {
  /**
   * The launch flag that carries the mode (`--sandbox`, `--permission-mode`).
   *
   * Optional, because a wrapper whose protocol delivers a mode change in-band
   * declares only the map. An EXEC spec that omits it describes modes it cannot
   * deliver, which is why `capabilitiesFor` keys `modes` off the flag, not off
   * the map.
   */
  flag?: string;
  /** Our canonical mode id -> the harness's own value. */
  modes: Record<string, string>;
}

// --- models -----------------------------------------------------------------

export interface ModelListSpec {
  args: string[];
  /** Parse the command's stdout. Return `[]` when it cannot be read. */
  parse: (stdout: string) => Model[];
  timeoutMs?: number;
}

/**
 * How a harness's models are listed. A wrapper whose protocol reports models
 * in-band extends this with its own fields.
 */
export interface ModelsSpec {
  list?: ModelListSpec;
  /**
   * A catalogue the harness documents but cannot enumerate: no command prints its
   * models, so the wrapper states them here. `list` wins when both are given.
   *
   * This exists because a harness may accept a fixed set of aliases and publish
   * them only as help prose. Stating them is honest; inventing a command to
   * scrape would not be. Keep them honest with a test against the harness's own
   * `--help`, so a rename fails the suite instead of silently emptying the
   * picker.
   */
  known?: Model[];
}

/**
 * How the harness authenticates itself.
 *
 * Nothing is parsed: a login flow is interactive or prints its own result, so
 * the only honest report is the process's exit code plus its output. The caller
 * re-probes afterwards, because "login printed OK" is not the same fact as
 * "credentials now exist".
 */
export interface LoginSpec {
  argv: string[];
}

// --- attention --------------------------------------------------------------

export interface AttentionSpec {
  /** Can this harness deliver a request *now*? */
  structured: boolean;
  kinds?: AttentionKind[];
  persistence?: 'none' | 'session' | 'project' | 'global';
  policyBinding?: boolean;
  policyIntercept?: boolean;
  /** Required when `structured` is false: what to do with no answer. Never hang. */
  onNoAnswer?: 'deny' | 'cancel' | 'defer' | 'allow_once';
}

/** The compliance footer — mandatory on every adapter. */
export interface AuthSpec {
  allowed: AuthMode[];
  orchestratorConsumerOAuth: 'allowed' | 'discouraged' | 'prohibited';
  requiresUnmodifiedBinary: boolean;
}

export interface BaseSpec {
  id: string;
  name: string;
  description?: string;
  homepage?: string;
  tier?: 'T0' | 'T1' | 'T2';
  capabilities?: Partial<Capabilities>;
  auth: AuthSpec;
  attention?: AttentionSpec;
  probe: ProbeSpec;
  permissions?: PermissionsSpec;
  /**
   * The thinking/effort levels this harness statically offers, in its own
   * vocabulary. Declare them only when they are a fixed set (a launch flag's
   * documented values): per-model levels are learned at session setup from
   * the thought config option and override this list, so stating a guess
   * here would be validated against — and would lie about — the wrong set.
   */
  effortLevels?: EffortLevel[];
  models?: ModelsSpec;
  /** How the harness authenticates itself, when it can. */
  login?: LoginSpec;
  /**
   * The sessions the harness already has, from its own store, so a client can offer
   * to import one. Omit: the adapter reports `importable: false`.
   *
   * On BaseSpec, not on the exec spec: where a harness keeps its sessions is a
   * property of the HARNESS, not of the transport that drives it. Declaring it only
   * for exec specs made it undeclarable for every ACP wrapper — the excess-property
   * check rejected the field, the builder had nothing to wire, and `importable`
   * stayed false with no way to tell a missing implementation from a lost one.
   */
  nativeHistory?: (opts: NativeHistoryRequest) => Promise<NativeHistoryPage>;
  nativeSessions?: (opts: { cwd?: string; env?: Record<string, string> }) => Promise<NativeSessionInfo[]>;
  /** Configured MCP servers discoverable for `cwd` before/outside live turns. */
  mcpServers?: (opts: { cwd?: string; env?: Record<string, string> }) => Promise<McpServerStatus[]>;
  /** Offline-discoverable slash commands and skills for `cwd` before/outside live turns. */
  listCommands?: (opts: { cwd?: string; env?: Record<string, string> }) => Promise<Command[]>;
}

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
  /** The frame that asks the harness to stop its running turn. Omit: interrupt is not possible. */
  interruptFrame?(requestId: string): unknown;
  /** The frame that changes the model for future turns. Omit: a model change reopens the session. */
  setModelFrame?(requestId: string, model: string): unknown;
  /** The frame that changes the autonomy mode for future turns. Omit: a mode change reopens the session. */
  setModeFrame?(requestId: string, mode: string): unknown;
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

export type { AttentionKind, AttentionRequestDraft };

/** Any exec spec accepted by `defineExecAdapter`. */
export type AdapterSpec = ExecAdapterSpec;
