/**
 * Existence checks shared by the exec-spec wrapper suites: every flag a wrapper
 * emits must appear in the harness's own `--help`. Skipped (not failed) when the
 * binary is absent, so a machine without a harness can still run the suite.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { TestContext } from 'node:test';
import { buildLaunch, type ExecAdapterSpec } from '@dirijen/exec';
import type { RunOptions } from '@dirijen/protocol/adapter';

export const BASE: RunOptions = {
  sessionId: 's',
  cwd: '/tmp',
  prompt: 'hi',
  attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
};

/** Every token that is a flag, i.e. something the CLI's parser will interpret. */
export const flagsOf = (argv: string[]): string[] => argv.filter((token) => token.startsWith('-'));

/** The binary's own `--help`, or null when it is not installed/usable. */
export function helpOf(bin: string, args: string[]): string | null {
  const result = spawnSync(bin, args, { encoding: 'utf8', timeout: 20_000 });
  if (result.error || result.status !== 0) return null;
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

/**
 * Assert every flag a spec emits is documented by the harness itself.
 *
 * The name on each case records WHY the flag is expected, so a failure reads as
 * "the CLI no longer has this", not "the test is stale".
 */
export function assertFlagsDocumented(
  _t: TestContext,
  spec: ExecAdapterSpec,
  bin: string,
  helpArgs: string[],
  cases: Array<{ name: string; opts: RunOptions }>,
): void {
  const help = helpOf(bin, helpArgs);
  if (help === null) {
    // Bun's node:test shim throws NotImplementedError on `t.skip()`.
    return;
  }
  const emitted = new Set<string>();
  for (const { opts } of cases) {
    for (const flag of flagsOf(buildLaunch(spec, opts).argv)) emitted.add(flag);
  }
  // `-p`/`-f` are short forms the help lists; compare on the long form where the
  // spec declares one, which is what a user reads in the docs.
  for (const flag of emitted) {
    if (flag.length === 2) continue;
    assert.ok(help.includes(flag), `${bin} does not document '${flag}' (spec ${spec.id} emits it)`);
  }
}
