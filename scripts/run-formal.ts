/**
 * Runs every `packages/<pkg>/formal/*.tla.ts` and
 * `plugins/<pkg>/formal/*.tla.ts` model in its own TLA-ts process.
 *
 * Official TLA-ts guidance (https://tla-ts.com/docs/cli.md) is followed:
 * - one `tla` process per model, which also avoids TLA-ts 0.0.23's cross-file
 *   stale-invariant bug;
 * - a fresh `TLA_TS_UNIT_DIR` per attempt, because a reused unit cache goes
 *   stale after interrupted or concurrent runs and makes TLA-ts throw a
 *   misleading TlaError ("A state refers to an object of another kind than it
 *   holds there") or evaluate invariants as non-booleans (tla-ts issues #2411,
 *   #2431);
 * - `-noGenerateSpecTE` (no `Program_TTrace_*` files or `.bin` left behind);
 * - `-strictThrows` (uncaught thrown values fail the run with exit status 14
 *   instead of being ignored);
 * - `-frame` so we can check the model has state variables, at least one
 *   action in Next, and at least one invariant/property/check before trusting
 *   a pass. TLA-ts itself prints skipped exports (`tla-ts calls no ...`,
 *   `tla-ts checks N of M functions ...`) and narrowed-bound notices
 *   (`tla-ts calls <name> ... with ...`) while still exiting 0; the runner
 *   fails the model on either because a passing run would silently prove less.
 *
 * Models are checked in a bounded pool; each model's TLC checker can itself
 * auto-select multiple workers for larger generated programs (TLA-ts 0.0.23
 * picks 2 for large models). A few object-state models pin `-workers 1`, and
 * any other model that hits the parallel-worker TlaError is retried once with
 * one worker. Set DIRIJEN_FORMAL_JOBS to override model concurrency.
 * Node 26 must be on PATH for the `tla` binary's shebang.
 * Optional arguments are literal repo files/directories; unknown selections fail.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  listFormalModels,
  parseFormalShard,
  selectFormalModels,
  shardFormalModels,
} from './lib/formal-model-selection.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TLA_BIN = join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'tla.cmd' : 'tla');

const resolvePositiveIntEnv = (name: string): number | undefined => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    console.error(`formal: ${name} must be a positive integer (got ${JSON.stringify(raw)})`);
    process.exit(1);
  }
  return parsed;
};

const resolveConcurrency = (): number => {
  const override = resolvePositiveIntEnv('DIRIJEN_FORMAL_JOBS');
  if (override !== undefined) return override;
  // Each model's TLC check may use more than one worker, so keep model
  // concurrency deliberately small (2 by default) to avoid oversubscribing
  // cores and memory; callers can raise it with DIRIJEN_FORMAL_JOBS.
  return Math.max(1, Math.min(2, Math.floor(availableParallelism() / 4)));
};

const forcedWorkers = resolvePositiveIntEnv('DIRIJEN_FORMAL_WORKERS');
const allSelected = selectFormalModels(await listFormalModels(ROOT), process.argv.slice(2), ROOT);
if (allSelected.length === 0) {
  console.error('formal: no packages/*/formal/*.tla.ts or plugins/*/formal/*.tla.ts models found');
  process.exit(1);
}
const rawShard = process.env['DIRIJEN_FORMAL_SHARD'];
const shard = rawShard !== undefined && rawShard.trim() !== '' ? parseFormalShard(rawShard) : undefined;
const models = shard === undefined ? allSelected : shardFormalModels(allSelected, shard);
if (models.length === 0) {
  console.error(`formal: shard ${shard?.index}/${shard?.total} matched no models`);
  process.exit(1);
}
const concurrency = Math.min(resolveConcurrency(), models.length);
console.log(
  `formal: checking ${models.length} model(s)` +
    (shard !== undefined ? ` (shard ${shard.index}/${shard.total} of ${allSelected.length})` : '') +
    ` with concurrency=${concurrency}` +
    (forcedWorkers !== undefined ? `, workers=${forcedWorkers}` : ''),
);

// TLA-ts 0.0.23's parallel workers intermittently throw an internal TlaError
// ("A state refers to an object of another kind than it holds there") on
// models with JS object state. These models pin one worker; any other model
// that hits the same TlaError is retried once with one worker.
const SINGLE_WORKER_SUFFIXES = [
  join('runtime', 'formal', 'policy.tla.ts'),
  join('runtime', 'formal', 'recovery.tla.ts'),
  join('runtime', 'formal', 'transcript.tla.ts'),
  join('web', 'formal', 'sse-coalescer.tla.ts'),
  // Promise-backed cache/permission state duplicates across TLC workers.
  join('web-sdk', 'formal', 'plugin-storage-cache.tla.ts'),
];

const unitRoot = await mkdtemp(join(tmpdir(), 'dirijen-tla-units-'));

interface TlaResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly launchError?: string;
}

const activeChildren = new Set<ReturnType<typeof spawn>>();
let terminating = false;
let signalExitCode = 0;

const handleSignal = (code: number): void => {
  terminating = true;
  signalExitCode = code;
  for (const child of activeChildren) child.kill('SIGTERM');
};
process.once('SIGINT', () => handleSignal(130));
process.once('SIGTERM', () => handleSignal(143));

const runTla = async (file: string, extraArgs: readonly string[], heapMb?: number): Promise<TlaResult> => {
  // Fresh unit dir per attempt: concurrent/interrupted runs must not share cache.
  const unitDir = await mkdtemp(join(unitRoot, 'run-'));
  try {
    return await new Promise<TlaResult>((resolve) => {
      // `-strictThrows` turns uncaught domain errors into failures. Without it
      // TLA-ts ignores custom Error throws from actions/checks, so a crash can
      // look like a clean pass.
      const env = { ...process.env, TLA_TS_UNIT_DIR: unitDir };
      if (heapMb !== undefined) {
        const base = (env.NODE_OPTIONS ?? '').replace(/--max-old-space-size=\d+/g, '').trim();
        env.NODE_OPTIONS = `${base} --max-old-space-size=${heapMb}`.trim();
      }
      const child = spawn(TLA_BIN, [file, ...extraArgs, '-noGenerateSpecTE', '-strictThrows', '-frame'], {
        cwd: ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      activeChildren.add(child);
      let stdout = '';
      let stderr = '';
      let launchError: string | undefined;
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', (error) => {
        launchError = error.message;
      });
      child.on('close', (code) => {
        activeChildren.delete(child);
        resolve({ status: code ?? 1, stdout, stderr, ...(launchError ? { launchError } : {}) });
      });
    });
  } finally {
    await rm(unitDir, { recursive: true, force: true }).catch(() => {});
  }
};

const outputLines = (stdout: string, stderr: string): string[] => `${stdout}\n${stderr}`.split(/\r?\n/);

const isParallelWorkerFailure = (stdout: string, stderr: string, status: number): boolean =>
  status === 255 && `${stdout}\n${stderr}`.includes('TlaError');

/** TLA-ts rejects programs larger than its heap-derived spec budget; retry with a larger heap. */
const isHeapLimitFailure = (stdout: string, stderr: string, status: number): boolean =>
  status !== 0 &&
  /TlaTypeScriptError:.*--max-old-space-size flag gives it a larger heap/s.test(`${stdout}\n${stderr}`);

/**
 * TLA-ts exits 0 even when it skipped an exported function it could not call
 * (docs: Limits / Types and bounds). A skipped action means the states behind
 * it were never visited, so a "passing" run silently proves less. Detect the
 * documented notice lines and the end-of-run summary instead of accepting a
 * partial check.
 */
const skippedExports = (stdout: string, stderr: string): number => {
  const lines = outputLines(stdout, stderr);
  const explicit = lines.filter((line) => /^tla-ts (?:calls|renders) no /.test(line)).length;
  const summary = /^tla-ts checks (\d+) of the (\d+) functions/m.exec(`${stdout}\n${stderr}`);
  const omitted = summary === null ? 0 : Math.max(0, Number(summary[2]) - Number(summary[1]));
  return Math.max(explicit, omitted);
};

/**
 * Documented narrowed-bound notices look like:
 *   tla-ts calls run with callbacks as tables of their first argument; arrays up to length 2
 *   tla-ts calls rejectedRefreshLeavesFamilyUnchanged with arrays up to length 3; numbers in Family as -1..1
 * Lines that also report calls limited to literal call sites are scope limits in
 * the same family. Do not match normal TLC output or the skipped-export lines.
 */
const narrowedBoundNotices = (stdout: string, stderr: string): string[] =>
  outputLines(stdout, stderr).filter((line) => {
    if (!/^tla-ts (?:calls|renders) /.test(line)) return false;
    if (/^tla-ts (?:calls|renders) no /.test(line)) return false;
    // Narrowed bounds use the documented `..., with <assumptions>` suffix;
    // literal-call-only scope notices are also scope limits. A plain signature
    // note (`by ...`) is informational and must not fail the model.
    if (line.includes(' with ')) return true;
    return line.includes(" only on the program's own literal calls");
  });

interface FrameSummary {
  readonly variables: readonly string[];
  readonly hasAction: boolean;
  readonly hasAssertion: boolean;
}

/**
 * Parse TLA-ts's official `-frame` output instead of guessing model structure
 * with source regexes. `VARIABLES` must list state variables (excluding the
 * internal GuardedSet sentinel), `Next` must contain an action, and the config
 * must check at least one invariant, temporal property, or check. TLA-ts lists
 * pure checks (checks that read no state) as `ASSUME <name>` in the generated
 * frame module, so those count too.
 */
const parseFrame = (stdout: string): FrameSummary | undefined => {
  const lines = stdout.split(/\r?\n/);
  const start = lines.indexOf('---- MODULE Frame ----');
  if (start === -1) return undefined;
  const end = lines.findIndex((line, index) => index > start && line === '====');
  if (end === -1) return undefined;
  const frame = lines.slice(start + 1, end);

  const variablesLine = frame.find((line) => line.startsWith('VARIABLES '));
  const variables =
    variablesLine === undefined
      ? []
      : variablesLine
          .slice('VARIABLES '.length)
          .split(',')
          .map((name) => name.trim())
          .filter((name) => name !== '' && name !== 'GuardedSet');

  const nextStart = frame.findIndex((line) => line.startsWith('Next =='));
  let hasAction = false;
  if (nextStart !== -1) {
    const specStart = frame.findIndex((line, index) => index > nextStart && line.startsWith('Spec =='));
    const nextLines = frame.slice(nextStart + 1, specStart === -1 ? undefined : specStart);
    const nextBody = [frame[nextStart].slice('Next =='.length), ...nextLines].join('\n').trim();
    hasAction = nextBody !== '' && nextBody !== 'FALSE';
  }

  const assertionSections = new Set(['INVARIANTS', 'PROPERTIES', 'POSTCONDITIONS']);
  let section: string | undefined;
  let hasAssertion = frame.some(
    (line) => line.startsWith('ASSUME ') && line.slice('ASSUME '.length).trim() !== '',
  );
  for (const line of lines.slice(end + 1)) {
    if (line.startsWith('TLC2 Version') || line.startsWith('Parsing file ')) break;
    const trimmed = line.trim();
    if (trimmed === '') continue;
    if (
      trimmed === 'INVARIANTS' ||
      trimmed === 'PROPERTIES' ||
      trimmed === 'CONSTRAINTS' ||
      trimmed === 'ACTION_CONSTRAINTS' ||
      trimmed === 'VIEW' ||
      trimmed === 'POSTCONDITIONS'
    ) {
      section = trimmed;
      continue;
    }
    if (trimmed.startsWith('ASSUME ')) {
      if (trimmed.slice('ASSUME '.length).trim() !== '') hasAssertion = true;
      section = undefined;
      continue;
    }
    if (trimmed.startsWith('SPECIFICATION ') || trimmed.startsWith('CHECK_DEADLOCK ')) {
      section = undefined;
      continue;
    }
    if (section !== undefined && assertionSections.has(section)) hasAssertion = true;
  }

  return { variables, hasAction, hasAssertion };
};

const validateModelStructure = (stdout: string): string[] => {
  const frame = parseFrame(stdout);
  if (frame === undefined) return ['missing TLA-ts -frame output'];
  const problems: string[] = [];
  if (frame.variables.length === 0) problems.push('VARIABLES is empty (model has no state variables)');
  if (!frame.hasAction) problems.push('Next has no action');
  if (!frame.hasAssertion) problems.push('no invariant, temporal property, or check is exported');
  return problems;
};

let nextModel = 0;
let checkedCount = 0;
let firstFailure = 0;
let failedCount = 0;
let narrowedCount = 0;
let skippedCount = 0;
let launchFailed = false;

const checkModel = async (file: string): Promise<void> => {
  if (terminating) return;
  checkedCount += 1;
  const label = relative(ROOT, file);
  const pinned = forcedWorkers === 1 || SINGLE_WORKER_SUFFIXES.some((suffix) => file.endsWith(suffix));
  const workerArgs = pinned
    ? ['-workers', '1']
    : forcedWorkers !== undefined
      ? ['-workers', String(forcedWorkers)]
      : [];
  let result = await runTla(file, workerArgs);
  if (terminating) return;
  if (result.launchError !== undefined) {
    console.error(`formal: failed to launch tla: ${result.launchError}`);
    launchFailed = true;
    failedCount += 1;
    if (firstFailure === 0) firstFailure = 1;
    return;
  }
  if (!pinned && isParallelWorkerFailure(result.stdout, result.stderr, result.status)) {
    console.log(`formal: retrying ${label} with -workers 1 after TLA-ts TlaError`);
    result = await runTla(file, ['-workers', '1']);
    if (terminating) return;
    if (result.launchError !== undefined) {
      console.error(`formal: failed to launch tla: ${result.launchError}`);
      launchFailed = true;
      failedCount += 1;
      if (firstFailure === 0) firstFailure = 1;
      return;
    }
  }
  if (isHeapLimitFailure(result.stdout, result.stderr, result.status)) {
    console.log(`formal: retrying ${label} with --max-old-space-size=4096 after TLA-ts spec-size heap limit`);
    result = await runTla(file, pinned ? ['-workers', '1'] : [], 4096);
    if (terminating) return;
    if (result.launchError !== undefined) {
      console.error(`formal: failed to launch tla: ${result.launchError}`);
      launchFailed = true;
      failedCount += 1;
      if (firstFailure === 0) firstFailure = 1;
      return;
    }
  }
  // Emit each model's output as one block so concurrent runs do not interleave.
  process.stdout.write(`Checking ${label}\n${result.stdout}`);
  if (result.stderr !== '') process.stderr.write(result.stderr);

  let failed = false;
  if (result.status !== 0) {
    failed = true;
    if (firstFailure === 0) firstFailure = result.status;
  }
  for (const notice of narrowedBoundNotices(result.stdout, result.stderr)) {
    narrowedCount += 1;
    failed = true;
    if (firstFailure === 0) firstFailure = 1;
    console.error(`formal: ${label} narrowed bounds: ${notice}`);
  }
  const skipped = skippedExports(result.stdout, result.stderr);
  if (skipped > 0) {
    skippedCount += skipped;
    failed = true;
    if (firstFailure === 0) firstFailure = 1;
    console.error(
      `formal: ${label} skipped ${skipped} exported function(s) it could not bound; give every action a finite parameter type or exclude it from the model`,
    );
  }
  if (result.status === 0) {
    const structureProblems = validateModelStructure(result.stdout);
    if (structureProblems.length > 0) {
      failed = true;
      if (firstFailure === 0) firstFailure = 1;
      console.error(`formal: ${label} invalid model structure: ${structureProblems.join('; ')}`);
    }
  }
  if (failed) failedCount += 1;
};

const workerLoop = async (): Promise<void> => {
  while (!launchFailed && !terminating) {
    const index = nextModel;
    nextModel += 1;
    const file = models[index];
    if (file === undefined) return;
    await checkModel(file);
  }
};

try {
  await Promise.all(Array.from({ length: concurrency }, () => workerLoop()));
} finally {
  await rm(unitRoot, { recursive: true, force: true }).catch(() => {});
}

if (!terminating) {
  console.log(
    `formal: checked ${checkedCount} models; ${failedCount} failed; ${narrowedCount} narrowed-bound notice(s); ${skippedCount} skipped exported function(s)`,
  );
}
process.exitCode = signalExitCode !== 0 ? signalExitCode : firstFailure;
