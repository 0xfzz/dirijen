import type { AcpAdapterSpec, CompactTurnResult, UpdateMarker } from '@dirijen/acp';
import { configOptionsFromAcp, planFromAcp } from '@dirijen/acp';
import { get, obj, type ProbeAuthSpec, sanitizeAuthLabel, str } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  type AgentEvent,
  type AuthState,
  type Model,
  parseJson,
} from '@dirijen/protocol/adapter';
import { listCommandCodeCommands } from './commandcode-commands.ts';
import { readCommandCodeHistory } from './commandcode-history.ts';
import { listCommandCodeSessions } from './commandcode-sessions.ts';
import { createCommandCodeSubagentMarker } from './commandcode-subagents.ts';
import { commandCodeTaskPid, createCommandCodeTaskMarker } from './commandcode-tasks.ts';
import { commandCodeTools } from './commandcode-tools.ts';
import { COMMAND_CODE_DESCRIPTOR } from './descriptor.ts';

export const COMMAND_CODE_MODE_MAP: Readonly<Record<string, string>> = {
  ...COMMAND_CODE_DESCRIPTOR.modeMap,
};

export const commandCodePermissionFields = {
  detail: (toolCall: Record<string, unknown>) => str(get(toolCall, 'title')),
  command: (toolCall: Record<string, unknown>) =>
    str(get(toolCall, 'rawInput', 'command')) ?? str(get(toolCall, 'rawInput', 'cmd')),
  path: (toolCall: Record<string, unknown>) =>
    str(get(toolCall, 'locations', 0, 'path')) ?? str(get(toolCall, 'rawInput', 'path')),
};

function modelConfigOption(result: unknown): Record<string, unknown> | undefined {
  const options = get(result, 'configOptions');
  if (!Array.isArray(options)) return undefined;
  for (const option of options) {
    const record = obj(option);
    if (record?.['id'] === 'model') return record;
  }
  return undefined;
}

export function commandCodeSessionModelList(result: unknown): unknown[] | undefined {
  const models = get(result, 'models', 'availableModels');
  if (Array.isArray(models)) return models;
  const options = get(modelConfigOption(result), 'options');
  return Array.isArray(options) ? options : undefined;
}

export function commandCodeSessionModelId(element: unknown): string | undefined {
  return str(get(element, 'modelId')) ?? str(get(element, 'value'));
}

export function commandCodeSessionModelName(element: unknown): string | undefined {
  return str(get(element, 'name'));
}

export function commandCodeSessionCurrentModel(result: unknown): string | undefined {
  return str(get(result, 'models', 'currentModelId')) ?? str(get(modelConfigOption(result), 'currentValue'));
}

export function parseCommandCodeModels(stdout: string): Model[] {
  const models: Model[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    if (/^Docs:/i.test(line)) break;
    const cells = line.split(/\s{2,}/);
    if (cells.length < 2) continue;
    const id = cells[0]?.trim() ?? '';
    if (id === '' || /\s/.test(id) || id.endsWith(':')) continue;
    const description = cells.slice(1).join('  ').trim();
    const isDefault = /\(default\)/i.test(description);
    models.push({
      id,
      ...(isDefault ? { default: true } : {}),
    });
  }
  return models;
}

export function parseCommandCodeAuthStatus(result: {
  stdout: string;
  stderr: string;
  exitCode: number;
}): AuthState | null {
  const raw = result.stdout.trim();
  if (raw === '') return null;
  const record = obj(parseJson(raw));
  if (!record) return null;

  const source = str(record['source']) ?? str(get(record, 'auth', 'source'));
  const mode = source?.includes('COMMAND_CODE_API_KEY') === true ? 'api-key' : 'oauth-personal';
  const state = str(record['state']) ?? str(record['status']);
  const explicitlyOut =
    record['authenticated'] === false ||
    record['signedIn'] === false ||
    record['loggedIn'] === false ||
    state === 'unauthenticated' ||
    state === 'not_authenticated' ||
    result.exitCode === 3;
  if (explicitlyOut) {
    const reason =
      sanitizeAuthLabel(str(record['reason']) ?? str(record['message'])) ?? 'Not signed in to Command Code';
    return { state: 'unauthenticated', reason };
  }
  const user = obj(record['user']) ?? obj(record['account']);
  const label = sanitizeAuthLabel(
    str(record['userName']) ??
      str(record['username']) ??
      str(record['name']) ??
      str(record['email']) ??
      str(get(user, 'userName')) ??
      str(get(user, 'username')) ??
      str(get(user, 'name')) ??
      str(get(user, 'email')) ??
      (typeof record['account'] === 'string' ? record['account'] : undefined),
  );
  const explicitlyIn =
    record['authenticated'] === true ||
    record['signedIn'] === true ||
    record['loggedIn'] === true ||
    state === 'authenticated' ||
    user !== undefined ||
    label !== undefined ||
    source !== undefined;
  if (!explicitlyIn) return null;
  return {
    state: 'authenticated',
    mode,
    ...(label === undefined ? {} : { account: label }),
    ...(source === undefined ? {} : { provider: `source:${sanitizeAuthLabel(source) ?? 'configured'}` }),
  };
}

export const COMMAND_CODE_PROBE_AUTH: ProbeAuthSpec = {
  kind: 'anyOf',
  checks: [
    { kind: 'env', names: [COMMAND_CODE_DESCRIPTOR.env.apiKey], mode: 'api-key' },
    {
      kind: 'file',
      path: `~/${COMMAND_CODE_DESCRIPTOR.paths.homeDir}/${COMMAND_CODE_DESCRIPTOR.paths.authFile}`,
      nonEmptyJson: true,
      mode: 'oauth-personal',
    },
    {
      kind: 'command',
      args: [...COMMAND_CODE_DESCRIPTOR.cli.authStatusArgs],
      timeoutMs: COMMAND_CODE_DESCRIPTOR.timeouts.authStatusMs,
      parse: parseCommandCodeAuthStatus,
    },
  ],
};

export const commandCodeConfigOptionMarker: UpdateMarker = (update) => {
  if (update['sessionUpdate'] !== 'config_option_update') return null;
  const options = configOptionsFromAcp(update, { excludeModel: true, excludeMode: true });
  return options.length > 0 ? [{ type: 'config', options }] : [];
};

export const commandCodePlanMarker: UpdateMarker = (update) => {
  if (update['sessionUpdate'] !== 'plan') return null;
  return [{ type: 'plan', ...planFromAcp(update) }];
};

export function commandCodeCompactFromTurn(result: CompactTurnResult): AgentEvent[] {
  if (result.hadError || result.stopReason !== 'end_turn') {
    return [{ type: 'compaction', status: 'failed' }];
  }
  const usage = result.usageUpdate;
  const contextWindow = usage?.contextWindow ?? result.turnUsage?.contextWindow;
  const tokensAfter = usage?.contextTokens ?? result.turnUsage?.outputTokens;
  const tokensBefore = result.turnUsage?.inputTokens;
  const events: AgentEvent[] = [
    {
      type: 'compaction',
      status: 'completed',
      ...(tokensBefore === undefined ? {} : { tokensBefore }),
      ...(tokensAfter === undefined ? {} : { tokensAfter }),
    },
  ];
  if (tokensAfter !== undefined || contextWindow !== undefined) {
    events.push({
      type: 'usage',
      ...(tokensAfter === undefined ? {} : { contextTokens: tokensAfter }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
    });
  }
  return events;
}

/**
 * Default process-liveness probe for callers using the static spec directly.
 * Adapter instances bind `ctx.process.isAlive` instead of this default.
 */
export const isCommandCodeProcessAlive = (pid: number, ctx?: AdapterCtx): boolean =>
  (ctx ?? createCtx({ quiet: true })).process.isAlive(pid);

export const commandCodeAcpSpec: AcpAdapterSpec = {
  id: COMMAND_CODE_DESCRIPTOR.id,
  name: COMMAND_CODE_DESCRIPTOR.displayName,
  description: COMMAND_CODE_DESCRIPTOR.description,
  homepage: COMMAND_CODE_DESCRIPTOR.homepage,
  tier: COMMAND_CODE_DESCRIPTOR.tier,
  usageProfile: {
    verified: false,
    missesTokens: false,
    reportsCost: true,
    costReport: 'session-total',
    cacheInInput: false,
    reasoningSeparate: false,
  },

  probe: {
    binary: COMMAND_CODE_DESCRIPTOR.binary,
    version: {
      args: [...COMMAND_CODE_DESCRIPTOR.cli.versionArgs],
      regex: COMMAND_CODE_DESCRIPTOR.cli.versionRegex,
    },
    auth: COMMAND_CODE_PROBE_AUTH,
  },

  login: {
    argv: [COMMAND_CODE_DESCRIPTOR.binary, ...COMMAND_CODE_DESCRIPTOR.cli.loginArgs],
  },

  argv: [COMMAND_CODE_DESCRIPTOR.binary, ...COMMAND_CODE_DESCRIPTOR.cli.acpArgs],

  tools: commandCodeTools,

  capabilities: {
    streaming: true,
    resume: true,
    mcp: true,
    login: true,
    effort: true,
    config: true,
  },

  attention: {
    structured: true,
    kinds: ['permission'],
    persistence: 'none',
    policyBinding: false,
    onNoAnswer: 'deny',
    permission: commandCodePermissionFields,
  },

  permissions: {
    modes: { ...COMMAND_CODE_MODE_MAP },
  },

  modes: {
    set: {
      method: 'session/set_mode',
      params: ({ session, mode }) => ({ sessionId: session, modeId: mode }),
    },
  },

  models: {
    list: {
      args: [...COMMAND_CODE_DESCRIPTOR.cli.listModelsArgs],
      parse: parseCommandCodeModels,
    },
    session: {
      list: commandCodeSessionModelList,
      id: commandCodeSessionModelId,
      name: commandCodeSessionModelName,
      current: commandCodeSessionCurrentModel,
    },
    set: {
      method: 'session/set_config_option',
      params: ({ session, model }) => ({ sessionId: session, configId: 'model', value: model }),
    },
  },

  compact: {
    prompt: '/compact',
    holdPromptUsage: true,
    fromTurn: commandCodeCompactFromTurn,
  },

  markers: [commandCodeConfigOptionMarker, commandCodePlanMarker],
  markersFor: () => [createCommandCodeSubagentMarker(), createCommandCodeTaskMarker()],
  taskLiveness: {
    pidFromUpdate: commandCodeTaskPid,
    isAlive: isCommandCodeProcessAlive,
  },

  auth: {
    allowed: [...COMMAND_CODE_DESCRIPTOR.auth.allowed],
    orchestratorConsumerOAuth: COMMAND_CODE_DESCRIPTOR.auth.orchestratorConsumerOAuth,
    requiresUnmodifiedBinary: COMMAND_CODE_DESCRIPTOR.auth.requiresUnmodifiedBinary,
  },

  nativeSessions: listCommandCodeSessions,
  nativeHistory: readCommandCodeHistory,
  listCommands: listCommandCodeCommands,
};
