/**
 * DIRECT — exercises `LoginRateLimiter.beginAttempt` in
 * `packages/web/src/server/auth/rate-limiter.ts` with password checks that
 * overlap: any number may start before any of them settles.
 *
 * State: failures and unsettled attempts for IPs `a` and `b`, plus the global
 * failure count. Each step rebuilds a limiter from that state and asks it.
 * Bounds: 2 per IP, 3 overall, one instant (no window or lockout expiry).
 * Properties: failures plus unsettled attempts never exceed either limit, and
 * an attempt is refused only when a limit has no room left.
 * Exclusions: expiry (`rate-limiter.tla.ts`), the password hash itself, HTTP.
 */
import { type LoginAttempt, LoginRateLimiter } from '../src/server/auth/rate-limiter.ts';

type Ip = 'a' | 'b';

const PER_IP = 2;
const GLOBAL = 3;

let failedA = 0;
let failedB = 0;
let failedTotal = 0;
let pendingA = 0;
let pendingB = 0;

/** A limiter in the current state, and whether it admitted every pending attempt. */
const rebuild = (): { limiter: LoginRateLimiter; consistent: boolean } => {
  const limiter = new LoginRateLimiter({
    maxPerIp: PER_IP,
    maxGlobal: GLOBAL,
    windowMs: 1000,
    lockoutMs: 5000,
  });
  // Failures cleared from their IP by a success still count globally.
  for (let i = failedA + failedB; i < failedTotal; i += 1) limiter.recordFailure('cleared', 0);
  for (let i = 0; i < failedA; i += 1) limiter.recordFailure('a', 0);
  for (let i = 0; i < failedB; i += 1) limiter.recordFailure('b', 0);
  let consistent = true;
  for (let i = 0; i < pendingA; i += 1) consistent = limiter.beginAttempt('a', 0).allowed && consistent;
  for (let i = 0; i < pendingB; i += 1) consistent = limiter.beginAttempt('b', 0).allowed && consistent;
  return { limiter, consistent };
};

const admits = (ip: Ip): boolean => {
  const attempt: LoginAttempt = rebuild().limiter.beginAttempt(ip, 0);
  return attempt.allowed;
};

const take = (ip: Ip): boolean => {
  if (ip === 'a') {
    if (pendingA === 0) return false;
    pendingA -= 1;
  } else {
    if (pendingB === 0) return false;
    pendingB -= 1;
  }
  return true;
};

export const begin = (ip: Ip) => {
  if (!admits(ip)) return;
  if (ip === 'a') pendingA += 1;
  else pendingB += 1;
};

export const fail = (ip: Ip) => {
  if (!take(ip)) return;
  failedTotal += 1;
  if (ip === 'a') failedA += 1;
  else failedB += 1;
};

export const succeed = (ip: Ip) => {
  if (!take(ip)) return;
  if (ip === 'a') failedA = 0;
  else failedB = 0;
};

export const release = (ip: Ip) => {
  take(ip);
};

export const guessesStayWithinLimits = () =>
  failedA + pendingA <= PER_IP && failedB + pendingB <= PER_IP && failedTotal + pendingA + pendingB <= GLOBAL;

export const roomIsNeverRefused = () => {
  const room = failedTotal + pendingA + pendingB < GLOBAL;
  return (
    rebuild().consistent &&
    (!(room && failedA + pendingA < PER_IP) || admits('a')) &&
    (!(room && failedB + pendingB < PER_IP) || admits('b'))
  );
};
