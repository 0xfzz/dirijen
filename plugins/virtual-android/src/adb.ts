/**
 * Host-local adb discovery, device parsing, bounded process execution, and
 * screenshot capture. Every command is spawned with an argument array; no
 * shell string is ever constructed from device or user input.
 */
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { accessSync, constants, statSync } from '@dirijen/platform/fs';
import { errorMessage, toError } from '@dirijen/web-sdk';
import {
  type AdbDeviceState,
  type AndroidDeviceInfo,
  type AndroidDevicesResponse,
  androidInstallHint,
  MAX_SCREENSHOT_BYTES,
  normalizeSettings,
  type VirtualAndroidSettings,
} from './shared.ts';

export const ADB_TIMEOUT_MS = 8_000;
export const ADB_PROBE_TIMEOUT_MS = 5_000;
export const ADB_SCREENSHOT_TIMEOUT_MS = 15_000;
const MAX_ADB_OUTPUT_BYTES = 2 * 1024 * 1024;

export interface ProcessResult {
  readonly stdout: Buffer;
  readonly stderr: string;
  readonly code: number | null;
  readonly timedOut: boolean;
}

export interface RunProcessOptions {
  readonly timeoutMs?: number | undefined;
  readonly maxOutputBytes?: number | undefined;
  readonly maxStderrChars?: number | undefined;
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isReadableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(name: string): string | null {
  if (name.trim() === '') return null;
  if (isAbsolute(name) || name.includes('/') || name.includes('\\')) {
    const candidate = resolve(name);
    return isExecutableFile(candidate) ? candidate : null;
  }
  const pathEnv = process.env['PATH'] ?? '';
  for (const dir of pathEnv.split(delimiter)) {
    if (dir.trim() === '') continue;
    const candidate = join(dir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function resolveAdbPath(configured?: string): string | null {
  const direct = configured?.trim() ?? '';
  const envOverride = process.env['DIRIJEN_VIRTUAL_ANDROID_ADB']?.trim() ?? '';
  if (envOverride !== '') {
    const resolved = findOnPath(envOverride);
    if (resolved !== null) return resolved;
  }
  if (direct !== '' && direct !== 'adb') {
    const resolved = findOnPath(direct);
    if (resolved !== null) return resolved;
  }
  return findOnPath('adb');
}

export function resolveScrcpyServerPath(configured?: string): string | null {
  const envOverride = process.env['DIRIJEN_VIRTUAL_ANDROID_SCRCPY_SERVER']?.trim() ?? '';
  const direct = configured?.trim() ?? '';
  if (envOverride !== '') {
    const candidate = resolve(envOverride);
    if (isReadableFile(candidate)) return candidate;
  }
  if (direct !== '') {
    const candidate = resolve(direct);
    if (isReadableFile(candidate)) return candidate;
  }
  const scrcpy = findOnPath('scrcpy');
  const candidates: string[] = [];
  if (scrcpy !== null) candidates.push(join(dirname(scrcpy), 'scrcpy-server'));
  candidates.push(
    '/usr/share/scrcpy/scrcpy-server',
    '/usr/local/share/scrcpy/scrcpy-server',
    '/usr/lib/scrcpy/scrcpy-server',
    '/usr/local/lib/scrcpy/scrcpy-server',
    '/opt/scrcpy/scrcpy-server',
    join(homedir(), 'scrcpy', 'scrcpy-server'),
    join(homedir(), '.local', 'share', 'scrcpy', 'scrcpy-server'),
  );
  for (const candidate of candidates) {
    if (isReadableFile(candidate)) return candidate;
  }
  return null;
}

export function runProcess(
  file: string,
  args: readonly string[],
  options: RunProcessOptions = {},
): Promise<ProcessResult> {
  const timeoutMs = options.timeoutMs ?? ADB_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? MAX_ADB_OUTPUT_BYTES;
  const maxStderrChars = options.maxStderrChars ?? 64 * 1024;
  return new Promise<ProcessResult>((resolvePromise, rejectPromise) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, [...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      rejectPromise(toError(error));
      return;
    }
    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        stdout: Buffer.concat(stdoutChunks),
        stderr,
        code,
        timedOut,
      });
    };

    const timer = setTimeout(
      () => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // Process may already have exited.
        }
      },
      Math.max(100, timeoutMs),
    );

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= maxOutputBytes) return;
      const remaining = maxOutputBytes - stdoutBytes;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stdoutChunks.push(slice);
      stdoutBytes += slice.length;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length >= maxStderrChars) return;
      stderr += chunk.toString('utf8').slice(0, maxStderrChars - stderr.length);
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.on('close', (code) => {
      finish(code);
    });
  });
}

export async function adbForSerial(
  adbPath: string,
  serial: string,
  args: readonly string[],
  options: RunProcessOptions = {},
): Promise<ProcessResult> {
  return runProcess(adbPath, ['-s', serial, ...args], options);
}

function decodeAdbModel(model: string): string {
  return model.replace(/_/g, ' ').trim();
}

/** Parse `adb devices -l` output into stable device rows without trusting extra columns. */
export function parseAdbDevices(output: string): AndroidDeviceInfo[] {
  const devices: AndroidDeviceInfo[] = [];
  const knownStates = new Set<AdbDeviceState>(['device', 'unauthorized', 'offline', 'no permissions']);
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('List of devices') || line.startsWith('*')) continue;
    const tokens = line.split(/\s+/);
    const serial = tokens[0];
    if (serial === undefined || serial === '') continue;
    const rest = line.slice(serial.length).trim();
    if (rest === '') continue;
    let state: AdbDeviceState;
    let fieldStart = 1;
    if (rest.startsWith('no permissions')) {
      state = 'no permissions';
    } else {
      const rawState = tokens[1] ?? '';
      state = knownStates.has(rawState as AdbDeviceState) ? (rawState as AdbDeviceState) : 'unknown';
      fieldStart = 2;
    }
    const fields = new Map<string, string>();
    for (const token of tokens.slice(fieldStart)) {
      const eq = token.indexOf(':');
      if (eq <= 0) continue;
      fields.set(token.slice(0, eq), token.slice(eq + 1));
    }
    const model = fields.get('model');
    const product = fields.get('product');
    const device = fields.get('device');
    const transportId = fields.get('transport_id');
    devices.push({
      serial,
      state,
      ...(model !== undefined ? { model: decodeAdbModel(model) } : {}),
      ...(product !== undefined ? { product } : {}),
      ...(device !== undefined ? { device } : {}),
      ...(transportId !== undefined ? { transportId } : {}),
    });
  }
  return devices;
}

export interface DeviceCommandResult {
  readonly code: number | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

async function adbText(
  adbPath: string,
  serial: string,
  args: readonly string[],
  timeoutMs = ADB_PROBE_TIMEOUT_MS,
): Promise<DeviceCommandResult> {
  const result = await adbForSerial(adbPath, serial, args, { timeoutMs });
  return {
    code: result.code,
    timedOut: result.timedOut,
    stdout: result.stdout.toString('utf8'),
    stderr: result.stderr,
  };
}

export function parseWmSize(output: string): { width: number; height: number } | undefined {
  let physical: { width: number; height: number } | undefined;
  let override: { width: number; height: number } | undefined;
  for (const match of output.matchAll(/(Physical|Override) size:\s*(\d+)x(\d+)/gi)) {
    const kind = match[1]?.toLowerCase();
    const width = Number(match[2]);
    const height = Number(match[3]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue;
    if (kind === 'override') override = { width, height };
    else physical = { width, height };
  }
  return override ?? physical;
}

export function parseForegroundPackage(output: string): string | undefined {
  const match =
    /(?:mResumedActivity|topResumedActivity|ResumedActivity)[^\n]*?\su\d+\s+([A-Za-z0-9_.]+)\//.exec(output);
  return match?.[1];
}

/** Enrich one selected device with model/android release/display/foreground info. */
export async function inspectDevice(
  adbPath: string,
  device: AndroidDeviceInfo,
): Promise<AndroidDeviceInfo & { packageName?: string }> {
  if (device.state !== 'device') return device;
  const [model, release, wmSize, activities] = await Promise.all([
    adbText(adbPath, device.serial, ['shell', 'getprop', 'ro.product.model']).catch(() => null),
    adbText(adbPath, device.serial, ['shell', 'getprop', 'ro.build.version.release']).catch(() => null),
    adbText(adbPath, device.serial, ['shell', 'wm', 'size']).catch(() => null),
    adbText(adbPath, device.serial, ['shell', 'dumpsys', 'activity', 'activities']).catch(() => null),
  ]);
  const probedModel = model?.stdout.trim();
  const probedRelease = release?.stdout.trim();
  const resolution = wmSize === null ? undefined : parseWmSize(wmSize.stdout);
  const packageName = activities === null ? undefined : parseForegroundPackage(activities.stdout);
  return {
    ...device,
    ...(probedModel !== undefined && probedModel !== '' ? { model: probedModel } : {}),
    ...(probedRelease !== undefined && probedRelease !== '' ? { androidVersion: probedRelease } : {}),
    ...(resolution !== undefined ? { resolution } : {}),
    ...(packageName !== undefined ? { packageName } : {}),
  };
}

export async function listAndroidDevices(settings: VirtualAndroidSettings): Promise<AndroidDevicesResponse> {
  const normalized = normalizeSettings(settings);
  const adbPath = resolveAdbPath(normalized.adbPath);
  const scrcpyServerPath = resolveScrcpyServerPath(normalized.scrcpyServerPath);
  const base = {
    adbAvailable: adbPath !== null,
    scrcpyServerAvailable: scrcpyServerPath !== null,
    adbPath,
    scrcpyServerPath,
    devices: [] as AndroidDeviceInfo[],
  };
  if (adbPath === null) {
    return { ...base, error: androidInstallHint('adb') };
  }
  try {
    const result = await runProcess(adbPath, ['devices', '-l'], { timeoutMs: ADB_TIMEOUT_MS });
    if (result.timedOut) {
      return { ...base, error: 'adb devices -l timed out.' };
    }
    if (result.code !== 0) {
      const detail = result.stderr.trim();
      return {
        ...base,
        error: detail !== '' ? detail : `adb exited with status ${result.code ?? 'unknown'}.`,
      };
    }
    const devices = parseAdbDevices(result.stdout.toString('utf8'));
    return {
      ...base,
      devices,
      error: scrcpyServerPath === null ? androidInstallHint('scrcpy') : null,
    };
  } catch (error) {
    return { ...base, error: errorMessage(error) };
  }
}

export interface ValidatedDevice {
  readonly adbPath: string;
  readonly scrcpyServerPath: string;
  readonly device: AndroidDeviceInfo & { packageName?: string };
}

export async function validateSelectedDevice(
  settings: VirtualAndroidSettings,
  serial: string,
): Promise<ValidatedDevice> {
  const normalized = normalizeSettings(settings);
  const adbPath = resolveAdbPath(normalized.adbPath);
  if (adbPath === null) throw new Error(androidInstallHint('adb'));
  const scrcpyServerPath = resolveScrcpyServerPath(normalized.scrcpyServerPath);
  if (scrcpyServerPath === null) throw new Error(androidInstallHint('scrcpy'));
  const result = await runProcess(adbPath, ['devices', '-l'], { timeoutMs: ADB_TIMEOUT_MS });
  if (result.timedOut) throw new Error('adb devices -l timed out.');
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || `adb exited with status ${result.code ?? 'unknown'}.`);
  }
  const device = parseAdbDevices(result.stdout.toString('utf8')).find((item) => item.serial === serial);
  if (device === undefined) {
    throw new Error(`Device '${serial}' is not connected to adb.`);
  }
  if (device.state !== 'device') {
    throw new Error(`Device '${serial}' is ${device.state}. Authorize/unlock it in adb first.`);
  }
  return {
    adbPath,
    scrcpyServerPath,
    device: await inspectDevice(adbPath, device),
  };
}

function parsePngDimensions(bytes: Buffer): { width: number; height: number } {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || !signature.every((byte, index) => bytes[index] === byte)) {
    throw new Error('Device screenshot is not a valid PNG.');
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width <= 0 || height <= 0) throw new Error('Device screenshot has invalid dimensions.');
  return { width, height };
}

export async function captureAndroidScreenshot(
  adbPath: string,
  serial: string,
): Promise<{ bytes: Buffer; width: number; height: number }> {
  const result = await adbForSerial(adbPath, serial, ['exec-out', 'screencap', '-p'], {
    timeoutMs: ADB_SCREENSHOT_TIMEOUT_MS,
    maxOutputBytes: MAX_SCREENSHOT_BYTES,
  });
  if (result.timedOut) throw new Error('Device screenshot timed out.');
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || `screencap exited with status ${result.code ?? 'unknown'}.`);
  }
  if (result.stdout.length === 0) throw new Error('Device returned an empty screenshot.');
  const { width, height } = parsePngDimensions(result.stdout);
  return { bytes: result.stdout, width, height };
}

export async function probeForegroundPackage(adbPath: string, serial: string): Promise<string | undefined> {
  const result = await adbText(
    adbPath,
    serial,
    ['shell', 'dumpsys', 'activity', 'activities'],
    ADB_TIMEOUT_MS,
  );
  if (result.timedOut || result.code !== 0) return undefined;
  return parseForegroundPackage(result.stdout);
}
