/**
 * Single source for Codex's launch names, permission policy, paths, limits, and
 * manifest metadata. Both the default app-server adapter and the one-shot exec
 * spec consume this table so compliance and mode semantics cannot drift.
 */
import { type AuthProfile, CONTRACT_VERSION, type UsageProfile } from '@dirijen/protocol/adapter';
import pkg from '../package.json' with { type: 'json' };

export const CODEX_AUTH: AuthProfile = {
  allowed: ['api-key', 'oauth-personal'],
  // OpenAI consumer OAuth is not a sanctioned orchestrator credential path;
  // both Codex wrappers declare the same truthful compliance footer.
  orchestratorConsumerOAuth: 'discouraged',
  requiresUnmodifiedBinary: true,
};

export const CODEX_USAGE_PROFILE: UsageProfile = {
  verified: true,
  missesTokens: false,
  reportsCost: false,
  costReport: 'per-turn',
  cacheInInput: true,
  reasoningSeparate: false,
};

export const CODEX_PERMISSION_MODES: Readonly<Record<string, string>> = {
  ask: 'read-only',
  'accept-edits': 'workspace-write',
  bypass: 'danger-full-access',
};

export const CODEX_THREAD_POLICY_BY_MODE: Readonly<
  Record<
    string,
    {
      approvalPolicy?: 'untrusted' | 'on-request' | 'never';
      sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
    }
  >
> = {
  ask: { approvalPolicy: 'untrusted', sandbox: 'read-only' },
  'accept-edits': { approvalPolicy: 'on-request', sandbox: 'workspace-write' },
  bypass: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
};

export const codexDescriptor = {
  id: 'codex',
  name: 'Codex',
  description: 'Drives Codex through its long-lived app server.',
  homepage: 'https://github.com/openai/codex',
  entry: './src/index.ts',
  contractVersion: CONTRACT_VERSION,
  version: pkg.version,
  binary: 'codex',
  appServerArgs: ['app-server'],
  execArgs: ['exec', '--json'],
  loginArgs: ['login'],
  authStatusArgs: ['login', 'status'],
  configDir: {
    envVar: 'CODEX_HOME',
    defaultSubpath: '.codex',
    authFile: 'auth.json',
  },
  timeouts: {
    setupMs: 15_000,
    nativeHistoryMs: 15_000,
    readCatalogMs: 15_000,
    reconcileTerminalsMs: 2_000,
    fetchMcpMs: 2_000,
    bootstrapMcpMs: 500,
    stopTaskMs: 5_000,
    mcpListMs: 3_000,
    mcpInstallMs: 10_000,
  },
  limits: {
    threadListLimit: 100,
  },
  settingsKeys: ['binary', 'extraArgs', 'env', 'codexHome'],
} as const;
