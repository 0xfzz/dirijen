/**
 * DIRECT — exercises the pure helper layer of `@dirijen/harness-kit`:
 * capabilities/attention derivation, spec validation, data readers, model
 * dedupe, permission-mode ordering, command frontmatter/discovery merge, pure
 * text/failure/env helpers, MCP status/target/config normalization, the
 * extracted pure integration rules (`integrations-pure.ts`), pure unified-diff
 * line counting (`tools/diff-lines.ts`, used by `tools/content.ts`),
 * `normalizeToolEvent` result-change extraction (`tools/mappers.ts`), and the
 * default/custom payload-format extraction hooks (`tools/formats.ts` +
 * `tools/changes.ts`). Common adapter assembly (`common/assemble.ts`) and
 * `captureProcess` (`transport/stdio-process.ts`) are plain data/wiring covered
 * by unit/characterization tests and the stdio-process formal model.
 *
 * @covers packages/harness-kit/src/common/capabilities.ts
 * @covers packages/harness-kit/src/common/validate.ts
 * @covers packages/harness-kit/src/data/commands.ts
 * @covers packages/harness-kit/src/data/get.ts
 * @covers packages/harness-kit/src/data/helpers.ts
 * @covers packages/harness-kit/src/data/integrations.ts
 * @covers packages/harness-kit/src/data/integrations-pure.ts
 * @covers packages/harness-kit/src/data/mcp.ts
 * @covers packages/harness-kit/src/data/models-spec.ts
 * @covers packages/harness-kit/src/data/permissions.ts
 * @covers packages/harness-kit/src/index.ts
 * @covers packages/harness-kit/src/spec.ts
 * @covers packages/harness-kit/src/tools/changes.ts
 * @covers packages/harness-kit/src/tools/diff-lines.ts
 * @covers packages/harness-kit/src/tools/formats.ts
 * @covers packages/harness-kit/src/tools/mappers.ts
 *
 * State: `lastCase` selects a scenario; `caseHolds` records its evaluation.
 * Bounds: fixed literal fixtures, finite status/transport cases, 2-3 field
 * records; no unbounded inputs.
 * No constraints or symmetry reductions.
 * Exclusions: host file reads in `readJsonConfig` (tested through the pure
 * `parseConfigObjectText` path here), `sanitizeMcpTarget` URL-origin branch
 * and `inspectMcpTarget` URL comparison (host `URL` unavailable in JS.tla),
 * `inspectSkillTarget` / `installSkillTarget` /
 * `createAdapterIntegrationMethods` / mutable JSON config write I/O in
 * `integrations.ts`, Effect-based `probeWith`/`modelsWith`/`loginWith`, and
 * host `process.env`/`homedir()` fallbacks (tests inject env/home/fallback).
 * `index.ts` and `spec.ts` are pure barrels/types whose exports are the modules
 * exercised here.
 */

import type { IntegrationTarget, McpServerStatus, Model } from '@dirijen/protocol/adapter';
import { AdapterInvalidError } from '@dirijen/protocol/adapter';
import * as v from 'valibot';
import { attentionFor, type CapabilityInput, capabilitiesFor } from '../src/common/capabilities.ts';
import { validateSpec } from '../src/common/validate.ts';
import { discoverCommandsWithFs, parseCommandMarkdownSummary } from '../src/data/commands-pure.ts';
import { get, isRecord, jsonObjectSchema, num, obj, str } from '../src/data/get.ts';
import { mergeRuntimeEnv, resolveConfigDir, resolveHomeDir } from '../src/data/helpers.ts';
import {
  classifyFailureMessage,
  classifyResumeError,
  epochMillis,
  extractTextBlocks,
  formatQuestionsDetail,
  quotaStatus,
  quotaStatusForPercent,
  sanitizeAuthLabel,
  truncateSessionTitle,
  truncateText,
} from '../src/data/helpers-pure.ts';
import {
  assertSafeIntegrationName,
  globalSkillsRoot,
  inspectMcpTarget,
  mcpEnvRecord,
  skillDirFor,
  skillFileFor,
} from '../src/data/integrations-pure.ts';
import {
  mcpStatusesFromRecord,
  normalizeMcpStatus,
  parseConfigObjectText,
  sanitizeMcpTarget,
  stripJsonc,
} from '../src/data/mcp-pure.ts';
import { uniqueModels } from '../src/data/models-spec.ts';
import { permissionModesFrom } from '../src/data/permissions.ts';
import { toolFileChangesFromInput } from '../src/tools/changes.ts';
import { changeFromUnifiedDiff, summarizeUnifiedDiff } from '../src/tools/diff-lines.ts';
import { normalizeToolEvent } from '../src/tools/mappers.ts';

type CaseId =
  | 'get_and_guards'
  | 'schema_object'
  | 'capabilities_derivation'
  | 'attention_derivation'
  | 'validate_spec'
  | 'models_dedupe'
  | 'permission_order'
  | 'command_markdown'
  | 'commands_discovery_merge'
  | 'helpers_text'
  | 'helpers_failure'
  | 'helpers_env_time'
  | 'mcp_normalize'
  | 'mcp_sanitize_command'
  | 'mcp_record_and_jsonc'
  | 'mcp_read_json_config'
  | 'integration_names_paths'
  | 'integration_inspect_mcp'
  | 'tools_diff_counts'
  | 'tools_normalize_result_changes';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const throwsAdapterInvalid = (fn: () => void): boolean => {
  try {
    fn();
    return false;
  } catch (error) {
    return error instanceof AdapterInvalidError && error.code === 'ADAPTER_INVALID';
  }
};

const server = (
  name: string,
  status: McpServerStatus['status'],
  source: McpServerStatus['source'],
  extra: Partial<McpServerStatus> = {},
): McpServerStatus => ({ name, status, source, ...extra });

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'get_and_guards') {
    const root = { a: { b: [10, { c: 'x' }] }, empty: '', zero: 0, nil: null };
    if (get(root, 'a', 'b', 0) !== 10) return false;
    if (get(root, 'a', 'b', 1, 'c') !== 'x') return false;
    if (get(root, 'missing', 'deep') !== undefined) return false;
    if (get(root, 'a', 0) !== undefined) return false;
    if (get(root, 'zero') !== 0) return false;
    if (str('x') !== 'x' || str('') !== undefined || str(1) !== undefined) return false;
    if (num(3) !== 3 || num(Number.NaN) !== undefined || num('3') !== undefined) return false;
    if (obj({}) === undefined || obj([]) !== undefined || obj(null) !== undefined) return false;
    if (!isRecord({ a: 1 }) || isRecord(null) || isRecord([])) return false;
    return true;
  }
  if (id === 'schema_object') {
    const good = v.safeParse(jsonObjectSchema, { a: 1 });
    const bad = v.safeParse(jsonObjectSchema, [1]);
    if (!good.success || good.output['a'] !== 1) return false;
    if (bad.success) return false;
    const badNull = v.safeParse(jsonObjectSchema, null);
    return !badNull.success;
  }
  if (id === 'capabilities_derivation') {
    const empty = capabilitiesFor({}, { selectModel: false });
    if (empty.streaming !== true || empty.resume !== true) return false;
    if (empty.mcp || empty.images || empty.commands || empty.fork || empty.modes) return false;
    if (empty.cancel || empty.structuredOutput || empty.effort || empty.login) return false;
    if (empty.selectModel) return false;

    const claimed = capabilitiesFor(
      {
        capabilities: { mcp: true, modes: true, cancel: true, images: true, resume: false, streaming: false },
        commands: [],
        login: { argv: ['login'] },
      },
      { selectModel: true },
    );
    if (claimed.mcp || claimed.modes || claimed.cancel || claimed.images) return false;
    if (claimed.streaming !== false || claimed.resume !== false) return false;
    if (claimed.commands !== true || claimed.login !== true) return false;
    if (claimed.selectModel !== true) return false;

    const sourced: CapabilityInput = {
      permissions: { flag: '--sandbox', modes: { plan: 'plan' } },
      launch: {
        argv: ['a'],
        mcpConfig: { flag: '--mcp' },
        attach: { flag: '--img' },
        fork: { flag: '--fork' },
        outputSchema: { flag: '--schema' },
        effort: { flag: '--effort' },
      },
      listCommands: async () => [],
    };
    const full = capabilitiesFor(sourced, { selectModel: true });
    if (!full.mcp || !full.images || !full.fork || !full.modes) return false;
    if (!full.commands || !full.structuredOutput || !full.effort) return false;
    return full.cancel === false;
  }
  if (id === 'attention_derivation') {
    const none = attentionFor(undefined);
    if (none.structured || none.persistence !== 'none') return false;
    if (none.policyBinding || none.policyIntercept) return false;
    if (none.kinds.length !== 1 || none.kinds[0] !== 'permission') return false;
    if (none.outcomes.length !== 0) return false;

    const structured = attentionFor({
      structured: true,
      kinds: ['permission', 'question', 'form'],
      persistence: 'session',
      policyBinding: true,
    });
    if (!structured.structured || structured.persistence !== 'session') return false;
    if (!structured.policyBinding || !structured.policyIntercept) return false;
    if (!structured.outcomes.includes('selected')) return false;
    if (!structured.outcomes.includes('answers')) return false;
    if (!structured.outcomes.includes('submitted')) return false;
    if (!structured.outcomes.includes('approved') || !structured.outcomes.includes('rejected')) return false;
    if (!structured.outcomes.includes('cancelled') || !structured.outcomes.includes('timed_out'))
      return false;
    if (!structured.outcomes.includes('deferred')) return false;

    const noQuestion = attentionFor({ structured: true, kinds: ['permission'] });
    if (noQuestion.outcomes.includes('answers') || noQuestion.outcomes.includes('submitted')) return false;
    if (!noQuestion.policyIntercept) return false;
    const unstructuredWithKinds = attentionFor({ structured: false, kinds: ['question'] });
    return unstructuredWithKinds.outcomes.length === 0 && unstructuredWithKinds.kinds[0] === 'question';
  }
  if (id === 'validate_spec') {
    validateSpec({ id: 'mytool' });
    validateSpec({ id: 'a1-b' });
    validateSpec({ id: 'a', attention: { structured: true } });
    validateSpec({ id: 'a', attention: { structured: false, onNoAnswer: 'deny' } });
    if (!throwsAdapterInvalid(() => validateSpec({ id: 'MyTool' }))) return false;
    if (!throwsAdapterInvalid(() => validateSpec({ id: '' }))) return false;
    if (!throwsAdapterInvalid(() => validateSpec({ id: '-tool' }))) return false;
    if (!throwsAdapterInvalid(() => validateSpec({ id: 'a', attention: { structured: false } })))
      return false;
    if (!throwsAdapterInvalid(() => validateSpec({ id: 'a', attention: { structured: 'yes' as never } }))) {
      return false;
    }
    if (
      !throwsAdapterInvalid(() =>
        validateSpec({ id: 'a', attention: { structured: false, onNoAnswer: 'bogus' as never } }),
      )
    ) {
      return false;
    }
    return true;
  }
  if (id === 'models_dedupe') {
    const models: Model[] = [
      { id: 'a', name: 'First' },
      { id: 'b' },
      { id: 'a', name: 'Second' },
      { id: 'c', name: 'Third' },
    ];
    const out = uniqueModels(models);
    if (out.length !== 3) return false;
    if (out[0]?.id !== 'a' || out[0]?.name !== 'First') return false;
    if (out[1]?.id !== 'b') return false;
    if (out[2]?.id !== 'c') return false;
    return uniqueModels([]).length === 0;
  }
  if (id === 'permission_order') {
    if (permissionModesFrom(undefined).length !== 0) return false;
    const out = permissionModesFrom({ zeta: 'z', plan: 'p', alpha: 'a', ask: 'q', beta: 'b' });
    const ids = out.map((mode) => mode.id);
    if (ids.join(',') !== 'ask,plan,alpha,beta,zeta') return false;
    const onlyExtra = permissionModesFrom({ z: '1', a: '2' });
    return onlyExtra.map((mode) => mode.id).join(',') === 'a,z';
  }
  if (id === 'command_markdown') {
    const fm = parseCommandMarkdownSummary(
      '---\nname: "deploy"\ndescription: \'Ship it\'\nargument-hint: env\n---\n# ignored\nbody',
    );
    if (fm.name !== 'deploy' || fm.description !== 'Ship it' || fm.hint !== 'env') return false;
    const block = parseCommandMarkdownSummary(
      '---\nname: x\ndescription: |\n---\n# Heading\nFirst real line\nsecond',
    );
    if (block.name !== 'x' || block.description !== 'First real line') return false;
    const noFm = parseCommandMarkdownSummary('# Title\n\n  Run tests  ');
    if (noFm.description !== 'Run tests') return false;
    const crlf = parseCommandMarkdownSummary('---\r\nname: win\r\ndescription: d\r\n---\r\nbody');
    if (crlf.name !== 'win' || crlf.description !== 'd') return false;
    const long = parseCommandMarkdownSummary(`${'a'.repeat(200)}\n`);
    if (long.description === undefined || long.description.length !== 160) return false;
    if (!long.description.endsWith('…')) return false;
    const empty = parseCommandMarkdownSummary('');
    return empty.description === undefined && empty.name === undefined;
  }
  if (id === 'commands_discovery_merge') {
    const builtIn = [
      { name: 'b', description: 'one' },
      { name: '', description: 'dropped' },
      { name: 'a b', description: 'dropped too' },
      { name: 'a', description: 'A1' },
      { name: 'b', description: 'duplicate' },
    ];
    const fakeFs = {
      readDir: async (): Promise<never[]> => [],
      readFile: async (): Promise<string> => '',
    };
    const merged = await discoverCommandsWithFs([], builtIn, fakeFs);
    if (merged.length !== 2) return false;
    if (merged[0]?.name !== 'b' || merged[0]?.description !== 'one') return false;
    if (merged[1]?.name !== 'a' || merged[1]?.description !== 'A1') return false;
    const discoveryFs = {
      readDir: async (dir: string) =>
        dir === '/skills'
          ? [
              {
                name: 'alpha',
                isDirectory: () => true,
                isFile: () => false,
                isSymbolicLink: () => false,
              },
            ]
          : [],
      readFile: async (path: string) =>
        path === '/skills/alpha/SKILL.md'
          ? '---\nname: alpha\ndescription: Alpha\n---\nBody'
          : Promise.reject(new Error('ENOENT')),
    };
    const discovered = await discoverCommandsWithFs(
      [{ dir: '/skills', kind: 'skills', prefix: 'skill:' }],
      [],
      discoveryFs,
    );
    return (
      discovered.length === 1 &&
      discovered[0]?.name === 'skill:alpha' &&
      discovered[0]?.description === 'Alpha'
    );
  }
  if (id === 'helpers_text') {
    if (truncateText('hello', 10) !== 'hello') return false;
    if (truncateText('hello', 0) !== '') return false;
    if (truncateText('hello', -1) !== '') return false;
    if (truncateText('hello', 4) !== 'hel…') return false;
    if (truncateText('hello', 1) !== '…') return false;
    if (truncateText('hello', 1, { preferPrefixWhenTight: true }) !== 'h') return false;
    if (truncateText('hello', 4, { ellipsis: '...' }) !== 'h...') return false;
    if (truncateSessionTitle(undefined) !== undefined) return false;
    if (truncateSessionTitle('   ') !== undefined) return false;
    if (truncateSessionTitle('  a   b  ') !== 'a b') return false;
    if (truncateSessionTitle('abcdef', 4) !== 'a...') return false;
    if (extractTextBlocks('text') !== 'text') return false;
    if (extractTextBlocks('') !== undefined) return false;
    if (
      extractTextBlocks(
        [{ type: 'text', text: 'a' }, { type: 'text', text: '' }, 3, { type: 'text', text: 'b' }],
        '|',
      ) !== 'a|b'
    ) {
      return false;
    }
    if (extractTextBlocks([{ type: 'image' }]) !== undefined) return false;
    const questions = [
      {
        id: 'q1',
        prompt: 'Pick one',
        options: [
          { id: 'a', label: 'Alpha' },
          { id: 'b', label: 'Beta' },
        ],
      },
      { id: 'q2', prompt: 'Free text' },
    ];
    if (formatQuestionsDetail(questions) !== 'Pick one\n  - Alpha\n  - Beta\nFree text') return false;
    return true;
  }
  if (id === 'helpers_failure') {
    if (classifyFailureMessage(undefined) !== 'provider_error') return false;
    if (classifyFailureMessage('429 too many requests') !== 'rate_limit') return false;
    if (classifyFailureMessage('rate limit exceeded') !== 'rate_limit') return false;
    if (classifyFailureMessage('quota exhausted') !== 'usage_limit') return false;
    if (classifyFailureMessage('invalid api key') !== 'auth') return false;
    if (classifyFailureMessage('network reset') !== 'transport_error') return false;
    if (classifyFailureMessage('some provider bug') !== 'provider_error') return false;
    if (classifyResumeError(undefined) !== null) return false;
    if (classifyResumeError('random failure') !== null) return false;
    const resume = classifyResumeError('session not found', 'native-1');
    if (resume === null || resume.code !== 'ADAPTER_FAILED') return false;
    if (!resume.message.includes("'native-1'")) return false;
    const noId = classifyResumeError('unauthorized');
    return noId !== null && !noId.message.includes("'");
  }
  if (id === 'helpers_env_time') {
    const ctx = { env: () => ({ BASE: 'b', DROP: 'd' }) };
    const merged = mergeRuntimeEnv(ctx, { DROP: undefined, EXTRA: 'e' });
    if (merged['BASE'] !== 'b' || merged['EXTRA'] !== 'e' || merged['DROP'] !== 'd') return false;
    if (mergeRuntimeEnv(ctx, undefined)['BASE'] !== 'b') return false;
    if (resolveHomeDir({ HOME: '/home/a', USERPROFILE: '/w' }) !== '/home/a') return false;
    if (resolveHomeDir({ HOME: '  ', USERPROFILE: '/w' }) !== '/w') return false;
    if (resolveHomeDir({}, '/fallback') !== '/fallback') return false;
    if (resolveHomeDir({}, undefined, '/fallback-two') !== '/fallback-two') return false;
    if (
      mergeRuntimeEnv(undefined, { CALLER: 'y' }, { HOST: 'x' })['HOST'] !== 'x' ||
      mergeRuntimeEnv(undefined, { CALLER: 'y' }, { HOST: 'x' })['CALLER'] !== 'y'
    ) {
      return false;
    }
    if (resolveConfigDir({ defaultSubpath: 'cfg', env: {}, fallbackHome: '/fb' }) !== '/fb/cfg') {
      return false;
    }
    if (
      resolveConfigDir({
        explicit: '  /x  ',
        defaultSubpath: 'cfg',
        env: { E: '/e' },
        envVar: 'E',
        homeDir: '/h',
      }) !== '/x'
    ) {
      return false;
    }
    if (
      resolveConfigDir({ defaultSubpath: 'cfg', env: { E: ' /e ' }, envVar: 'E', homeDir: '/h' }) !== '/e'
    ) {
      return false;
    }
    if (resolveConfigDir({ defaultSubpath: 'cfg', env: {}, envVar: 'E', homeDir: '/h' }) !== '/h/cfg') {
      return false;
    }
    if (epochMillis('1970-01-01T00:00:01.000Z') !== 1000) return false;
    if (epochMillis('not-a-date') !== undefined) return false;
    if (epochMillis(5) !== 5000) return false;
    if (epochMillis(200000000000) !== 200000000000) return false;
    if (epochMillis(0) !== undefined || epochMillis(-1) !== undefined) return false;
    if (quotaStatus('allowed') !== 'allowed' || quotaStatus('warning') !== 'warning') return false;
    if (quotaStatus('rejected') !== 'rejected' || quotaStatus('other') !== undefined) return false;
    if (quotaStatusForPercent(undefined) !== 'allowed') return false;
    if (quotaStatusForPercent(89) !== 'allowed') return false;
    if (quotaStatusForPercent(90) !== 'warning') return false;
    if (quotaStatusForPercent(99) !== 'warning') return false;
    if (quotaStatusForPercent(100) !== 'rejected') return false;
    if (sanitizeAuthLabel(undefined) !== undefined) return false;
    if (sanitizeAuthLabel('   ') !== undefined) return false;
    if (sanitizeAuthLabel('  Acme   Corp  ') !== 'Acme Corp') return false;
    if (sanitizeAuthLabel('sk-secret-token') !== undefined) return false;
    if (sanitizeAuthLabel('Bearer abc') !== undefined) return false;
    if (sanitizeAuthLabel('a'.repeat(40)) !== undefined) return false;
    if (sanitizeAuthLabel('Acme Corp', 8) !== 'Acme ...') return false;
    const longLabel = sanitizeAuthLabel(`${'L'.repeat(100)} corp`, 12);
    return longLabel === 'LLLLLLLLL...';
  }
  if (id === 'mcp_normalize') {
    if (normalizeMcpStatus(' connected ') !== 'connected') return false;
    if (normalizeMcpStatus('READY') !== 'connected') return false;
    if (normalizeMcpStatus('starting') !== 'connecting') return false;
    if (normalizeMcpStatus('errored') !== 'failed') return false;
    if (normalizeMcpStatus('needs-auth') !== 'needs_auth') return false;
    if (normalizeMcpStatus('authentication_required') !== 'needs_auth') return false;
    if (normalizeMcpStatus('off') !== 'disabled') return false;
    if (normalizeMcpStatus('not_started') !== 'configured') return false;
    if (normalizeMcpStatus('constructor') !== 'configured') return false;
    if (normalizeMcpStatus('__proto__') !== 'configured') return false;
    if (normalizeMcpStatus(undefined) !== 'configured') return false;
    if (normalizeMcpStatus(12) !== 'configured') return false;
    return true;
  }
  if (id === 'mcp_sanitize_command') {
    if (sanitizeMcpTarget({}) !== undefined) return false;
    if (sanitizeMcpTarget({ command: '   ' }) !== undefined) return false;
    if (sanitizeMcpTarget({ command: 'npx', args: ['pkg'] }) !== 'npx pkg') return false;
    if (sanitizeMcpTarget({ command: 'node', args: ['-y', 'ENV=1', '--quiet'] }) !== 'node') return false;
    if (sanitizeMcpTarget({ command: 'node', args: ['--secret', 'hidden', 'pkg'] }) !== 'node pkg')
      return false;
    if (sanitizeMcpTarget({ command: 'node', args: ['/opt/bin/server.js'] }) !== 'node server.js')
      return false;
    if (sanitizeMcpTarget({ command: ['/usr/bin/uvx'], args: ['--stdio', 'mcp-pkg'] }) !== 'uvx mcp-pkg') {
      return false;
    }
    const statuses = mcpStatusesFromRecord(
      {
        alpha: { command: 'npx', args: ['pkg'], disabled: true },
        beta: { command: 'srv', type: 'sse' },
        gamma: { command: 'node', args: ['x'], enabled: false },
        bad: 'not-an-object',
        empty: {},
      },
      { source: 'config', scope: 'user', toolGroups: new Map([['alpha', ['tool1']]]) },
    );
    if (statuses.length !== 4) return false;
    const alpha = statuses.find((item) => item.name === 'alpha');
    const beta = statuses.find((item) => item.name === 'beta');
    const empty = statuses.find((item) => item.name === 'empty');
    if (alpha === undefined || beta === undefined || empty === undefined) return false;
    if (alpha.status !== 'disabled' || alpha.transport !== 'stdio' || alpha.target !== 'npx pkg')
      return false;
    if (alpha.scope !== 'user' || alpha.tools?.join(',') !== 'tool1') return false;
    if (beta.status !== 'configured' || beta.transport !== 'sse') return false;
    if (beta.target !== 'srv') return false;
    if (empty.transport !== undefined || empty.target !== undefined) return false;
    return mcpStatusesFromRecord(null, { source: 'runtime' }).length === 0;
  }
  if (id === 'mcp_record_and_jsonc') {
    const jsonc = '{\n // comment\n "a": 1, /* block */\n "b": "x // not comment",\n "c": [1,2,],\n}\n';
    const stripped = stripJsonc(jsonc);
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripped);
    } catch {
      return false;
    }
    if (parsed === null || typeof parsed !== 'object') return false;
    const rec = parsed as Record<string, unknown>;
    if (rec['a'] !== 1 || rec['b'] !== 'x // not comment') return false;
    if (!Array.isArray(rec['c']) || rec['c'].length !== 2) return false;
    if (stripJsonc('{"s":"a\\"b,}"}') !== '{"s":"a\\"b,}"}') return false;
    return true;
  }
  if (id === 'mcp_read_json_config') {
    const objOk = parseConfigObjectText('{"a":1}', false);
    if (objOk === undefined || objOk['a'] !== 1) return false;
    if (parseConfigObjectText('[1]', false) !== undefined) return false;
    if (parseConfigObjectText('{bad', false) !== undefined) return false;
    if (parseConfigObjectText('', false) !== undefined) return false;
    const jsonc = parseConfigObjectText('{\n // comment\n "a": 1, /* inline */\n "c": [1,2,],\n}\n', true);
    return jsonc !== undefined && jsonc['a'] === 1 && Array.isArray(jsonc['c']) && jsonc['c'].length === 2;
  }
  if (id === 'integration_names_paths') {
    assertSafeIntegrationName('dirijen');
    assertSafeIntegrationName('a.b_c-d');
    const bad = ['', '.', '..', '-a', '.a', 'a/b', 'a b', 'a\\b'];
    for (const name of bad) {
      let threw = false;
      try {
        assertSafeIntegrationName(name);
      } catch {
        threw = true;
      }
      if (!threw) return false;
    }
    if (globalSkillsRoot({ HOME: '/home/user' }) !== '/home/user/.agents/skills') return false;
    if (globalSkillsRoot({}, undefined, '/fallback') !== '/fallback/.agents/skills') return false;
    if (skillDirFor('/root', 'skill') !== '/root/skill') return false;
    if (skillFileFor('/root', 'skill') !== '/root/skill/SKILL.md') return false;
    let skillThrew = false;
    try {
      skillDirFor('/root', '../escape');
    } catch {
      skillThrew = true;
    }
    if (!skillThrew) return false;
    if (mcpEnvRecord({ name: 'n', transport: 'stdio' }) !== undefined) return false;
    if (mcpEnvRecord({ name: 'n', transport: 'stdio', env: [] }) !== undefined) return false;
    const env = mcpEnvRecord({
      name: 'n',
      transport: 'stdio',
      env: [
        { name: 'A', value: '1' },
        { name: '', value: 'skip' },
        { name: 'B', value: '2' },
      ],
    });
    if (env === undefined || env['A'] !== '1' || env['B'] !== '2') return false;
    return Object.keys(env).length === 2;
  }
  if (id === 'integration_inspect_mcp') {
    const notMcp: IntegrationTarget = { id: 't', kind: 'skill', name: 's' };
    const nonMcp = inspectMcpTarget(notMcp, []);
    if (nonMcp.supported || nonMcp.installed || nonMcp.detail !== 'Not an MCP target.') return false;

    const target: IntegrationTarget = {
      id: 't',
      kind: 'mcp',
      name: 'github',
      mcp: { name: 'github', transport: 'stdio', command: 'npx', args: ['pkg'] },
    };
    const missing = inspectMcpTarget(target, []);
    if (missing.installed || !missing.supported || missing.detail !== 'Not configured.') return false;

    const forServer = (entry: McpServerStatus): ReturnType<typeof inspectMcpTarget> =>
      inspectMcpTarget(target, [entry]);

    const upToDate = forServer(server('github', 'connected', 'config', { target: 'npx pkg' }));
    if (!upToDate.installed || upToDate.upToDate !== true) return false;
    if (upToDate.location !== 'config') return false;

    const differing = forServer(
      server('github', 'connected', 'config', { target: 'npx other', scope: 'user' }),
    );
    if (differing.upToDate !== false || differing.location !== 'config:user') return false;
    if (!differing.detail?.includes('differs')) return false;

    const disabled = forServer(server('github', 'disabled', 'session', { target: 'npx pkg' }));
    if (disabled.detail !== 'Configured but disabled.') return false;
    if (disabled.location !== 'session') return false;

    const failing = forServer(server('github', 'needs_auth', 'runtime'));
    if (failing.upToDate !== undefined) return false;
    if (!failing.detail?.includes("'needs_auth'")) return false;

    const noTarget = forServer(server('github', 'configured', 'config'));
    if (noTarget.upToDate !== undefined) return false;
    return true;
  }
  if (id === 'tools_diff_counts') {
    const mixed = [
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,3 +1,4 @@',
      ' keep',
      '-old line',
      '+new line',
      '+extra line',
    ].join('\n');
    const addedOnly = ['--- /dev/null', '+++ b/new.ts', '@@ -0,0 +1,2 @@', '+one', '+two'].join('\n');
    const removedOnly = ['--- a/old.ts', '+++ /dev/null', '@@ -1,2 +0,0 @@', '-one', '-two'].join('\n');
    const contextOnly = ['--- a/same.ts', '+++ b/same.ts', '@@ -1,2 +1,2 @@', ' one', ' two'].join('\n');
    const crlf = mixed.replace(/\n/g, '\r\n');
    const mixedCounts = summarizeUnifiedDiff(mixed);
    if (mixedCounts.addedLines !== 2 || mixedCounts.removedLines !== 1) return false;
    const addedCounts = summarizeUnifiedDiff(addedOnly);
    if (addedCounts.addedLines !== 2 || addedCounts.removedLines !== 0) return false;
    const removedCounts = summarizeUnifiedDiff(removedOnly);
    if (removedCounts.addedLines !== 0 || removedCounts.removedLines !== 2) return false;
    const contextCounts = summarizeUnifiedDiff(contextOnly);
    if (contextCounts.addedLines !== 0 || contextCounts.removedLines !== 0) return false;
    const crlfCounts = summarizeUnifiedDiff(crlf);
    if (crlfCounts.addedLines !== 2 || crlfCounts.removedLines !== 1) return false;

    // The fallback branch builds the canonical change through the same pure
    // helper used by diffContent for marker-less diff snippets.
    const snippet = '+added one\n+added two\n-removed one\n context';
    const change = changeFromUnifiedDiff('/workspace/src/app.ts', snippet);
    return (
      change.path === '/workspace/src/app.ts' &&
      change.change === 'edit' &&
      change.unified === snippet &&
      change.addedLines === 2 &&
      change.removedLines === 1
    );
  }
  if (id === 'tools_normalize_result_changes') {
    const unified = ['--- a/src/app.ts', '+++ b/src/app.ts', '@@ -1,2 +1,2 @@', '-old', '+new'].join('\n');
    const normalized = normalizeToolEvent({
      type: 'tool.result',
      id: 't1',
      status: 'ok',
      title: 'work/.env',
      result: { type: 'diff', path: '/work/.env', unified },
    });
    if (normalized.type !== 'tool.result') return false;
    const changes = normalized.activity?.changes;
    if (changes === undefined || changes.length !== 1) return false;
    const change = changes[0];
    if (
      change === undefined ||
      change.path !== '/work/.env' ||
      change.change !== 'edit' ||
      change.unified !== unified ||
      change.addedLines !== 1 ||
      change.removedLines !== 1
    ) {
      return false;
    }
    const defaultPatch = [
      '*** Begin Patch',
      '*** Update File: src/a.ts',
      '@@',
      '-x',
      '+y',
      '*** End Patch',
    ].join('\n');
    const defaultChanges = toolFileChangesFromInput(defaultPatch);
    if (
      defaultChanges.length !== 1 ||
      defaultChanges[0]?.path !== 'src/a.ts' ||
      defaultChanges[0]?.addedLines !== 1 ||
      defaultChanges[0]?.removedLines !== 1
    ) {
      return false;
    }
    const customChanges = toolFileChangesFromInput('CUSTOM', {
      formats: [
        {
          parsePatchText: (text) =>
            text === 'CUSTOM'
              ? [
                  {
                    path: 'custom.ts',
                    change: 'edit',
                    unified: 'CUSTOM',
                    addedLines: 1,
                    removedLines: 0,
                  },
                ]
              : [],
        },
      ],
    });
    return customChanges.length === 1 && customChanges[0]?.path === 'custom.ts';
  }
  return false;
};

export const checkHarnessKitCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const harnessKitCasesHold = () => lastCase === 'none' || caseHolds;
