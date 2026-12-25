/**
 * Single source for Antigravity's launch names, app-data paths, timeouts, and
 * manifest metadata shared by the ACP adapter, probes, history, MCP, and quota.
 */
import { type AuthProfile, CONTRACT_VERSION } from '@dirijen/protocol/adapter';
import pkg from '../package.json' with { type: 'json' };

export const AGY_AUTH: AuthProfile = {
  allowed: ['oauth-personal', 'api-key'],
  // agy refuses personal OAuth for machine-generated prompts.
  orchestratorConsumerOAuth: 'prohibited',
  requiresUnmodifiedBinary: true,
};

export const agyDescriptor = {
  id: 'agy',
  name: 'Antigravity',
  description: 'Drives the Antigravity agent (agy) over ACP.',
  homepage: 'https://antigravity.google',
  entry: './src/index.ts',
  contractVersion: CONTRACT_VERSION,
  version: pkg.version,
  binary: 'agy',
  acpArgs: ['acp', '--process-per-session'],
  processPerSessionFlag: '--process-per-session',
  appDataDirFlag: '--app-data-dir',
  loginArgs: ['login'],
  loginStatusArgs: ['login', '--status'],
  appDataDirEnv: 'AGY_APP_DATA_DIR',
  defaultHomeSubpath: '.gemini',
  appDir: 'antigravity',
  mcpConfigFile: 'mcp_config.json',
  timeouts: {
    listMs: 30_000,
    quotaMs: 15_000,
    mcpListMs: 3_000,
  },
  settingsKeys: ['binary', 'extraArgs', 'env', 'processPerSession', 'appDataDir'],
} as const;
