/**
 * Sliding-window per-IP and global failed authentication rate limiter.
 */

interface RateBucket {
  failures: number[];
  lockedUntil: number;
}

export class LoginRateLimiter {
  private readonly perIp = new Map<string, RateBucket>();
  private readonly globalBucket: RateBucket = { failures: [], lockedUntil: 0 };
  private readonly maxPerIp: number;
  private readonly maxGlobal: number;
  private readonly windowMs: number;
  private readonly lockoutMs: number;

  constructor(opts: {
    maxPerIp: number;
    maxGlobal: number;
    windowMs: number;
    lockoutMs: number;
  }) {
    this.maxPerIp = opts.maxPerIp;
    this.maxGlobal = opts.maxGlobal;
    this.windowMs = opts.windowMs;
    this.lockoutMs = opts.lockoutMs;
  }

  private prune(bucket: RateBucket, now: number): void {
    const cutoff = now - this.windowMs;
    if (bucket.failures.length > 0) {
      bucket.failures = bucket.failures.filter((ts) => ts > cutoff);
    }
    if (bucket.lockedUntil > 0 && bucket.lockedUntil <= now) {
      bucket.lockedUntil = 0;
    }
  }

  checkAllowed(
    clientIp: string,
    now = Date.now(),
  ): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    this.prune(this.globalBucket, now);
    if (this.globalBucket.lockedUntil > now) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((this.globalBucket.lockedUntil - now) / 1000)),
      };
    }

    const bucket = this.perIp.get(clientIp);
    if (bucket) {
      this.prune(bucket, now);
      if (bucket.lockedUntil > now) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000)),
        };
      }
      if (bucket.failures.length === 0) {
        this.perIp.delete(clientIp);
      }
    }

    return { allowed: true };
  }

  recordFailure(clientIp: string, now = Date.now()): void {
    this.prune(this.globalBucket, now);
    this.globalBucket.failures.push(now);
    if (this.globalBucket.failures.length >= this.maxGlobal) {
      this.globalBucket.lockedUntil = now + this.lockoutMs;
    }

    const bucket = this.perIp.get(clientIp) ?? { failures: [], lockedUntil: 0 };
    this.prune(bucket, now);
    bucket.failures.push(now);
    if (bucket.failures.length >= this.maxPerIp) {
      bucket.lockedUntil = now + this.lockoutMs;
    }
    this.perIp.set(clientIp, bucket);

    // Keep rate-limit map bounded under IP-flooding probes.
    if (this.perIp.size > 1000) {
      for (const [ip, candidate] of this.perIp) {
        this.prune(candidate, now);
        if (candidate.failures.length === 0 && candidate.lockedUntil <= now) {
          this.perIp.delete(ip);
        }
        if (this.perIp.size <= 500) break;
      }
    }
  }

  recordSuccess(clientIp: string): void {
    this.perIp.delete(clientIp);
  }
}
