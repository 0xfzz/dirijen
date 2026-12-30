/**
 * Harness children run in their own process groups so a whole tree can be stopped
 * together. That also means they outlive a host that is SIGKILLed, OOM-killed or
 * crashes. Each spawn is therefore recorded on disk, one file per child, and the
 * next host reaps the trees whose owner is gone.
 */
import { nodeFileSystem } from './fs.ts';
import { isProcessAlive, processStartId } from './process.ts';

export interface ProcessLedgerDeps {
  readonly fs?: {
    mkdirSync(path: string, options: { recursive: true; mode: number }): unknown;
    readdirSync(path: string): string[];
    readFileSync(path: string, encoding: 'utf8'): string;
    writeFileSync(path: string, data: string, options: { mode: number }): void;
    rmSync(path: string, options: { force: true }): void;
  };
  readonly ownPid?: number;
  readonly startIdOf?: (pid: number) => string | undefined;
  readonly isAlive?: (pid: number, startId: string) => boolean;
  readonly kill?: (pid: number, signal: NodeJS.Signals) => unknown;
}

export interface ProcessLedger {
  /** Record a child this process spawned; call the result once it has exited. */
  record(pid: number): () => void;
  /** Kill process groups left by owners that no longer run. Returns how many were signalled. */
  reapOrphans(): number;
}

interface Entry {
  readonly pid: number;
  readonly startId: string;
  readonly owner: { readonly pid: number; readonly startId: string };
}

/** `pid > 1`: `kill(-1)` would signal every process we are allowed to. */
const isChildPid = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 1;

function parseEntry(raw: string): Entry | null {
  try {
    const value = JSON.parse(raw) as Partial<Entry> | null;
    const owner = value?.owner;
    return isChildPid(value?.pid) &&
      typeof value.startId === 'string' &&
      typeof owner?.startId === 'string' &&
      Number.isSafeInteger(owner.pid)
      ? (value as Entry)
      : null;
  } catch {
    return null;
  }
}

/** The boot part of a start identity, where the platform provides one. */
const bootOf = (startId: string | undefined): string | undefined =>
  startId?.includes('/') ? startId.slice(0, startId.indexOf('/')) : undefined;

export function createProcessLedger(dir: string, deps: ProcessLedgerDeps = {}): ProcessLedger {
  const fs = deps.fs ?? nodeFileSystem;
  const ownPid = deps.ownPid ?? process.pid;
  const startIdOf = deps.startIdOf ?? processStartId;
  const isAlive = deps.isAlive ?? ((pid, startId) => isProcessAlive(pid, { startId }));
  const kill = deps.kill ?? ((pid, signal) => process.kill(pid, signal));

  /**
   * Whether the group led by `entry.pid` is still the one we spawned. Either the
   * leader is verifiably ours, or it has exited during this same boot: a number
   * still in use as a group id is not handed out again, so survivors are ours.
   */
  const ownsGroup = (entry: Entry): boolean => {
    const current = startIdOf(entry.pid);
    if (current !== undefined) return current === entry.startId;
    const boot = bootOf(entry.startId);
    return boot !== undefined && boot === bootOf(startIdOf(ownPid));
  };

  /**
   * A pid leading a new group proves that every earlier group under that number is
   * gone. Its records must go too, or they would later condemn this group's members.
   */
  const forget = (pid: number): void => {
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith(`-${pid}.json`)) fs.rmSync(`${dir}/${name}`, { force: true });
    }
  };

  return {
    record(pid) {
      const none = (): void => undefined;
      const startId = startIdOf(pid);
      const ownerStartId = startIdOf(ownPid);
      // Without a verifiable identity a record could later kill a stranger.
      if (!isChildPid(pid) || startId === undefined || ownerStartId === undefined) return none;
      const path = `${dir}/${ownPid}-${pid}.json`;
      const entry: Entry = { pid, startId, owner: { pid: ownPid, startId: ownerStartId } };
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        forget(pid);
        fs.writeFileSync(path, JSON.stringify(entry), { mode: 0o600 });
      } catch {
        return none; // bookkeeping must never fail a spawn
      }
      return () => {
        try {
          fs.rmSync(path, { force: true });
        } catch {
          // A stale record is harmless: its identity no longer matches anything.
        }
      };
    },

    reapOrphans() {
      let names: string[];
      try {
        names = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
      } catch {
        return 0;
      }
      let reaped = 0;
      for (const name of names) {
        const path = `${dir}/${name}`;
        try {
          const entry = parseEntry(String(fs.readFileSync(path, 'utf8')));
          if (entry !== null && isAlive(entry.owner.pid, entry.owner.startId)) continue;
          if (entry !== null && ownsGroup(entry)) {
            try {
              kill(-entry.pid, 'SIGKILL');
              reaped += 1;
            } catch {
              // ESRCH: the whole group already exited.
            }
          }
          fs.rmSync(path, { force: true });
        } catch {
          // One unreadable record must not stop the rest being reaped.
        }
      }
      return reaped;
    },
  };
}

type SpawnObserver = (pid: number) => () => void;

/** Module-scoped: adapters build their own contexts, but every spawn passes through here. */
const observers = new Set<SpawnObserver>();

/** Children this process spawned whose exit it has not yet seen. */
const running = new Set<number>();

/** Called by `spawnChild`; the result releases the records once the child exits. */
export function trackSpawn(pid: number): () => void {
  running.add(pid);
  const releases = [...observers].map((observe) => observe(pid));
  return () => {
    running.delete(pid);
    for (const release of releases) release();
  };
}

/**
 * SIGKILL the group of every child still running, for a forced exit that cannot
 * wait for graceful teardown. Returns how many were signalled.
 */
export function killTrackedSpawns(
  kill: (pid: number, signal: NodeJS.Signals) => unknown = (pid, signal) => process.kill(pid, signal),
  platform: NodeJS.Platform = process.platform,
): number {
  let killed = 0;
  for (const pid of running) {
    if (!isChildPid(pid)) continue;
    try {
      // POSIX children lead their own group; Windows has no groups to address.
      kill(platform === 'win32' ? pid : -pid, 'SIGKILL');
      killed += 1;
    } catch {
      // ESRCH: already gone.
    }
  }
  return killed;
}

/** Reap what dead hosts left in `dir`, then record every spawn there until detached. */
export function attachProcessLedger(dir: string): { readonly reaped: number; detach(): void } {
  const ledger = createProcessLedger(dir);
  const reaped = ledger.reapOrphans();
  const observer: SpawnObserver = (pid) => ledger.record(pid);
  observers.add(observer);
  return { reaped, detach: () => void observers.delete(observer) };
}

/**
 * Signals that should shut a host down gracefully. SIGHUP (terminal closed) is
 * included only when attached to one: handling it would override `nohup`.
 */
export function shutdownSignals(isTerminal: boolean = process.stdout.isTTY === true): NodeJS.Signals[] {
  return isTerminal ? ['SIGINT', 'SIGTERM', 'SIGHUP'] : ['SIGINT', 'SIGTERM'];
}
