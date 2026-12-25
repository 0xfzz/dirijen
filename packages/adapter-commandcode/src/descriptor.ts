/**
 * Adapter-owned metadata, paths, limits, and CLI vocabulary for Command Code.
 *
 * One pure data table keeps the manifest, probe, ACP spec, session store,
 * command discovery, and model catalog from drifting independently.
 */
import { CONTRACT_VERSION } from '@dirijen/protocol/adapter';

export const COMMAND_CODE_DESCRIPTOR = {
  id: 'commandcode',
  displayName: 'Command Code',
  description: 'Drives the Command Code agent (command-code) over ACP.',
  homepage: 'https://commandcode.ai',
  tier: 'T0',
  contractVersion: CONTRACT_VERSION,
  entry: './src/index.ts',

  binary: 'command-code',
  cli: {
    acpArgs: ['acp'] as const,
    loginArgs: ['login'] as const,
    versionArgs: ['--version'] as const,
    versionRegex: /(\d+\.\d+\.\d+)/,
    listModelsArgs: ['--list-models'] as const,
    authStatusArgs: ['status', '--json'] as const,
  },
  env: {
    apiKey: 'COMMAND_CODE_API_KEY',
  },
  paths: {
    homeDir: '.commandcode',
    projectsDir: 'projects',
    authFile: 'auth.json',
    commandsDir: 'commands',
    skillsDir: 'skills',
    agentsDir: '.agents',
    transcriptSuffix: '.jsonl',
    metaSuffix: '.meta.json',
    cacheSegments: ['cache', 'model-catalog', 'v1'] as const,
  },
  timeouts: {
    authStatusMs: 5_000,
  },
  auth: {
    allowed: ['api-key', 'oauth-personal'] as const,
    orchestratorConsumerOAuth: 'allowed' as const,
    requiresUnmodifiedBinary: true,
  },
  modeMap: {
    ask: 'default',
    'accept-edits': 'auto-accept',
    plan: 'plan',
    bypass: 'bypass',
    'dont-ask': 'dont-ask',
  },
} as const;
