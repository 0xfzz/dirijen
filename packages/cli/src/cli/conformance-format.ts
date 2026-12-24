/**
 * Pure conformance-run presentation rules (sourced by `conformance/run.ts`
 * and `cli/commands.ts`): target selection, marks, failure detection and the
 * summary line.
 */
import type { CheckResult } from '../conformance/suite.ts';

/** Requested adapter ids win; otherwise check every loaded adapter. */
export function selectConformanceTargets(wanted: readonly string[], loadedIds: readonly string[]): string[] {
  return wanted.length > 0 ? [...wanted] : [...loadedIds];
}

export function conformanceMark(result: CheckResult): 'skip' | 'ok  ' | 'FAIL' {
  return result.skipped ? 'skip' : result.pass ? 'ok  ' : 'FAIL';
}

export function conformanceFailed(result: CheckResult): boolean {
  return !result.pass && !result.skipped;
}

export interface ConformanceSummary {
  readonly ran: number;
  readonly skipped: number;
  readonly failures: number;
  readonly line: string;
}

export function summarizeConformance(results: readonly CheckResult[]): ConformanceSummary {
  const skipped = results.filter((r) => r.skipped).length;
  const failures = results.filter((r) => !r.skipped && !r.pass).length;
  const ran = results.length - skipped;
  return {
    ran,
    skipped,
    failures,
    line: `${ran - failures}/${ran} passed${skipped > 0 ? `, ${skipped} skipped` : ''}`,
  };
}
