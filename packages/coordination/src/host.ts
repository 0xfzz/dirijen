/**
 * Host descriptor and token discovery for P4's single-writer broker.
 *
 * `<stateDir>/coord-host.json` (0600) points clients at the live endpoint;
 * `<stateDir>/coord.token` (0600) holds the coordinator secret written at host
 * boot. Participants authenticate with their scoped `DIRIJEN_AGENT_TOKEN`
 * environment variable instead.
 */

import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { isProcessAlive } from '@dirijen/platform';
import { Cause, Clock, Context, Effect, Fiber } from 'effect';
import { type CoordServer, createCoordClient, createCoordServer } from './broker.ts';
import { type CoordHostDescriptor, parseCoordHostDescriptor } from './host-descriptor.ts';
import {
  type CoordinationFsPort,
  defaultCoordinationFs,
  defaultHostProcess,
  type HostProcessPort,
} from './io-ports.ts';
import { type CoordService, ensureCoordinatorParticipant } from './service.ts';
import { ALL_COORD_SCOPES, CoordError, type Participant } from './types.ts';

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

export function isPidAlive(pid: number, proc: HostProcessPort = defaultHostProcess): boolean {
  if (proc === defaultHostProcess) return isProcessAlive(pid);
  return isProcessAlive(pid, {
    kill: (t, s) => proc.kill(t, s),
    platform: proc.platform,
    readProcStat: false,
  });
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

function writeSecureFile(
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

function unlinkIfOwned(path: string, checkOwner: () => boolean, fs: CoordinationFsPort): void {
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
  if (!isPidAlive(descriptor.pid, proc)) return false;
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
}

export interface CoordHost {
  readonly descriptor: CoordHostDescriptor;
  readonly token: string;
  readonly coordinator: Participant;
  readonly server: CoordServer;
  readonly paths: CoordHostPaths;
  close(): Promise<void>;
}

export async function startCoordHost(opts: StartCoordHostOptions): Promise<CoordHost> {
  const { service, stateDir } = opts;
  const fs = opts.fs ?? defaultCoordinationFs;
  const proc = opts.proc ?? defaultHostProcess;
  const paths = coordHostPaths(stateDir, proc, {
    ...(opts.maxSocketPathBytes !== undefined ? { maxSocketPathBytes: opts.maxSocketPathBytes } : {}),
    ...(opts.socketHashLength !== undefined ? { hashLength: opts.socketHashLength } : {}),
  });
  fs.mkdirSync(dirname(paths.socket), { recursive: true, mode: 0o700 });
  if (paths.socket !== join(resolve(stateDir), 'coord.sock')) {
    try {
      fs.chmodSync(dirname(paths.socket), 0o700);
    } catch {
      // Best-effort permissions.
    }
  }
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

  const transport: CoordHostDescriptor['transport'] = proc.platform === 'win32' ? 'pipe' : 'unix';
  const effectContext = opts.clock === undefined ? undefined : Context.make(Clock.Clock, opts.clock);
  const runFork = <A, E>(effect: Effect.Effect<A, E>): Fiber.Fiber<A, E> =>
    effectContext === undefined ? Effect.runFork(effect) : Effect.runForkWith(effectContext)(effect);
  let idleFiber: Fiber.Fiber<void> | null = null;
  let closed = false;
  let serverRef: CoordServer | null = null;

  const scheduleIdleCheck = (): void => {
    const idleTtlMs = opts.idleTtlMs;
    if (idleTtlMs === undefined || idleTtlMs <= 0 || opts.onIdle === undefined || closed) return;
    if (idleFiber !== null) idleFiber.interruptUnsafe();
    idleFiber = runFork(
      Effect.sleep(idleTtlMs).pipe(
        Effect.andThen(
          Effect.sync(() => {
            idleFiber = null;
            if (closed) return;
            const connCount = serverRef?.connectionCount() ?? 0;
            const activeParticipants = service.store
              .listParticipants()
              .filter(
                (p) =>
                  p.sessionId !== null &&
                  (p.state === 'queued' ||
                    p.state === 'running' ||
                    p.state === 'waiting' ||
                    p.state === 'blocked'),
              );
            const pendingAsks = service.store.listMessages({
              status: ['pending', 'delivered'],
              kind: ['question', 'escalation'],
              limit: 1,
            });
            if (connCount === 0 && activeParticipants.length === 0 && pendingAsks.length === 0) {
              opts.onIdle?.();
            } else {
              scheduleIdleCheck();
            }
          }),
        ),
        Effect.catchCause((cause) => {
          if (!Cause.hasInterruptsOnly(cause)) {
            console.warn('[coordination] host idle check failed:', String(Cause.squash(cause)));
          }
          return Effect.void;
        }),
      ),
    );
  };

  const server = await createCoordServer({
    service,
    endpoint: paths.socket,
    transport,
    fs,
    onActivity: scheduleIdleCheck,
    activeConnectionsChanged: scheduleIdleCheck,
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  });
  serverRef = server;
  service.setEndpointResolver(() => server.endpoint);
  scheduleIdleCheck();

  const descriptor: CoordHostDescriptor = {
    version: 1,
    pid: proc.pid,
    mode: opts.mode,
    transport,
    endpoint: server.endpoint,
    startedAt: (opts.now ?? (() => Date.now()))(),
    ...(opts.webUrl !== undefined ? { webUrl: opts.webUrl } : {}),
  };
  writeSecureFile(paths.token, `${issued.token}\n`, fs, proc);
  await fs.writeJsonAtomic(paths.descriptor, descriptor);

  return {
    descriptor,
    token: issued.token,
    coordinator,
    server,
    paths,
    async close() {
      if (closed) return;
      closed = true;
      if (idleFiber !== null) {
        const fiber = idleFiber;
        idleFiber = null;
        await Effect.runPromise(Fiber.interrupt(fiber)).catch(() => undefined);
      }
      await server.close();
      const ownsFiles = () => readCoordHostDescriptor(stateDir, fs)?.pid === proc.pid;
      const owned = ownsFiles();
      if (!owned) return;
      unlinkIfOwned(paths.descriptor, () => true, fs);
      unlinkIfOwned(paths.token, () => true, fs);
      if (transport === 'unix') {
        unlinkIfOwned(paths.socket, () => true, fs);
      }
    },
  };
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
