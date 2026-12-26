/**
 * Safe legacy `dirijen-recall` MCP entry cleanup from trusted global config
 * files and optional adapter removal helpers.
 */

import type { FileSystem } from '@dirijen/platform/fs';
import type { McpServerStatus } from '@dirijen/protocol';
import { isPathInside, readBoundedFile } from '../files/fs-safety.ts';
import {
  decideLegacyMcpCleanup,
  errorMessage,
  isCleanAbsolutePath,
  isLegacyRecallMcpEntry,
  isObjectRecord,
  isWorkspacePath,
  LEGACY_RECALL_MCP_SERVER_NAME,
  type LegacyBuiltinCleanupLogEntry,
  type LegacyBuiltinCleanupOptions,
  type LegacyMcpConfigTarget,
  type LegacyMcpRemoval,
  type LegacyMcpReport,
} from './legacy-builtin-cleanup-policy.ts';
import type { AdapterMcpDetection } from './legacy-builtin-cleanup-skills.ts';
import { lstatOrNull, MAX_MCP_CONFIG_BYTES, stringEnv } from './legacy-builtin-cleanup-support.ts';

export interface McpCleanupContext {
  readonly options: LegacyBuiltinCleanupOptions;
  readonly fs: FileSystem;
  readonly homeReal: string;
  readonly cwdReal: string | undefined;
  readonly onLog: (entry: LegacyBuiltinCleanupLogEntry) => void;
  readonly removedMcp: LegacyMcpRemoval[];
  readonly reportedMcp: LegacyMcpReport[];
  readonly errors: string[];
}

interface ParsedConfigFile {
  readonly fileReal: string;
  readonly parsed: Record<string, unknown>;
}

function pushReport(context: McpCleanupContext, report: Omit<LegacyMcpReport, 'serverName'>): void {
  context.reportedMcp.push({ ...report, serverName: LEGACY_RECALL_MCP_SERVER_NAME });
}

async function readMcpConfigFile(
  context: McpCleanupContext,
  target: LegacyMcpConfigTarget,
  adapterId: string,
): Promise<ParsedConfigFile | null> {
  const rawPath = target.path.trim();
  if (!isCleanAbsolutePath(rawPath)) {
    pushReport(context, { adapterId, path: rawPath, reason: 'invalid-config-path' });
    return null;
  }
  const info = await lstatOrNull(context.fs, rawPath);
  if (info === null) return null;
  if (info.isSymbolicLink() || !info.isFile()) {
    pushReport(context, {
      adapterId,
      path: rawPath,
      reason: info.isSymbolicLink() ? 'config-symlink-rejected' : 'config-not-regular',
    });
    return null;
  }
  const fileReal = await context.fs.realpath(rawPath).catch(() => null);
  if (
    fileReal === null ||
    !isPathInside(context.homeReal, fileReal) ||
    isWorkspacePath(fileReal, context.homeReal, context.cwdReal)
  ) {
    pushReport(context, { adapterId, path: rawPath, reason: 'config-outside-global-home' });
    return null;
  }
  if (target.allowJsonc === true || fileReal.endsWith('.jsonc')) {
    pushReport(context, {
      adapterId,
      path: fileReal,
      reason: 'jsonc-config-requires-manual-cleanup',
    });
    return null;
  }
  const read = await readBoundedFile(fileReal, MAX_MCP_CONFIG_BYTES, { probeOverflow: true }, context.fs);
  if (!read.ok) {
    pushReport(context, { adapterId, path: fileReal, reason: `config-unreadable:${read.code}` });
    return null;
  }
  if (read.size > MAX_MCP_CONFIG_BYTES) {
    pushReport(context, { adapterId, path: fileReal, reason: 'config-too-large' });
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(read.buffer));
  } catch {
    pushReport(context, { adapterId, path: fileReal, reason: 'config-not-valid-json' });
    return null;
  }
  if (!isObjectRecord(parsed)) {
    pushReport(context, { adapterId, path: fileReal, reason: 'config-not-object' });
    return null;
  }
  return { fileReal, parsed };
}

function removeEntryFromConfig(
  context: McpCleanupContext,
  target: LegacyMcpConfigTarget,
  adapterId: string,
  config: ParsedConfigFile,
): Promise<void> {
  const { parsed, fileReal } = config;
  const key =
    target.key ??
    (isObjectRecord(parsed['mcpServers']) ? 'mcpServers' : isObjectRecord(parsed['mcp']) ? 'mcp' : undefined);
  if (key === undefined) return Promise.resolve();
  const servers = parsed[key];
  if (!isObjectRecord(servers)) {
    if (key in parsed) {
      pushReport(context, { adapterId, path: fileReal, reason: 'unexpected-servers-shape' });
    }
    return Promise.resolve();
  }
  const entry = servers[LEGACY_RECALL_MCP_SERVER_NAME];
  if (entry === undefined) return Promise.resolve();
  if (!isLegacyRecallMcpEntry(entry)) {
    pushReport(context, { adapterId, path: fileReal, reason: 'entry-not-legacy-dirijen-config' });
    return Promise.resolve();
  }
  const nextServers: Record<string, unknown> = { ...servers };
  delete nextServers[LEGACY_RECALL_MCP_SERVER_NAME];
  if (Object.keys(nextServers).length === 0) delete parsed[key];
  else parsed[key] = nextServers;
  return writeUpdatedConfig(context, adapterId, parsed, fileReal);
}

async function writeUpdatedConfig(
  context: McpCleanupContext,
  adapterId: string,
  parsed: Record<string, unknown>,
  fileReal: string,
): Promise<void> {
  try {
    await context.fs.writeFile(fileReal, `${JSON.stringify(parsed, null, 2)}\n`, {
      encoding: 'utf8',
    });
  } catch (error) {
    context.errors.push(`cannot update ${fileReal}: ${errorMessage(error)}`);
    return;
  }
  context.removedMcp.push({
    adapterId,
    serverName: LEGACY_RECALL_MCP_SERVER_NAME,
    path: fileReal,
    reason: 'removed-legacy-mcp-entry',
  });
  context.onLog({
    level: 'info',
    message: 'removed legacy dirijen-recall MCP entry',
    data: { adapterId, path: fileReal, serverName: LEGACY_RECALL_MCP_SERVER_NAME },
  });
}

export async function processMcpConfigFiles(context: McpCleanupContext): Promise<void> {
  for (const target of context.options.mcpConfigFiles ?? []) {
    const adapterId = target.adapterId ?? 'config';
    const config = await readMcpConfigFile(context, target, adapterId);
    if (config !== null) await removeEntryFromConfig(context, target, adapterId, config);
  }
}

async function resolveMcpStatus(
  context: McpCleanupContext,
  adapterId: string,
): Promise<McpServerStatus | undefined> {
  const mcpServers = context.options.adapters?.mcpServers;
  if (mcpServers === undefined) return undefined;
  try {
    const list = await mcpServers(adapterId, {});
    return list.find((entry) => entry.name === LEGACY_RECALL_MCP_SERVER_NAME);
  } catch (error) {
    context.errors.push(`adapter '${adapterId}' MCP list failed: ${errorMessage(error)}`);
    return undefined;
  }
}

function logMcpRemoval(
  context: McpCleanupContext,
  adapterId: string,
  path: string | undefined,
  location: string | undefined,
): void {
  context.onLog({
    level: 'info',
    message: 'removed legacy dirijen-recall MCP entry',
    data: {
      adapterId,
      ...(path !== undefined ? { path } : {}),
      ...(location !== undefined ? { location } : {}),
    },
  });
}

async function tryAdapterMcpRemoval(
  context: McpCleanupContext,
  detection: AdapterMcpDetection,
  fallbackLocation: string | undefined,
): Promise<boolean> {
  const remover = context.options.adapters?.removeMcpServer;
  if (remover === undefined) return false;
  const env = stringEnv(context.options.env);
  try {
    const result = await remover(detection.adapterId, {
      serverName: LEGACY_RECALL_MCP_SERVER_NAME,
      ...(env !== undefined ? { env } : {}),
    });
    const location = result.location ?? fallbackLocation;
    if (result.removed) {
      context.removedMcp.push({
        adapterId: detection.adapterId,
        serverName: LEGACY_RECALL_MCP_SERVER_NAME,
        reason: result.reason ?? 'removed-legacy-mcp-entry',
        ...(result.path !== undefined ? { path: result.path } : {}),
        ...(location !== undefined ? { location } : {}),
      });
      logMcpRemoval(context, detection.adapterId, result.path, location);
      return true;
    }
    pushReport(context, {
      adapterId: detection.adapterId,
      reason: result.reason ?? 'adapter-removal-failed',
      ...(result.path !== undefined ? { path: result.path } : {}),
      ...(location !== undefined ? { location } : {}),
    });
    return true;
  } catch (error) {
    context.errors.push(`adapter '${detection.adapterId}' MCP removal failed: ${errorMessage(error)}`);
    return false;
  }
}

async function processMcpDetection(
  context: McpCleanupContext,
  detection: AdapterMcpDetection,
): Promise<void> {
  const mcpStatus = await resolveMcpStatus(context, detection.adapterId);
  const canRemove = typeof context.options.adapters?.removeMcpServer === 'function';
  const decision = decideLegacyMcpCleanup({
    serverName: LEGACY_RECALL_MCP_SERVER_NAME,
    installed: detection.status.installed,
    supported: detection.status.supported,
    ...(detection.status.upToDate !== undefined ? { upToDate: detection.status.upToDate } : {}),
    ...(mcpStatus?.source !== undefined ? { source: mcpStatus.source } : {}),
    ...(mcpStatus?.scope !== undefined ? { scope: mcpStatus.scope } : {}),
    ...(mcpStatus?.target !== undefined ? { target: mcpStatus.target } : {}),
    canRemove,
  });
  if (decision === 'absent') return;
  const location = detection.status.location ?? mcpStatus?.source;
  if (decision === 'remove' && (await tryAdapterMcpRemoval(context, detection, location))) return;
  pushReport(context, {
    adapterId: detection.adapterId,
    reason: !canRemove ? 'no-safe-adapter-removal-helper' : 'manual-cleanup-required',
    ...(location !== undefined ? { location } : {}),
    ...(mcpStatus?.scope !== undefined ? { scope: mcpStatus.scope } : {}),
    ...(mcpStatus?.target !== undefined ? { target: mcpStatus.target } : {}),
  });
}

export async function processMcpDetections(
  context: McpCleanupContext,
  detections: readonly AdapterMcpDetection[],
): Promise<void> {
  for (const detection of detections) await processMcpDetection(context, detection);
}
