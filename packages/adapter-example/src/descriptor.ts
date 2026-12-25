/**
 * Declarative identity, launch defaults, and deterministic probe constants for
 * the third-party example adapter. The manifest parity test compares these
 * values with `dirijen.adapter.json` so the two never drift.
 */
import { CONTRACT_VERSION } from '@dirijen/protocol/adapter';

export const EXAMPLE_DESCRIPTOR = {
  id: 'example',
  displayName: 'Example Harness',
  adapterName: 'Example Harness (third-party)',
  description: 'A minimal reference wrapper that imports only @dirijen/protocol/adapter.',
  homepage: 'https://example.com',
  tier: 'T2',
  contractVersion: CONTRACT_VERSION,
  entry: './src/index.ts',
  binary: 'example-agent',
  defaultSessionId: 'example-session',
  version: '0.0.1',
  usage: {
    inputTokens: 3,
    outputTokens: 2,
  },
  auth: {
    allowed: ['none'] as const,
    orchestratorConsumerOAuth: 'allowed' as const,
    requiresUnmodifiedBinary: false,
  },
} as const;
