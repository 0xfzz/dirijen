/**
 * Shared adapter-side helpers for host integration provisioning.
 *
 * Skills are portable directories under the cross-harness `.agents/skills`
 * convention, so inspection/install is shared. Each harness still owns its own
 * MCP config format through handlers supplied by its wrapper.
 */

import { dirname, join } from 'node:path';
import { writeJsonAtomic } from '@dirijen/platform';
import { mkdir, readFile, writeFile } from '@dirijen/platform/fs';
import type {
  IntegrationInspectOptions,
  IntegrationInstallOptions,
  IntegrationStatus,
  IntegrationTarget,
  McpServerSpec,
  McpServerStatus,
} from '@dirijen/protocol/adapter';
import * as v from 'valibot';
import { jsonObjectSchema } from './get.ts';
import { resolveHomeDir } from './helpers.ts';
import { sanitizeMcpTarget, stripJsonc } from './mcp.ts';

export type IntegrationSkillDirs = readonly string[];

export interface AdapterIntegrationMethods {
  inspectIntegrations(opts: IntegrationInspectOptions): Promise<IntegrationStatus[]>;
  installIntegration(opts: IntegrationInstallOptions): Promise<IntegrationStatus>;
}

export interface AdapterIntegrationHandlers {
  /** Every skill directory this harness discovers for the supplied location. */
  skillDirs(opts: { cwd?: string; env?: Record<string, string> }): IntegrationSkillDirs;
  /** Existing MCP discovery for the harness (user + project config). */
  listMcpServers?(opts: { cwd?: string; env?: Record<string, string> }): Promise<McpServerStatus[]>;
  /** Persist one MCP server into the harness's user-level config. */
  installMcpServer?(opts: {
    server: McpServerSpec;
    cwd?: string;
    env?: Record<string, string>;
  }): Promise<{ location?: string }>;
}

const SAFE_INTEGRATION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function assertSafeIntegrationName(name: string): void {
  if (!SAFE_INTEGRATION_NAME.test(name) || name === '.' || name === '..') {
    throw new Error(`invalid integration name '${name}'`);
  }
}

/** Root where portable skills are installed for the current user. */
export function globalSkillsRoot(env?: Record<string, string>): string {
  return join(resolveHomeDir(env), '.agents', 'skills');
}

export function skillDirFor(root: string, name: string): string {
  assertSafeIntegrationName(name);
  return join(root, name);
}

export function skillFileFor(root: string, name: string): string {
  return join(skillDirFor(root, name), 'SKILL.md');
}

export async function inspectSkillTarget(
  target: IntegrationTarget,
  dirs: IntegrationSkillDirs,
): Promise<IntegrationStatus> {
  if (target.kind !== 'skill') {
    return {
      id: target.id,
      kind: target.kind,
      installed: false,
      supported: false,
      detail: 'Not a skill target.',
    };
  }
  assertSafeIntegrationName(target.name);
  const canonical = target.skill?.content;
  let firstFound: { location: string; upToDate?: boolean } | undefined;

  for (const dir of new Set(dirs)) {
    const filePath = join(dir, target.name, 'SKILL.md');
    let text: string;
    try {
      text = await readFile(filePath, 'utf8');
    } catch {
      continue;
    }
    const upToDate = canonical === undefined ? undefined : text === canonical;
    if (upToDate === true) {
      return {
        id: target.id,
        kind: 'skill',
        installed: true,
        supported: true,
        upToDate: true,
        location: filePath,
      };
    }
    firstFound ??= { location: filePath, ...(upToDate === undefined ? {} : { upToDate }) };
  }

  if (firstFound !== undefined) {
    return {
      id: target.id,
      kind: 'skill',
      installed: true,
      supported: true,
      ...(firstFound.upToDate === undefined ? {} : { upToDate: firstFound.upToDate }),
      location: firstFound.location,
      ...(firstFound.upToDate === false ? { detail: 'Installed copy differs from the bundled skill.' } : {}),
    };
  }

  return {
    id: target.id,
    kind: 'skill',
    installed: false,
    supported: true,
    detail: 'Not installed.',
  };
}

export async function installSkillTarget(
  target: IntegrationTarget,
  root: string,
): Promise<IntegrationStatus> {
  if (target.kind !== 'skill' || target.skill === undefined) {
    throw new Error('skill integration target is missing its SKILL.md content');
  }
  assertSafeIntegrationName(target.name);
  const destination = skillFileFor(root, target.name);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, target.skill.content, 'utf8');
  return {
    id: target.id,
    kind: 'skill',
    installed: true,
    supported: true,
    upToDate: true,
    location: destination,
  };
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

/**
 * Build the generic `inspectIntegrations` / `installIntegration` methods for an
 * adapter from a small set of harness-specific handlers.
 */
export function createAdapterIntegrationMethods(
  handlers: AdapterIntegrationHandlers,
): AdapterIntegrationMethods {
  return {
    async inspectIntegrations(opts) {
      const env = opts.env;
      const dirs = handlers.skillDirs({
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(env === undefined ? {} : { env }),
      });
      const needsMcp = opts.targets.some((target) => target.kind === 'mcp');
      let servers: McpServerStatus[] = [];
      if (needsMcp && handlers.listMcpServers !== undefined) {
        try {
          servers = await handlers.listMcpServers({
            ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
            ...(env === undefined ? {} : { env }),
          });
        } catch {
          // A broken config read reports missing rather than failing the whole UI.
          servers = [];
        }
      }

      return Promise.all(
        opts.targets.map(async (target): Promise<IntegrationStatus> => {
          if (target.kind === 'skill') return inspectSkillTarget(target, dirs);
          if (handlers.listMcpServers === undefined || handlers.installMcpServer === undefined) {
            return {
              id: target.id,
              kind: target.kind,
              installed: false,
              supported: false,
              detail: 'This harness does not expose MCP configuration.',
            };
          }
          return inspectMcpTarget(target, servers);
        }),
      );
    },

    async installIntegration(opts) {
      const { target } = opts;
      const env = opts.env;
      if (target.kind === 'skill') {
        return installSkillTarget(target, globalSkillsRoot(env));
      }
      if (handlers.installMcpServer === undefined || target.mcp === undefined) {
        throw new Error('this harness does not support MCP integration installation');
      }
      const server: McpServerSpec = { ...target.mcp, name: target.name };
      const installed = await handlers.installMcpServer({
        server,
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(env === undefined ? {} : { env }),
      });
      return {
        id: target.id,
        kind: 'mcp',
        installed: true,
        supported: true,
        upToDate: true,
        ...(installed.location !== undefined ? { location: installed.location } : {}),
      };
    },
  };
}

/** Read a JSON/JSONC config object, creating `{}` only when the file is absent. */
export async function readMutableConfigObject(
  filePath: string,
  opts: { allowJsonc?: boolean } = {},
): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return {};
    throw new Error('cannot read existing harness config');
  }
  try {
    const parsed: unknown = JSON.parse(opts.allowJsonc ? stripJsonc(raw) : raw);
    const object = v.safeParse(jsonObjectSchema, parsed);
    if (!object.success) throw new Error('not an object');
    return object.output;
  } catch {
    throw new Error('existing harness config is not a valid JSON object');
  }
}

/** Update a JSON/JSONC config object in place, preserving unrelated fields. */
export async function updateJsonConfigObject(
  filePath: string,
  mutate: (data: Record<string, unknown>) => void,
  opts: { allowJsonc?: boolean } = {},
): Promise<void> {
  const data = await readMutableConfigObject(filePath, opts);
  mutate(data);
  await writeJsonAtomic(filePath, data);
}

export function mcpEnvRecord(server: McpServerSpec): Record<string, string> | undefined {
  if (server.env === undefined || server.env.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const entry of server.env) {
    if (entry.name) out[entry.name] = entry.value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
