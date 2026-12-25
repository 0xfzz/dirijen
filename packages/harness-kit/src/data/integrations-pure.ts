/**
 * Pure integration rules shared by harness adapters: safe names, portable skill
 * paths, MCP status matching, and MCP env normalization.
 *
 * Import closure is free of `node:*`, `@dirijen/platform`, process, and FS
 * bindings so transports and formal models can import the decision rules
 * without loading OS adapters. Home fallback injection stays in `integrations.ts`.
 */
import type {
  IntegrationStatus,
  IntegrationTarget,
  McpServerSpec,
  McpServerStatus,
} from '@dirijen/protocol/adapter';
import { resolveHomeDirFromEnv } from './helpers-pure.ts';
import { sanitizeMcpTarget } from './mcp-pure.ts';
import { joinPath } from './path.ts';

export type IntegrationSkillDirs = readonly string[];

const SAFE_INTEGRATION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function assertSafeIntegrationName(name: string): void {
  if (!SAFE_INTEGRATION_NAME.test(name) || name === '.' || name === '..') {
    throw new Error(`invalid integration name '${name}'`);
  }
}

/**
 * Root where portable skills are installed, from injected env/home only.
 * Host callers use the `globalSkillsRoot` wrapper in `integrations.ts`, which
 * supplies the OS home fallback when none was given.
 */
export function globalSkillsRoot(
  env?: Record<string, string>,
  homeDir?: string,
  fallbackHome?: string,
): string {
  const home = resolveHomeDirFromEnv(env, homeDir) ?? fallbackHome;
  if (home === undefined) {
    throw new Error('globalSkillsRoot requires HOME/USERPROFILE, homeDir, or fallbackHome');
  }
  return joinPath(home, '.agents', 'skills');
}

export function skillDirFor(root: string, name: string): string {
  assertSafeIntegrationName(name);
  return joinPath(root, name);
}

export function skillFileFor(root: string, name: string): string {
  return joinPath(skillDirFor(root, name), 'SKILL.md');
}

export function inspectMcpTarget(
  target: IntegrationTarget,
  servers: readonly McpServerStatus[],
): IntegrationStatus {
  if (target.kind !== 'mcp') {
    return {
      id: target.id,
      kind: target.kind,
      installed: false,
      supported: false,
      detail: 'Not an MCP target.',
    };
  }
  const found = servers.find((server) => server.name === target.name);
  if (found === undefined) {
    return {
      id: target.id,
      kind: 'mcp',
      installed: false,
      supported: true,
      detail: 'Not configured.',
    };
  }

  const expectedTarget = target.mcp
    ? sanitizeMcpTarget({
        ...(target.mcp.command === undefined ? {} : { command: target.mcp.command }),
        ...(target.mcp.args === undefined ? {} : { args: target.mcp.args }),
        ...(target.mcp.url === undefined ? {} : { url: target.mcp.url }),
      })
    : undefined;
  const upToDate =
    expectedTarget !== undefined && found.target !== undefined ? expectedTarget === found.target : undefined;
  const disabled = found.status === 'disabled';
  const failing = found.status === 'failed' || found.status === 'needs_auth';
  const differing = upToDate === false;

  return {
    id: target.id,
    kind: 'mcp',
    installed: true,
    supported: true,
    ...(upToDate === undefined ? {} : { upToDate }),
    ...(found.scope !== undefined
      ? { location: `${found.source}:${found.scope}` }
      : { location: found.source }),
    ...(disabled
      ? { detail: 'Configured but disabled.' }
      : failing
        ? { detail: `Harness reports '${found.status}'.` }
        : differing
          ? { detail: 'Existing configuration differs from the bundled server.' }
          : {}),
  };
}

export function mcpEnvRecord(server: McpServerSpec): Record<string, string> | undefined {
  if (server.env === undefined || server.env.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const entry of server.env) {
    if (entry.name) out[entry.name] = entry.value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
