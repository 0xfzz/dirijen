/**
 * Pure rules for one formal model run: what TLA-ts actually checked, what the
 * result means, and how a whole run is reported. `scripts/run-formal.ts` does
 * the process work.
 *
 * A run that could not finish is `inconclusive`: it is reported with its reason
 * and is never counted as holding.
 */

export type Verdict = 'holds' | 'violated' | 'invalid' | 'inconclusive';

export interface ModelRun {
  readonly status: number | null;
  readonly signal: string | null;
  readonly timedOutAfterSeconds?: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface Judgement {
  readonly verdict: Verdict;
  readonly reasons: readonly string[];
  readonly narrowed: number;
  readonly skipped: number;
}

export interface ModelResult extends Judgement {
  readonly model: string;
  readonly seconds: number;
}

const outputLines = (output: string): string[] => output.split(/\r?\n/);

/**
 * TLA-ts exits 0 even when it skipped an exported function it could not call
 * (docs: Limits / Types and bounds). A skipped action means the states behind
 * it were never visited, so a "passing" run silently proves less. Detect the
 * documented notice lines and the end-of-run summary instead of accepting a
 * partial check.
 */
const skippedExports = (output: string): number => {
  const explicit = outputLines(output).filter((line) => /^tla-ts (?:calls|renders) no /.test(line)).length;
  const summary = /^tla-ts checks (\d+) of the (\d+) functions/m.exec(output);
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
const narrowedBoundNotices = (output: string): string[] =>
  outputLines(output).filter((line) => {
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
  const lines = outputLines(stdout);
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
    const nextBody = [frame[nextStart]?.slice('Next =='.length), ...nextLines].join('\n').trim();
    hasAction = nextBody !== '' && nextBody !== 'FALSE';
  }

  const pureCheck = frame.some(isAssumption);
  return { variables, hasAction, hasAssertion: pureCheck || configAsserts(lines.slice(end + 1)) };
};

const isAssumption = (line: string): boolean =>
  line.startsWith('ASSUME ') && line.slice('ASSUME '.length).trim() !== '';

const ASSERTION_SECTIONS = new Set(['INVARIANTS', 'PROPERTIES', 'POSTCONDITIONS']);
const CONFIG_SECTIONS = new Set([...ASSERTION_SECTIONS, 'CONSTRAINTS', 'ACTION_CONSTRAINTS', 'VIEW']);
const ENDS_SECTION = /^(?:ASSUME|SPECIFICATION|CHECK_DEADLOCK) /;

/** Whether the config after the frame module checks an invariant, property, or assumption. */
const configAsserts = (lines: readonly string[]): boolean => {
  let section: string | undefined;
  for (const line of lines) {
    if (line.startsWith('TLC2 Version') || line.startsWith('Parsing file ')) break;
    const trimmed = line.trim();
    if (trimmed === '') continue;
    if (isAssumption(trimmed)) return true;
    if (CONFIG_SECTIONS.has(trimmed)) section = trimmed;
    else if (ENDS_SECTION.test(trimmed)) section = undefined;
    else if (section !== undefined && ASSERTION_SECTIONS.has(section)) return true;
  }
  return false;
};

const structureProblems = (stdout: string): string[] => {
  const frame = parseFrame(stdout);
  if (frame === undefined) return ['missing TLA-ts -frame output'];
  const problems: string[] = [];
  if (frame.variables.length === 0) problems.push('VARIABLES is empty (model has no state variables)');
  if (!frame.hasAction) problems.push('Next has no action');
  if (!frame.hasAssertion) problems.push('no invariant, temporal property, or check is exported');
  return problems;
};

/** TLC's exit codes for a broken assumption, deadlock, invariant, property, or assertion. */
const VIOLATION_STATUSES = new Set([10, 11, 12, 13, 14]);
const STATE_SPACE_TOO_LARGE = 152;

/** Why the search could not finish, or `undefined` when it did. */
const resourceLimit = (run: ModelRun, output: string): string | undefined => {
  if (run.timedOutAfterSeconds !== undefined) return `time limit of ${run.timedOutAfterSeconds} s reached`;
  if (run.status === 0) return undefined;
  if (/out of memory|OutOfMemoryError|ERR_WORKER_OUT_OF_MEMORY/i.test(output)) return 'ran out of memory';
  if (/--max-old-space-size flag gives it a larger heap/.test(output))
    return 'program too large for the heap';
  if (run.signal !== null) return `killed by ${run.signal}, often for lack of memory`;
  if (run.status === null) return 'stopped without an exit status';
  if (run.status > 128 && run.status < 150)
    return `killed (exit status ${run.status}), often for lack of memory`;
  if (run.status === STATE_SPACE_TOO_LARGE) return 'state space too large';
  return undefined;
};

export function judgeRun(run: ModelRun): Judgement {
  const output = `${run.stdout}\n${run.stderr}`;
  const narrowed = narrowedBoundNotices(output);
  const skipped = skippedExports(output);
  const partial = narrowed.map((notice) => `narrowed bounds: ${notice}`);
  if (skipped > 0) {
    partial.push(
      `skipped ${skipped} exported function(s) it could not bound; give every action a finite parameter type or exclude it from the model`,
    );
  }
  const judged = (verdict: Verdict, reasons: readonly string[]): Judgement => ({
    verdict,
    reasons,
    narrowed: narrowed.length,
    skipped,
  });

  const traced = /^Error: (?:.*\b(?:is|was|were) violated\b|Deadlock reached)/m.test(output);
  if (traced || (run.status !== null && VIOLATION_STATUSES.has(run.status))) {
    return judged('violated', ['a rule is broken; the trace is above', ...partial]);
  }
  if (partial.length > 0) return judged('invalid', partial);
  const limit = resourceLimit(run, output);
  if (limit !== undefined) return judged('inconclusive', [limit]);
  if (run.status !== 0) return judged('invalid', [`the checker stopped with exit status ${run.status}`]);
  const problems = structureProblems(run.stdout);
  return problems.length > 0
    ? judged(
        'invalid',
        problems.map((problem) => `invalid model structure: ${problem}`),
      )
    : judged('holds', []);
}

export const isFailure = (result: Judgement): boolean =>
  result.verdict === 'violated' || result.verdict === 'invalid';

const count = (results: readonly ModelResult[], verdict: Verdict): number =>
  results.filter((result) => result.verdict === verdict).length;

const slowest = (results: readonly ModelResult[]): readonly ModelResult[] =>
  [...results].sort((a, b) => b.seconds - a.seconds).slice(0, 5);

const notHeld = (results: readonly ModelResult[]): readonly ModelResult[] =>
  results.filter((result) => result.verdict !== 'holds');

const headline = (results: readonly ModelResult[]): string =>
  `${results.length} model(s): ${count(results, 'holds')} hold, ${count(results, 'violated')} violated, ` +
  `${count(results, 'invalid')} invalid, ${count(results, 'inconclusive')} inconclusive (not passed)`;

/** The end-of-run text: what broke, what did not finish, and what was slow. */
export function reportLines(results: readonly ModelResult[]): string[] {
  const lines = [`formal: ${headline(results)}`];
  for (const result of notHeld(results)) {
    lines.push(`  ${result.verdict.padEnd(12)} ${result.model}: ${result.reasons.join('; ')}`);
  }
  if (results.length > 1) {
    const slow = slowest(results).map((result) => `${Math.round(result.seconds)}s ${result.model}`);
    lines.push(`formal: slowest: ${slow.join(', ')}`);
  }
  const failed = results.filter(isFailure).length;
  const narrowed = results.reduce((total, result) => total + result.narrowed, 0);
  const skipped = results.reduce((total, result) => total + result.skipped, 0);
  lines.push(
    `formal: checked ${results.length} models; ${failed} failed; ${count(results, 'inconclusive')} inconclusive; ` +
      `${narrowed} narrowed-bound notice(s); ${skipped} skipped exported function(s)`,
  );
  return lines;
}

/** The same, as the markdown shown on a CI job's summary page. */
export function reportMarkdown(results: readonly ModelResult[]): string {
  const rows = notHeld(results).map(
    (result) =>
      `| ${result.verdict} | \`${result.model}\` | ${result.reasons.join('; ').replaceAll('|', '\\|')} |`,
  );
  const table = rows.length > 0 ? ['| Verdict | Model | Why |', '|---|---|---|', ...rows, ''] : [];
  const slow = slowest(results).map((result) => `- ${Math.round(result.seconds)} s \`${result.model}\``);
  return ['### Formal checks', '', headline(results), '', ...table, 'Slowest:', '', ...slow, ''].join('\n');
}
