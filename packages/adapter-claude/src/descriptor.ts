/**
 * Single source for Claude Code's launch names, paths, limits, and manifest
 * metadata. Adapter code and parity tests read these values instead of repeating
 * literals across spec, factory, probes, sessions, MCP, and quota modules.
 */
import { CONTRACT_VERSION } from '@dirijen/protocol/adapter';
import pkg from '../package.json' with { type: 'json' };

export const claudeDescriptor = {
  id: 'claude',
  name: 'Claude Code',
  description: 'Drives Claude Code (claude -p) over NDJSON, with a stdio control channel.',
  homepage: 'https://claude.com/claude-code',
  entry: './src/index.ts',
  contractVersion: CONTRACT_VERSION,
  version: pkg.version,
  binary: 'claude',
  launchArgs: ['-p', '--output-format', 'stream-json', '--verbose', '--forward-subagent-text'],
  loginArgs: ['auth', 'login'],
  authStatusArgs: ['auth', 'status', '--json'],
  configDir: {
    envVar: 'CLAUDE_CONFIG_DIR',
    defaultSubpath: '.claude',
    configFile: '.claude.json',
    credentialsFile: '.credentials.json',
  },
  projectConfigFile: '.mcp.json',
  timeouts: {
    quotaMs: 10_000,
    titleScanBytes: 64 * 1024,
  },
  settingsKeys: ['binary', 'extraArgs', 'env', 'configDir'],
} as const;
