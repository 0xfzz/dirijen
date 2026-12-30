/**
 * A lock file shared by several processes, one filesystem operation per step so
 * interleavings can be checked (`formal/repo-lock.tla.ts`).
 *
 * A dead owner's lock is taken over, never deleted: a contender first claims that
 * owner's token with an exclusive create, confirms the lock still carries it, then
 * replaces it. Tokens are never reused, so a claim can only ever retire the one
 * dead owner it names. A claimant that dies leaves the next claim number free.
 */

export interface LockOwner {
  readonly pid: number;
  /** Start identity of the process, where the OS reports one; pids are recycled. */
  readonly startId?: string;
  /** Unique per acquisition. */
  readonly token: string;
}

export interface LockFiles {
  /** Create with `content` unless the file exists. */
  createExclusive(path: string, content: string): Promise<boolean>;
  /** `null` when missing. */
  read(path: string): Promise<string | null>;
  /** Atomically replace the content. */
  replace(path: string, content: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export interface LockContender {
  readonly path: string;
  readonly owner: LockOwner;
  readonly files: LockFiles;
  /** `false` only for a process that is provably gone. */
  readonly isAlive: (owner: LockOwner) => boolean;
}

interface Takeover {
  readonly stale: string;
  readonly claim: number;
}

export type LockStep =
  | { readonly phase: 'create' }
  | { readonly phase: 'inspect' }
  | (Takeover & { readonly phase: 'claim' | 'confirm' | 'replace' | 'cleanup' })
  | { readonly phase: 'held' };

export interface LockAdvance {
  readonly next: LockStep;
  /** Somebody else holds the lock or its takeover; back off before the next step. */
  readonly wait: boolean;
  /** Who is in the way, when the file says. */
  readonly blocker?: LockOwner | null;
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const CREATE: LockStep = { phase: 'create' };

const advance = (next: LockStep): LockAdvance => ({ next, wait: false });
const blocked = (blocker: LockOwner | null): LockAdvance => ({ next: CREATE, wait: true, blocker });

/** `null` for anything that does not name an owner, such as a half-written file. */
export function parseLockOwner(content: string): LockOwner | null {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { pid, startId, token } = value as Record<string, unknown>;
  if (typeof pid !== 'number' || typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  return { pid, token, ...(typeof startId === 'string' ? { startId } : {}) };
}

const claimPath = (path: string, stale: string, claim: number): string => `${path}.claim-${stale}-${claim}`;

async function readOwner(files: LockFiles, path: string): Promise<LockOwner | null | 'missing'> {
  const content = await files.read(path);
  return content === null ? 'missing' : parseLockOwner(content);
}

async function inspect(contender: LockContender): Promise<LockAdvance> {
  const owner = await readOwner(contender.files, contender.path);
  if (owner === 'missing') return advance(CREATE);
  // An unreadable lock may belong to a live writer, so it is never taken over.
  if (owner === null || contender.isAlive(owner)) return blocked(owner);
  return advance({ phase: 'claim', stale: owner.token, claim: 0 });
}

async function claim(contender: LockContender, step: Takeover, content: string): Promise<LockAdvance> {
  const path = claimPath(contender.path, step.stale, step.claim);
  if (await contender.files.createExclusive(path, content)) return advance({ ...step, phase: 'confirm' });
  const holder = await readOwner(contender.files, path);
  if (holder === 'missing') return advance(CREATE);
  if (holder === null || contender.isAlive(holder)) return blocked(holder);
  return advance({ ...step, phase: 'claim', claim: step.claim + 1 });
}

async function confirm(contender: LockContender, step: Takeover): Promise<LockAdvance> {
  const owner = await readOwner(contender.files, contender.path);
  if (owner !== 'missing' && owner?.token === step.stale) return advance({ ...step, phase: 'replace' });
  await contender.files.remove(claimPath(contender.path, step.stale, step.claim));
  return advance(CREATE);
}

/** The lock already names us, so the claims only litter the directory. */
async function cleanup(contender: LockContender, step: Takeover): Promise<LockAdvance> {
  for (let index = 0; index <= step.claim; index += 1) {
    await contender.files.remove(claimPath(contender.path, step.stale, index));
  }
  return advance({ phase: 'held' });
}

export async function advanceLock(contender: LockContender, step: LockStep): Promise<LockAdvance> {
  const content = JSON.stringify(contender.owner);
  switch (step.phase) {
    case 'create':
      return advance(
        (await contender.files.createExclusive(contender.path, content))
          ? { phase: 'held' }
          : { phase: 'inspect' },
      );
    case 'inspect':
      return inspect(contender);
    case 'claim':
      return claim(contender, step, content);
    case 'confirm':
      return confirm(contender, step);
    case 'replace':
      await contender.files.replace(contender.path, content);
      return advance({ ...step, phase: 'cleanup' });
    case 'cleanup':
      return cleanup(contender, step);
    case 'held':
      return advance(step);
  }
}

/** Remove the lock only if it is still ours. */
export async function releaseLock(contender: LockContender): Promise<void> {
  const owner = await readOwner(contender.files, contender.path);
  if (owner !== 'missing' && owner?.token === contender.owner.token) {
    await contender.files.remove(contender.path);
  }
}

/** Give up mid-takeover, so a live process does not keep others out. */
export async function abandonTakeover(contender: LockContender, step: LockStep): Promise<void> {
  if (step.phase === 'confirm' || step.phase === 'replace') {
    await contender.files.remove(claimPath(contender.path, step.stale, step.claim));
  }
}
