/**
 * OpenCode over ACP (`opencode acp`): the wrapper's long-lived path.
 *
 * VERIFIED 2026-11-29 against `opencode 1.18.35`, live, in one process:
 *
 *   1. Sessions: two prompts ran in one `session/new`, and the second recalled the first.
 *      That is what `openSession` keeps: the process, not only the conversation id.
 *   2. Model: `session/set_model {modelId}` answers `{}`. This build reports its models
 *      as `configOptions`, which the setup does not read, so the model list comes from
 *      `opencode models` as the exec spec does.
 *   3. Mode: `session/set_mode {modeId}` answers `{}` (`build` is the default, `plan`
 *      is there, and the agents it lists are modes too). An unknown mode is refused.
 *   4. Permission: a shell read of a file outside the project arrived as a real
 *      `session/request_permission`, with `once`, `always` and `reject` options.
 *      Some commands ran without one, so the harness decides which ones it asks about.
 *   5. Interrupt: `session/cancel` is honoured, so an interrupt does not kill the process.
 *
 * Fixtures: test/fixtures/acp-opencode-session.ndjson (two turns, with the permission ask).
 *
 * Why ACP and not the exec spec for sessions: `opencode run` is one process per turn, so
 * it cannot keep a session, steer, or change a model without a restart. `opencode acp`
 * is the same harness over a protocol that can. The exec spec (`opencodeSpec`) stays for
 * one-shot runs.
 */
import { type AcpAdapterSpec, defineAcpAdapter } from '@dirijen/acp';
import type { AgentAdapter, CoreCtx } from '@dirijen/core/adapter';
import { get, str } from '@dirijen/core/adapter';
import { opencodeModels } from './opencode.ts';
import { readOpencodeHistory } from './opencode-history.ts';
import { listOpencodeSessions } from './opencode-sessions.ts';

export const opencodeAcpSpec: AcpAdapterSpec = {
  id: 'opencode',
  name: 'OpenCode',
  homepage: 'https://opencode.ai',
  tier: 'T0',

  probe: {
    binary: 'opencode',
    version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
  },

  capabilities: { streaming: true, resume: true },

  argv: ['opencode', 'acp'],

  attention: {
    structured: true,
    kinds: ['permission'],
    persistence: 'none',
    policyBinding: false,
    onNoAnswer: 'deny',
    // The request's human-facing fields, in opencode's vocabulary (verified against the fixture).
    permission: {
      detail: (toolCall) => str(get(toolCall, 'title')),
      command: (toolCall) => str(get(toolCall, 'rawInput', 'command')),
      path: (toolCall) => str(get(toolCall, 'locations', 0, 'path')),
    },
  },

  // The agent's own mode ids are sent as they are: `build`, `plan`, and the agents it lists.
  modes: {
    set: {
      method: 'session/set_mode',
      params: ({ session, mode }) => ({ sessionId: session, modeId: mode }),
    },
  },

  models: {
    list: opencodeModels,
    // Sent at setup when a model is requested, and on a live switch; neither restarts the process.
    set: {
      method: 'session/set_model',
      params: ({ session, model }) => ({ sessionId: session, modelId: model }),
    },
  },

  auth: {
    allowed: ['api-key', 'oauth-personal', 'cloud'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: true,
  },

  login: { argv: ['opencode', 'auth', 'login'] },

  // Its own sessions, from the SQLite store via `opencode db` — NOT from
  // `opencode session list`, which prints nothing on this build. See
  // opencode-sessions.ts.
  nativeSessions: listOpencodeSessions,
  nativeHistory: readOpencodeHistory,

  resumeArgv: (nativeId) => ['opencode', '--session', nativeId],
};

/**
 * The `opencode` adapter over ACP: runs and long-lived sessions, with live model and
 * mode changes and permission asks. Pass a context to share the runtime's logging or fakes.
 */
export const createOpencodeAdapter = (deps: { ctx?: CoreCtx } = {}): AgentAdapter =>
  defineAcpAdapter(opencodeAcpSpec, deps);
