/**
 * scrcpy server launcher: push the server artifact, install a loopback-only
 * adb forward, spawn `app_process` with explicit argument arrays, and clean up
 * the forward + unique remote jar on every stop/error path.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
  readonly forwardTimeoutMs?: number | undefined;
}

export interface ScrcpyLaunch {
  readonly process: ChildProcess;
  readonly localPort: number;
  readonly remoteJarPath: string;
  readonly logs: () => string;
  readonly exited: () => boolean;
  stop(): Promise<void>;
}

function appendLog(current: string, chunk: Buffer | string): string {
  const next = current + chunk.toString();
  return next.length > MAX_LOG_CHARS ? next.slice(next.length - MAX_LOG_CHARS) : next;
}

export async function launchScrcpy(options: ScrcpyLauncherOptions): Promise<ScrcpyLaunch> {
  const settings = normalizeSettings(options.settings);
  const scid = randomBytes(4).readUInt32BE(0) & 0x7fffffff;
  const scidHex = scid.toString(16).padStart(8, '0');
  const remoteJarPath = `/data/local/tmp/dirijen-scrcpy-${scidHex}.jar`;
  let localPort: number | null = null;
  let child: ChildProcess | null = null;
  let logs = '';
  let exited = false;
  let stopped = false;

  const logChunk = (chunk: Buffer | string): void => {
    logs = appendLog(logs, chunk);
  };

  const cleanupForward = async (): Promise<void> => {
    if (localPort === null) return;
    await adbForSerial(options.adbPath, options.serial, ['forward', '--remove', `tcp:${localPort}`], {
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
    await cleanupForward();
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

    const forward = await adbForSerial(
      options.adbPath,
      options.serial,
      ['forward', 'tcp:0', `localabstract:scrcpy_${scidHex}`],
      { timeoutMs: options.forwardTimeoutMs ?? 8_000 },
    );
    if (forward.timedOut) throw new Error('Creating the scrcpy adb forward timed out.');
    if (forward.code !== 0) {
      throw new Error(
        forward.stderr.trim() || `adb forward failed with status ${forward.code ?? 'unknown'}.`,
      );
    }
    const port = Number(forward.stdout.toString('utf8').trim());
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error('adb forward did not return a valid loopback port.');
    }
    localPort = port;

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
      'tunnel_forward=true',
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
      stop,
    };
  } catch (error) {
    await cleanupForward();
    await cleanupRemoteJar();
    throw error;
  }
}
