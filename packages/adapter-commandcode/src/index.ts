/**
 * `@dirijen/adapter-commandcode` — wraps Command Code for the Dirijen Protocol.
 *
 * Drives `command-code acp` over ACP via `@dirijen/acp`, with native session
 * history from `~/.commandcode/projects` and offline command/skill discovery.
 */
import { type AcpAdapterSpec, defineAcpAdapter } from '@dirijen/acp';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  type AdapterLaunchOptions,
  type AgentAdapter,
  normalizeLaunchEnv,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';
import { commandCodeAcpSpec } from './commandcode.ts';
import { listCommandCodeCommands } from './commandcode-commands.ts';
import { readCommandCodeHistory } from './commandcode-history.ts';
import { withCommandCodeCatalogNames } from './commandcode-models.ts';
import { withCommandCodeNormalization } from './commandcode-normalize.ts';
import { listCommandCodeSessions } from './commandcode-sessions.ts';
import { commandCodeTaskPid } from './commandcode-tasks.ts';
import { COMMAND_CODE_DESCRIPTOR } from './descriptor.ts';

export {
  COMMAND_CODE_MODE_MAP,
  COMMAND_CODE_PROBE_AUTH,
  commandCodeAcpSpec,
  commandCodeCompactFromTurn,
  commandCodeConfigOptionMarker,
  commandCodePermissionFields,
  commandCodePlanMarker,
  commandCodeSessionCurrentModel,
  commandCodeSessionModelId,
  commandCodeSessionModelList,
  commandCodeSessionModelName,
  parseCommandCodeAuthStatus,
  parseCommandCodeModels,
} from './commandcode.ts';
export { listCommandCodeCommands } from './commandcode-commands.ts';
export { foldCommandCodeTranscript, readCommandCodeHistory } from './commandcode-history.ts';
export {
  applyCommandCodeCatalogNames,
  commandCodeModelCatalogRoot,
  parseCommandCodeCatalogNames,
  readCommandCodeCatalogNames,
  withCommandCodeCatalogNames,
} from './commandcode-models.ts';
export {
  commandCodeProjectsRoot,
  findCommandCodeSessionFile,
  listCommandCodeSessions,
  parseCommandCodeSessionHeader,
  parseCommandCodeSessionMeta,
} from './commandcode-sessions.ts';
export { createCommandCodeSubagentMarker } from './commandcode-subagents.ts';
export { commandCodeTaskPid, createCommandCodeTaskMarker } from './commandcode-tasks.ts';
export { commandCodeToolFormats, commandCodeTools } from './commandcode-tools.ts';
export { COMMAND_CODE_DESCRIPTOR } from './descriptor.ts';

export interface CommandCodeAdapterOptions extends AdapterLaunchOptions {}

export function commandCodeAcpSpecFor(options: CommandCodeAdapterOptions): AcpAdapterSpec {
  const binary = options.binary ?? commandCodeAcpSpec.argv[0] ?? COMMAND_CODE_DESCRIPTOR.binary;
  const extra = options.extraArgs ?? [];
  const login = commandCodeAcpSpec.login;
  return {
    ...commandCodeAcpSpec,
    argv: [binary, ...commandCodeAcpSpec.argv.slice(1), ...extra],
    probe: { ...commandCodeAcpSpec.probe, binary },
    ...(login === undefined ? {} : { login: { ...login, argv: [binary, ...login.argv.slice(1)] } }),
  };
}

function buildCommandCodeAdapter(spec: AcpAdapterSpec, ctx: AdapterCtx): AgentAdapter {
  const adapter = withCommandCodeNormalization(defineAcpAdapter(bindCommandCodeSpec(spec, ctx), { ctx }));
  return withCommandCodeCatalogNames(adapter, ctx);
}

export const createCommandCodeAdapter = (deps: { ctx?: AdapterCtx } = {}): AgentAdapter => {
  const ctx = deps.ctx ?? createCtx({ quiet: true });
  return buildCommandCodeAdapter(commandCodeAcpSpec, ctx);
};

function bindCommandCodeSpec(spec: AcpAdapterSpec, ctx: AdapterCtx): AcpAdapterSpec {
  return {
    ...spec,
    ...(spec.nativeSessions ? { nativeSessions: (opts) => listCommandCodeSessions({ ...opts, ctx }) } : {}),
    ...(spec.nativeHistory ? { nativeHistory: (opts) => readCommandCodeHistory({ ...opts, ctx }) } : {}),
    ...(spec.listCommands ? { listCommands: (opts) => listCommandCodeCommands({ ...opts, ctx }) } : {}),
    taskLiveness: {
      pidFromUpdate: commandCodeTaskPid,
      isAlive: (pid) => ctx.process.isAlive(pid),
    },
  };
}

export function createAdapter(options: CommandCodeAdapterOptions = {}): AgentAdapter {
  const ctx = options.ctx ?? createCtx({ quiet: true });
  const adapter = buildCommandCodeAdapter(commandCodeAcpSpecFor(options), ctx);
  return withLaunchEnv(adapter, normalizeLaunchEnv(options.env));
}

export default createAdapter();
