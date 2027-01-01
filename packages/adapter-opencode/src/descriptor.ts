/**
 * Single source for OpenCode's launch names, config/data paths, timeouts, limits,
 * and manifest metadata shared by the ACP default adapter and exec fallback.
 */
import { type AuthProfile, CONTRACT_VERSION, type UsageProfile } from '@dirijen/protocol/adapter';
import pkg from '../package.json' with { type: 'json' };

export const OPENCODE_AUTH: AuthProfile = {
  allowed: ['api-key', 'oauth-personal', 'cloud'],
  orchestratorConsumerOAuth: 'allowed',
  requiresUnmodifiedBinary: true,
};

/** A turn's usage covers only its last model request. */
export const OPENCODE_USAGE_PROFILE: UsageProfile = {
  verified: true,
  missesTokens: true,
  reportsCost: true,
  costReport: 'session-total',
  cacheInInput: false,
  reasoningSeparate: true,
};

export const opencodeDescriptor = {
  id: 'opencode',
  name: 'OpenCode',
  description: 'Drives OpenCode over ACP, with live model and mode changes.',
  homepage: 'https://opencode.ai',
  entry: './src/index.ts',
  contractVersion: CONTRACT_VERSION,
  version: pkg.version,
  binary: 'opencode',
  acpArgs: ['acp'],
  standaloneFlag: '--standalone',
  execArgs: ['run', '--format', 'json'],
  loginArgs: ['auth', 'login'],
  appDir: 'opencode',
  configFiles: ['opencode.json', 'opencode.jsonc'],
  configDir: { envVar: 'XDG_CONFIG_HOME', defaultSubpath: '.config' },
  dataDir: { envVar: 'XDG_DATA_HOME', defaultSubpath: '.local/share' },
  authFile: 'opencode/auth.json',
  timeouts: {
    standaloneProbeMs: 15_000,
    probeMs: 5_000,
    listMs: 30_000,
    exportMs: 60_000,
  },
  limits: {
    listLimit: 200,
    maxPages: 10,
  },
  settingsKeys: ['binary', 'extraArgs', 'env', 'standalone', 'configDir', 'dataDir'],
} as const;
