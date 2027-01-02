/**
 * Runs every static check behind `bun run check`, including the ones after a
 * failure, then lists what failed. A plain `&&` chain hid every later gate as
 * soon as one went red.
 *
 * Usage:
 *   bun scripts/run-checks.ts
 *   bun scripts/run-checks.ts --self-test
 */

import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const STEPS = [
  'bun scripts/run-checks.ts --self-test',
  'biome check packages plugins scripts packages/web/build.mjs',
  'bun run lint:shadcn',
  'bun run lint:ui',
  'bun run lint:typeaware --quiet',
  'bun run check:dead-code',
  'bun scripts/check-strict.ts',
  'bun scripts/check-builtin-isolation.ts',
  'bun scripts/check-fs-boundary.ts',
  'bun scripts/check-client-boundary.ts',
  'bun scripts/check-import-layering.ts --self-test',
  'bun scripts/check-import-layering.ts',
  'bun scripts/check-duplicates.ts --self-test',
  'bun scripts/check-duplicates.ts',
  'bun scripts/check-line-count.ts --self-test',
  'bun scripts/check-line-count.ts',
  'bun scripts/check-platform-boundary.ts --self-test',
  'bun scripts/check-platform-boundary.ts',
  'bun scripts/check-hardcoded.ts --self-test',
  'bun scripts/check-hardcoded.ts',
  'bun scripts/check-domain-purity.ts --self-test',
  'bun scripts/check-domain-purity.ts',
  'bun scripts/check-schema-parity.ts --self-test',
  'bun scripts/check-schema-parity.ts',
  'bun scripts/check-docs.ts --self-test',
  'bun scripts/check-docs.ts',
  'bun scripts/check-package-scripts.ts --self-test',
  'bun scripts/check-package-scripts.ts',
  'bun scripts/check-skills-sync.ts --self-test',
  'bun scripts/check-skills-sync.ts',
  'bun test ./.agents/skills/dirijen-plan/scripts/plan-state.test.ts',
  'bun scripts/check-surfaces.ts --self-test',
  'bun scripts/check-surfaces.ts',
  'bun scripts/check-complexity.ts --self-test',
  'bun scripts/check-complexity.ts',
  'bun scripts/check-hygiene.ts --self-test',
  'bun scripts/check-hygiene.ts',
  'bun scripts/check-versions.ts --self-test',
  'bun scripts/check-versions.ts',
  'bun scripts/check-server-bundles.ts',
  'bun scripts/check-commit-msg.ts --self-test',
  'bun test ./scripts/check-formal-model-selection.ts',
  'bun test ./scripts/coverage-strict.test.mjs',
  'bun scripts/doctor.ts --self-test',
  'bun scripts/check-formal-freshness.ts --self-test',
  'bun scripts/check-formal-freshness.ts',
] as const;

type RunStep = (command: string) => Promise<number>;

/** Every failing command, in order. Never stops early. */
async function failingSteps(steps: readonly string[], run: RunStep): Promise<string[]> {
  const failed: string[] = [];
  for (const step of steps) {
    if ((await run(step)) !== 0) failed.push(step);
  }
  return failed;
}

async function runStep(command: string): Promise<number> {
  console.log(`\n$ ${command}`);
  const proc = Bun.spawn(command.split(' '), {
    cwd: ROOT,
    env: { ...process.env, PATH: [join(ROOT, 'node_modules', '.bin'), process.env['PATH']].join(delimiter) },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  return proc.exited;
}

async function selfTest(): Promise<void> {
  const ran: string[] = [];
  const failed = await failingSteps(['a', 'bad-1', 'b', 'bad-2', 'c'], async (command) => {
    ran.push(command);
    return command.startsWith('bad') ? 1 : 0;
  });
  if (ran.length !== 5 || failed.join() !== 'bad-1,bad-2') {
    throw new Error(`run-checks self-test failed: ran ${ran.join()}, reported ${failed.join()}`);
  }
  console.log('Run-checks self-test OK: later steps run after a failure and every failure is listed.');
}

if (process.argv.includes('--self-test')) {
  await selfTest();
} else {
  const failed = await failingSteps(STEPS, runStep);
  if (failed.length > 0) {
    console.error(`\n${failed.length} of ${STEPS.length} checks failed:`);
    for (const step of failed) console.error(`  - ${step}`);
    process.exit(1);
  }
  console.log(`\nAll ${STEPS.length} checks passed.`);
}
