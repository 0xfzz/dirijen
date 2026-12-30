/**
 * Flags of `dirijen agent daemon`: what the person running a host decides.
 */
import type { OptionSpec } from '../registry.ts';

const flag = (name: string, description: string): OptionSpec => ({ name, type: 'boolean', description });
const value = (name: string, placeholder: string, description: string): OptionSpec => ({
  name,
  type: 'string',
  value: placeholder,
  description,
});

export const DAEMON_OPTIONS: readonly OptionSpec[] = [
  flag('status', 'show daemon status'),
  flag('stop', 'stop a running daemon'),
  value('idle-ttl', '<s>', 'daemon idle TTL in seconds'),
  flag('skip-integration-hooks', 'integrate participant work without git hooks'),
  flag('trust-local-code', "approve this repository's worktree config"),
  value('run-token-budget', '<n|off>', 'token limit for each run (kept until changed)'),
  value('run-cost-budget', '<usd|off>', 'cost limit for each run (kept until changed)'),
];
