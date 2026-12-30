/**
 * Concrete web host adapters for the capability-gated plugin host ports plus
 * the per-plugin capability gate used by `manager.ts`.
 *
 * Plugins only ever see the structural contracts in
 * `@dirijen/web-sdk/server`; this module is the composition root that binds
 * them to Node/Bun process, filesystem, network, crypto, and clock APIs. The
 * pure gating wrapper is separated so each plugin receives a port object that
 * checks its current grants before every host call.
 */

import { type ChildProcess, spawn as spawnChild } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  access,
  constants as fsConstants,
  mkdtemp as fsMkdtemp,
  readdir,
  readFile,
  rm,
  sleep,
  stat,
} from '@dirijen/platform';
import type {
  PluginChildProcess,
  PluginClockPort,
  PluginHostEnvPort,
  PluginHostFsPort,
  PluginHostPorts,
  PluginIdGenerator,
  PluginLoopbackListener,
  PluginNetworkPort,
  PluginNetworkSocket,
  PluginProcessPort,
  PluginProcessSpawnOptions,
  PluginScheduledTask,
  PluginSchedulerPort,
  PluginWebSocket,
} from '@dirijen/web-sdk/server';

const DEFAULT_WEBSOCKET_TIMEOUT_MS = 15_000;
const noop = (): void => undefined;

function errorFrom(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function wrapChildProcess(child: ChildProcess): PluginChildProcess {
  return {
    get exitCode() {
      return child.exitCode;
    },
    get signalCode() {
      return child.signalCode;
    },
    onStdout(listener) {
      const stream = child.stdout;
      if (stream === null) return noop;
      const handler = (chunk: Buffer): void => listener(new Uint8Array(chunk));
      stream.on('data', handler);
      return () => {
        stream.off('data', handler);
      };
    },
    onStderr(listener) {
      const stream = child.stderr;
      if (stream === null) return noop;
      const handler = (chunk: Buffer): void => listener(new Uint8Array(chunk));
      stream.on('data', handler);
      return () => {
        stream.off('data', handler);
      };
    },
    onExit(listener) {
      const handler = (code: number | null, signal: NodeJS.Signals | null): void => {
        listener(code, signal);
      };
      child.once('close', handler);
      return () => {
        child.off('close', handler);
      };
    },
    onError(listener) {
      const handler = (error: Error): void => listener(error);
      child.on('error', handler);
      return () => {
        child.off('error', handler);
      };
    },
    kill(signal) {
      child.kill(signal as NodeJS.Signals | number | undefined);
    },
  };
}

function createProcessPort(): PluginProcessPort {
  return {
    spawn(command, args, options?: PluginProcessSpawnOptions) {
      const env =
        options?.extraEnv === undefined
          ? options?.env
          : { ...(options.env ?? process.env), ...options.extraEnv };
      const child = spawnChild(command, [...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: options?.windowsHide ?? true,
        ...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
        ...(env !== undefined ? { env: { ...env } } : {}),
      });
      return wrapChildProcess(child);
    },
  };
}

function createFsPort(): PluginHostFsPort {
  return {
    async readFile(filePath) {
      const buffer = await readFile(filePath);
      return new Uint8Array(buffer);
    },
    async readTextFile(filePath, encoding = 'utf8') {
      const buffer = await readFile(filePath);
      return Buffer.from(buffer).toString(encoding);
    },
    async readdir(dirPath) {
      return readdir(dirPath);
    },
    async stat(filePath) {
      try {
        const info = await stat(filePath);
        return { isFile: info.isFile(), isDirectory: info.isDirectory(), size: info.size };
      } catch {
        return null;
      }
    },
    async isReadable(filePath) {
      try {
        const info = await stat(filePath);
        if (!info.isFile()) return false;
        await access(filePath, fsConstants.R_OK);
        return true;
      } catch {
        return false;
      }
    },
    async isExecutable(filePath) {
      try {
        const info = await stat(filePath);
        if (!info.isFile()) return false;
        await access(filePath, fsConstants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    async mkdtemp(prefix) {
      return fsMkdtemp(path.join(os.tmpdir(), prefix));
    },
    async remove(target, options) {
      await rm(target, {
        recursive: options?.recursive ?? false,
        force: options?.force ?? false,
      });
    },
    join(...parts) {
      return path.join(...parts);
    },
    resolve(...parts) {
      return path.resolve(...parts);
    },
    dirname(filePath) {
      return path.dirname(filePath);
    },
    basename(filePath) {
      return path.basename(filePath);
    },
    isAbsolute(filePath) {
      return path.isAbsolute(filePath);
    },
  };
}

function createEnvPort(): PluginHostEnvPort {
  return {
    get platform() {
      return process.platform;
    },
    get pathDelimiter() {
      return path.delimiter;
    },
    get(name) {
      return process.env[name];
    },
    homedir() {
      return os.homedir();
    },
    tmpdir() {
      return os.tmpdir();
    },
    isRoot() {
      return typeof process.getuid === 'function' && process.getuid() === 0;
    },
  };
}

function wrapWebSocket(socket: WebSocket): PluginWebSocket {
  let closed = false;
  return {
    onMessage(listener) {
      const handler = (event: Event): void => {
        const data = (event as MessageEvent).data as unknown;
        if (typeof data === 'string') listener(data);
        else if (data instanceof Uint8Array) listener(new TextDecoder().decode(data));
        else if (data instanceof ArrayBuffer) listener(new TextDecoder().decode(new Uint8Array(data)));
        else listener(String(data));
      };
      socket.addEventListener('message', handler);
      return () => {
        socket.removeEventListener('message', handler);
      };
    },
    onError(listener) {
      const handler = (): void => listener(new Error('WebSocket connection errored.'));
      socket.addEventListener('error', handler);
      return () => {
        socket.removeEventListener('error', handler);
      };
    },
    onClose(listener) {
      const handler = (): void => {
        if (closed) return;
        closed = true;
        listener();
      };
      socket.addEventListener('close', handler);
      return () => {
        socket.removeEventListener('close', handler);
      };
    },
    send(data) {
      socket.send(data);
    },
    close() {
      try {
        socket.close();
      } catch (error) {
        if (socket.readyState !== WebSocket.CLOSED) throw errorFrom(error);
        // The requested closed state was already reached.
      }
    },
  };
}

function wrapNetworkSocket(socket: Socket): PluginNetworkSocket {
  return {
    get destroyed() {
      return socket.destroyed;
    },
    setNoDelay(enabled) {
      socket.setNoDelay(enabled);
    },
    write(data) {
      socket.write(data);
    },
    destroy() {
      socket.destroy();
    },
    onData(listener) {
      const handler = (chunk: Buffer): void => listener(new Uint8Array(chunk));
      socket.on('data', handler);
      return () => {
        socket.off('data', handler);
      };
    },
    onClose(listener) {
      const handler = (): void => listener();
      socket.once('close', handler);
      return () => {
        socket.off('close', handler);
      };
    },
    onError(listener) {
      const handler = (error: Error): void => listener(error);
      socket.on('error', handler);
      return () => {
        socket.off('error', handler);
      };
    },
  };
}

function createNetworkPort(): PluginNetworkPort {
  return {
    connectWebSocket(url, options) {
      return new Promise<PluginWebSocket>((resolve, reject) => {
        let socket: WebSocket;
        try {
          socket = new WebSocket(url);
        } catch (error) {
          reject(errorFrom(error));
          return;
        }
        let settled = false;
        const timer = setTimeout(
          () => {
            if (settled) return;
            settled = true;
            cleanup();
            let closeFailure: unknown;
            try {
              socket.close();
            } catch (error) {
              closeFailure = errorFrom(error);
            }
            reject(new Error('Timed out connecting to host websocket.', { cause: closeFailure }));
          },
          Math.max(1, options?.timeoutMs ?? DEFAULT_WEBSOCKET_TIMEOUT_MS),
        );
        const cleanup = (): void => {
          clearTimeout(timer);
          socket.removeEventListener('open', onOpen);
          socket.removeEventListener('error', onError);
        };
        const onOpen = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(wrapWebSocket(socket));
        };
        const onError = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('Could not connect to host websocket.'));
        };
        socket.addEventListener('open', onOpen, { once: true });
        socket.addEventListener('error', onError, { once: true });
      });
    },
    listenLoopback(onConnection) {
      return new Promise<PluginLoopbackListener>((resolve, reject) => {
        const errorListeners = new Set<(error: Error) => void>();
        let listening = false;
        let server: Server;
        try {
          server = createServer((socket) => {
            onConnection(wrapNetworkSocket(socket));
          });
        } catch (error) {
          reject(errorFrom(error));
          return;
        }
        server.on('error', (error: Error) => {
          if (!listening) {
            reject(error);
            return;
          }
          for (const listener of [...errorListeners]) listener(error);
        });
        server.listen(0, '127.0.0.1', () => {
          listening = true;
          const address = server.address();
          if (address === null || typeof address === 'string') {
            server.close(() => reject(new Error('Loopback listener did not bind to a port.')));
            return;
          }
          resolve({
            port: address.port,
            async close() {
              await new Promise<void>((resolveClose) => {
                if (!server.listening) {
                  resolveClose();
                  return;
                }
                server.close(() => resolveClose());
              });
            },
            onError(listener) {
              errorListeners.add(listener);
              return () => {
                errorListeners.delete(listener);
              };
            },
          });
        });
      });
    },
  };
}

function createSchedulerPort(): PluginSchedulerPort {
  return {
    setTimeout(callback, delayMs, options): PluginScheduledTask {
      const timer = setTimeout(callback, Math.max(0, delayMs));
      if (options?.unref === true) timer.unref?.();
      return {
        cancel: () => clearTimeout(timer),
        unref: () => {
          timer.unref?.();
        },
      };
    },
    setInterval(callback, intervalMs): PluginScheduledTask {
      const timer = setInterval(callback, Math.max(1, intervalMs));
      return {
        cancel: () => clearInterval(timer),
        unref: () => {
          timer.unref?.();
        },
      };
    },
    sleep(delayMs, signal) {
      return sleep(Math.max(0, delayMs), signal);
    },
  };
}

export interface PluginHostPortActivation {
  readonly ports: PluginHostPorts;
  readonly release: () => void;
}

/**
 * Bind timer/repeat handles to one plugin activation. The host still supplies
 * every port through the existing API; only scheduler ownership is added.
 * Calls from a retired context return inert handles instead of creating work
 * that could outlive its activation.
 */
export function createPluginHostPortActivation(base: PluginHostPorts): PluginHostPortActivation {
  let active = true;
  const owned = new Set<PluginScheduledTask>();

  const own = (task: PluginScheduledTask): PluginScheduledTask => {
    let cancelled = false;
    const handle: PluginScheduledTask = {
      cancel() {
        if (cancelled) return;
        cancelled = true;
        owned.delete(handle);
        task.cancel();
      },
      ...(task.unref === undefined ? {} : { unref: () => task.unref?.() }),
    };
    owned.add(handle);
    return handle;
  };
  const inert = (): PluginScheduledTask => ({ cancel: noop });

  const scheduler: PluginSchedulerPort = {
    setTimeout(callback, delayMs, options) {
      if (!active) return inert();
      let handle: PluginScheduledTask | undefined;
      let fired = false;
      const task = base.scheduler.setTimeout(
        () => {
          fired = true;
          if (handle !== undefined) owned.delete(handle);
          if (active) callback();
        },
        delayMs,
        options,
      );
      handle = own(task);
      if (fired) owned.delete(handle);
      return handle;
    },
    setInterval(callback, intervalMs) {
      if (!active) return inert();
      return own(
        base.scheduler.setInterval(() => {
          if (active) callback();
        }, intervalMs),
      );
    },
    sleep: (delayMs, signal) => base.scheduler.sleep(delayMs, signal),
  };

  return {
    ports: { ...base, scheduler },
    release() {
      if (!active) return;
      active = false;
      const failures: unknown[] = [];
      for (const task of [...owned]) {
        try {
          task.cancel();
        } catch (error) {
          failures.push(error);
        }
      }
      owned.clear();
      if (failures.length > 0) {
        throw new AggregateError(failures, 'One or more plugin scheduler tasks failed to cancel');
      }
    },
  };
}

function createClockPort(): PluginClockPort {
  return { now: () => Date.now() };
}

function createIdGenerator(): PluginIdGenerator {
  return {
    next(prefix) {
      const id = randomUUID();
      return prefix === undefined || prefix === '' ? id : `${prefix}-${id}`;
    },
    randomBytes(length) {
      return new Uint8Array(randomBytes(Math.max(0, Math.floor(length))));
    },
  };
}

/** Concrete Node/Bun host ports; tests can inject a fake `PluginHostPorts` instead. */
export function createWebHostPorts(): PluginHostPorts {
  return {
    process: createProcessPort(),
    fs: createFsPort(),
    net: createNetworkPort(),
    env: createEnvPort(),
    clock: createClockPort(),
    scheduler: createSchedulerPort(),
    ids: createIdGenerator(),
  };
}
