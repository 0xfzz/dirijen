/**
 * DIRECT — exercises `packages/web/src/server/auth/rate-limiter.ts`
 * (`LoginRateLimiter`: per-IP/global sliding windows, lockout, pruning,
 * retry-after ceiling, success reset). Each scenario builds a fresh limiter
 * and passes explicit timestamps (`Date.now` is never read).
 *
 * State: `lastCase` selects one of 7 limiter scenarios; `caseHolds` records
 * the evaluated result in the action.
 * Bounds: fixed limits (per-IP/global thresholds 2..10, window 1000ms,
 * lockout 5000ms); explicit timestamps 0..6000; IP labels a..e.
 * Properties: failures below the per-IP threshold stay allowed; reaching the
 * threshold locks that IP for the lockout window; lock is cleared only after
 * expiry and old failures are pruned; retry-after is a positive ceiling in
 * seconds; failures older than the window no longer accumulate; reaching the
 * global threshold locks all IPs; success clears only that IP bucket.
 * Exclusions: HTTP/auth route integration, IP map eviction >1000 entries,
 * real clock drift, concurrent calls
 * (`rate-limiter-inflight.tla.ts`).
 */
import { LoginRateLimiter } from '../src/server/auth/rate-limiter.ts';

type CaseId =
  | 'below_threshold'
  | 'per_ip_lock'
  | 'lock_expiry_prunes'
  | 'window_prunes_old'
  | 'global_lock_blocks_other_ips'
  | 'success_clears_ip'
  | 'retry_ceiling';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const make = (maxPerIp: number, maxGlobal: number) =>
  new LoginRateLimiter({ maxPerIp, maxGlobal, windowMs: 1000, lockoutMs: 5000 });

const evaluate = (id: CaseId): boolean => {
  if (id === 'below_threshold') {
    const limiter = make(2, 10);
    limiter.recordFailure('a', 0);
    const first = limiter.checkAllowed('a', 1);
    limiter.recordFailure('a', 500);
    const locked = limiter.checkAllowed('a', 600);
    return first.allowed && !locked.allowed && !locked.allowed
      ? 'retryAfterSeconds' in locked && locked.retryAfterSeconds === 5
      : false;
  }
  if (id === 'per_ip_lock') {
    const limiter = make(2, 10);
    limiter.recordFailure('a', 0);
    limiter.recordFailure('a', 500);
    const at600 = limiter.checkAllowed('a', 600);
    const at5499 = limiter.checkAllowed('a', 5499);
    const at5500 = limiter.checkAllowed('a', 5500);
    return (
      !at600.allowed &&
      at600.retryAfterSeconds === 5 &&
      !at5499.allowed &&
      at5499.retryAfterSeconds === 1 &&
      at5500.allowed
    );
  }
  if (id === 'lock_expiry_prunes') {
    const limiter = make(2, 10);
    limiter.recordFailure('a', 0);
    limiter.recordFailure('a', 100);
    const locked = limiter.checkAllowed('a', 200);
    const expired = limiter.checkAllowed('a', 5100);
    return !locked.allowed && locked.retryAfterSeconds === 5 && expired.allowed;
  }
  if (id === 'window_prunes_old') {
    const limiter = make(2, 10);
    limiter.recordFailure('a', 0);
    limiter.recordFailure('a', 1200);
    const res = limiter.checkAllowed('a', 1300);
    return res.allowed;
  }
  if (id === 'global_lock_blocks_other_ips') {
    const limiter = make(10, 2);
    limiter.recordFailure('a', 0);
    limiter.recordFailure('b', 10);
    const blocked = limiter.checkAllowed('c', 20);
    const stillBlocked = limiter.checkAllowed('d', 5009);
    const expired = limiter.checkAllowed('e', 5011);
    return (
      !blocked.allowed &&
      blocked.retryAfterSeconds === 5 &&
      !stillBlocked.allowed &&
      stillBlocked.retryAfterSeconds === 1 &&
      expired.allowed
    );
  }
  if (id === 'success_clears_ip') {
    const limiter = make(2, 10);
    limiter.recordFailure('a', 0);
    limiter.recordFailure('a', 100);
    const locked = limiter.checkAllowed('a', 200);
    limiter.recordSuccess('a');
    const afterSuccess = limiter.checkAllowed('a', 201);
    return !locked.allowed && afterSuccess.allowed;
  }
  const limiter = make(2, 10);
  limiter.recordFailure('a', 0);
  limiter.recordFailure('a', 100);
  const retry5 = limiter.checkAllowed('a', 100);
  const retry4 = limiter.checkAllowed('a', 1500);
  const retry1 = limiter.checkAllowed('a', 5099);
  const allowed = limiter.checkAllowed('a', 5100);
  return (
    !retry5.allowed &&
    retry5.retryAfterSeconds === 5 &&
    !retry4.allowed &&
    retry4.retryAfterSeconds === 4 &&
    !retry1.allowed &&
    retry1.retryAfterSeconds === 1 &&
    allowed.allowed
  );
};

export const checkRateLimiterCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const rateLimiterCasesHold = () => lastCase === 'none' || caseHolds;
