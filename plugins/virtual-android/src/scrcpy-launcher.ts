/**
 * scrcpy server launcher: push the server artifact, install a loopback-only
 * adb reverse tunnel to a local listener, spawn `app_process` with explicit
 * argument arrays, and clean up the reverse + unique remote jar on every
 * stop/error path. All process, filesystem, network, clock, scheduler, and ID
 * access flows through the injected capability-gated host ports.
 */
import type {
  PluginHostPorts,
  PluginLoopbackListener,
  PluginNetworkSocket,
  PluginScheduledTask,
} from '@dirijen/web-sdk/server';
import {
  ADB_CLEANUP_TIMEOUT_MS,
  ADB_LAUNCH_TIMEOUT_MS,
  ADB_REVERSE_TIMEOUT_MS,
  adbForSerial,
} from './adb.ts';
import { normalizeSettings, type VirtualAndroidSettings } from './shared.ts';

const MAX_LOG_CHARS = 12 * 1024;
export const SCRCPY_STOP_GRACE_MS = 1_500;
export const SCRCPY_STOP_POLL_MS = 25;
export const SCRCPY_ACCEPT_POLL_MS = 250;
export const SCRCPY_ACCEPT_MIN_MS = 25;

export interface ScrcpyLauncherOptions {
  readonly host: PluginHostPorts;
  readonly adbPath: string;
  readonly serverPath: string;
  readonly serial: string;
  readonly version: string;
  readonly settings: VirtualAndroidSettings;
  readonly pushTimeoutMs?: number | undefined;
  readonly reverseTimeoutMs?: number | undefined;
}

export interface ScrcpyLaunch {
  readonly process: ReturnType<PluginHostPorts['process']['spawn']>;
  readonly localPort: number;
  readonly remoteJarPath: string;
  readonly logs: () => string;
  readonly exited: () => boolean;
  /** Wait for the next server connection (video first, then control), or null on timeout. */
  acceptConnection(timeoutMs: number): Promise<PluginNetworkSocket | null>;
  stop(): Promise<void>;
}

interface AcceptWaiter {
  readonly resolve: (socket: PluginNetworkSocket | null) => void;
  readonly reject: (error: Error) => void;
  timer: PluginScheduledTask | null;
}

function appendLog(current: string, chunk: Uint8Array | string): string {
  const next = current + (typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk));
  return next.length > MAX_LOG_CHARS ? next.slice(next.length - MAX_LOG_CHARS) : next;
}

function randomScid(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const value = bytes.length >= 4 ? view.getUint32(0, false) : 0;
  return value & 0x7fffffff;
}

export async function launchScrcpy(options: ScrcpyLauncherOptions): Promise<ScrcpyLaunch> {
  const { host } = options;
  const settings = normalizeSettings(options.settings);
  const scid = randomScid(host.ids.randomBytes(4));
  const scidHex = scid.toString(16).padStart(8, '0');
  const reverseName = `localabstract:scrcpy_${scidHex}`;
  const remoteJarPath = `/data/local/tmp/dirijen-scrcpy-${scidHex}.jar`;
  let localPort: number | null = null;
  let listener: PluginLoopbackListener | null = null;
  let reverseAttempted = false;
  let child: ReturnType<PluginHostPorts['process']['spawn']> | null = null;
  let logs = '';
  let exited = false;
  let stopped = false;
  let closed = false;
  let listenerFailure: Error | null = null;
  const queuedSockets: PluginNetworkSocket[] = [];
  const allSockets = new Set<PluginNetworkSocket>();
  const waiters = new Set<AcceptWaiter>();
  const unsubscribers: Array<() => void> = [];

  const logChunk = (chunk: Uint8Array): void => {
    logs = appendLog(logs, chunk);
  };

  const rejectWaiters = (error: Error): void => {
    for (const waiter of [...waiters]) {
      waiter.timer?.cancel();
      waiter.reject(error);
    }
    waiters.clear();
  };

  const dispatchConnection = (socket: PluginNetworkSocket): void => {
    socket.setNoDelay(true);
    allSockets.add(socket);
    const unsubscribeClose = socket.onClose(() => {
      unsubscribeClose();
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
    waiter.timer?.cancel();
    waiter.resolve(socket);
  };

  const acceptConnection = (timeoutMs: number): Promise<PluginNetworkSocket | null> => {
    const queued = queuedSockets.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (listenerFailure !== null) return Promise.reject(listenerFailure);
    if (closed || stopped) return Promise.reject(new Error('scrcpy listener is closed.'));
    return new Promise<PluginNetworkSocket | null>((resolve, reject) => {
      const waiter: AcceptWaiter = { resolve, reject, timer: null };
      waiter.timer = host.scheduler.setTimeout(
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
    for (const socket of [...allSockets]) socket.destroy();
    allSockets.clear();
    if (server !== null) {
      await server.close();
    }
  };

  const cleanupReverse = async (): Promise<void> => {
    if (!reverseAttempted) return;
    reverseAttempted = false;
    await adbForSerial(host, options.adbPath, options.serial, ['reverse', '--remove', reverseName], {
      timeoutMs: ADB_CLEANUP_TIMEOUT_MS,
    }).catch(() => undefined);
  };

  const cleanupRemoteJar = async (): Promise<void> => {
    await adbForSerial(host, options.adbPath, options.serial, ['shell', 'rm', '-f', remoteJarPath], {
      timeoutMs: ADB_CLEANUP_TIMEOUT_MS,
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
      const deadline = host.clock.now() + SCRCPY_STOP_GRACE_MS;
      while (!exited && host.clock.now() < deadline) {
        await host.scheduler.sleep(SCRCPY_STOP_POLL_MS);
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
      host,
      options.adbPath,
      options.serial,
      ['push', options.serverPath, remoteJarPath],
      { timeoutMs: options.pushTimeoutMs ?? ADB_LAUNCH_TIMEOUT_MS },
    );
    if (push.timedOut) throw new Error('Pushing scrcpy-server to the device timed out.');
    if (push.code !== 0) {
      throw new Error(push.stderr.trim() || `adb push failed with status ${push.code ?? 'unknown'}.`);
    }

    const bound = await host.net.listenLoopback(dispatchConnection);
    listener = bound;
    localPort = bound.port;
    unsubscribers.push(
      bound.onError((error) => {
        listenerFailure = error;
        rejectWaiters(error);
      }),
    );

    reverseAttempted = true;
    const reverse = await adbForSerial(
      host,
      options.adbPath,
      options.serial,
      ['reverse', reverseName, `tcp:${localPort}`],
      { timeoutMs: options.reverseTimeoutMs ?? ADB_REVERSE_TIMEOUT_MS },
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
    const spawned = host.process.spawn(options.adbPath, serverArgs, {
      windowsHide: true,
    });
    child = spawned;
    unsubscribers.push(spawned.onStdout(logChunk));
    unsubscribers.push(spawned.onStderr(logChunk));
    unsubscribers.push(
      spawned.onExit(() => {
        exited = true;
      }),
    );
    unsubscribers.push(
      spawned.onError((error) => {
        logs = appendLog(logs, `spawn error: ${error.message}\n`);
        exited = true;
      }),
    );

    return {
      process: spawned,
      localPort,
      remoteJarPath,
      logs: () => logs,
      exited: () => exited,
      acceptConnection,
      async stop() {
        await stop();
        for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
      },
    };
  } catch (error) {
    await closeListener();
    await cleanupReverse();
    await cleanupRemoteJar();
    for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
    throw error;
  }
}
