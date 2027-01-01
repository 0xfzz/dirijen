/**
 * Data-driven adb / scrcpy-server discovery tables for the virtual Android
 * plugin. `HostToolLocator` performs the injected env/fs checks.
 */
import {
  createHostToolLocator,
  type HostToolLocator,
  type PlatformCandidateTable,
  platformCandidates,
} from '@dirijen/plugin-annotation/server';
import type { PluginHostPorts } from '@dirijen/web-sdk/server';

export const ANDROID_ENV_KEYS = {
  adb: 'DIRIJEN_VIRTUAL_ANDROID_ADB',
  scrcpyServer: 'DIRIJEN_VIRTUAL_ANDROID_SCRCPY_SERVER',
  sdkHome: ['ANDROID_HOME', 'ANDROID_SDK_ROOT'],
} as const;

export const ANDROID_TOOL_TABLES = {
  adbNames: ['adb'] as const,
  adbSdkRelativePaths: [
    ['platform-tools', 'adb'],
    ['platform-tools', 'adb.exe'],
  ] as const,
  scrcpyNames: ['scrcpy'] as const,
  scrcpySiblingNames: ['scrcpy-server', 'scrcpy-server.jar'] as const,
  scrcpyFixedPaths: {
    linux: [
      '/usr/share/scrcpy/scrcpy-server',
      '/usr/local/share/scrcpy/scrcpy-server',
      '/usr/lib/scrcpy/scrcpy-server',
      '/usr/local/lib/scrcpy/scrcpy-server',
      '/opt/scrcpy/scrcpy-server',
    ],
    darwin: [
      '/opt/homebrew/share/scrcpy/scrcpy-server',
      '/usr/local/share/scrcpy/scrcpy-server',
      '/opt/scrcpy/scrcpy-server',
    ],
    win32: ['C:\\Program Files\\scrcpy\\scrcpy-server', 'C:\\Program Files (x86)\\scrcpy\\scrcpy-server'],
  } satisfies PlatformCandidateTable,
  scrcpyHomePaths: [
    ['scrcpy', 'scrcpy-server'],
    ['.local', 'share', 'scrcpy', 'scrcpy-server'],
  ] as const,
} as const;

function sdkCandidates(locator: HostToolLocator, relativePaths: readonly (readonly string[])[]): string[] {
  const homes: string[] = [];
  for (const key of ANDROID_ENV_KEYS.sdkHome) {
    const value = locator.envValue(key);
    if (value !== undefined && !homes.includes(value)) homes.push(value);
  }
  const candidates: string[] = [];
  for (const home of homes) {
    for (const relative of relativePaths) candidates.push(locator.fs.join(home, ...relative));
  }
  return candidates;
}

/** Resolve `adb` from env override, explicit setting, Android SDK home, or PATH. */
export async function resolveAdbPathWithHost(
  host: Pick<PluginHostPorts, 'fs' | 'env'>,
  configured?: string,
): Promise<string | null> {
  const locator = createHostToolLocator({ fs: host.fs, env: host.env });
  const envOverride = locator.envValue(ANDROID_ENV_KEYS.adb);
  if (envOverride !== undefined) {
    const resolved = await locator.findExecutableOrOnPath(envOverride);
    if (resolved !== null) return resolved;
  }
  const direct = configured?.trim() ?? '';
  if (direct !== '' && direct !== 'adb') {
    const resolved = await locator.findExecutableOrOnPath(direct);
    if (resolved !== null) return resolved;
  }
  const sdk = await locator.findExecutable(sdkCandidates(locator, ANDROID_TOOL_TABLES.adbSdkRelativePaths));
  if (sdk !== null) return sdk;
  return locator.findOnPath({ names: ANDROID_TOOL_TABLES.adbNames });
}

/** Resolve `scrcpy-server` from env override, explicit path, scrcpy sibling, OS paths, or home. */
export async function resolveScrcpyServerPathWithHost(
  host: Pick<PluginHostPorts, 'fs' | 'env'>,
  configured?: string,
): Promise<string | null> {
  const locator = createHostToolLocator({ fs: host.fs, env: host.env });
  const envOverride = locator.envValue(ANDROID_ENV_KEYS.scrcpyServer);
  if (envOverride !== undefined) {
    const candidate = locator.fs.resolve(envOverride);
    if (await locator.fs.isReadable(candidate)) return candidate;
  }
  const direct = configured?.trim() ?? '';
  if (direct !== '') {
    const candidate = locator.fs.resolve(direct);
    if (await locator.fs.isReadable(candidate)) return candidate;
  }
  const scrcpy = await locator.findOnPath({ names: ANDROID_TOOL_TABLES.scrcpyNames });
  const candidates: string[] = [];
  if (scrcpy !== null) {
    const directory = locator.fs.dirname(scrcpy);
    for (const sibling of ANDROID_TOOL_TABLES.scrcpySiblingNames) {
      candidates.push(locator.fs.join(directory, sibling));
    }
  }
  candidates.push(...platformCandidates(ANDROID_TOOL_TABLES.scrcpyFixedPaths, locator.platform));
  for (const relative of ANDROID_TOOL_TABLES.scrcpyHomePaths) {
    candidates.push(locator.fs.join(locator.env.homedir(), ...relative));
  }
  return locator.findReadable(candidates);
}
