/**
 * Pure CLI/agent command descriptors and dispatch rules.
 *
 * One declarative descriptor per command (`{ name, help, options, needsAdapters,
 * readOnly? }`) drives argument parsing, generated help text, command dispatch,
 * and read-only adapter policy. `commands.ts` and `agent.ts` attach each
 * descriptor's `run` handler; parser/help helpers accept any descriptor list so
 * adding a command or option does not require touching a parallel table.
 *
 * No host/OS imports: formal DIRECT models and parser tests import this module.
 */
import { VIEW_KINDS } from './parsing.ts';

export interface OptionSpec {
  readonly name: string;
  readonly type: 'boolean' | 'string';
  /** Whether repeated values are meaningful (parser keeps all values in order). */
  readonly multiple?: boolean;
  /** Display placeholder for string options in generated help. */
  readonly value?: string;
  readonly description?: string;
  readonly choices?: readonly string[];
  readonly required?: boolean;
}

export interface HelpVariant {
  readonly usage: string;
  readonly summary?: string;
}

export interface CommandHelp {
  readonly summary: string;
  /** Usage after `dirijen `, e.g. `recall <query>` or `agent spawn`. */
  readonly usage: string;
  readonly variants?: readonly HelpVariant[];
  readonly details?: readonly string[];
  readonly showOptions?: boolean;
}

/** Minimal argument view needed for data-driven read-only policies. */
export interface ArgsView {
  readonly command: string;
  positional(index: number): string | undefined;
}

export type NeedsAdapters = boolean | ((args: ArgsView) => boolean);

export interface CommandSpec {
  readonly name: string;
  readonly help: CommandHelp;
  readonly options: readonly OptionSpec[];
  readonly needsAdapters: NeedsAdapters;
  /** True when the command (or its default read paths) uses the read-only runtime. */
  readonly readOnly?: boolean;
  readonly subcommands?: readonly CommandSpec[];
}

export interface CommandDescriptor<Run> extends CommandSpec {
  readonly run: Run;
}

const flag = (name: string, description: string): OptionSpec => ({
  name,
  type: 'boolean',
  description,
});

const text = (
  name: string,
  value: string,
  description: string,
  extra: Pick<OptionSpec, 'multiple' | 'choices'> = {},
): OptionSpec => ({
  name,
  type: 'string',
  value,
  description,
  ...(extra.multiple !== undefined ? { multiple: extra.multiple } : {}),
  ...(extra.choices !== undefined ? { choices: extra.choices } : {}),
});

const JSON_OPTION = flag('json', 'print machine-readable JSON');
const STATE_DIR_OPTION = text('state-dir', '<dir>', 'state directory');
const ADAPTER_OPTION = text('adapter', '<module>', 'adapter module (repeatable)', { multiple: true });
const POLICY_OPTION = text('policy', '<file>', 'policy rules file');
const CWD_OPTION = text('cwd', '<dir>', 'working directory');
const MODEL_OPTION = text('model', '<model>', 'model id or default');
const PERMISSION_OPTION = text('permission', '<mode>', 'permission mode');
const REFRESH_OPTION = flag('refresh', 'refresh model list');
const COMPACT_OPTION = flag('compact', 'compact transcript output');
const QUERY_OPTION = text('query', '<word>', 'transcript query');
const TAIL_OPTION = text('tail', '<n>', 'last N messages');
const MAX_CHARS_OPTION = text('max-chars', '<n>', 'maximum output characters');
const FORMAT_OPTION = text('format', 'text|markdown|json|digest', 'transcript format', {
  choices: ['text', 'markdown', 'json', 'digest'],
});
const VIEW_OPTION = text('view', 'full|brief|adaptive|transposed', 'session view kind', {
  choices: VIEW_KINDS,
});
const GREP_OPTION = text('grep', '<pattern>', 'regex pattern');
const LINES_OPTION = text('lines', '<a-b>', 'line or line range');
const CONTEXT_LINES_OPTION = text('context-lines', '<n>', 'context lines around a line range');
const CURSOR_OPTION = text('cursor', '<cursor>', 'view chunk cursor');
const VIEW_PAGING_OPTIONS = [CONTEXT_LINES_OPTION, CURSOR_OPTION] as const;
const MAX_TOKENS_OPTION = text('max-tokens', '<n>', 'token budget');
const LIMIT_OPTION = text('limit', '<n>', 'result/limit count');
const SNIPPETS_OPTION = text('snippets', '<n>', 'maximum snippets per hit');
const SESSION_OPTION = text('session', '<id>', 'session id');
const AGENT_OPTION = text('agent', '<id>', 'agent id');
const KIND_OPTION = text('kind', '<kind>', 'kind');
const TOOL_OPTION = text('tool', '<tool>', 'tool name');
const COMMAND_OPTION = text('command', '<command>', 'shell command');
const AFTER_SEQ_OPTION = text('after-seq', '<n>', 'events after sequence number');
const TYPES_OPTION = text('types', '<a,b>', 'comma-separated event types', { multiple: true });
const SUBJECT_OPTION = text('subject', '<id>', 'subject id');
const SUBJECTS_OPTION = text('subjects', '<a,b>', 'comma-separated subject ids', { multiple: true });
const MODE_OPTION = text('mode', 'all|any|quorum:N', 'wait mode');
const TIMEOUT_OPTION = text('timeout', '<s>', 'timeout in seconds');
const THREAD_OPTION = text('thread', '<id>', 'thread id');
const TO_OPTION = text('to', '<address|name|parent>', 'message recipient');
const OPTIONS_OPTION = text('options', '<a,b>', 'comma-separated options', { multiple: true });
const OPTION_OPTION = text('option', '<id>', 'selected option id');
const ANSWER_OPTION = text('answer', '<text>', 'free-form answer');
const DETAIL_OPTION = text('detail', '<text>', 'answer detail');
const WAIT_OPTION = flag('wait', 'wait for completion');
const NO_WAIT_OPTION = flag('no-wait', 'do not wait for completion');
const UNREAD_OPTION = flag('unread', 'only unread messages');
const NO_ACK_OPTION = flag('no-ack', 'do not acknowledge delivered messages');
const NO_WAKE_OPTION = flag('no-wake', 'do not wake the recipient');
const STEER_OPTION = flag('steer', 'steer a busy recipient');
const QUEUE_OPTION = flag('queue', 'queue for a busy recipient');
const IDEMPOTENCY_KEY_OPTION = text('idempotency-key', '<key>', 'idempotency key');
const META_OPTION = text('meta', '<json>', 'JSON object metadata');
const DATA_OPTION = text('data', '<json>', 'JSON object event data');
const ROOT_OPTION = text('root', '<id>', 'root id');
const PARENT_OPTION = text('parent', '<id>', 'parent participant id');
const ROLE_OPTION = text('role', '<role>', 'role label');
const NAME_OPTION = text('name', '<slug>', 'display name');
const VALUE_OPTION = text('value', '<json>', 'JSON value');
const CREATE_OPTION = flag('create', 'create if absent');
const EXPECTED_VERSION_OPTION = text('expected-version', '<n>', 'expected version for CAS');
const PREFIX_OPTION = text('prefix', '<p>', 'key prefix');
const RUN_KIND_OPTION = text('run-kind', '<kind>', 'run kind');
const STATE_OPTION = text('state', '<state>', 'run or participant state');
const TITLE_OPTION = text('title', '<t>', 'title');
const PROFILE_OPTION = text('profile', '<id>', 'catalog profile id');
const FOR_OPTION = text('for', '<caps>', 'comma-separated required capabilities', { multiple: true });
const EXCLUDE_OPTION = text('exclude', '<profiles>', 'comma-separated excluded profiles', {
  multiple: true,
});
const MAX_COST_OPTION = text('max-cost', '<tier>', 'maximum cost tier');
const MAX_CHILD_COST_OPTION = text('max-child-cost', '<tier>', 'maximum child cost tier');
const COST_OPTION = text('cost', '<tier>', 'cost tier');
const CAPABILITIES_OPTION = text('capabilities', '<a,b>', 'comma-separated capabilities', {
  multiple: true,
});
const GOOD_FOR_OPTION = text('good-for', '<text>', 'profile strengths');
const AVOID_FOR_OPTION = text('avoid-for', '<text>', 'profile weaknesses');
const EFFORT_OPTION = text('effort', '<level>', 'effort level');
const PRIORITY_OPTION = text('priority', '<n>', 'priority');
const SCOPE_OPTION = text(
  'scope',
  '<tier>',
  'catalog/state scope (default db; built-ins: db|user|workspace)',
);
const DISABLE_OPTION = flag('disable', 'save profile disabled');
const ALL_OPTION = flag('all', 'include unavailable profiles');
const DISCOVER_OPTION = flag('discover', 'discover adapter models');
const WORKSPACE_OPTION = text('workspace', 'shared|isolated|readonly', 'workspace mode');
const INCLUDE_DIRTY_OPTION = flag('include-dirty', 'include uncommitted changes');
const ALLOW_SPAWN_OPTION = flag('allow-spawn', 'grant child spawn scope');
const EXPLICIT_SETTLE_OPTION = flag('explicit-settle', 'require explicit settlement');
const WAKE_PARENT_OPTION = flag('wake-parent', 'wake parent on events');
const TASK_OPTION = text('task', '<brief>', 'task brief');
const TASK_STDIN_OPTION = flag('task-stdin', 'read task brief from stdin');
const DEFER_OPTION = flag('defer', 'defer the spawned participant');
const MAX_TURNS_OPTION = text('max-turns', '<n>', 'maximum turns per participant');
const MAX_CONCURRENT_OPTION = text('max-concurrent', '<n>', 'maximum concurrent participants');
const MAX_DEPTH_OPTION = text('max-depth', '<n>', 'maximum spawn depth');
const TURN_TIMEOUT_OPTION = text('turn-timeout', '<s>', 'turn timeout in seconds');
const BASE_REF_OPTION = text('base-ref', '<ref>', 'base git ref');
const FROM_PARTICIPANT_OPTION = text('from-participant', '<id>', 'source participant id/name');
const DEPENDS_ON_OPTION = text('depends-on', '<ids>', 'comma-separated dependency ids', {
  multiple: true,
});
const ON_DEP_FAILURE_OPTION = text('on-dep-failure', 'fail|cancel|run_anyway', 'dependency failure mode');
const INSPECT_OPTION = text('inspect', '<ids>', 'comma-separated participant ids to inspect', {
  multiple: true,
});
const OUTCOME_OPTION = text('outcome', 'succeeded|failed|blocked', 'report outcome');
const SUMMARY_OPTION = text('summary', '<result>', 'report summary');
const ARTIFACT_OPTION = text('artifact', '<name=path>', 'report artifact (repeatable)', { multiple: true });
const STRATEGY_OPTION = text('strategy', 'merge|patch|cherry-pick|discard', 'integration strategy');
const DRY_RUN_OPTION = flag('dry-run', 'plan without applying');
const KEEP_CONFLICT_OPTION = flag('keep-conflict', 'keep worktree on conflict');
const KEEP_WORKTREE_OPTION = flag('keep-worktree', 'keep worktree after integration');
const STAT_OPTION = flag('stat', 'show diff stat only');
const CASCADE_OPTION = flag('cascade', 'cancel descendants');
const REASON_OPTION = text('reason', '<text>', 'cancellation reason');
const IDLE_TTL_OPTION = text('idle-ttl', '<s>', 'daemon idle TTL in seconds');
const STATUS_OPTION = flag('status', 'show daemon status');
const STOP_OPTION = flag('stop', 'stop a running daemon');
const SKIP_HOOKS_OPTION = flag('skip-integration-hooks', 'integrate participant work without git hooks');
const TRUST_CODE_OPTION = flag('trust-local-code', "approve this repository's worktree config");

/** Merge option groups, keeping first occurrence of each name. */
export function mergeOptions(...groups: readonly (readonly OptionSpec[])[]): readonly OptionSpec[] {
  const byName = new Map<string, OptionSpec>();
  for (const group of groups) {
    for (const option of group) {
      if (!byName.has(option.name)) byName.set(option.name, option);
    }
  }
  return [...byName.values()];
}

const AGENT_COMMON_OPTIONS: readonly OptionSpec[] = [STATE_DIR_OPTION, ADAPTER_OPTION, JSON_OPTION];

const agentCommand = <Name extends string>(
  name: Name,
  usage: string,
  summary: string,
  specific: readonly OptionSpec[],
  help: Omit<CommandHelp, 'usage' | 'summary'> = {},
  extra: { readonly needsAdapters?: NeedsAdapters; readonly readOnly?: boolean } = {},
): CommandSpec & { readonly name: Name } => ({
  name,
  help: { usage, summary, ...help },
  options: mergeOptions(AGENT_COMMON_OPTIONS, specific),
  needsAdapters: extra.needsAdapters ?? false,
  ...(extra.readOnly !== undefined ? { readOnly: extra.readOnly } : {}),
});

export const AGENT_COMMAND_SPECS = [
  agentCommand('guide', 'agent guide', 'print role guidance', [ROLE_OPTION]),
  agentCommand(
    'run',
    'agent run [create|get|list|close]',
    'create, inspect, list, or close coordination runs',
    [
      CWD_OPTION,
      RUN_KIND_OPTION,
      KIND_OPTION,
      TITLE_OPTION,
      META_OPTION,
      ROOT_OPTION,
      STATE_OPTION,
      LIMIT_OPTION,
    ],
    {
      variants: [
        { usage: 'agent run create', summary: 'create a run' },
        { usage: 'agent run get [<rootId>]', summary: 'show a run' },
        { usage: 'agent run list', summary: 'list runs' },
        { usage: 'agent run close [<rootId>]', summary: 'close a run' },
      ],
    },
  ),
  agentCommand(
    'state',
    'agent state [get|put|cas|list|delete]',
    'read and write run state',
    [ROOT_OPTION, VALUE_OPTION, CREATE_OPTION, EXPECTED_VERSION_OPTION, PREFIX_OPTION, LIMIT_OPTION],
    {
      variants: [
        { usage: 'agent state get <key>' },
        { usage: 'agent state put <key> --value <json>' },
        { usage: 'agent state cas <key> --value <json>' },
        { usage: 'agent state list' },
        { usage: 'agent state delete <key>' },
      ],
    },
  ),
  agentCommand(
    'channel',
    'agent channel <post|read> <name> …',
    'post to or read from a coordination channel',
    [THREAD_OPTION, KIND_OPTION, META_OPTION, AFTER_SEQ_OPTION, WAIT_OPTION, TIMEOUT_OPTION, LIMIT_OPTION],
    {
      variants: [{ usage: 'agent channel post <name> "<text>"' }, { usage: 'agent channel read <name>' }],
    },
  ),
  agentCommand(
    'catalog',
    'agent catalog [set|remove]',
    'manage and recommend catalog profiles',
    [
      CWD_OPTION,
      MODEL_OPTION,
      COST_OPTION,
      CAPABILITIES_OPTION,
      GOOD_FOR_OPTION,
      AVOID_FOR_OPTION,
      EFFORT_OPTION,
      PERMISSION_OPTION,
      TITLE_OPTION,
      PRIORITY_OPTION,
      DISABLE_OPTION,
      SCOPE_OPTION,
      FOR_OPTION,
      EXCLUDE_OPTION,
      MAX_COST_OPTION,
      ALL_OPTION,
      DISCOVER_OPTION,
    ],
    {
      variants: [{ usage: 'agent catalog set <profileId>' }, { usage: 'agent catalog remove <profileId>' }],
    },
  ),
  agentCommand('spawn', 'agent spawn', 'spawn and optionally wait for a participant', [
    PROFILE_OPTION,
    FOR_OPTION,
    MODEL_OPTION,
    MAX_COST_OPTION,
    MAX_CHILD_COST_OPTION,
    ROLE_OPTION,
    NAME_OPTION,
    ROOT_OPTION,
    PARENT_OPTION,
    EFFORT_OPTION,
    PERMISSION_OPTION,
    WORKSPACE_OPTION,
    INCLUDE_DIRTY_OPTION,
    ALLOW_SPAWN_OPTION,
    EXPLICIT_SETTLE_OPTION,
    WAKE_PARENT_OPTION,
    CWD_OPTION,
    EXCLUDE_OPTION,
    IDEMPOTENCY_KEY_OPTION,
    META_OPTION,
    MAX_TURNS_OPTION,
    MAX_CONCURRENT_OPTION,
    MAX_DEPTH_OPTION,
    TURN_TIMEOUT_OPTION,
    BASE_REF_OPTION,
    FROM_PARTICIPANT_OPTION,
    DEPENDS_ON_OPTION,
    ON_DEP_FAILURE_OPTION,
    INSPECT_OPTION,
    DEFER_OPTION,
    TASK_OPTION,
    TASK_STDIN_OPTION,
    WAIT_OPTION,
    TIMEOUT_OPTION,
  ]),
  agentCommand('attach', 'agent attach [<sessionId>]', 'attach a session to a run', [
    ROLE_OPTION,
    NAME_OPTION,
    ROOT_OPTION,
    PARENT_OPTION,
    CWD_OPTION,
    EXPLICIT_SETTLE_OPTION,
  ]),
  agentCommand('cancel', 'agent cancel <participantId|name>', 'cancel a participant', [
    REASON_OPTION,
    CASCADE_OPTION,
  ]),
  agentCommand('progress', 'agent progress "<one-line>"', 'report one-line progress', []),
  agentCommand('report', 'agent report', 'report a participant outcome', [
    OUTCOME_OPTION,
    SUMMARY_OPTION,
    ARTIFACT_OPTION,
  ]),
  agentCommand('event', 'agent event emit <recipe.name>', 'append a coordination event', [
    DATA_OPTION,
    ROOT_OPTION,
    SUBJECT_OPTION,
  ]),
  agentCommand('events', 'agent events', 'read coordination events', [
    AFTER_SEQ_OPTION,
    ROOT_OPTION,
    TYPES_OPTION,
    SUBJECT_OPTION,
    LIMIT_OPTION,
  ]),
  agentCommand(
    'wait',
    'agent wait',
    'wait for coordination events',
    [
      AFTER_SEQ_OPTION,
      ROOT_OPTION,
      TYPES_OPTION,
      SUBJECT_OPTION,
      SUBJECTS_OPTION,
      MODE_OPTION,
      TIMEOUT_OPTION,
    ],
    { details: ['(always interrupts on any question/escalation in the run)'] },
  ),
  agentCommand('send', 'agent send <address|name> "<text>"', 'send a message', [
    TO_OPTION,
    KIND_OPTION,
    THREAD_OPTION,
    OPTIONS_OPTION,
    STEER_OPTION,
    QUEUE_OPTION,
    NO_WAKE_OPTION,
    IDEMPOTENCY_KEY_OPTION,
    META_OPTION,
  ]),
  agentCommand('ask', 'agent ask "<question>"', 'ask a question and optionally wait', [
    TO_OPTION,
    OPTIONS_OPTION,
    THREAD_OPTION,
    TIMEOUT_OPTION,
    NO_WAIT_OPTION,
  ]),
  agentCommand('reply', 'agent reply <messageId>', 'reply to a message or escalation', [
    ANSWER_OPTION,
    OPTION_OPTION,
    DETAIL_OPTION,
  ]),
  agentCommand('inbox', 'agent inbox', 'list or wait for inbox messages', [
    UNREAD_OPTION,
    NO_ACK_OPTION,
    THREAD_OPTION,
    LIMIT_OPTION,
    WAIT_OPTION,
    TIMEOUT_OPTION,
  ]),
  agentCommand('status', 'agent status [<participantId|name>]', 'show participants and pending asks', [
    ROOT_OPTION,
    ROLE_OPTION,
    STATE_OPTION,
  ]),
  agentCommand('diff', 'agent diff <participantId|name>', 'show a participant worktree diff', [STAT_OPTION]),
  agentCommand('integrate', 'agent integrate <participantId|name>', 'integrate a participant worktree', [
    STRATEGY_OPTION,
    DRY_RUN_OPTION,
    KEEP_CONFLICT_OPTION,
    KEEP_WORKTREE_OPTION,
  ]),
  agentCommand(
    'daemon',
    'agent daemon',
    'run, inspect, or stop the coordination daemon',
    [STATUS_OPTION, STOP_OPTION, IDLE_TTL_OPTION, SKIP_HOOKS_OPTION, TRUST_CODE_OPTION],
    {},
    { needsAdapters: true },
  ),
] as const satisfies readonly CommandSpec[];

export type AgentCommandName = (typeof AGENT_COMMAND_SPECS)[number]['name'];

export const AGENT_COMMAND_NAMES: readonly AgentCommandName[] = AGENT_COMMAND_SPECS.map((spec) => spec.name);

const AGENT_UNION_OPTIONS = mergeOptions(
  AGENT_COMMON_OPTIONS,
  ...AGENT_COMMAND_SPECS.map((spec) => spec.options),
);

export const CLI_COMMAND_SPECS = [
  {
    name: 'adapters',
    help: { usage: 'adapters', summary: 'list adapters and whether they are installed' },
    options: mergeOptions([ADAPTER_OPTION, STATE_DIR_OPTION, POLICY_OPTION, JSON_OPTION]),
    needsAdapters: true,
  },
  {
    name: 'run',
    help: { usage: 'run <adapter> <prompt>', summary: 'run one turn, print the reply' },
    options: mergeOptions([
      CWD_OPTION,
      MODEL_OPTION,
      PERMISSION_OPTION,
      POLICY_OPTION,
      JSON_OPTION,
      ADAPTER_OPTION,
      STATE_DIR_OPTION,
    ]),
    needsAdapters: true,
  },
  {
    name: 'models',
    help: { usage: 'models <adapter>', summary: 'list the models an adapter offers' },
    options: mergeOptions([REFRESH_OPTION, JSON_OPTION, ADAPTER_OPTION, STATE_DIR_OPTION, POLICY_OPTION]),
    needsAdapters: true,
  },
  {
    name: 'model',
    help: {
      usage: 'model <session> [<model>]',
      summary: "show, or select, a session's model (use 'default' to clear)",
    },
    options: mergeOptions([ADAPTER_OPTION, STATE_DIR_OPTION, POLICY_OPTION]),
    needsAdapters: true,
  },
  {
    name: 'sessions',
    help: {
      usage: 'sessions',
      summary: 'list sessions, most recent first',
      variants: [{ usage: 'sessions search <query>', summary: 'alias for recall' }],
    },
    options: mergeOptions([
      JSON_OPTION,
      STATE_DIR_OPTION,
      ADAPTER_OPTION,
      CWD_OPTION,
      LIMIT_OPTION,
      SNIPPETS_OPTION,
      GREP_OPTION,
      SESSION_OPTION,
      VIEW_OPTION,
      LINES_OPTION,
      ...VIEW_PAGING_OPTIONS,
      MAX_TOKENS_OPTION,
    ]),
    needsAdapters: (args) => args.positional(0) === 'search',
    readOnly: true,
  },
  {
    name: 'recall',
    help: {
      usage: 'recall <query>',
      summary: 'search past sessions (keyword or --grep regex)',
      variants: [
        { usage: 'recall stats', summary: 'show recall index diagnostics' },
        { usage: 'recall rebuild', summary: 'rebuild the derived recall/FTS index' },
        { usage: 'recall mcp', summary: 'run a read-only stdio MCP recall server' },
      ],
    },
    options: mergeOptions([
      CWD_OPTION,
      ADAPTER_OPTION,
      LIMIT_OPTION,
      SNIPPETS_OPTION,
      JSON_OPTION,
      GREP_OPTION,
      SESSION_OPTION,
      VIEW_OPTION,
      LINES_OPTION,
      ...VIEW_PAGING_OPTIONS,
      MAX_TOKENS_OPTION,
      STATE_DIR_OPTION,
      POLICY_OPTION,
    ]),
    needsAdapters: true,
    readOnly: true,
  },
  {
    name: 'read',
    help: { usage: 'read <id>', summary: "print a session's transcript" },
    options: mergeOptions([
      QUERY_OPTION,
      TAIL_OPTION,
      COMPACT_OPTION,
      MAX_CHARS_OPTION,
      VIEW_OPTION,
      GREP_OPTION,
      LINES_OPTION,
      ...VIEW_PAGING_OPTIONS,
      MAX_TOKENS_OPTION,
      FORMAT_OPTION,
      JSON_OPTION,
      ADAPTER_OPTION,
      STATE_DIR_OPTION,
    ]),
    needsAdapters: true,
    readOnly: true,
  },
  {
    name: 'mcp',
    help: {
      usage: 'mcp',
      summary: 'run the session-scoped stdio MCP server (agent, recall, plugin, skills)',
    },
    options: [],
    needsAdapters: false,
  },
  {
    name: 'attention',
    help: { usage: 'attention', summary: 'list requests waiting for a human' },
    options: mergeOptions([STATE_DIR_OPTION]),
    needsAdapters: false,
    readOnly: true,
  },
  {
    name: 'answer',
    help: { usage: 'answer <session> <request> <option>', summary: 'answer a request by option id' },
    options: mergeOptions([POLICY_OPTION, STATE_DIR_OPTION]),
    needsAdapters: false,
  },
  {
    name: 'agent',
    help: {
      usage: 'agent …',
      summary: 'coordination primitives (catalog, spawn, ask, reply, wait, report, integrate, …)',
      showOptions: false,
    },
    options: AGENT_UNION_OPTIONS,
    needsAdapters: (args) => args.positional(0) === 'daemon',
    subcommands: AGENT_COMMAND_SPECS,
  },
  {
    name: 'conformance',
    help: {
      usage: 'conformance <adapter>',
      summary: 'run the offline contract checks (C1, C8, C11, C19)',
    },
    options: mergeOptions([ADAPTER_OPTION, STATE_DIR_OPTION, POLICY_OPTION]),
    needsAdapters: true,
  },
  {
    name: 'policy',
    help: { usage: 'policy explain', summary: 'show why an action would be allowed' },
    options: mergeOptions([
      AGENT_OPTION,
      KIND_OPTION,
      TOOL_OPTION,
      COMMAND_OPTION,
      POLICY_OPTION,
      STATE_DIR_OPTION,
    ]),
    needsAdapters: false,
  },
] as const satisfies readonly CommandSpec[];

export type CliCommandName = (typeof CLI_COMMAND_SPECS)[number]['name'];

export const CLI_COMMAND_NAMES: readonly CliCommandName[] = CLI_COMMAND_SPECS.map((spec) => spec.name);

/** Find a command spec by exact name (own array entries only). */
export function commandSpecFor(
  name: string | undefined,
  specs: readonly CommandSpec[] = CLI_COMMAND_SPECS,
): CommandSpec | undefined {
  if (name === undefined) return undefined;
  return specs.find((spec) => spec.name === name);
}

/** True when the command needs adapters loaded under the current arguments. */
export function needsAdaptersFor(spec: CommandSpec, args: ArgsView): boolean {
  return typeof spec.needsAdapters === 'function' ? spec.needsAdapters(args) : spec.needsAdapters;
}

export interface CommandRuntimePolicy {
  readonly readOnly: boolean;
  readonly needsAdapters: boolean;
}

/** Derive the command's read-only runtime and adapter-loading policy from its descriptor. */
export function runtimePolicyFor(spec: CommandSpec, args: ArgsView): CommandRuntimePolicy {
  return {
    readOnly: spec.readOnly === true,
    needsAdapters: needsAdaptersFor(spec, args),
  };
}

export function lookupCommand<T>(
  table: Readonly<Record<string, T>>,
  name: string | undefined,
): T | undefined {
  if (name === undefined) return undefined;
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

export type AgentDispatchDecision = 'help' | 'unknown_help' | 'run';

/** Decide what `dirijen agent <name>` does from the requested subcommand. */
export function agentDispatchDecision(
  name: string | undefined,
  specs: readonly CommandSpec[] = AGENT_COMMAND_SPECS,
): AgentDispatchDecision {
  if (name === undefined || name === 'help') return 'help';
  return commandSpecFor(name, specs) !== undefined ? 'run' : 'unknown_help';
}

/** Build a safe command dispatch table keyed by descriptor name. */
export function buildCommandTable<Run>(
  descriptors: readonly CommandDescriptor<Run>[],
): Readonly<Record<string, Run>> {
  const table: Record<string, Run> = Object.create(null) as Record<string, Run>;
  for (const descriptor of descriptors) {
    if (Object.hasOwn(table, descriptor.name)) {
      throw new Error(`duplicate command descriptor '${descriptor.name}'`);
    }
    table[descriptor.name] = descriptor.run;
  }
  return table;
}

/** Build a safe dispatch table that keeps each full descriptor. */
export function buildDescriptorTable<Run>(
  descriptors: readonly CommandDescriptor<Run>[],
): Readonly<Record<string, CommandDescriptor<Run>>> {
  const table: Record<string, CommandDescriptor<Run>> = Object.create(null) as Record<
    string,
    CommandDescriptor<Run>
  >;
  for (const descriptor of descriptors) {
    if (Object.hasOwn(table, descriptor.name)) {
      throw new Error(`duplicate command descriptor '${descriptor.name}'`);
    }
    table[descriptor.name] = descriptor;
  }
  return table;
}
