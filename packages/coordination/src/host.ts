/** Host descriptor/token discovery and single-writer host lifecycle. */
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import { type CoordServer, createCoordClient, createCoordServer } from './broker.ts';
import { isPidAlive, ownStartId } from './host/liveness.ts';
import {
  CoordHostConflictError,
  type CoordHostConflictReason,
  type CoordHostLockOwner,
  parseCoordHostLockOwner,
} from './host/lock-owner.ts';
import { type CoordHostDescriptor, parseCoordHostDescriptor } from './host-descriptor.ts';
import {
  type CoordinationFsPort,
  defaultCoordinationFs,
  defaultHostProcess,
  type HostProcessPort,
} from './io-ports.ts';
import { type CoordService, ensureCoordinatorParticipant } from './service.ts';
import { ALL_COORD_SCOPES, CoordError, type Participant } from './types.ts';

export { isPidAlive } from './host/liveness.ts';
export * from './host/lock-owner.ts';
export type { CoordHostDescriptor };
export interface CoordHostPaths {
  readonly descriptor: string;
  readonly token: string;
  readonly socket: string;
}
export const coordHostPath = (stateDir: string): string => join(resolve(stateDir), 'coord-host.json');
export const coordTokenPath = (stateDir: string): string => join(resolve(stateDir), 'coord.token');
export const DEFAULT_PING_TIMEOUT_MS = 500;
export const DEFAULT_MAX_SOCKET_PATH_BYTES = 100;
export const DEFAULT_SOCKET_HASH_LENGTH = 12;
export interface SocketPathOptions {
  readonly maxSocketPathBytes?: number;
  readonly hashLength?: number;
}
export function coordSocketPath(
  stateDir: string,
  proc: HostProcessPort = defaultHostProcess,
  options: SocketPathOptions = {},
): string {
  const candidate = join(resolve(stateDir), 'coord.sock');
  const maxSocketPathBytes = Math.max(
    1,
    Math.floor(options.maxSocketPathBytes ?? DEFAULT_MAX_SOCKET_PATH_BYTES),
  );
  const hashLength = Math.max(1, Math.floor(options.hashLength ?? DEFAULT_SOCKET_HASH_LENGTH));
  if (proc.platform === 'win32') return candidate;
  if (Buffer.byteLength(candidate, 'utf8') <= maxSocketPathBytes) return candidate;
  const hash = createHash('sha256').update(resolve(stateDir)).digest('hex').slice(0, hashLength);
  const uid = proc.getuid !== undefined ? proc.getuid() : 'user';
  return join(proc.tmpdir(), `dirijen-${uid}`, `coord-${hash}.sock`);
}
export function coordHostPaths(
  stateDir: string,
  proc: HostProcessPort = defaultHostProcess,
  options: SocketPathOptions = {},
): CoordHostPaths {
  return {
    descriptor: coordHostPath(stateDir),
    token: coordTokenPath(stateDir),
    socket: coordSocketPath(stateDir, proc, options),
  };
}
export function readCoordHostDescriptor(
  stateDir: string,
  fs: CoordinationFsPort = defaultCoordinationFs,
): CoordHostDescriptor | null {
  const path = coordHostPath(stateDir);
  if (!fs.existsSync(path)) return null;
  try {
    return parseCoordHostDescriptor(fs.readJsonFileSync(path));
  } catch {
    return null;
  }
}
export function readCoordToken(
  stateDir: string,
  fs: CoordinationFsPort = defaultCoordinationFs,
): string | null {
  const path = coordTokenPath(stateDir);
  if (!fs.existsSync(path)) return null;
  try {
    const token = fs.readFileSync(path).trim();
    return token === '' ? null : token;
  } catch {
    return null;
  }
}
export function writeSecureFile(
  path: string,
  contents: string,
  fs: CoordinationFsPort,
  proc: HostProcessPort,
): void {
  fs.mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${proc.pid}.${proc.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, contents, { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    // Best-effort chmod for platforms where it is a no-op.
  }
  fs.renameSync(tmp, path);
}
export function unlinkIfOwned(path: string, checkOwner: () => boolean, fs: CoordinationFsPort): void {
  try {
    if (checkOwner()) fs.unlinkSync(path);
  } catch {
    // Missing or already removed is fine.
  }
}
export async function pingCoordHost(
  stateDir: string,
  timeoutMs = DEFAULT_PING_TIMEOUT_MS,
  io: { readonly fs?: CoordinationFsPort; readonly proc?: HostProcessPort } = {},
): Promise<boolean> {
  const fs = io.fs ?? defaultCoordinationFs;
  const proc = io.proc ?? defaultHostProcess;
  const descriptor = readCoordHostDescriptor(stateDir, fs);
  const token = readCoordToken(stateDir, fs);
  if (descriptor === null || token === null) return false;
  if (!isPidAlive(descriptor.pid, proc, descriptor.startId)) return false;
  try {
    const client = createCoordClient({
      endpoint: descriptor.endpoint,
      transport: descriptor.transport,
      token,
      timeoutMs,
    });
    await client.call('ping', {});
    return true;
  } catch {
    return false;
  }
}
export const coordHostLockPath = (stateDir: string): string => join(resolve(stateDir), 'coord-host.lock');

export function readCoordHostLockOwner(
  stateDir: string,
  fs: CoordinationFsPort = defaultCoordinationFs,
): CoordHostLockOwner | null {
  const path = coordHostLockPath(stateDir);
  if (!fs.existsSync(path)) return null;
  try {
    return parseCoordHostLockOwner(JSON.parse(fs.readFileSync(path)));
  } catch {
    return null;
  }
}
export const DEFAULT_HOST_LOCK_WAIT_MS = 1_500;
export const DEFAULT_HOST_LOCK_RETRY_MS = 25;
interface HostLockHandle {
  readonly path: string;
  readonly owner: CoordHostLockOwner;
}
function isEexistError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === 'EEXIST'
  );
}
function tryAcquireHostLock(
  lockPath: string,
  owner: CoordHostLockOwner,
  fs: CoordinationFsPort,
): HostLockHandle | null {
  const contents = `${JSON.stringify(owner)}\n`;
  fs.mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  if (fs.createExclusiveSync !== undefined) {
    if (!fs.createExclusiveSync(lockPath, contents)) return null;
    return { path: lockPath, owner };
  }
  if (fs.existsSync(lockPath)) return null;
  try {
    fs.writeFileSync(lockPath, contents, { mode: 0o600 });
    return { path: lockPath, owner };
  } catch (error) {
    if (isEexistError(error)) return null;
    throw error;
  }
}
export function releaseHostLock(lock: HostLockHandle, fs: CoordinationFsPort): void {
  try {
    if (!fs.existsSync(lock.path)) return;
    const current = parseCoordHostLockOwner(JSON.parse(fs.readFileSync(lock.path)));
    if (current?.token === lock.owner.token) fs.unlinkSync(lock.path);
  } catch {
    // Lock already removed or unreadable; leave foreign locks untouched.
  }
}
function removeStaleLockIfUnchanged(lockPath: string, expectedRaw: string, fs: CoordinationFsPort): boolean {
  try {
    if (!fs.existsSync(lockPath)) return true;
    if (fs.readFileSync(lockPath) !== expectedRaw) return false;
    fs.unlinkSync(lockPath);
    return true;
  } catch {
    return false;
  }
}
export function unlinkQuietly(path: string, fs: CoordinationFsPort): void {
  try {
    if (fs.existsSync(path)) fs.unlinkSync(path);
  } catch {
    // Missing or already removed is fine.
  }
}
function clearStaleDiscoveryFiles(
  stateDir: string,
  paths: CoordHostPaths,
  proc: HostProcessPort,
  fs: CoordinationFsPort,
): void {
  unlinkQuietly(paths.descriptor, fs);
  unlinkQuietly(paths.token, fs);
  if (proc.platform !== 'win32') {
    unlinkQuietly(paths.socket, fs);
    const defaultSocket = join(resolve(stateDir), 'coord.sock');
    if (defaultSocket !== paths.socket) unlinkQuietly(defaultSocket, fs);
  }
}
function conflictErrorFor(
  opts: StartCoordHostOptions,
  reason: CoordHostConflictReason,
  owner: CoordHostDescriptor | null,
  lockOwner: CoordHostLockOwner | null,
): CoordHostConflictError {
  return new CoordHostConflictError({
    requesterMode: opts.mode,
    reason,
    owner,
    lockOwner,
  });
}
function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}
async function probeHostConflict(
  stateDir: string,
  fs: CoordinationFsPort,
  proc: HostProcessPort,
  owner: CoordHostLockOwner | null,
  pingTimeoutMs: number,
): Promise<HostProbe | null> {
  const descriptor = readCoordHostDescriptor(stateDir, fs);
  if (await pingCoordHost(stateDir, pingTimeoutMs, { fs, proc })) {
    return { descriptor, reason: 'live_host', owner };
  }
  if (descriptor !== null && isPidAlive(descriptor.pid, proc, descriptor.startId)) {
    return { descriptor, reason: 'unresponsive_host', owner };
  }
  return null;
}
interface HostProbe {
  readonly descriptor: CoordHostDescriptor | null;
  readonly reason: 'live_host' | 'unresponsive_host' | 'host_starting';
  readonly owner: CoordHostLockOwner | null;
}
function conflictFromProbe(opts: StartCoordHostOptions, probe: HostProbe): CoordHostConflictError {
  return conflictErrorFor(opts, probe.reason, probe.descriptor, probe.owner);
}
interface ContestedLockInspection {
  readonly owner: CoordHostLockOwner | null;
  readonly invalidRaw: string | null;
  readonly removed: boolean;
}
function inspectContestedLock(
  lockPath: string,
  fs: CoordinationFsPort,
  proc: HostProcessPort,
  previousInvalidRaw: string | null,
): ContestedLockInspection {
  let raw: string | null = null;
  try {
    raw = fs.existsSync(lockPath) ? fs.readFileSync(lockPath) : null;
  } catch {
    return { owner: null, invalidRaw: previousInvalidRaw, removed: false };
  }
  if (raw === null) return { owner: null, invalidRaw: previousInvalidRaw, removed: false };
  let parsed: CoordHostLockOwner | null = null;
  try {
    parsed = parseCoordHostLockOwner(JSON.parse(raw));
  } catch {
    parsed = null;
  }
  if (parsed === null) {
    const removed = previousInvalidRaw === raw && removeStaleLockIfUnchanged(lockPath, raw, fs);
    return { owner: null, invalidRaw: removed ? null : raw, removed };
  }
  if (isPidAlive(parsed.pid, proc, parsed.startId)) {
    return { owner: parsed, invalidRaw: null, removed: false };
  }
  const removed = removeStaleLockIfUnchanged(lockPath, raw, fs);
  return { owner: parsed, invalidRaw: null, removed };
}
interface ElectCoordHostLockInput {
  readonly opts: StartCoordHostOptions;
  readonly stateDir: string;
  readonly paths: CoordHostPaths;
  readonly fs: CoordinationFsPort;
  readonly proc: HostProcessPort;
  readonly startedAt: number;
}
async function electCoordHostLock(input: ElectCoordHostLockInput): Promise<HostLockHandle> {
  const { opts, stateDir, paths, fs, proc, startedAt } = input;
  const lockPath = coordHostLockPath(stateDir);
  const owner: CoordHostLockOwner = {
    version: 1,
    pid: proc.pid,
    ...ownStartId(proc),
    token: proc.randomUUID(),
    mode: opts.mode,
    startedAt,
  };
  const waitMs = Math.max(0, Math.floor(opts.lockWaitMs ?? DEFAULT_HOST_LOCK_WAIT_MS));
  const retryMs = Math.max(1, Math.floor(opts.lockRetryMs ?? DEFAULT_HOST_LOCK_RETRY_MS));
  const maxAttempts = Math.max(1, Math.ceil(waitMs / retryMs) + 1);
  const pingTimeoutMs = opts.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS;
  let lastLockOwner: CoordHostLockOwner | null = null;
  let invalidLockRaw: string | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const lock = tryAcquireHostLock(lockPath, owner, fs);
    if (lock !== null) {
      const probe = await probeHostConflict(stateDir, fs, proc, null, pingTimeoutMs);
      if (probe !== null) {
        releaseHostLock(lock, fs);
        throw conflictFromProbe(opts, probe);
      }
      clearStaleDiscoveryFiles(stateDir, paths, proc, fs);
      return lock;
    }
    const probe = await probeHostConflict(stateDir, fs, proc, lastLockOwner, pingTimeoutMs);
    if (probe?.reason === 'live_host') throw conflictFromProbe(opts, probe);
    const inspected = inspectContestedLock(lockPath, fs, proc, invalidLockRaw);
    lastLockOwner = inspected.owner ?? lastLockOwner;
    invalidLockRaw = inspected.invalidRaw;
    if (inspected.removed) continue;
    if (attempt + 1 >= maxAttempts) break;
    await sleep(retryMs);
  }
  const descriptor = readCoordHostDescriptor(stateDir, fs);
  throw conflictErrorFor(opts, 'host_starting', descriptor, lastLockOwner);
}
export interface StartCoordHostOptions {
  readonly service: CoordService;
  readonly stateDir: string;
  readonly mode: 'web' | 'daemon';
  readonly webUrl?: string;
  readonly cwd?: string;
  readonly idleTtlMs?: number;
  readonly onIdle?: () => void;
  readonly now?: () => number;
  /** Optional Effect clock; tests use TestClock. */
  readonly clock?: Clock.Clock;
  readonly fs?: CoordinationFsPort;
  readonly proc?: HostProcessPort;
  readonly maxSocketPathBytes?: number;
  readonly socketHashLength?: number;
  /** Bounded wait for a concurrent host startup election (ms). */
  readonly lockWaitMs?: number;
  /** Poll interval while another host startup is in flight (ms). */
  readonly lockRetryMs?: number;
  /** Broker ping timeout used for liveness checks (ms). */
  readonly pingTimeoutMs?: number;
}
export interface CoordHost {
  readonly descriptor: CoordHostDescriptor;
  readonly token: string;
  readonly coordinator: Participant;
  readonly server: CoordServer;
  readonly paths: CoordHostPaths;
  close(): Promise<void>;
}
function readLockOwnerAt(lockPath: string, fs: CoordinationFsPort): CoordHostLockOwner | null {
  try {
    if (!fs.existsSync(lockPath)) return null;
    return parseCoordHostLockOwner(JSON.parse(fs.readFileSync(lockPath)));
  } catch {
    return null;
  }
}
function hostHasIdleActivity(service: CoordService, server: CoordServer | null): boolean {
  if ((server?.connectionCount() ?? 0) > 0) return true;
  const active = service.store
    .listParticipants()
    .some(
      (p) =>
        p.sessionId !== null &&
        (p.state === 'queued' || p.state === 'running' || p.state === 'waiting' || p.state === 'blocked'),
    );
  if (active) return true;
  return (
    service.store.listMessages({
      status: ['pending', 'delivered'],
      kind: ['question', 'escalation'],
      limit: 1,
    }).length > 0
  );
}
interface IdleWatcher {
  schedule(): void;
  stop(): Promise<void>;
}
function createHostIdleWatcher(
  opts: StartCoordHostOptions,
  service: CoordService,
  getServer: () => CoordServer | null,
  runFork: <A, E>(effect: Effect.Effect<A, E>) => Fiber.Fiber<A, E>,
  isClosed: () => boolean,
): IdleWatcher {
  let fiber: Fiber.Fiber<void> | null = null;
  const runCheck = (): void => {
    fiber = null;
    if (isClosed()) return;
    if (hostHasIdleActivity(service, getServer())) {
      schedule();
      return;
    }
    opts.onIdle?.();
  };
  const schedule = (): void => {
    const idleTtlMs = opts.idleTtlMs;
    if (idleTtlMs === undefined || idleTtlMs <= 0 || opts.onIdle === undefined || isClosed()) return;
    if (fiber !== null) fiber.interruptUnsafe();
    fiber = runFork(
      Effect.sleep(idleTtlMs).pipe(
        Effect.andThen(Effect.sync(runCheck)),
        Effect.catchCause((cause) => {
          if (!Cause.hasInterruptsOnly(cause)) {
            console.warn('[coordination] host idle check failed:', String(Cause.squash(cause)));
          }
          return Effect.void;
        }),
      ),
    );
  };
  return {
    schedule,
    async stop() {
      if (fiber === null) return;
      const current = fiber;
      fiber = null;
      await Effect.runPromise(Fiber.interrupt(current)).catch(() => undefined);
    },
  };
}
function prepareHostPaths(
  opts: StartCoordHostOptions,
  stateDir: string,
  proc: HostProcessPort,
  fs: CoordinationFsPort,
): CoordHostPaths {
  const paths = coordHostPaths(stateDir, proc, {
    ...(opts.maxSocketPathBytes !== undefined ? { maxSocketPathBytes: opts.maxSocketPathBytes } : {}),
    ...(opts.socketHashLength !== undefined ? { hashLength: opts.socketHashLength } : {}),
  });
  fs.mkdirSync(resolve(stateDir), { recursive: true, mode: 0o700 });
  fs.mkdirSync(dirname(paths.socket), { recursive: true, mode: 0o700 });
  if (paths.socket === join(resolve(stateDir), 'coord.sock')) return paths;
  try {
    fs.chmodSync(dirname(paths.socket), 0o700);
  } catch {
    // Best-effort permissions.
  }
  return paths;
}

function descriptorOwnedBy(
  current: CoordHostDescriptor | null,
  expected: CoordHostDescriptor,
  proc: HostProcessPort,
): boolean {
  return (
    current !== null &&
    current.pid === proc.pid &&
    current.startedAt === expected.startedAt &&
    current.endpoint === expected.endpoint &&
    current.mode === expected.mode
  );
}

async function closeHostResources(input: {
  readonly stateDir: string;
  readonly paths: CoordHostPaths;
  readonly fs: CoordinationFsPort;
  readonly proc: HostProcessPort;
  readonly hostLock: HostLockHandle;
  readonly descriptor: CoordHostDescriptor;
  readonly transport: CoordHostDescriptor['transport'];
  readonly token: string;
  readonly server: CoordServer;
  readonly idleWatcher: IdleWatcher;
}): Promise<void> {
  await input.idleWatcher.stop();
  try {
    await input.server.close();
  } finally {
    const lockOwnerNow = readLockOwnerAt(input.hostLock.path, input.fs);
    if (lockOwnerNow?.token === input.hostLock.owner.token) {
      const current = readCoordHostDescriptor(input.stateDir, input.fs);
      if (descriptorOwnedBy(current, input.descriptor, input.proc)) {
        unlinkIfOwned(input.paths.descriptor, () => true, input.fs);
        if (readCoordToken(input.stateDir, input.fs) === input.token) {
          unlinkIfOwned(input.paths.token, () => true, input.fs);
        }
        if (input.transport === 'unix') unlinkIfOwned(input.paths.socket, () => true, input.fs);
      }
    }
    releaseHostLock(input.hostLock, input.fs);
  }
}

async function cleanupFailedHostStart(input: {
  readonly stateDir: string;
  readonly paths: CoordHostPaths;
  readonly fs: CoordinationFsPort;
  readonly proc: HostProcessPort;
  readonly lock: HostLockHandle | null;
  readonly server: CoordServer | null;
  readonly tokenWritten: boolean;
  readonly descriptorWritten: boolean;
}): Promise<void> {
  if (input.server !== null) await input.server.close().catch(() => undefined);
  if (input.lock === null) return;
  const lockOwnerNow = readLockOwnerAt(input.lock.path, input.fs);
  if (lockOwnerNow?.token === input.lock.owner.token) {
    if (input.descriptorWritten) unlinkQuietly(input.paths.descriptor, input.fs);
    if (input.tokenWritten) unlinkQuietly(input.paths.token, input.fs);
    if (input.server !== null && input.proc.platform !== 'win32') {
      unlinkQuietly(input.paths.socket, input.fs);
      const defaultSocket = join(resolve(input.stateDir), 'coord.sock');
      if (defaultSocket !== input.paths.socket) unlinkQuietly(defaultSocket, input.fs);
    }
  }
  releaseHostLock(input.lock, input.fs);
}

export async function startCoordHost(opts: StartCoordHostOptions): Promise<CoordHost> {
  const { service, stateDir } = opts;
  const fs = opts.fs ?? defaultCoordinationFs;
  const proc = opts.proc ?? defaultHostProcess;
  const paths = prepareHostPaths(opts, stateDir, proc, fs);
  let lock: HostLockHandle | null = null;
  let server: CoordServer | null = null;
  let tokenWritten = false;
  let descriptorWritten = false;
  const startedAt = opts.now !== undefined ? opts.now() : Date.now();
  try {
    lock = await electCoordHostLock({ opts, stateDir, paths, fs, proc, startedAt });
    const transport: CoordHostDescriptor['transport'] = proc.platform === 'win32' ? 'pipe' : 'unix';
    const effectContext = opts.clock === undefined ? undefined : Context.make(Clock.Clock, opts.clock);
    const runFork = <A, E>(effect: Effect.Effect<A, E>): Fiber.Fiber<A, E> =>
      effectContext === undefined ? Effect.runFork(effect) : Effect.runForkWith(effectContext)(effect);
    let closed = false;
    let serverRef: CoordServer | null = null;
    const idleWatcher = createHostIdleWatcher(
      opts,
      service,
      () => serverRef,
      runFork,
      () => closed,
    );
    const scheduleIdleCheck = (): void => idleWatcher.schedule();
    server = await createCoordServer({
      service,
      endpoint: paths.socket,
      transport,
      fs,
      unlinkExistingEndpoint: false,
      onActivity: scheduleIdleCheck,
      activeConnectionsChanged: scheduleIdleCheck,
      ...(opts.now !== undefined ? { now: opts.now } : {}),
    });
    serverRef = server;
    service.setEndpointResolver(() => serverRef?.endpoint ?? paths.socket);
    const coordinator = ensureCoordinatorParticipant(service, {
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts.now !== undefined ? { now: opts.now } : {}),
    });
    await service.authority.revoke(coordinator.id);
    const issued = await service.authority.issue({
      subjectId: coordinator.id,
      kind: 'coordinator',
      rootId: coordinator.rootId,
      depth: 0,
      scopes: ALL_COORD_SCOPES,
    });
    scheduleIdleCheck();
    const descriptor: CoordHostDescriptor = {
      version: 1,
      pid: proc.pid,
      ...ownStartId(proc),
      mode: opts.mode,
      transport,
      endpoint: server.endpoint,
      startedAt,
      ...(opts.webUrl !== undefined ? { webUrl: opts.webUrl } : {}),
    };
    writeSecureFile(paths.token, `${issued.token}\n`, fs, proc);
    tokenWritten = true;
    await fs.writeJsonAtomic(paths.descriptor, descriptor);
    descriptorWritten = true;
    const hostLock = lock;
    const hostServer = server;
    const token = issued.token;
    return {
      descriptor,
      token,
      coordinator,
      server: hostServer,
      paths,
      async close() {
        if (closed) return;
        closed = true;
        await closeHostResources({
          stateDir,
          paths,
          fs,
          proc,
          hostLock,
          descriptor,
          transport,
          token,
          server: hostServer,
          idleWatcher,
        });
      },
    };
  } catch (error) {
    await cleanupFailedHostStart({
      stateDir,
      paths,
      fs,
      proc,
      lock,
      server,
      tokenWritten,
      descriptorWritten,
    });
    throw error;
  }
}
export function requireCoordToken(stateDir: string, fs: CoordinationFsPort = defaultCoordinationFs): string {
  const token = readCoordToken(stateDir, fs);
  if (token === null) {
    throw new CoordError(
      'UNAUTHORISED',
      `no coordinator token at ${coordTokenPath(stateDir)}`,
      'Start `dirijen agent daemon` or attach a host first.',
    );
  }
  return token;
}
