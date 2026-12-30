/**
 * Runtime daemon descriptor/token persistence and PID-startId liveness checks.
 */
import { isProcessAlive, joinStatePath, parentDirPath, randomHexToken } from '@dirijen/platform';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import {
  RUNTIME_DAEMON_FILE,
  RUNTIME_DAEMON_PROTOCOL_VERSION,
  RUNTIME_DAEMON_TOKEN_FILE,
  type RuntimeDaemonDescriptor,
} from './types.ts';

export const runtimeDaemonPath = (stateDir: string): string => joinStatePath(stateDir, RUNTIME_DAEMON_FILE);
export const runtimeDaemonTokenPath = (stateDir: string): string =>
  joinStatePath(stateDir, RUNTIME_DAEMON_TOKEN_FILE);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function isLoopbackHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:') return false;
    return LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

/** Validate an untrusted parsed descriptor object without throwing. */
export function parseRuntimeDaemonDescriptor(raw: unknown): RuntimeDaemonDescriptor | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record['version'] !== RUNTIME_DAEMON_PROTOCOL_VERSION) return null;
  if (record['transport'] !== 'http') return null;
  const pid = record['pid'];
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return null;
  const endpoint = record['endpoint'];
  if (typeof endpoint !== 'string' || !isLoopbackHttpUrl(endpoint)) return null;
  const stateDir = record['stateDir'];
  if (typeof stateDir !== 'string' || stateDir.trim() === '') return null;
  const startedAt = record['startedAt'];
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt) || startedAt < 0) return null;
  const startId = record['startId'];
  if (startId !== undefined && (typeof startId !== 'string' || startId.trim() === '')) return null;
  const cwd = record['cwd'];
  if (cwd !== undefined && (typeof cwd !== 'string' || cwd.trim() === '')) return null;
  return {
    version: RUNTIME_DAEMON_PROTOCOL_VERSION,
    pid,
    ...(startId !== undefined ? { startId } : {}),
    endpoint,
    transport: 'http',
    stateDir,
    startedAt,
    ...(cwd !== undefined ? { cwd } : {}),
  };
}

export async function readRuntimeDaemonDescriptor(
  stateDir: string,
  fs: FileSystem = nodeFileSystem,
): Promise<RuntimeDaemonDescriptor | null> {
  try {
    const text = await fs.readFile(runtimeDaemonPath(stateDir), 'utf8');
    return parseRuntimeDaemonDescriptor(JSON.parse(text));
  } catch {
    return null;
  }
}

export async function readRuntimeDaemonToken(
  stateDir: string,
  fs: FileSystem = nodeFileSystem,
): Promise<string | null> {
  try {
    const token = (await fs.readFile(runtimeDaemonTokenPath(stateDir), 'utf8')).trim();
    return token === '' ? null : token;
  } catch {
    return null;
  }
}

export async function writeSecureDaemonFile(
  path: string,
  contents: string,
  fs: FileSystem = nodeFileSystem,
): Promise<void> {
  await fs.mkdir(parentDirPath(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomHexToken(8)}.tmp`;
  await fs.writeFile(tmp, contents, { mode: 0o600 });
  try {
    await fs.chmod(tmp, 0o600);
  } catch {
    // Best-effort on platforms where chmod is a no-op.
  }
  await fs.rename(tmp, path);
}

export async function unlinkDaemonFileIfOwned(
  path: string,
  isOwned: () => Promise<boolean>,
  fs: FileSystem = nodeFileSystem,
): Promise<void> {
  try {
    if (await isOwned()) await fs.unlink(path);
  } catch {
    // Missing or already removed is harmless.
  }
}

export interface LivenessOptions {
  readonly readStartId?: (pid: number) => string | undefined;
}

/** Verify the descriptor names a currently live process matching `startId`. */
export function isRuntimeDaemonAlive(
  descriptor: RuntimeDaemonDescriptor,
  options: LivenessOptions = {},
): boolean {
  return isProcessAlive(descriptor.pid, {
    ...(descriptor.startId !== undefined ? { startId: descriptor.startId } : {}),
    ...(options.readStartId !== undefined ? { readStartId: options.readStartId } : {}),
  });
}
