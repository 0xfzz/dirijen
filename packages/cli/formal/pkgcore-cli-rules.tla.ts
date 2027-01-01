/**
 * DIRECT — exercises the pure CLI seams and conformance suite:
 * `conformance/suite.ts` (`runConformance` against a fake `Dirijen`),
 * `cli/conformance-format.ts`, `cli/render.ts` (age/transcript/search
 * rendering), `cli/parsing.ts` (shared count/line-range/JSON/view/attention
 * parsing), `cli/wrapper-spec.ts` (specifier/package/adapter-dir rules),
 * `cli/registry.ts` (descriptor-derived command names, own-key dispatch,
 * agent-help routing, descriptor option/help metadata),
 * `cli/help-format.ts` + `cli/help-text.ts` + `cli/agent/help.ts`
 * (descriptor-generated help contracts), and
 * `cli/agent/rules.ts` (agent timeout/list/message/transport/exit/env/state-dir rules).
 *
 * @covers packages/cli/src/cli.ts
 * @covers packages/cli/src/index.ts
 * @covers packages/cli/src/cli/agent.ts
 * @covers packages/cli/src/cli/commands.ts
 * @covers packages/cli/src/cli/wrappers.ts
 * @covers packages/cli/src/cli/help-format.ts
 * @covers packages/cli/src/cli/help-text.ts
 * @covers packages/cli/src/cli/registry.ts
 * @covers packages/cli/src/cli/render.ts
 * @covers packages/cli/src/cli/parsing.ts
 * @covers packages/cli/src/cli/wrapper-spec.ts
 * @covers packages/cli/src/cli/conformance-format.ts
 * @covers packages/cli/src/cli/agent/helpers.ts
 * @covers packages/cli/src/cli/agent/help.ts
 * @covers packages/cli/src/cli/agent/rules.ts
 * @covers packages/cli/src/cli/agent/commands/guide.ts
 * @covers packages/cli/src/conformance/suite.ts
 * @covers packages/cli/src/conformance/run.ts
 *
 * State: `lastCase` selects a scenario; `caseHolds` records its evaluation.
 * Bounds: fixed fixtures for conformance reports, messages/hits, manifests,
 * command tables and env maps; no unbounded inputs.
 * No constraints or symmetry reductions.
 * Exclusions: `cli.ts` OS adapter wiring (process/env/cwd/clock/daemon
 * bindings) and process exit handling, `commands.ts` command implementations
 * (`withRuntime`, recall/read/policy bodies; skills resource resolution is
 * modeled in `skills-resolution.tla.ts`), `wrappers.ts` dynamic imports and
 * filesystem discovery, `conformance/run.ts` top-level adapter loading/process
 * output, `index.ts` barrel re-exports, `agent/helpers.ts` coordinator
 * host/process/network client calls (pure client/daemon plans are modeled in
 * `pkgcore-cli-agent-commands.tla.ts`) and `print*` output formatting;
 * `cli/agent/commands/*` except `guide.ts` are modeled separately in
 * `pkgcore-cli-agent-commands.tla.ts`.
 */

import type { Dirijen, Message } from '@dirijen/protocol';
import { AGENT_HELP, COORDINATION_MENTIONS_GUIDE } from '../src/cli/agent/help.ts';
import {
  COORD_EXIT_CODE,
  exitCodeFor,
  guideRole,
  inferTransport,
  isParticipantEnv,
  messageOptionPairs,
  parseTimeoutMsRaw,
  pendingAskForParticipant,
  pendingAskSummary,
  replyCommandFor,
  resolveStateDir,
  splitListValues,
} from '../src/cli/agent/rules.ts';
import { CLI_DEFAULTS, CLI_ENV_KEYS, resolveCliConfig } from '../src/cli/config.ts';
import {
  conformanceFailed,
  conformanceMark,
  selectConformanceTargets,
  summarizeConformance,
} from '../src/cli/conformance-format.ts';
import { HELP_TEXT } from '../src/cli/help-text.ts';
import {
  parseAttentionKind,
  parseCount,
  parseJson,
  parseJsonObjectFlagValue,
  parseLineRange,
  parseViewKind,
  parseViewRequest,
} from '../src/cli/parsing.ts';
import {
  AGENT_COMMAND_NAMES,
  AGENT_COMMAND_SPECS,
  agentDispatchDecision,
  CLI_COMMAND_NAMES,
  CLI_COMMAND_SPECS,
  commandSpecFor,
  lookupCommand,
  needsAdaptersFor,
  runtimePolicyFor,
} from '../src/cli/registry.ts';
import { formatSearchHit, relativeAge, renderTranscriptCore } from '../src/cli/render.ts';
import {
  isAdapterDirectory,
  isPathSpecifier,
  pickPackageEntry,
  wrapperSpecifiers,
} from '../src/cli/wrapper-spec.ts';
import { runConformance } from '../src/conformance/suite.ts';

type CaseId =
  | 'conformance_suite'
  | 'conformance_format'
  | 'help_contract'
  | 'registry_dispatch'
  | 'wrapper_spec'
  | 'render_transcript'
  | 'render_hits_and_flags'
  | 'agent_parse_rules'
  | 'agent_message_rules'
  | 'agent_env_transport'
  | 'cli_config';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const fakeDirijen = (info: Record<string, unknown> | undefined): Dirijen =>
  ({
    adapters: {
      get: async () => info,
    },
  }) as unknown as Dirijen;

const resultById = async (
  info: Record<string, unknown> | undefined,
  id: string,
): Promise<{ pass: boolean; skipped?: boolean; detail?: string } | undefined> => {
  const results = await runConformance(fakeDirijen(info), 'x');
  const found = results.find((result) => result.id === id);
  return found === undefined
    ? undefined
    : {
        pass: found.pass,
        ...(found.skipped ? { skipped: true } : {}),
        ...(found.detail !== undefined ? { detail: found.detail } : {}),
      };
};

const baseInfo = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  probe: { installed: true, version: '1.0.0' },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed' },
  attention: { structured: false },
  onNoAnswer: 'deny',
  ...extra,
});

const localTruncate = (text: string, maxLen: number): string => {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'conformance_suite') {
    const passing = await runConformance(fakeDirijen(baseInfo()), 'x');
    if (passing.map((r) => r.id).join('|') !== 'C1|C8|C11|C2–C5, C9|C12–C18|C19') return false;
    if (passing.some((r) => !r.pass)) return false;
    if (passing[0]?.skipped || passing[1]?.skipped || passing[2]?.skipped) return false;
    if (!passing[3]?.skipped || !passing[4]?.skipped || passing[5]?.skipped) return false;
    if (passing[3]?.detail?.includes('needs a live run') !== true) return false;

    const structured = await runConformance(
      fakeDirijen(baseInfo({ attention: { structured: true }, onNoAnswer: undefined })),
      'x',
    );
    if (structured.find((r) => r.id === 'C11')?.pass !== true) return false;

    const missingAnswer = await resultById(baseInfo({ onNoAnswer: undefined }), 'C11');
    if (missingAnswer?.pass !== false || missingAnswer?.detail !== 'missing onNoAnswer declaration')
      return false;

    const notInstalled = await resultById(
      baseInfo({ probe: { installed: false, reason: 'binary missing' } }),
      'C1',
    );
    if (notInstalled?.pass !== false || notInstalled?.detail !== 'binary missing') return false;

    const unknownVersion = await resultById(
      baseInfo({ probe: { installed: true, version: 'unknown' } }),
      'C1',
    );
    if (unknownVersion?.pass !== false || unknownVersion?.detail !== 'version could not be parsed') {
      return false;
    }
    const unprobed = await resultById(baseInfo({ probe: undefined }), 'C1');
    if (unprobed?.pass !== false || unprobed?.detail !== 'not probed') return false;

    const badAuth = await resultById(
      baseInfo({ auth: { allowed: [], orchestratorConsumerOAuth: 'allowed' } }),
      'C8',
    );
    if (badAuth?.pass !== false) return false;
    const badFooter = await resultById(
      baseInfo({ auth: { allowed: ['none'], orchestratorConsumerOAuth: 'maybe' } }),
      'C8',
    );
    if (badFooter?.pass !== false) return false;
    const discouraged = await resultById(
      baseInfo({ auth: { allowed: ['none'], orchestratorConsumerOAuth: 'discouraged' } }),
      'C8',
    );
    return discouraged?.pass === true;
  }
  if (id === 'conformance_format') {
    if (selectConformanceTargets([], ['a', 'b']).join(',') !== 'a,b') return false;
    if (selectConformanceTargets(['x', 'y'], ['a', 'b']).join(',') !== 'x,y') return false;
    const loaded = ['a'];
    const copy = selectConformanceTargets([], loaded);
    copy.push('mutated');
    if (loaded.length !== 1) return false;

    const pass = { id: 'C1', name: 'ok', pass: true };
    const fail = { id: 'C2', name: 'bad', pass: false, detail: 'why' };
    const skip = { id: 'C3', name: 'skip', pass: true, skipped: true };
    if (conformanceMark(pass) !== 'ok  ' || conformanceMark(fail) !== 'FAIL') return false;
    if (conformanceMark(skip) !== 'skip') return false;
    if (conformanceFailed(pass) || conformanceFailed(skip) || !conformanceFailed(fail)) return false;

    const s1 = summarizeConformance([pass, fail, skip]);
    if (s1.ran !== 2 || s1.failures !== 1 || s1.skipped !== 1) return false;
    if (s1.line !== '1/2 passed, 1 skipped') return false;
    const s2 = summarizeConformance([pass, pass]);
    if (s2.ran !== 2 || s2.failures !== 0 || s2.line !== '2/2 passed') return false;
    const s3 = summarizeConformance([]);
    return s3.ran === 0 && s3.line === '0/0 passed';
  }
  if (id === 'help_contract') {
    const cliNames = [
      'adapters',
      'run',
      'models',
      'model',
      'sessions',
      'recall',
      'read',
      'mcp',
      'attention',
      'answer',
      'agent',
      'conformance',
      'policy',
    ];
    if (CLI_COMMAND_NAMES.join('|') !== cliNames.join('|')) return false;
    if (CLI_COMMAND_NAMES.join('|') !== CLI_COMMAND_SPECS.map((spec) => spec.name).join('|')) {
      return false;
    }
    for (const name of CLI_COMMAND_NAMES) {
      if (!HELP_TEXT.includes(`dirijen ${name}`)) return false;
      const spec = commandSpecFor(name);
      if (spec === undefined) return false;
      if (spec.help.showOptions !== false) {
        for (const option of spec.options) {
          if (!HELP_TEXT.includes(`--${option.name}`)) return false;
        }
      }
    }
    const sessionsSpec = commandSpecFor('sessions');
    if (sessionsSpec === undefined) return false;
    if (needsAdaptersFor(sessionsSpec, { command: 'sessions', positional: () => undefined }) !== false) {
      return false;
    }
    if (
      needsAdaptersFor(sessionsSpec, {
        command: 'sessions',
        positional: (index) => (index === 0 ? 'search' : undefined),
      }) !== true
    ) {
      return false;
    }
    const searchPolicy = runtimePolicyFor(sessionsSpec, {
      command: 'sessions',
      positional: (index) => (index === 0 ? 'search' : undefined),
    });
    if (!searchPolicy.readOnly || !searchPolicy.needsAdapters) return false;
    const agentNames = [
      'guide',
      'run',
      'state',
      'channel',
      'catalog',
      'spawn',
      'attach',
      'cancel',
      'progress',
      'report',
      'delegate',
      'event',
      'events',
      'wait',
      'send',
      'ask',
      'reply',
      'inbox',
      'status',
      'diff',
      'integrate',
      'daemon',
    ];
    if (AGENT_COMMAND_NAMES.join('|') !== agentNames.join('|')) return false;
    if (AGENT_COMMAND_NAMES.join('|') !== AGENT_COMMAND_SPECS.map((spec) => spec.name).join('|')) {
      return false;
    }
    for (const name of AGENT_COMMAND_NAMES) {
      if (!AGENT_HELP.includes(`dirijen agent ${name}`)) return false;
    }
    if (new Set(CLI_COMMAND_NAMES).size !== CLI_COMMAND_NAMES.length) return false;
    if (new Set(AGENT_COMMAND_NAMES).size !== AGENT_COMMAND_NAMES.length) return false;
    if (!HELP_TEXT.includes('DIRIJEN_ADAPTERS')) return false;
    if (!HELP_TEXT.includes('dirijen agent')) return false;
    if (!COORDINATION_MENTIONS_GUIDE.includes('<dirijen_coordination_mentions>')) return false;
    if (!COORDINATION_MENTIONS_GUIDE.includes('dirijen agent spawn')) return false;
    return COORDINATION_MENTIONS_GUIDE.includes('dirijen agent reply');
  }
  if (id === 'registry_dispatch') {
    const table: Record<string, string> = { run: 'RUN', guide: 'GUIDE' };
    if (lookupCommand(table, 'run') !== 'RUN') return false;
    if (lookupCommand(table, 'missing') !== undefined) return false;
    if (lookupCommand(table, undefined) !== undefined) return false;
    if (lookupCommand(table, 'constructor') !== undefined) return false;
    if (lookupCommand(table, 'toString') !== undefined) return false;
    if (lookupCommand(table, '__proto__') !== undefined) return false;
    const nullProto: Record<string, string> = Object.create(null) as Record<string, string>;
    Object.defineProperty(nullProto, '__proto__', {
      value: 'own',
      enumerable: true,
      configurable: true,
      writable: true,
    });
    if (lookupCommand(nullProto, '__proto__') !== 'own') return false;

    if (agentDispatchDecision(undefined) !== 'help') return false;
    if (agentDispatchDecision('help') !== 'help') return false;
    for (const name of AGENT_COMMAND_NAMES) {
      if (agentDispatchDecision(name) !== 'run') return false;
    }
    if (agentDispatchDecision('bogus') !== 'unknown_help') return false;
    if (agentDispatchDecision('constructor') !== 'unknown_help') return false;

    if (guideRole(undefined, {}) !== 'coordinator') return false;
    if (guideRole(undefined, { DIRIJEN_AGENT_PARENT: '1' }) !== 'participant') return false;
    if (guideRole(undefined, { DIRIJEN_AGENT_ROLE: 'worker' }) !== 'participant') return false;
    if (guideRole(undefined, { DIRIJEN_AGENT_ROLE: 'coordinator' }) !== 'coordinator') return false;
    if (guideRole('participant', { DIRIJEN_AGENT_ROLE: 'coordinator' }) !== 'participant') return false;
    if (guideRole('custom', {}) !== 'custom') return false;
    if (!isParticipantEnv({ DIRIJEN_AGENT_PARENT: '' })) return false;
    if (!isParticipantEnv({ DIRIJEN_AGENT_ROLE: '' })) return false;
    return true;
  }
  if (id === 'wrapper_spec') {
    if (wrapperSpecifiers(['a', 'b'], undefined).join(',') !== 'a,b') return false;
    if (wrapperSpecifiers([], '').length !== 0) return false;
    if (wrapperSpecifiers(['x'], ' y , ,z ').join(',') !== 'x,y,z') return false;
    if (wrapperSpecifiers([], 'a,b').join(',') !== 'a,b') return false;

    if (!isPathSpecifier('./local')) return false;
    if (!isPathSpecifier('../up')) return false;
    if (!isPathSpecifier('/abs/path')) return false;
    if (isPathSpecifier('@scope/pkg')) return false;
    if (isPathSpecifier('pkg-name')) return false;

    if (pickPackageEntry({ exports: './entry.ts' }) !== './entry.ts') return false;
    if (pickPackageEntry({ exports: { '.': './root.ts' } }) !== './root.ts') return false;
    if (pickPackageEntry({ exports: { '.': { bun: './bun.ts', import: './imp.ts' } } }) !== './bun.ts')
      return false;
    if (pickPackageEntry({ exports: { '.': { import: './imp.ts', default: './def.ts' } } }) !== './imp.ts')
      return false;
    if (pickPackageEntry({ exports: { '.': { default: './def.ts' } } }) !== './def.ts') return false;
    if (pickPackageEntry({ exports: { bun: './bun.ts' } }) !== './bun.ts') return false;
    if (pickPackageEntry({ main: './main.ts' }) !== './main.ts') return false;
    if (pickPackageEntry({}) !== undefined) return false;

    if (isAdapterDirectory({ dirijenExample: true }, { entry: './a.ts' }, true)) return false;
    if (!isAdapterDirectory(null, { entry: './a.ts' }, false)) return false;
    if (!isAdapterDirectory({ main: './index.ts' }, null, false)) return false;
    if (!isAdapterDirectory(null, null, true)) return false;
    if (isAdapterDirectory(null, null, false)) return false;
    return isAdapterDirectory({ dirijenExample: false, exports: './x.ts' }, null, false);
  }
  if (id === 'render_transcript') {
    if (relativeAge(1000, 59_999) !== 'just now') return false;
    if (relativeAge(0, 60_000) !== '1m ago') return false;
    if (relativeAge(0, 3_599_000) !== '59m ago') return false;
    if (relativeAge(0, 3_600_000) !== '1h ago') return false;
    if (relativeAge(0, 86_400_000) !== '1d ago') return false;
    if (relativeAge(0, 7 * 86_400_000) !== '1w ago') return false;
    if (relativeAge(10_000, 0) !== 'just now') return false;

    const messages = [
      {
        role: 'assistant',
        agentId: 'sub1',
        blocks: [
          { type: 'text', text: 'hello' },
          {
            type: 'tool_call',
            id: 't1',
            name: 'Read',
            status: 'ok',
            input: { path: '/a/b.ts', line: 7 },
            locations: [{ path: '/src/x.ts', line: 3 }],
            output: 'some output',
          },
          { type: 'tool_call', id: 't2', name: 'Bash', status: 'failed', input: { command: 'ls   -la' } },
          { type: 'tool_call', id: 't3', name: 'NoTarget', status: 'ok' },
          { type: 'error', message: 'boom' },
          { type: 'diff', path: '/x.ts' },
        ],
      },
      {
        role: 'user',
        blocks: [
          { type: 'text', text: 'hi' },
          { type: 'image', ref: 'img' },
        ],
      },
    ] as unknown as Message[];
    const text = renderTranscriptCore(messages, {}, localTruncate);
    const expectedText = [
      '[assistant:sub1]',
      'hello',
      '  tool Read: ok',
      '  tool Bash: failed',
      '  tool NoTarget: ok',
      '  error: boom',
      '  [diff]',
      '[user]',
      'hi',
      '  [image]',
    ];
    if (text.join('|') !== expectedText.join('|')) return false;

    const compact = renderTranscriptCore(messages, { compact: true }, localTruncate);
    if (compact[2] !== '  Read(/src/x.ts:3) -> ok some output') return false;
    if (compact[3] !== '  Bash(ls   -la) -> failed') return false;
    if (compact[4] !== '  NoTarget -> ok') return false;
    if (compact[5] !== '  error: boom') return false;
    if (compact[6] !== '  [diff]') return false;

    const markdown = renderTranscriptCore(messages, { markdown: true }, localTruncate);
    if (markdown[0] !== '## assistant:sub1') return false;
    if (markdown[2] !== '  Read(/src/x.ts:3) -> ok some output') return false;
    if (markdown[5] !== '- error: boom') return false;
    if (markdown[6] !== '- diff /x.ts') return false;
    if (markdown[7] !== '## user') return false;
    if (markdown[9] !== '- [image]') return false;

    const fallback = renderTranscriptCore(
      [
        {
          role: 'assistant',
          blocks: [{ type: 'tool_call', id: 't', name: 'X', status: 'declined', input: { numbers: [1] } }],
        },
      ] as unknown as Message[],
      { compact: true },
      localTruncate,
    );
    return fallback[1] === '  X -> declined';
  }
  if (id === 'render_hits_and_flags') {
    if (parseCount('limit', undefined) !== undefined) return false;
    if (parseCount('limit', '0') !== 0 || parseCount('limit', '12') !== 12) return false;
    let countThrew = false;
    try {
      parseCount('limit', '1.5');
    } catch {
      countThrew = true;
    }
    if (!countThrew) return false;
    let negThrew = false;
    try {
      parseCount('limit', '-1');
    } catch {
      negThrew = true;
    }
    if (!negThrew) return false;

    if (parseLineRange(undefined) !== undefined) return false;
    const single = parseLineRange(' 10 ');
    if (single?.start !== 10 || single?.end !== 10) return false;
    const range = parseLineRange('10 - 20');
    if (range?.start !== 10 || range?.end !== 20) return false;
    for (const bad of ['abc', '0', '10-5', '10-', '-10']) {
      let threw = false;
      try {
        parseLineRange(bad);
      } catch {
        threw = true;
      }
      if (!threw) return false;
    }
    if (parseViewKind(undefined, 'brief') !== 'brief') return false;
    if (parseViewKind('adaptive', 'brief') !== 'adaptive') return false;
    let viewThrew = false;
    try {
      parseViewKind('xml', 'brief');
    } catch {
      viewThrew = true;
    }
    if (!viewThrew) return false;

    if (parseAttentionKind(undefined) !== undefined) return false;
    if (parseAttentionKind('permission') !== 'permission') return false;
    let attentionThrew = false;
    try {
      parseAttentionKind('bogus');
    } catch {
      attentionThrew = true;
    }
    if (!attentionThrew) return false;

    const bareView = parseViewRequest({});
    if (bareView.hasViewFlags || bareView.view !== 'brief') return false;
    if (bareView.options.view !== 'brief' || 'query' in bareView.options) return false;
    const queryView = parseViewRequest({ query: 'auth' });
    if (queryView.hasViewFlags || queryView.view !== 'adaptive') return false;
    if (queryView.options.query !== 'auth') return false;
    const grepView = parseViewRequest({ grep: 'token' });
    if (!grepView.hasViewFlags || grepView.view !== 'adaptive' || grepView.options.grep !== 'token') {
      return false;
    }
    const fullView = parseViewRequest(
      { view: 'full', lines: '3-5', maxTokens: '120' },
      { fallbackView: 'brief' },
    );
    if (!fullView.hasViewFlags || fullView.view !== 'full') return false;
    if (fullView.options.lines?.start !== 3 || fullView.options.lines?.end !== 5) return false;
    if (fullView.options.maxTokens !== 120) return false;
    const mcpDefaultView = parseViewRequest({}, { fallbackView: 'full' });
    if (mcpDefaultView.view !== 'full') return false;
    for (const bad of [
      () => parseViewRequest({ view: 'xml' }),
      () => parseViewRequest({ lines: '0' }),
      () => parseViewRequest({ maxTokens: '-1' }),
    ]) {
      let threw = false;
      try {
        bad();
      } catch {
        threw = true;
      }
      if (!threw) return false;
    }
    const parsedJson = parseJson('{"a":1}');
    if (!parsedJson.ok || (parsedJson.value as Record<string, unknown>)['a'] !== 1) return false;
    const badJson = parseJson('{bad');
    if (badJson.ok) return false;
    if (typeof badJson.error !== 'string' || badJson.error === '') return false;

    const hit = {
      sessionId: 's1',
      adapterId: 'a1',
      updatedAt: 100_000,
      title: undefined,
      cwd: '/work',
      snippets: [
        { role: 'user', seq: 1, excerpt: 'one', pointer: undefined },
        {
          role: 'assistant',
          seq: 2,
          excerpt: 'two',
          blockType: 'text',
          line: 5,
          blockRange: { startLine: 4, endLine: 8 },
          pointer: { sessionId: 's1', startLine: 4, endLine: 8 },
        },
        { role: 'user', seq: 3, excerpt: 'three' },
      ],
    } as unknown as Parameters<typeof formatSearchHit>[0];
    const all = formatSearchHit(hit, { now: 160_000 });
    if (all.length !== 5) return false;
    if (all[0] !== 's1  a1  1m ago  (untitled)') return false;
    if (all[1] !== '  /work') return false;
    if (all[2] !== '  [user #1] one') return false;
    if (all[3] !== '  (s1:L4-L8) [assistant/text] 5: two') return false;
    const limited = formatSearchHit(hit, { now: 100_000, snippets: 1 });
    if (limited.length !== 3) return false;
    if (limited[0] !== 's1  a1  just now  (untitled)') return false;
    return formatSearchHit(hit, { now: 100_000, snippets: 0 }).length === 2;
  }
  if (id === 'agent_parse_rules') {
    if (parseTimeoutMsRaw(undefined, 5) !== 5000) return false;
    if (parseTimeoutMsRaw('0', 5) !== 0) return false;
    if (parseTimeoutMsRaw('1.5', 5) !== 1500) return false;
    for (const bad of ['-1', 'abc']) {
      let threw = false;
      try {
        parseTimeoutMsRaw(bad, 5);
      } catch {
        threw = true;
      }
      if (!threw) return false;
    }
    if (parseCount('limit', undefined) !== undefined) return false;
    if (parseCount('limit', '0') !== 0 || parseCount('limit', '7') !== 7) return false;
    if (parseCount('limit', ' 12 ') !== 12 || parseCount('limit', 3) !== 3) return false;
    for (const bad of ['-1', '1.5', 'x', '', ' ', '0x10', '1e2']) {
      let threw = false;
      try {
        parseCount('limit', bad);
      } catch {
        threw = true;
      }
      if (!threw) return false;
    }
    for (const bad of [-1, 1.5]) {
      let threw = false;
      try {
        parseCount('limit', bad);
      } catch {
        threw = true;
      }
      if (!threw) return false;
    }
    if (splitListValues([]) !== undefined) return false;
    const noneList = splitListValues([' , ']);
    if (noneList !== undefined) return false;
    const list = splitListValues(['a,b', ' c ', '']);
    if (list === undefined || list.join('|') !== 'a|b|c') return false;

    if (parseJsonObjectFlagValue(undefined, 'meta') !== undefined) return false;
    const good = parseJsonObjectFlagValue('{"a":1}', 'meta');
    if (good === undefined || !good.ok || good.value['a'] !== 1) return false;
    for (const bad of ['{bad', '[]', 'null', '3', '"x"']) {
      const parsed = parseJsonObjectFlagValue(bad, 'meta');
      if (parsed === undefined || parsed.ok || !parsed.error.startsWith('--meta must be')) return false;
    }
    const arrayErr = parseJsonObjectFlagValue('[]', 'meta');
    if (arrayErr === undefined || arrayErr.ok || arrayErr.error !== '--meta must be a JSON object') {
      return false;
    }
    return true;
  }
  if (id === 'agent_message_rules') {
    const pairs = messageOptionPairs({ id: 'm', kind: 'question', body: '', options: ['a: Alpha', 'b'] });
    if (pairs.length !== 2 || pairs[0]?.id !== 'a' || pairs[0]?.label !== 'Alpha') return false;
    if (pairs[1]?.id !== 'b' || pairs[1]?.label !== 'b') return false;
    if (messageOptionPairs({ id: 'm', kind: 'question', body: '' }).length !== 0) return false;

    if (
      replyCommandFor({ id: 'm1', kind: 'question', body: '' }) !==
      'dirijen agent reply m1 --answer "<your answer>"'
    )
      return false;
    if (
      replyCommandFor({ id: 'm2', kind: 'escalation', body: '', meta: { attentionKind: 'question' } }) !==
      'dirijen agent reply m2 --answer "<your answer>"'
    )
      return false;
    if (
      replyCommandFor({ id: 'm3', kind: 'escalation', body: '', options: ['ok: OK', 'no: NO'] }) !==
      'dirijen agent reply m3 --option <ok|no>'
    )
      return false;
    if (
      replyCommandFor({ id: 'm4', kind: 'escalation', body: '', meta: { attentionKind: 'permission' } }) !==
      'dirijen agent reply m4 --answer "<your answer>"'
    )
      return false;

    const summary = pendingAskSummary({
      id: 'm5',
      kind: 'question',
      body: 'Which?',
      options: ['same', 'x: Extra'],
      meta: { delegatedAllowed: false },
    });
    if (summary.messageId !== 'm5' || summary.kind !== 'question' || summary.body !== 'Which?') return false;
    if ((summary.options ?? []).join('|') !== 'same|x: Extra') return false;
    if (summary.delegatedAllowed !== false) return false;
    if (summary.replyCommand !== 'dirijen agent reply m5 --answer "<your answer>"') return false;
    const plain = pendingAskSummary({ id: 'm6', kind: 'note', body: 'note' });
    if (plain.options !== undefined || plain.delegatedAllowed !== undefined) return false;

    const pending = [
      { id: 'p0', kind: 'note', body: '', from: 'addr1', status: 'pending' },
      { id: 'p1', kind: 'question', body: 'q?', from: 'other', status: 'pending' },
      { id: 'p2', kind: 'question', body: 'q?', from: 'addr1', status: 'answered' },
      { id: 'p3', kind: 'question', body: 'q?', from: 'addr1', status: 'delivered' },
    ];
    const found = pendingAskForParticipant({ address: 'addr1' }, pending);
    if (found?.messageId !== 'p3') return false;
    if (pendingAskForParticipant({ address: 'nobody' }, pending) !== undefined) return false;
    if (pendingAskForParticipant({ address: 'addr1' }, undefined) !== undefined) return false;
    return true;
  }
  if (id === 'agent_env_transport') {
    if (inferTransport('tcp://host:1') !== 'tcp') return false;
    if (inferTransport('host:1234') !== 'tcp') return false;
    if (inferTransport('/tmp/sock') !== 'unix') return false;
    if (inferTransport('relative') !== 'pipe') return false;
    if (inferTransport('C:\\pipe') !== 'pipe') return false;

    const codes = Object.keys(COORD_EXIT_CODE);
    if (codes.length !== 18) return false;
    if (exitCodeFor({ code: 'INVALID_STATE' }) !== 2) return false;
    if (exitCodeFor({ code: 'UNAUTHORISED' }) !== 4) return false;
    if (exitCodeFor({ code: 'LEASE_REVOKED' }) !== 4) return false;
    if (exitCodeFor({ code: 'WORKTREE_CONFLICT' }) !== 5) return false;
    if (exitCodeFor({ code: 'COMMIT_REJECTED' }) !== 5) return false;
    if (exitCodeFor({ code: 'TARGET_IN_OTHER_RUN' }) !== 5) return false;
    if (exitCodeFor({ code: 'WORKTREE_UNAVAILABLE' }) !== 2) return false;

    if (resolveStateDir(' /state ', '/env', '/home/u') !== '/state') return false;
    if (resolveStateDir('  ', '/env', '/home/u') !== '/env') return false;
    if (resolveStateDir(undefined, '  ', '/home/u') !== '/home/u/.dirijen') return false;
    if (resolveStateDir(undefined, '/env', '/home/u') !== '/env') return false;
    if (resolveStateDir(undefined, undefined, '/home/u') !== '/home/u/.dirijen') return false;
    // Injected cwd base resolves relative flag/env/home values without process.cwd.
    if (resolveStateDir(' rel ', '/env', '/home/u', '/work') !== '/work/rel') return false;
    if (resolveStateDir('  ', 'env', '/home/u', '/work') !== '/work/env') return false;
    if (resolveStateDir(undefined, undefined, 'home', '/work') !== '/work/home/.dirijen') {
      return false;
    }
    return resolveStateDir(undefined, '/env', '/home/u', '/work') === '/env';
  }
  if (id === 'cli_config') {
    const defaults = resolveCliConfig({ env: {}, cwd: '/workspace', homeDir: '/home/user' });
    if (defaults.stateDir !== '/home/user/.dirijen') return false;
    if (defaults.legacyStateDirs.join('|') !== '/home/user/.ansambel') return false;
    if (defaults.adapters.length !== 0) return false;
    if (defaults.timeouts.waitMs !== CLI_DEFAULTS.waitTimeoutSeconds * 1000) return false;
    if (defaults.timeouts.askMs !== CLI_DEFAULTS.askTimeoutSeconds * 1000) return false;
    if (defaults.daemon.idleTtlSeconds !== CLI_DEFAULTS.daemonIdleTtlSeconds) return false;
    if (defaults.daemon.readyTimeoutMs !== CLI_DEFAULTS.daemonReadyTimeoutMs) return false;
    if (defaults.daemon.pollTimeoutMs !== CLI_DEFAULTS.daemonPollTimeoutMs) return false;
    if (defaults.daemon.startAttempts !== CLI_DEFAULTS.daemonStartAttempts) return false;
    if (defaults.daemon.pollIntervalMs !== CLI_DEFAULTS.daemonPollIntervalMs) return false;

    const fromEnv = resolveCliConfig({
      env: {
        [CLI_ENV_KEYS.stateDir]: 'env-state',
        [CLI_ENV_KEYS.adapters]: ' a, b , , c ',
        [CLI_ENV_KEYS.waitTimeoutSeconds]: '45',
        [CLI_ENV_KEYS.askTimeoutSeconds]: '12',
        [CLI_ENV_KEYS.daemonIdleTtlSeconds]: '9',
        [CLI_ENV_KEYS.daemonStartAttempts]: '3',
      },
      cwd: '/workspace',
      homeDir: '/home/user',
    });
    if (fromEnv.stateDir !== '/workspace/env-state') return false;
    if (fromEnv.adapters.join('|') !== 'a|b|c') return false;
    if (fromEnv.timeouts.waitMs !== 45_000 || fromEnv.timeouts.askMs !== 12_000) return false;
    if (fromEnv.daemon.idleTtlSeconds !== 9 || fromEnv.daemon.startAttempts !== 3) return false;

    const flagArgs = {
      flag: (name: string): string | undefined =>
        name === 'state-dir'
          ? 'flag-state'
          : name === 'timeout'
            ? '5'
            : name === 'idle-ttl'
              ? '4'
              : undefined,
      all: (name: string): readonly string[] => (name === 'adapter' ? ['flag-adapter'] : []),
      command: 'agent',
      positional: (index: number): string | undefined => (index === 0 ? 'wait' : undefined),
    };
    const flagWins = resolveCliConfig({
      args: flagArgs,
      env: {
        [CLI_ENV_KEYS.stateDir]: 'env-state',
        [CLI_ENV_KEYS.adapters]: 'env-adapter',
        [CLI_ENV_KEYS.waitTimeoutSeconds]: '45',
      },
      cwd: '/workspace',
      homeDir: '/home/user',
    });
    if (flagWins.stateDir !== '/workspace/flag-state') return false;
    if (flagWins.adapters.join('|') !== 'flag-adapter|env-adapter') return false;
    if (flagWins.timeouts.waitMs !== 5_000) return false;
    if (flagWins.daemon.idleTtlSeconds !== 4) return false;

    let invalidRejected = false;
    try {
      resolveCliConfig({
        env: { [CLI_ENV_KEYS.waitTimeoutSeconds]: 'not-a-number' },
        cwd: '/workspace',
        homeDir: '/home/user',
      });
    } catch {
      invalidRejected = true;
    }
    return invalidRejected;
  }
  return false;
};

export const checkCliRulesCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const cliRulesCasesHold = () => lastCase === 'none' || caseHolds;
