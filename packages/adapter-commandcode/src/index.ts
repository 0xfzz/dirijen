/**
 * `@dirijen/adapter-commandcode` — wraps Command Code for the Dirijen Protocol.
 *
 * Drives `command-code acp` over ACP via `@dirijen/acp`, with native session
 * history from `~/.commandcode/projects` and offline command/skill discovery.
 */
import { type AcpAdapterSpec, defineAcpAdapter } from '@dirijen/acp';
import {
  type AdapterCtx,
  type AdapterLaunchOptions,
  type AgentAdapter,
  normalizeLaunchEnv,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';
import { commandCodeAcpSpec } from './commandcode.ts';
import { withCommandCodeCatalogNames } from './commandcode-models.ts';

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

export interface CommandCodeAdapterOptions extends AdapterLaunchOptions {}

export function commandCodeAcpSpecFor(options: CommandCodeAdapterOptions): AcpAdapterSpec {
  const binary = options.binary ?? commandCodeAcpSpec.argv[0] ?? 'command-code';
  const extra = options.extraArgs ?? [];
  const login = commandCodeAcpSpec.login;
  return {
    ...commandCodeAcpSpec,
    argv: [binary, ...commandCodeAcpSpec.argv.slice(1), ...extra],
    probe: { ...commandCodeAcpSpec.probe, binary },
    ...(login === undefined ? {} : { login: { ...login, argv: [binary, ...login.argv.slice(1)] } }),
  };
}

export const createCommandCodeAdapter = (deps: { ctx?: AdapterCtx } = {}): AgentAdapter =>
  withCommandCodeCatalogNames(defineAcpAdapter(commandCodeAcpSpec, deps));

export function createAdapter(options: CommandCodeAdapterOptions = {}): AgentAdapter {
  const adapter = defineAcpAdapter(commandCodeAcpSpecFor(options), options.ctx ? { ctx: options.ctx } : {});
  return withLaunchEnv(withCommandCodeCatalogNames(adapter), normalizeLaunchEnv(options.env));
}

export default createAdapter();
