/**
 * Adapter-owned metadata, paths, limits, and CLI vocabulary for Pi.
 *
 * Kept as one pure data table so the manifest, probe, sessions, MCP, and
 * session launch code cannot drift independently.
 */
import { CONTRACT_VERSION } from '@dirijen/protocol/adapter';

export const PI_DESCRIPTOR = {
  id: 'pi',
  displayName: 'Pi',
  description: 'Drives Pi in RPC mode over a long-lived subprocess.',
  homepage: 'https://github.com/earendil-works/pi',
  tier: 'T2',
  contractVersion: CONTRACT_VERSION,
  entry: './src/index.ts',

  binary: 'pi',
  rpcArgs: ['--mode', 'rpc'] as const,
  launchFlags: {
    fork: '--fork',
    resume: '--session',
    model: '--model',
    approve: '--approve',
    extension: '--extension',
  },
  versionRegex: /(\d+\.\d+\.\d+)/,
  rpcLabel: 'pi rpc',

  env: {
    agentDir: 'PI_CODING_AGENT_DIR',
    sessionDir: 'PI_CODING_AGENT_SESSION_DIR',
  },
  paths: {
    homeDir: '.pi',
    agentDirName: 'agent',
    sessionsDirName: 'sessions',
    skillsDirName: 'skills',
    promptsDirName: 'prompts',
    projectDir: '.pi',
    agentsDir: '.agents',
    mcpFile: 'mcp.json',
    trustFile: 'trust.json',
    authFile: 'auth.json',
    transcriptSuffix: '.jsonl',
  },
  timeouts: {
    versionProbeMs: 5_000,
    setupRequestMs: 10_000,
    rpcGracefulExitMs: 500,
  },
  limits: {
    headerSniffBytes: 32,
    maxInlineDataTextBytes: 64 * 1024,
    authProviderKeys: 3,
  },
  auth: {
    allowed: ['api-key', 'oauth-personal'] as const,
    orchestratorConsumerOAuth: 'discouraged' as const,
    requiresUnmodifiedBinary: false,
  },
  permissionModes: {
    ask: 'ask',
    bypass: 'bypass',
  },
  apiKeyEnvVars: [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_OAUTH_TOKEN',
    'OPENAI_API_KEY',
    'GEMINI_API_KEY',
    'OPENROUTER_API_KEY',
    'GROQ_API_KEY',
    'DEEPSEEK_API_KEY',
    'MISTRAL_API_KEY',
    'XAI_API_KEY',
    'AWS_ACCESS_KEY_ID',
    'AWS_BEARER_TOKEN_BEDROCK',
  ],
} as const;
