/**
 * The sample's harness, as a **typed spec** — the same T1 surface a real CLI
 * uses, and the only thing this sample adds to core.
 *
 * Note what is imported: `@dirijen/protocol/adapter` only. A spec is a plain object
 * of functions; core builds it with its own context
 * (`createDirijen({ adapterSpecs: [...] })`). There is no builder to import and
 * no manifest to compile — reading a field is just `(line) => line.usage.input_tokens`.
 *
 * The tiny readers below are deliberate: a spec author writes their own, so the
 * sample depends on nothing private.
 */
import type { ExecAdapterSpec } from '@dirijen/exec';

/** The agent script, resolved next to this file. */
export const DEMO_AGENT = new URL('./agent.mjs', import.meta.url).pathname;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const num = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

/** Read a nested field, returning `undefined` at the first hop that is not an object. */
function get(root: unknown, ...path: string[]): unknown {
  let current: unknown = root;
  for (const key of path) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

/** Behaviours of the fixture harness, each one a flag on `agent.mjs`. */
export interface DemoOptions {
  askQuestion?: boolean;
  askDelay?: boolean;
  fast?: boolean;
  noPermission?: boolean;
  /** Fail the turn with a fatal error event. */
  fail?: boolean;
  /** Never finish — only an interrupt or a timeout ends the turn. */
  hang?: boolean;
  /** Die mid-turn with no result and no error event. */
  crash?: boolean;
  /** Interleave non-JSON and unknown lines with real ones. */
  garbage?: boolean;
  /** One very large delta. */
  huge?: boolean;
  /** Multi-byte text, split across chunks. */
  unicode?: boolean;
  /** Report a context window (and its occupancy) so the composer meter has a reading. */
  contextWindow?: number;
  /** Start a background shell task that never finishes (sticky-bar tests). */
  backgroundTask?: boolean;
  /** Override the adapter id, so two specs can coexist. */
  id?: string;
}

/**
 * Build the demo spec.
 *
 * @param opts.askQuestion ask a turn-ending question instead of finishing
 * @param opts.fast        no artificial inter-chunk delay (used by the tests)
 */
export function demoSpec(opts: DemoOptions = {}): ExecAdapterSpec {
  const extra = [
    ...(opts.askQuestion ? ['--ask'] : []),
    ...(opts.askDelay ? ['--ask-delay'] : []),
    ...(opts.fast ? ['--fast'] : []),
    ...(opts.noPermission ? ['--no-perm'] : []),
    ...(opts.fail ? ['--fail'] : []),
    ...(opts.hang ? ['--hang'] : []),
    ...(opts.crash ? ['--crash'] : []),
    ...(opts.garbage ? ['--garbage'] : []),
    ...(opts.huge ? ['--huge'] : []),
    ...(opts.unicode ? ['--unicode'] : []),
    ...(opts.contextWindow === undefined ? [] : ['--context-window', String(opts.contextWindow)]),
    ...(opts.backgroundTask ? ['--background-task'] : []),
  ];

  return {
    id: opts.id ?? 'demo',
    name: 'Demo Harness (spawns ./adapters/demo-agent.mjs — no CLI needed)',
    tier: 'T1',

    // A local script, so the compliance footer is trivially satisfied.
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },

    capabilities: { streaming: true, resume: true },

    probe: { binary: 'node', version: { args: ['--version'], regex: /v(\d+\.\d+\.\d+)/ } },

    launch: {
      // Element 0 is a bare command name, resolved on PATH — this is what makes
      // the same spec work on any machine.
      argv: ['node', DEMO_AGENT, ...extra],
      // The prompt goes in argv so stdin stays open for the answer channel.
      prompt: { flag: '--prompt' },
      model: { flag: '--model' },
      resume: { flag: '--resume' },
    },

    // First match wins, so narrow rules come first. Every field is a reader.
    rules: [
      {
        event: 'session.started',
        when: (line) => line['type'] === 'system' && line['subtype'] === 'init',
        set: {
          sessionId: (line) => str(line['session_id']),
          cwd: (line) => str(line['cwd']),
          model: (line) => str(line['model']),
        },
      },
      {
        event: 'task.started',
        when: (line) => line['type'] === 'task_start',
        set: {
          taskId: (line) => str(line['task_id']),
          kind: (line) => str(line['kind']),
          title: (line) => str(line['title']),
        },
      },
      {
        event: 'thinking.delta',
        when: (line) => line['type'] === 'thinking',
        set: { text: (line) => str(line['text']) },
      },
      {
        event: 'text.delta',
        when: (line) => line['type'] === 'delta',
        set: { text: (line) => str(line['text']) },
      },
      {
        event: 'plan',
        when: (line) => line['type'] === 'plan',
        set: { title: (line) => str(line['title']), steps: (line) => line['steps'] },
      },
      {
        event: 'tool.call',
        when: (line) => line['type'] === 'tool_use',
        set: {
          id: (line) => str(line['id']),
          name: (line) => str(line['name']),
          input: (line) => line['input'],
        },
      },
      {
        event: 'tool.result',
        when: (line) => line['type'] === 'tool_result',
        set: {
          id: (line) => str(line['id']),
          status: (line) => str(line['status']) ?? 'ok',
          result: (line) => line['result'],
          title: (line) => str(line['title']),
        },
      },
      {
        event: 'error',
        when: (line) => line['type'] === 'error',
        set: {
          message: (line) => str(line['message']) ?? 'the harness reported an error',
          fatal: (line) => line['fatal'] === true,
        },
      },
      {
        event: 'usage',
        when: (line) => line['type'] === 'result' && get(line, 'usage') !== undefined,
        set: {
          inputTokens: (line) => num(get(line, 'usage', 'input_tokens')),
          outputTokens: (line) => num(get(line, 'usage', 'output_tokens')),
          contextTokens: (line) => num(get(line, 'usage', 'context_tokens')),
          contextWindow: (line) => num(get(line, 'usage', 'context_window')),
        },
      },
      {
        event: 'turn.completed',
        when: (line) => line['type'] === 'result',
        set: { stopReason: (line) => str(line['stop_reason']) ?? 'end_turn' },
      },
    ],

    // `structured: true` means the harness asks on its out-channel and is
    // answered on stdin — so no `onNoAnswer` is required: this is not a harness
    // that can only silently proceed.
    attention: {
      structured: true,
      kinds: ['permission', 'question'],
      policyIntercept: true,
    },
  };
}

/** What the server registers. */
export const demoAdapterSpec = demoSpec();
