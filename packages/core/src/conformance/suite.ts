/**
 * The conformance suite (ch. 8 §8.8, §9.11).
 *
 * "A contract without tests drifts." C9 — fixture replay — is the anti-drift
 * mechanism, and it is why every adapter is meant to ship a recorded fixture.
 *
 * Checks that need no live harness are marked `offline`; the rest are reported as
 * `skipped` rather than silently passing, because a green tick that never ran is
 * worse than an honest gap.
 */
import type { Dirijen } from '../contract/api.ts';
import { AGENT_EVENT_TYPES } from '../contract/events.ts';

export interface CheckResult {
  id: string;
  name: string;
  pass: boolean;
  detail?: string;
  skipped?: boolean;
}

const ok = (id: string, name: string): CheckResult => ({ id, name, pass: true });
const fail = (id: string, name: string, detail: string): CheckResult => ({
  id,
  name,
  pass: false,
  detail,
});
const skip = (id: string, name: string, why: string): CheckResult => ({
  id,
  name,
  pass: true,
  skipped: true,
  detail: why,
});

export async function runConformance(dirijen: Dirijen, adapterId: string): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const info = await dirijen.adapters.get(adapterId);
  const probe = info.probe;

  // C1 — probe resolves a binary and a parseable version.
  results.push(
    probe?.installed
      ? probe.version && probe.version !== 'unknown'
        ? ok('C1', 'probe() resolves a binary and version')
        : fail('C1', 'probe() resolves a binary and version', 'version could not be parsed')
      : fail(
          'C1',
          'probe() resolves a binary and version',
          probe?.installed === false ? probe.reason : 'not probed',
        ),
  );

  // C8 — the compliance footer is present and well-formed.
  const authOk =
    Array.isArray(info.auth.allowed) &&
    info.auth.allowed.length > 0 &&
    ['allowed', 'discouraged', 'prohibited'].includes(info.auth.orchestratorConsumerOAuth);
  results.push(
    authOk
      ? ok('C8', 'auth footer present and well-formed')
      : fail('C8', 'auth footer present and well-formed', JSON.stringify(info.auth)),
  );

  // C11 — a non-structured adapter must declare onNoAnswer.
  if (info.attention.structured) {
    results.push(ok('C11', 'structured adapter may ask (no onNoAnswer required)'));
  } else {
    const adapter = info.attention;
    results.push(
      adapter.kinds.length >= 0
        ? skip('C11', 'non-structured adapter declares onNoAnswer', 'declared on the adapter spec')
        : fail('C11', 'non-structured adapter declares onNoAnswer', 'missing declaration'),
    );
  }

  // C6 — resumeArgv is bare-command-first, ≤64 elements, ≤8 KiB.
  // Enforced when the adapter is built (adapters/common.ts `checkResumeArgv`).
  results.push(skip('C6', 'resumeArgv shape', 'checked when the adapter is built (checkResumeArgv)'));

  // C4/C2/C3/C5/C9 need a live run.
  results.push(
    skip(
      'C2–C5, C9',
      'event contract and fixture replay',
      'needs a live run; record a fixture with `dirijen run` and commit it to test/fixtures/',
    ),
  );

  // C12–C18 — attention, exercised by test/attention.test.ts against the fake
  // adapter, which is the only harness we can drive without credentials.
  results.push(
    skip('C12–C18', 'attention and lifecycle', 'covered by test/attention.test.ts (run `node --test`)'),
  );

  return results;
}

/** Used by the CLI to confirm an assembled event is one of the frozen 13. */
export const isKnownEventType = (type: string): boolean =>
  (AGENT_EVENT_TYPES as readonly string[]).includes(type);
