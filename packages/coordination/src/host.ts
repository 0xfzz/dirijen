/**
 * Host descriptor and token discovery for P4's single-writer broker.
 *
 * `<stateDir>/coord-host.json` (0600) points clients at the live endpoint;
 * `<stateDir>/coord.token` (0600) holds the coordinator secret written at host
 * boot. Participants authenticate with their scoped `DIRIJEN_AGENT_TOKEN`
 * environment variable instead.
 */

import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readJsonFileSync, writeJsonAtomic } from '@dirijen/platform';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from '@dirijen/platform/fs';
import { Cause, Clock, Context, Effect, Fiber } from 'effect';
import { type CoordServer, createCoordClient, createCoordServer } from './broker.ts';
import { type CoordService, ensureCoordinatorParticipant } from './service.ts';
import { ALL_COORD_SCOPES, CoordError, type Participant } from './types.ts';

export interface CoordHostDescriptor {
  readonly version: 1;
  readonly pid: number;
  readonly mode: 'web' | 'daemon';
  readonly transport: 'unix' | 'pipe' | 'tcp';
  readonly endpoint: string;
  readonly startedAt: number;
  readonly webUrl?: string;
}

export interface CoordHostPaths {
  readonly descriptor: string;
  readonly token: string;
  readonly socket: string;
}

export function coordHostPath(stateDir: string): string {
  return join(resolve(stateDir), 'coord-host.json');
}

export function coordTokenPath(stateDir: string): string {
  return join(resolve(stateDir), 'coord.token');
}

export function coordSocketPath(stateDir: string): string {
  const candidate = join(resolve(stateDir), 'coord.sock');
  if (process.platform === 'win32') return candidate;
  if (Buffer.byteLength(candidate, 'utf8') <= 100) return candidate;
  const hash = createHash('sha256').update(resolve(stateDir)).digest('hex').slice(0, 12);
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
  return join(tmpdir(), `dirijen-${uid}`, `coord-${hash}.sock`);
}

export function coordHostPaths(stateDir: string): CoordHostPaths {
  return {
    descriptor: coordHostPath(stateDir),
    token: coordTokenPath(stateDir),
    socket: coordSocketPath(stateDir),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function readCoordHostDescriptor(stateDir: string): CoordHostDescriptor | null {
  const path = coordHostPath(stateDir);
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = readJsonFileSync(path);
    const record = asRecord(parsed);
    if (record === null) return null;
    const version = record['version'];
    const pid = record['pid'];
    const mode = record['mode'];
    const transport = record['transport'];
    const endpoint = record['endpoint'];
    const startedAt = record['startedAt'];
    const webUrl = record['webUrl'];
    if (version !== 1 || typeof pid !== 'number') return null;
    if (mode !== 'web' && mode !== 'daemon') return null;
    if (transport !== 'unix' && transport !== 'pipe' && transport !== 'tcp') return null;
    if (typeof endpoint !== 'string' || typeof startedAt !== 'number') return null;
    return {
      version: 1,
      pid,
      mode,
      transport,
      endpoint,
      startedAt,
      ...(typeof webUrl === 'string' ? { webUrl } : {}),
    };
  } catch {
    return null;
  }
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function readCoordToken(stateDir: string): string | null {
  const path = coordTokenPath(stateDir);
  if (!existsSync(path)) return null;
  try {
    const token = readFileSync(path, 'utf8').trim();
    return token === '' ? null : token;
  } catch {
    return null;
  }
}

function writeSecureFile(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, contents, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Best-effort chmod for platforms where it is a no-op.
  }
  renameSync(tmp, path);
}

function unlinkIfOwned(path: string, checkOwner: () => boolean): void {
  try {
    if (checkOwner()) unlinkSync(path);
  } catch {
    // Missing or already removed is fine.
  }
}

export async function pingCoordHost(stateDir: string, timeoutMs = 500): Promise<boolean> {
  const descriptor = readCoordHostDescriptor(stateDir);
  const token = readCoordToken(stateDir);
  if (descriptor === null || token === null) return false;
  if (!isPidAlive(descriptor.pid)) return false;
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
  const paths = coordHostPaths(stateDir);
  mkdirSync(dirname(paths.socket), { recursive: true, mode: 0o700 });
  if (paths.socket !== join(resolve(stateDir), 'coord.sock')) {
    try {
      chmodSync(dirname(paths.socket), 0o700);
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

  const transport: CoordHostDescriptor['transport'] = process.platform === 'win32' ? 'pipe' : 'unix';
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
    onActivity: scheduleIdleCheck,
    activeConnectionsChanged: scheduleIdleCheck,
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  });
  serverRef = server;
  service.setEndpointResolver(() => server.endpoint);
  scheduleIdleCheck();

  const descriptor: CoordHostDescriptor = {
    version: 1,
    pid: process.pid,
    mode: opts.mode,
    transport,
    endpoint: server.endpoint,
    startedAt: (opts.now ?? (() => Date.now()))(),
    ...(opts.webUrl !== undefined ? { webUrl: opts.webUrl } : {}),
  };
  writeSecureFile(paths.token, `${issued.token}\n`);
  await writeJsonAtomic(paths.descriptor, descriptor);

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
      const ownsFiles = () => readCoordHostDescriptor(stateDir)?.pid === process.pid;
      unlinkIfOwned(paths.descriptor, ownsFiles);
      unlinkIfOwned(paths.token, ownsFiles);
      if (transport === 'unix') {
        unlinkIfOwned(paths.socket, ownsFiles);
      }
    },
  };
}

export function requireCoordToken(stateDir: string): string {
  const token = readCoordToken(stateDir);
  if (token === null) {
    throw new CoordError(
      'UNAUTHORISED',
      `no coordinator token at ${coordTokenPath(stateDir)}`,
      'Start `dirijen agent daemon` or attach a host first.',
    );
  }
  return token;
}
