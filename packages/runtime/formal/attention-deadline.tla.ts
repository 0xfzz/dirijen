/**
 * DIRECT — exercises `packages/runtime/src/attention/deadline.ts`
 * (`attentionTimeout`, `planAttentionWait`, `attentionExpiry`).
 *
 * State: the last inputs (`interactive`, `timeout`, `behaviour`, `declared`) and
 * what production returned for them (`waits`, `bound`, `expiry`).
 * Bounds: timeouts absent|-1|0|1|50; harness deadlines absent|5|100 (named);
 * `createdAt` 10; both behaviours plus unspecified.
 * Properties: a non-interactive ask is never waited on without a bound; an
 * interactive ask with no positive timeout waits unbounded; a positive timeout
 * bounds both; the stamped expiry never exceeds the harness deadline; a
 * turn-ending ask gets only the harness deadline.
 * Exclusions: the Effect timer, clamping above 2^31-1 and fractional values
 * (property tests).
 */
import { attentionExpiry, planAttentionWait } from '../src/attention/deadline.ts';

type Timeout = 'none' | 'negative' | 'zero' | 'one' | 'fifty';
type Declared = 'none' | 'early' | 'late';
type Behaviour = 'blocking' | 'turn-ending' | 'unspecified';

let interactive = true;
let timeout: Timeout = 'none';
let behaviour: Behaviour = 'unspecified';
let declared: Declared = 'none';
let waits = true;
let bound = 0;
let expiry = 0;

const TIMEOUTS = { none: undefined, negative: -1, zero: 0, one: 1, fifty: 50 } as const;
const DEADLINES = { none: undefined, early: 5, late: 100 } as const;

const apply = (): void => {
  const timeoutMs = TIMEOUTS[timeout];
  const plan = planAttentionWait(interactive, timeoutMs);
  waits = plan.kind === 'wait';
  bound = plan.kind === 'wait' ? (plan.timeoutMs ?? 0) : 0;
  expiry =
    attentionExpiry({
      createdAt: 10,
      behaviour: behaviour === 'unspecified' ? undefined : behaviour,
      timeoutMs,
      declared: DEADLINES[declared],
    }) ?? 0;
};

apply();

export const raise = (
  nextInteractive: boolean,
  nextTimeout: Timeout,
  nextBehaviour: Behaviour,
  nextDeclared: Declared,
) => {
  interactive = nextInteractive;
  timeout = nextTimeout;
  behaviour = nextBehaviour;
  declared = nextDeclared;
  apply();
};

const positive = (): number => (timeout === 'one' ? 1 : timeout === 'fifty' ? 50 : 0);

export const nonInteractiveNeverWaitsUnbounded = () => interactive || !waits || bound > 0;

export const interactiveAlwaysWaits = () => !interactive || waits;

export const boundIsThePositiveTimeout = () => bound === positive() && (positive() === 0 || waits);

export const expiryMatchesTheEarlierDeadline = () => {
  const own = behaviour !== 'turn-ending' && positive() > 0 ? 10 + positive() : 0;
  const harness = declared === 'early' ? 5 : declared === 'late' ? 100 : 0;
  if (own === 0) return expiry === harness;
  if (harness === 0) return expiry === own;
  return expiry === Math.min(own, harness);
};
