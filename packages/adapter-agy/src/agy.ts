/**
 * Antigravity (`agy`) — a TypeScript adapter spec over ACP.
 *
 * VERIFIED 2026-11-28 against `agy 1.5.19`, `agy acp` (JSON-RPC 2.0 over stdio).
 * Fixtures: test/fixtures/acp-agy-{permission,question}.ndjson.
 *
 * The one wrapper here that can genuinely ASK mid-turn. `agy` has no exec-mode
 * approval channel (`--dangerously-skip-permissions` is all-or-nothing), so ACP's
 * `session/request_permission` is the only real channel — and it is observed, not
 * assumed: the captured fixture contains a genuine request with
 * `options: [allow/allow_once, deny/reject_once]` for a `run_command` tool.
 *
 * Three harness facts that live HERE, not in the transport:
 *
 *   1. `ask_question` is NOT a permission request. agy emits an ordinary
 *      `tool_call` named `ask_question` and then ENDS the turn, so the answer is
 *      the NEXT turn (`behaviour: 'turn-ending'`). Treating it as blocking would
 *      leave the turn waiting forever.
 *   2. Its permission fields are `args.CommandLine` / `args.Path`, not the
 *      ACP-standard shape.
 *   3. A `run_command` that outlives `WaitMsBeforeAsync` keeps running as a
 *      background task: its result text carries the task id
 *      (`<conversation>/task-<n>`), and completion is injected back as a
 *      system message naming that same id (`Task id "…" finished with
 *      result:` — or `was canceled`). Both sentences are recognised in
 *      `backgroundFromUpdate` below; a "stabilized" wake (the command is
 *      waiting for input) deliberately does NOT close the task.
 */
import { join } from 'node:path';
import { type AcpAdapterSpec, acpModeSetParams } from '@dirijen/acp';
import { discoverCommandsFromSources, get, resolveHomeDir, str } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, Command } from '@dirijen/protocol/adapter';

export async function listAgyCommands(
  opts: { cwd?: string; env?: Record<string, string>; appDataDir?: string; ctx?: AdapterCtx } = {},
): Promise<Command[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const home = resolveHomeDir(opts.env, ctx.homeDir());
  const appDataDir = opts.appDataDir ?? opts.env?.[agyDescriptor.appDataDirEnv];
  const userGeminiDir = appDataDir
    ? join(appDataDir, '..')
    : join(home, agyDescriptor.defaultHomeSubpath, agyDescriptor.appDir);
  return discoverCommandsFromSources(
    [
      ...(opts.cwd
        ? [
            { dir: join(opts.cwd, '.agent', 'workflows'), kind: 'markdown' as const },
            { dir: join(opts.cwd, '.agents', 'workflows'), kind: 'markdown' as const },
            { dir: join(opts.cwd, '.agent', 'skills'), kind: 'skills' as const, prefix: 'skill:' },
            { dir: join(opts.cwd, '.agents', 'skills'), kind: 'skills' as const, prefix: 'skill:' },
          ]
        : []),
      ...(appDataDir ? [{ dir: join(appDataDir, 'skills'), kind: 'skills' as const, prefix: 'skill:' }] : []),
      { dir: join(userGeminiDir, 'skills'), kind: 'skills' as const, prefix: 'skill:' },
      { dir: join(userGeminiDir, 'global_workflows'), kind: 'markdown' as const },
      { dir: join(home, '.agents', 'skills'), kind: 'skills' as const, prefix: 'skill:' },
    ],
    [],
    {
      fs: {
        readDir: (dir) => ctx.fs.readdir(dir, { withFileTypes: true }),
        readFile: (file) => ctx.fs.readFile(file, 'utf8'),
      },
    },
  );
}

import { agyCompactFromTurn, parseAgyLoginStatus, questionFromUpdate } from './agy-events-pure.ts';
import { readAgyHistory } from './agy-history.ts';
import { backgroundFromUpdate } from './agy-markers.ts';
import { createAgyIntegrationMethods, listAgyMcpServers } from './agy-mcp.ts';
import { listAgyConversations } from './agy-sessions.ts';
import { agyTools } from './agy-tools.ts';
import { AGY_AUTH, agyDescriptor } from './descriptor.ts';

export { agyCompactFromTurn, backgroundFromUpdate, parseAgyLoginStatus, questionFromUpdate };

/**
 * `agy models` prints no sizes. This is what turns on its Gemini models report,
 * and a turn's own report overrides it. Its other models are left unsized.
 */
const GEMINI_CONTEXT_WINDOW = 1_048_576;

export const agySpec: AcpAdapterSpec = {
  id: agyDescriptor.id,
  name: agyDescriptor.name,
  homepage: agyDescriptor.homepage,
  // T0: it speaks ACP natively, so the transport does the framing.
  tier: 'T0',
  usageProfile: {
    verified: true,
    missesTokens: false,
    reportsCost: false,
    costReport: 'session-total',
    cacheInInput: false,
    reasoningSeparate: false,
  },

  probe: {
    binary: agyDescriptor.binary,
    version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
    auth: {
      kind: 'anyOf',
      checks: [
        {
          kind: 'command',
          args: [...agyDescriptor.loginStatusArgs],
          parse: parseAgyLoginStatus,
        },
        { kind: 'env', names: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], mode: 'api-key' },
      ],
    },
  },

  login: { argv: [agyDescriptor.binary, ...agyDescriptor.loginArgs] },

  // `effort`/`config`: agy advertises config options at session setup —
  // including `thought_level` (low/medium/high/xhigh) — and accepts
  // `session/set_config_option` for them (verified live, `agy 1.5.19`).
  capabilities: { streaming: true, resume: true, mcp: true, login: true, effort: true, config: true },

  compact: {
    prompt: '/compact',
    holdPromptUsage: true,
    fromTurn: agyCompactFromTurn,
  },

  // agy's backgrounded `run_command`: still running under a task id in its
  // result text, finished by an injected system message naming the same id.
  markers: [backgroundFromUpdate],

  argv: [agyDescriptor.binary, ...agyDescriptor.acpArgs],

  tools: agyTools,

  attention: {
    structured: true,
    kinds: ['permission', 'question'],
    persistence: 'none',
    policyBinding: false,
    // Not required when structured, but declared so a non-interactive caller has a
    // defined answer instead of a hang.
    onNoAnswer: 'deny',

    // agy's own vocabulary for a permission prompt's human-facing fields.
    permission: {
      detail: (toolCall) => str(get(toolCall, 'args', 'CommandLine')),
      command: (toolCall) => str(get(toolCall, 'args', 'CommandLine')),
      path: (toolCall) => str(get(toolCall, 'args', 'Path')),
    },

    question: questionFromUpdate,
  },

  // ACP's own mode method (not vendor vocabulary), so a caller can switch the
  // agent's operating mode between turns. Re-sent every turn like the model,
  // because a fresh process starts on the harness's default mode.
  modes: {
    set: {
      method: 'session/set_mode',
      params: (vars) => acpModeSetParams(vars),
    },
  },

  // agy's OWN mode ids. Our canonical ids are TRANSLATED through this map before
  // `session/set_mode`, so `ask` becomes agy's `default` instead of being sent
  // raw and rejected. `agy`'s own `auto` mode still asks before irreversible
  // actions, so `bypass` additionally launches `agy acp` with
  // `--dangerously-skip-permissions` (and toggles trigger a reopen with resume).
  permissions: {
    modes: {
      ask: 'default',
      'accept-edits': 'accept-edits',
      plan: 'plan',
      bypass: 'auto',
    },
  },
  modeLaunchArgs: {
    bypass: {
      args: ['--dangerously-skip-permissions'],
      name: 'Bypass',
      detail: 'Auto-approve all tool permission requests (--dangerously-skip-permissions).',
    },
  },

  models: {
    // `agy models` prints a "Fetching..." banner, then "<id>\t<name>" lines.
    list: {
      args: ['models'],
      parse: (stdout) =>
        stdout
          .split(/\r?\n/)
          .map((line) => /^(\S+)\t+(.+)$/.exec(line))
          .filter((match): match is RegExpExecArray => match !== null)
          .map((match) => {
            const id = (match[1] as string).trim();
            return {
              id,
              name: (match[2] as string).trim(),
              ...(id.startsWith('gemini-') ? { contextWindow: GEMINI_CONTEXT_WINDOW } : {}),
            };
          }),
    },
    // session/new|load -> models.availableModels[{modelId,name}], currentModelId.
    session: {
      list: (result) => {
        const value = get(result, 'models', 'availableModels');
        return Array.isArray(value) ? value : undefined;
      },
      id: (element) => str(get(element, 'modelId')),
      name: (element) => str(get(element, 'name')),
      current: (result) => str(get(result, 'models', 'currentModelId')),
    },
    // `session/set_model` -> {} on success, -32602 "Unknown model ID" otherwise.
    // Re-sent every turn: a switch does NOT survive a new process.
    set: {
      method: 'session/set_model',
      params: ({ session, model }) => ({ sessionId: session, modelId: model }),
    },
  },

  auth: AGY_AUTH,

  // Its own saved conversations, from `agy conversations list`. The table carries no
  // directory column, so entries have no cwd — see agy-sessions.ts for why a scope
  // cannot be applied rather than returning nothing.
  nativeSessions: listAgyConversations,
  nativeHistory: readAgyHistory,
  mcpServers: (mcpOpts) => listAgyMcpServers({ ...(mcpOpts.env === undefined ? {} : { env: mcpOpts.env }) }),
  ...createAgyIntegrationMethods(),
  listCommands: (cmdOpts) =>
    listAgyCommands({
      ...(cmdOpts.cwd === undefined ? {} : { cwd: cmdOpts.cwd }),
      ...(cmdOpts.env === undefined ? {} : { env: cmdOpts.env }),
    }),
};
