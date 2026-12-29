/**
 * DIRECT — drives `createProcessLedger` from `../src/process-ledger.ts` over a
 * fake filesystem and process table while hosts start and crash, children spawn,
 * leaders exit with or without descendants, pids are reused and the machine reboots.
 *
 * State: two host slots, one process-group slot per child pid, the ledger files,
 * the boot id, and violation flags set by the fake `kill`.
 * Bounds: host pids 100 and 101 (both may be alive), child pids 2 and 3, five
 * process start identities.
 * Oracle: only a group spawned by a dead host is ever signalled, and a starting
 * host leaves no such group running if it was still recorded.
 * Exclusions: real filesystem and signals, unreadable records, Windows (no start
 * identity), descendants of a child that exits while its host is alive. Not
 * covered and not guaranteed by the code: a group spawned outside this ledger
 * that reused a recorded pid and then outlived its own leader before any host
 * started.
 */
import { createProcessLedger, type ProcessLedgerDeps } from '../src/process-ledger.ts';

type ChildPid = 2 | 3;
type HostPid = 100 | 101;
/** `stranger` is an unrelated process that took over a freed pid. */
type Leader = 'none' | 'ours' | 'stranger';

interface Slot {
  leader: Leader;
  /** Members besides the leader that are still running. */
  descendants: boolean;
  /** Start identity of the last process to lead this pid. */
  startId: string;
  /** Host that spawned the group (pid and start identity), 0 and '' for none. */
  owner: number;
  ownerStartId: string;
}

const DIR = '/state/processes';
const empty = (): Slot => ({
  leader: 'none',
  descendants: false,
  startId: '',
  owner: 0,
  ownerStartId: '',
});

let boot: 0 | 1 = 0;
let clock = 0;
/** Start identity of each running host; '' while it is down. */
let first = '';
let second = '';
let two: Slot = empty();
let three: Slot = empty();
let files: { [name: string]: string } = {};
let signalledStranger = false;
let signalledLiveOwner = false;
let leftOrphan = false;

const slot = (pid: number): Slot => (pid === 2 ? two : three);
const hostStartId = (pid: number): string => (pid === 100 ? first : pid === 101 ? second : '');
const populated = (s: Slot): boolean => s.leader !== 'none' || s.descendants;
const ownerAlive = (s: Slot): boolean => s.owner !== 0 && hostStartId(s.owner) === s.ownerStartId;
const stamp = (): string => {
  clock += 1;
  return `boot${boot}/${clock}`;
};

const startIdOf = (pid: number): string | undefined => {
  if (pid !== 2 && pid !== 3) return hostStartId(pid) || undefined;
  return slot(pid).leader === 'none' ? undefined : slot(pid).startId;
};

const deps = (ownPid: number): ProcessLedgerDeps => ({
  fs: {
    mkdirSync: () => undefined,
    readdirSync: () => Object.keys(files),
    readFileSync: (path) => files[path.slice(DIR.length + 1)] as string,
    writeFileSync: (path, data) => {
      files = { ...files, [path.slice(DIR.length + 1)]: data };
    },
    rmSync: (path) => {
      const { [path.slice(DIR.length + 1)]: _removed, ...rest } = files;
      files = rest;
    },
  },
  ownPid,
  startIdOf,
  isAlive: (pid, startId) => startIdOf(pid) === startId,
  kill: (target) => {
    const s = slot(-target);
    if (!populated(s)) throw new Error('ESRCH');
    if (s.owner === 0) signalledStranger = true;
    if (ownerAlive(s)) signalledLiveOwner = true;
    s.leader = 'none';
    s.descendants = false;
  },
});

/** An orphan the next host is obliged to reap: ours, ownerless and on record. */
const isRecordedOrphan = (pid: number): boolean => {
  const s = slot(pid);
  return populated(s) && s.owner !== 0 && !ownerAlive(s) && `${s.owner}-${pid}.json` in files;
};

export const startHost = (host: HostPid) => {
  if (hostStartId(host) !== '' || clock >= 5) return;
  if (host === 100) first = stamp();
  else second = stamp();
  const orphans = [2, 3].filter(isRecordedOrphan);
  createProcessLedger(DIR, deps(host)).reapOrphans();
  leftOrphan = orphans.some((pid) => populated(slot(pid)));
};

export const spawn = (host: HostPid, pid: ChildPid) => {
  const s = slot(pid);
  if (hostStartId(host) === '' || populated(s) || clock >= 5) return;
  s.leader = 'ours';
  s.startId = stamp();
  s.owner = host;
  s.ownerStartId = hostStartId(host);
  createProcessLedger(DIR, deps(host)).record(pid);
};

export const leaderExits = (pid: ChildPid, leavesDescendants: boolean) => {
  const s = slot(pid);
  if (s.leader !== 'ours') return;
  // The release handle is only reachable through `record`, which needs a live leader.
  const release = ownerAlive(s) ? createProcessLedger(DIR, deps(s.owner)).record(pid) : null;
  s.leader = 'none';
  s.descendants = leavesDescendants;
  release?.();
};

export const descendantsExit = (pid: ChildPid) => {
  slot(pid).descendants = false;
};

/** A pid still naming a live group is never handed out again. */
export const pidReused = (pid: ChildPid) => {
  const s = slot(pid);
  if (populated(s) || clock >= 5) return;
  s.leader = 'stranger';
  s.startId = stamp();
  s.owner = 0;
  s.ownerStartId = '';
};

export const crashHost = (host: HostPid) => {
  if (host === 100) first = '';
  else second = '';
};

export const reboot = () => {
  if (boot === 1) return;
  boot = 1;
  first = '';
  second = '';
  two = empty();
  three = empty();
};

export const neverSignalsAStranger = () => !signalledStranger;
export const neverSignalsALiveHostsChildren = () => !signalledLiveOwner;
export const recordedOrphansAreReaped = () => !leftOrphan;
