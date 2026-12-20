/**
 * scrcpy server launcher: push the server artifact, install a loopback-only
 * adb reverse tunnel to a local listener, spawn `app_process` with explicit
 * argument arrays, and clean up the reverse + unique remote jar on every
 * stop/error path.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { sleep } from '@dirijen/web-sdk';
import { adbForSerial } from './adb.ts';
import { normalizeSettings, type VirtualAndroidSettings } from './shared.ts';

const MAX_LOG_CHARS = 12 * 1024;

export interface ScrcpyLauncherOptions {
  readonly adbPath: string;
  readonly serverPath: string;
  readonly serial: string;
  readonly version: string;
  readonly settings: VirtualAndroidSettings;
  readonly pushTimeoutMs?: number | undefined;
  readonly reverseTimeoutMs?: number | undefined;
}

export interface ScrcpyLaunch {
  readonly process: ChildProcess;
  readonly localPort: number;
  readonly remoteJarPath: string;
  readonly logs: () => string;
  readonly exited: () => boolean;
  /** Wait for the next server connection (video first, then control), or null on timeout. */
  acceptConnection(timeoutMs: number): Promise<Socket | null>;
  stop(): Promise<void>;
}

interface AcceptWaiter {
  readonly resolve: (socket: Socket | null) => void;
  readonly reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

function appendLog(current: string, chunk: Buffer | string): string {
  const next = current + chunk.toString();
  return next.length > MAX_LOG_CHARS ? next.slice(next.length - MAX_LOG_CHARS) : next;
}

export async function launchScrcpy(options: ScrcpyLauncherOptions): Promise<ScrcpyLaunch> {
  const settings = normalizeSettings(options.settings);
  const scid = randomBytes(4).readUInt32BE(0) & 0x7fffffff;
  const scidHex = scid.toString(16).padStart(8, '0');
  const reverseName = `localabstract:scrcpy_${scidHex}`;
  const remoteJarPath = `/data/local/tmp/dirijen-scrcpy-${scidHex}.jar`;
  let localPort: number | null = null;
  let listener: Server | null = null;
  let reverseAttempted = false;
  let child: ChildProcess | null = null;
  let logs = '';
  let exited = false;
  let stopped = false;
  let closed = false;
  let listenerFailure: Error | null = null;
  const queuedSockets: Socket[] = [];
  const allSockets = new Set<Socket>();
  const waiters = new Set<AcceptWaiter>();

  const logChunk = (chunk: Buffer | string): void => {
    logs = appendLog(logs, chunk);
  };

  const rejectWaiters = (error: Error): void => {
    for (const waiter of acceptWaiters()) {
      if (waiter.timer !== null) clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    waiters.clear();
  };

  const acceptWaiters = (): AcceptWaiter[] => [...waiters];

  const dispatchConnection = (socket: Socket): void => {
    socket.setNoDelay(true);
    allSockets.add(socket);
    socket.once('close', () => {
      allSockets.delete(socket);
      const queuedIndex = queuedSockets.indexOf(socket);
      if (queuedIndex >= 0) queuedSockets.splice(queuedIndex, 1);
    });
    const waiter = waiters.values().next().value;
    if (waiter === undefined) {
      queuedSockets.push(socket);
      return;
    }
    waiters.delete(waiter);
    if (waiter.timer !== null) clearTimeout(waiter.timer);
    waiter.resolve(socket);
  };

  const acceptConnection = (timeoutMs: number): Promise<Socket | null> => {
    const queued = queuedSockets.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (listenerFailure !== null) return Promise.reject(listenerFailure);
    if (closed || stopped) return Promise.reject(new Error('scrcpy listener is closed.'));
    return new Promise<Socket | null>((resolve, reject) => {
      const waiter: AcceptWaiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(
        () => {
          waiters.delete(waiter);
          resolve(null);
        },
        Math.max(1, timeoutMs),
      );
      waiters.add(waiter);
    });
  };

  const closeListener = async (): Promise<void> => {
    if (closed && listener === null) return;
    closed = true;
    const server = listener;
    listener = null;
    rejectWaiters(new Error('scrcpy listener closed.'));
    for (const socket of queuedSockets.splice(0)) socket.destroy();
    for (const socket of allSockets) socket.destroy();
    allSockets.clear();
    if (server !== null) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };

  const cleanupReverse = async (): Promise<void> => {
    if (!reverseAttempted) return;
    reverseAttempted = false;
    await adbForSerial(options.adbPath, options.serial, ['reverse', '--remove', reverseName], {
      timeoutMs: 4_000,
    }).catch(() => undefined);
  };

  const cleanupRemoteJar = async (): Promise<void> => {
    await adbForSerial(options.adbPath, options.serial, ['shell', 'rm', '-f', remoteJarPath], {
      timeoutMs: 4_000,
    }).catch(() => undefined);
  };

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    if (child !== null && !exited) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Process may already be gone.
      }
      const deadline = Date.now() + 1_500;
      while (!exited && Date.now() < deadline) {
        await sleep(25);
      }
      if (!exited) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Best-effort kill.
        }
      }
    }
    await closeListener();
    await cleanupReverse();
    await cleanupRemoteJar();
  };

  try {
    const push = await adbForSerial(
      options.adbPath,
      options.serial,
      ['push', options.serverPath, remoteJarPath],
      { timeoutMs: options.pushTimeoutMs ?? 20_000 },
    );
    if (push.timedOut) throw new Error('Pushing scrcpy-server to the device timed out.');
    if (push.code !== 0) {
      throw new Error(push.stderr.trim() || `adb push failed with status ${push.code ?? 'unknown'}.`);
    }

    const bound = await new Promise<{ server: Server; port: number }>((resolve, reject) => {
      const server = createServer(dispatchConnection);
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        const address = server.address();
        if (address === null || typeof address === 'string') {
          server.close();
          reject(new Error('scrcpy listener did not bind to a loopback port.'));
          return;
        }
        resolve({ server, port: address.port });
      });
    });
    listener = bound.server;
    localPort = bound.port;
    listener.on('error', (error) => {
      listenerFailure = error;
      rejectWaiters(error);
    });

    reverseAttempted = true;
    const reverse = await adbForSerial(
      options.adbPath,
      options.serial,
      ['reverse', reverseName, `tcp:${localPort}`],
      { timeoutMs: options.reverseTimeoutMs ?? 8_000 },
    );
    if (reverse.timedOut) throw new Error('Creating the scrcpy adb reverse tunnel timed out.');
    if (reverse.code !== 0) {
      throw new Error(
        reverse.stderr.trim() || `adb reverse failed with status ${reverse.code ?? 'unknown'}.`,
      );
    }

    const serverArgs = [
      '-s',
      options.serial,
      'shell',
      `CLASSPATH=${remoteJarPath}`,
      'app_process',
      '/',
      'com.genymobile.scrcpy.Server',
      options.version,
      `scid=${scidHex}`,
      'log_level=info',
      'audio=false',
      'control=true',
      'video=true',
      'video_codec=h264',
      'send_device_meta=true',
      'send_frame_meta=true',
      'send_dummy_byte=false',
      'send_stream_meta=true',
      `max_size=${settings.maxSize}`,
      `max_fps=${settings.maxFps}`,
      `video_bit_rate=${settings.videoBitRate}`,
      `stay_awake=${settings.stayAwake ? 'true' : 'false'}`,
      'cleanup=true',
      'power_on=true',
    ];
    child = spawn(options.adbPath, serverArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdout?.on('data', logChunk);
    child.stderr?.on('data', logChunk);
    child.once('exit', () => {
      exited = true;
    });
    child.once('error', (error) => {
      logs = appendLog(logs, `spawn error: ${error.message}\n`);
      exited = true;
    });

    const processRef = child;
    return {
      process: processRef,
      localPort,
      remoteJarPath,
      logs: () => logs,
      exited: () => exited,
      acceptConnection,
      stop,
    };
  } catch (error) {
    await closeListener();
    await cleanupReverse();
    await cleanupRemoteJar();
    throw error;
  }
}
