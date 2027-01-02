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
 * Each model ends in one verdict (`lib/formal-verdict.ts`): holds, violated,
 * invalid, or inconclusive when it ran out of time or memory. Inconclusive is
 * never a pass; `--allow-inconclusive` only stops it from failing the exit code.
 * `--timeout=<seconds>` (or DIRIJEN_FORMAL_TIMEOUT_SECONDS) bounds one model,
 * and DIRIJEN_FORMAL_BUDGET_SECONDS bounds the whole run.
 *
 * Models are checked in a bounded pool; each model's TLC checker can itself
 * auto-select multiple workers for larger generated programs (TLA-ts 0.0.23
 * picks 2 for large models). A few object-state models pin `-workers 1`, and
 * any other model that hits the parallel-worker TlaError is retried once with
 * one worker. Set DIRIJEN_FORMAL_JOBS to override model concurrency.
 * Node 26 must be on PATH for the `tla` binary's shebang.
 * Optional arguments are literal repo files/directories; unknown selections fail.
 * `--affected` keeps only the models that the changes since `--since=<ref>`
 * (default: the main branch) can touch (`lib/formal-affected.ts`).
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { affectedModels, changesSince } from './lib/formal-affected.ts';
import {
  listFormalModels,
  parseFormalShard,
  selectFormalModels,
  shardFormalModels,
} from './lib/formal-model-selection.ts';
import {
  isFailure,
  judgeRun,
  type ModelResult,
  type ModelRun,
  reportLines,
  reportMarkdown,
} from './lib/formal-verdict.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TLA_BIN = join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'tla.cmd' : 'tla');
const MIN_NODE_MAJOR = 26;
const DEFAULT_TIMEOUT_SECONDS = 600;

const flags = process.argv.slice(2).filter((arg) => arg.startsWith('--'));
const selectors = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const unknownFlag = flags.find(
  (flag) => !/^(--allow-inconclusive|--affected|--since=.+|--timeout=\d+)$/.test(flag),
);
if (unknownFlag !== undefined) {
  console.error(`formal: unknown option ${unknownFlag}`);
  process.exit(1);
}
const allowInconclusive = flags.includes('--allow-inconclusive');

// `tla` runs on whichever `node` is first on PATH, and an older one fails every
// model with an unrelated-looking error.
const nodeVersion = spawnSync('node', ['--version'], { encoding: 'utf8' }).stdout?.trim() ?? '';
if (!(Number(/^v(\d+)/.exec(nodeVersion)?.[1]) >= MIN_NODE_MAJOR)) {
  console.error(
    `formal: Node ${MIN_NODE_MAJOR} or newer is needed (found ${nodeVersion || 'none'}). Put it first on PATH.`,
  );
  process.exit(1);
}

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
const timeoutFlag = flags.findLast((flag) => flag.startsWith('--timeout='))?.slice('--timeout='.length);
const timeoutSeconds =
  resolvePositiveIntEnv('DIRIJEN_FORMAL_TIMEOUT_SECONDS') ?? Number(timeoutFlag ?? DEFAULT_TIMEOUT_SECONDS);
const budgetSeconds = resolvePositiveIntEnv('DIRIJEN_FORMAL_BUDGET_SECONDS');
const deadline = budgetSeconds === undefined ? undefined : Date.now() + budgetSeconds * 1000;
/** Keep the models the changes can touch; with nothing to compare against, keep them all. */
const onlyAffected = (selected: readonly string[]): readonly string[] => {
  if (!flags.includes('--affected')) return selected;
  const since = flags.find((flag) => flag.startsWith('--since='))?.slice('--since='.length);
  const changes = changesSince(ROOT, since);
  if (changes === undefined || changes.checkerChanged) {
    console.log(
      `formal: checking every model (${changes ? 'the checker changed' : 'no base to compare with'})`,
    );
    return selected;
  }
  const names = selected.map((file) => relative(ROOT, file).replaceAll('\\', '/'));
  const affected = new Set(affectedModels(ROOT, names, changes.files));
  console.log(
    `formal: ${affected.size} of ${names.length} model(s) affected by ${changes.files.length} changed file(s) since ${changes.base.slice(0, 9)}`,
  );
  return selected.filter((_, index) => affected.has(names[index] ?? ''));
};

const allSelected = selectFormalModels(await listFormalModels(ROOT), selectors, ROOT);
if (allSelected.length === 0) {
  console.error('formal: no packages/*/formal/*.tla.ts or plugins/*/formal/*.tla.ts models found');
  process.exit(1);
}
const wanted = onlyAffected(allSelected);
const rawShard = process.env['DIRIJEN_FORMAL_SHARD'];
const shard = rawShard !== undefined && rawShard.trim() !== '' ? parseFormalShard(rawShard) : undefined;
const models = shard === undefined ? wanted : shardFormalModels(wanted, shard);
if (models.length === 0) {
  if (flags.includes('--affected')) process.exit(0);
  console.error(`formal: shard ${shard?.index}/${shard?.total} matched no models`);
  process.exit(1);
}
const concurrency = Math.min(resolveConcurrency(), models.length);
console.log(
  `formal: checking ${models.length} model(s)` +
    (shard !== undefined ? ` (shard ${shard.index}/${shard.total} of ${wanted.length})` : '') +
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

interface TlaResult extends ModelRun {
  readonly launchError?: string;
}

/** `tla` may start its own processes, so a stop takes down the whole group. */
const killTree = (child: ReturnType<typeof spawn>, signal: NodeJS.Signals): void => {
  if (process.platform !== 'win32' && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // The group is already gone.
    }
  }
  child.kill(signal);
};

/** Seconds one attempt may take: the per-model limit, cut short by the run budget. */
const attemptSeconds = (): number =>
  deadline === undefined
    ? timeoutSeconds
    : Math.max(1, Math.min(timeoutSeconds, Math.ceil((deadline - Date.now()) / 1000)));

const activeChildren = new Set<ReturnType<typeof spawn>>();
let terminating = false;
let signalExitCode = 0;

const handleSignal = (code: number): void => {
  terminating = true;
  signalExitCode = code;
  for (const child of activeChildren) killTree(child, 'SIGTERM');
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
        detached: process.platform !== 'win32',
      });
      const limit = attemptSeconds();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child, 'SIGKILL');
      }, limit * 1000);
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
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        activeChildren.delete(child);
        resolve({
          status: code,
          signal,
          stdout,
          stderr,
          ...(timedOut ? { timedOutAfterSeconds: limit } : {}),
          ...(launchError ? { launchError } : {}),
        });
      });
    });
  } finally {
    await rm(unitDir, { recursive: true, force: true }).catch(() => {});
  }
};

const isParallelWorkerFailure = ({ status, stdout, stderr }: TlaResult): boolean =>
  status === 255 && `${stdout}\n${stderr}`.includes('TlaError');

/** TLA-ts rejects programs larger than its heap-derived spec budget; retry with a larger heap. */
const isHeapLimitFailure = ({ status, stdout, stderr }: TlaResult): boolean =>
  status !== 0 &&
  /TlaTypeScriptError:.*--max-old-space-size flag gives it a larger heap/s.test(`${stdout}\n${stderr}`);

let nextModel = 0;
let launchFailed = false;
let firstFailureStatus = 0;
const results: ModelResult[] = [];

/** Run one model, retrying the two known TLA-ts limits; `undefined` when `tla` did not start. */
const runModel = async (file: string, label: string): Promise<TlaResult | undefined> => {
  const pinned = forcedWorkers === 1 || SINGLE_WORKER_SUFFIXES.some((suffix) => file.endsWith(suffix));
  const workerArgs = pinned
    ? ['-workers', '1']
    : forcedWorkers !== undefined
      ? ['-workers', String(forcedWorkers)]
      : [];
  let result = await runTla(file, workerArgs);
  if (result.launchError === undefined && !pinned && isParallelWorkerFailure(result) && !terminating) {
    console.log(`formal: retrying ${label} with -workers 1 after TLA-ts TlaError`);
    result = await runTla(file, ['-workers', '1']);
  }
  if (result.launchError === undefined && isHeapLimitFailure(result) && !terminating) {
    console.log(`formal: retrying ${label} with --max-old-space-size=4096 after TLA-ts spec-size heap limit`);
    result = await runTla(file, pinned ? ['-workers', '1'] : [], 4096);
  }
  if (result.launchError === undefined) return result;
  console.error(`formal: failed to launch tla: ${result.launchError}`);
  launchFailed = true;
  return undefined;
};

const checkModel = async (file: string): Promise<void> => {
  if (terminating) return;
  const label = relative(ROOT, file);
  if (deadline !== undefined && Date.now() >= deadline) {
    const reasons = [`not run: the time budget of ${budgetSeconds} s was used up`];
    results.push({ model: label, seconds: 0, verdict: 'inconclusive', reasons, narrowed: 0, skipped: 0 });
    return;
  }
  const started = Date.now();
  const result = await runModel(file, label);
  if (result === undefined || terminating) return;
  // Emit each model's output as one block so concurrent runs do not interleave.
  process.stdout.write(`Checking ${label}\n${result.stdout}`);
  if (result.stderr !== '') process.stderr.write(result.stderr);

  const judgement = judgeRun(result);
  results.push({ model: label, seconds: (Date.now() - started) / 1000, ...judgement });
  if (judgement.verdict === 'holds') return;
  console.error(`formal: ${label} ${judgement.verdict}: ${judgement.reasons.join('; ')}`);
  if (isFailure(judgement) && firstFailureStatus === 0) firstFailureStatus = result.status || 1;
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

/** Exit code for a finished run; an unfinished model fails it unless allowed. */
const exitCode = (): number => {
  if (launchFailed) return 1;
  if (firstFailureStatus !== 0) return firstFailureStatus;
  const unfinished = results.some((result) => result.verdict === 'inconclusive');
  return unfinished && !allowInconclusive ? 1 : 0;
};

if (!terminating) {
  results.sort((a, b) => a.model.localeCompare(b.model));
  for (const line of reportLines(results)) console.log(line);
  if (process.env['GITHUB_ACTIONS'] === 'true') {
    for (const result of results) {
      if (result.verdict === 'holds') continue;
      const level = isFailure(result) ? 'error' : 'warning';
      console.log(`::${level} file=${result.model}::${result.verdict}: ${result.reasons[0]}`);
    }
  }
  const summaryFile = process.env['GITHUB_STEP_SUMMARY'];
  if (summaryFile) await appendFile(summaryFile, reportMarkdown(results));
}
process.exitCode = signalExitCode !== 0 ? signalExitCode : exitCode();
