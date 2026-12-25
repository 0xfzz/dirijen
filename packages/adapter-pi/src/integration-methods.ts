/**
 * Adapter-local, `AdapterCtx`-backed integration inspection/installation.
 *
 * Mirrors the harness-kit helper's decision rules but performs every skill file
 * read/write through the injected filesystem port, so a host or test with a
 * fake context never touches the real home directory.
 */
import { dirname, join } from 'node:path';
import {
  type AdapterIntegrationHandlers,
  type AdapterIntegrationMethods,
  resolveHomeDir,
  sanitizeMcpTarget,
} from '@dirijen/harness-kit';
import {
  type AdapterCtx,
  DirijenError,
  type IntegrationStatus,
  type IntegrationTarget,
  type McpServerSpec,
  type McpServerStatus,
} from '@dirijen/protocol/adapter';
import { PI_DESCRIPTOR } from './descriptor.ts';

const SAFE_INTEGRATION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function assertSafeIntegrationName(name: string): void {
  if (!SAFE_INTEGRATION_NAME.test(name) || name === '.' || name === '..') {
    throw new DirijenError('INVALID_STATE', `invalid integration name '${name}'`);
  }
}

function skillFileFor(root: string, name: string): string {
  assertSafeIntegrationName(name);
  return join(root, name, 'SKILL.md');
}

function globalSkillsRoot(env: Record<string, string> | undefined, homeDir: string): string {
  return join(resolveHomeDir(env, homeDir), PI_DESCRIPTOR.paths.agentsDir, PI_DESCRIPTOR.paths.skillsDirName);
}

function inspectMcpTarget(target: IntegrationTarget, servers: readonly McpServerStatus[]): IntegrationStatus {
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
      kind: target.kind,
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
    kind: target.kind,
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

async function inspectSkillTarget(
  ctx: AdapterCtx,
  target: IntegrationTarget,
  dirs: readonly string[],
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
      text = await ctx.fs.readFile(filePath, 'utf8');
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

async function installSkillTarget(
  ctx: AdapterCtx,
  target: IntegrationTarget,
  root: string,
): Promise<IntegrationStatus> {
  if (target.kind !== 'skill' || target.skill === undefined) {
    throw new DirijenError('INVALID_STATE', 'skill integration target is missing its SKILL.md content');
  }
  assertSafeIntegrationName(target.name);
  const destination = skillFileFor(root, target.name);
  await ctx.fs.mkdir(dirname(destination), { recursive: true });
  await ctx.fs.writeFile(destination, target.skill.content, { encoding: 'utf8' });
  return {
    id: target.id,
    kind: 'skill',
    installed: true,
    supported: true,
    upToDate: true,
    location: destination,
  };
}

export function createCtxIntegrationMethods(
  ctx: AdapterCtx,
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
          servers = [];
        }
      }

      return Promise.all(
        opts.targets.map(async (target): Promise<IntegrationStatus> => {
          if (target.kind === 'skill') return inspectSkillTarget(ctx, target, dirs);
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
        return installSkillTarget(ctx, target, globalSkillsRoot(env, ctx.homeDir()));
      }
      if (handlers.installMcpServer === undefined || target.mcp === undefined) {
        throw new DirijenError('INVALID_STATE', 'this harness does not support MCP integration installation');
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
