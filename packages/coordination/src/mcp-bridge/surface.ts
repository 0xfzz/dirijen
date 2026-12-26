/**
 * T-05 shared session surface builder: memory-only builtin MCP spec plus
 * builtin/dynamic skill preload surface. Hosts (web, CLI daemon, one-shot)
 * compose this without sibling-package imports; tokens/context never persist.
 */

import { moduleRelativePath, nodeFileSystem } from '@dirijen/platform';
import {
  type AgentAdapter,
  type FileSystem,
  isRecord,
  type McpServerSpec,
  type PromptOpts,
  type Session,
} from '@dirijen/protocol';
import {
  type ActivePluginPreloadEntry,
  createSkillAssetLoader,
  type SkillAssetLoader,
  type SkillRenderContext,
} from '@dirijen/runtime';
import type { CoordService } from '../service.ts';
import { MCP_BRIDGE_ENV_KEYS, type McpBridge, type SkillContextPort } from './contracts.ts';
import { buildLiveSkillContext } from './skill-context.ts';

/** Reserved host server name shared with runtime's MCP merge contract. */
const HOST_MCP_SERVER_NAME = 'dirijen';

export interface McpCommandOverride {
  readonly command: string;
  /** Full argument list; defaults to `['mcp']` when omitted. */
  readonly args?: readonly string[];
}

export type McpCommandInput = string | McpCommandOverride;

export interface ResolvedMcpCommand {
  readonly command: string;
  readonly args: readonly string[];
}

export interface ResolveMcpCommandOptions {
  readonly mcpCommand?: McpCommandInput;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fs?: Pick<typeof nodeFileSystem, 'existsSync'>;
  /** Override the repo CLI entry (tests/embedding). */
  readonly repoCliEntry?: string;
  /** Override the Bun/node executable for the repo fallback (tests). */
  readonly execPath?: string;
}

function hasOnPath(
  binary: string,
  env: Readonly<Record<string, string | undefined>>,
  fs: Pick<typeof nodeFileSystem, 'existsSync'>,
): boolean {
  const pathValue = env['PATH'] ?? '';
  if (pathValue === '') return false;
  const delimiter = pathValue.includes(';') ? ';' : ':';
  for (const dir of pathValue.split(delimiter)) {
    if (dir.trim() === '') continue;
    const separator = dir.includes('\\') ? '\\' : '/';
    const base = dir.replace(/[\\/]+$/, '');
    const candidate = `${base}${separator}${binary}`;
    if (fs.existsSync(candidate) || (process.platform === 'win32' && fs.existsSync(`${candidate}.exe`))) {
      return true;
    }
  }
  return false;
}

/**
 * Resolve the `dirijen mcp` command in documented order:
 * 1. injected `mcpCommand` (string => `args: ['mcp']`; object keeps its args);
 * 2. `DIRIJEN_BIN` env trimmed => `args: ['mcp']`;
 * 3. installed `dirijen` found on `PATH`;
 * 4. repo Bun entry fallback: `process.execPath` + `[packages/cli/src/cli.ts, 'mcp']`;
 * 5. bare `dirijen` fallback.
 */
export function resolveMcpCommand(options: ResolveMcpCommandOptions = {}): ResolvedMcpCommand {
  const injected = options.mcpCommand;
  if (typeof injected === 'string' && injected.trim() !== '') {
    return { command: injected.trim(), args: ['mcp'] };
  }
  if (typeof injected === 'object') {
    const command = injected.command.trim();
    if (command !== '') {
      return {
        command,
        args: injected.args !== undefined ? [...injected.args] : ['mcp'],
      };
    }
  }
  const env = options.env ?? process.env;
  const bin = env['DIRIJEN_BIN']?.trim();
  if (bin !== undefined && bin !== '') {
    return { command: bin, args: ['mcp'] };
  }
  const fs = options.fs ?? nodeFileSystem;
  if (hasOnPath('dirijen', env, fs)) {
    return { command: 'dirijen', args: ['mcp'] };
  }
  const repoCliEntry = options.repoCliEntry ?? moduleRelativePath(import.meta.url, '../../../cli/src/cli.ts');
  if (fs.existsSync(repoCliEntry)) {
    return {
      command: options.execPath ?? process.execPath,
      args: [repoCliEntry, 'mcp'],
    };
  }
  return { command: 'dirijen', args: ['mcp'] };
}

export interface SessionSkillAssets {
  readonly loader?: SkillAssetLoader;
  readonly fs?: Pick<FileSystem, 'readFile' | 'readdir' | 'lstat'>;
  readonly root?: string;
}

export type SessionSkillAssetsInput = SkillAssetLoader | SessionSkillAssets;

export interface SessionSkillPreloadInput {
  readonly session: Session;
  readonly text: string;
  readonly opts?: PromptOpts;
  readonly phase: 'prompt' | 'queued' | 'steer';
  readonly recallInjected?: boolean;
}

/** Structural mirror of `@dirijen/runtime`'s session skill preload surface. */
export interface SessionSkillPreloadSurface {
  readonly loader?: SkillAssetLoader;
  readonly context?: SkillRenderContext;
  readonly contextFor?: (input: SessionSkillPreloadInput) => SkillRenderContext | undefined;
  readonly activePlugins?: () =>
    | Promise<readonly ActivePluginPreloadEntry[]>
    | readonly ActivePluginPreloadEntry[];
  readonly forceSkills?: readonly string[];
  readonly mcpAvailable?: boolean;
  readonly maxSkillsPerTurn?: number;
}

export interface CreateSessionSurfaceOptions {
  readonly bridge?: McpBridge;
  readonly stateDir: string;
  readonly mcpCommand?: McpCommandInput;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly skillAssets?: SessionSkillAssetsInput;
  /** Recall-only mode attaches `dirijen mcp` without bridge URL/token env. */
  readonly recallOnly?: boolean;
  /** Optional live coordination service for preload context derivation. */
  readonly service?: CoordService;
  readonly skillContext?: SkillContextPort;
  /** Optional live snapshot of active plugins holding `agent:tools` capability. */
  readonly activePlugins?: () =>
    | Promise<readonly ActivePluginPreloadEntry[]>
    | readonly ActivePluginPreloadEntry[];
  /** Optional per-surface tool-surface hint; defaults to MCP available. */
  readonly mcpAvailable?: boolean | ((session: Session) => boolean);
}

export interface SessionSurface {
  readonly mcpServers: (
    session: Session,
    adapter: Pick<AgentAdapter, 'capabilities'>,
  ) => readonly McpServerSpec[] | undefined;
  readonly skillPreload: (session: Session) => SessionSkillPreloadSurface;
}

function isSkillAssetLoader(value: unknown): value is SkillAssetLoader {
  return isRecord(value) && typeof value['loadAll'] === 'function' && typeof value['load'] === 'function';
}

function resolveLoader(skillAssets: SessionSkillAssetsInput | undefined): SkillAssetLoader {
  if (skillAssets !== undefined) {
    if (isSkillAssetLoader(skillAssets)) return skillAssets;
    if (skillAssets.loader !== undefined) return skillAssets.loader;
    return createSkillAssetLoader({
      fs: skillAssets.fs ?? nodeFileSystem,
      ...(skillAssets.root !== undefined ? { root: skillAssets.root } : {}),
    });
  }
  return createSkillAssetLoader({ fs: nodeFileSystem });
}

export function createSessionSurface(options: CreateSessionSurfaceOptions): SessionSurface {
  const resolvedCommand = resolveMcpCommand({
    ...(options.mcpCommand !== undefined ? { mcpCommand: options.mcpCommand } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  const loader = resolveLoader(options.skillAssets);
  const recallOnly = options.recallOnly === true;
  const bridge = options.bridge;

  const isMcpAvailable = (session: Session): boolean => {
    if (typeof options.mcpAvailable === 'function') return options.mcpAvailable(session);
    return options.mcpAvailable ?? true;
  };

  const liveContextForSession = (session: Session): SkillRenderContext => {
    const live =
      options.service !== undefined
        ? buildLiveSkillContext(options.service, session.id)
        : (options.skillContext?.contextFor?.(session.id) ??
          options.bridge?.skillContext.contextFor?.(session.id) ?? { sessionId: session.id });
    const mcpEnabled = isMcpAvailable(session);
    return {
      ...live,
      sessionId: session.id,
      cwd: live.cwd ?? session.cwd,
      toolSurface: mcpEnabled ? 'mcp' : 'cli',
    };
  };

  const hasLiveActor = (context: SkillRenderContext): boolean =>
    context.rootId !== undefined || context.role !== undefined;

  const withActorForce = (context: SkillRenderContext): SkillRenderContext => {
    if (!hasLiveActor(context)) return context;
    return {
      ...context,
      forceSkills: [...new Set([...(context.forceSkills ?? []), 'dirijen-agent'])],
    };
  };

  const mcpServers: SessionSurface['mcpServers'] = (session, adapter) => {
    if (adapter.capabilities.mcp !== true) return undefined;
    const env: Array<{ name: string; value: string }> = [
      { name: MCP_BRIDGE_ENV_KEYS.sessionId, value: session.id },
      { name: MCP_BRIDGE_ENV_KEYS.stateDir, value: options.stateDir },
    ];
    if (!recallOnly) {
      if (bridge === undefined) return undefined;
      const token = bridge.issueToken(session.id);
      env.push(
        { name: MCP_BRIDGE_ENV_KEYS.bridgeUrl, value: bridge.url },
        { name: MCP_BRIDGE_ENV_KEYS.token, value: token },
      );
    }
    return [
      {
        name: HOST_MCP_SERVER_NAME,
        transport: 'stdio',
        command: resolvedCommand.command,
        args: [...resolvedCommand.args],
        env,
      },
    ];
  };

  const skillPreload: SessionSurface['skillPreload'] = (session) => {
    const context = withActorForce(liveContextForSession(session));
    const mcpEnabled = isMcpAvailable(session);
    const surface: SessionSkillPreloadSurface = {
      loader,
      context,
      contextFor: (input) => {
        const latest = withActorForce(liveContextForSession(input.session));
        return latest;
      },
      ...(options.activePlugins !== undefined ? { activePlugins: options.activePlugins } : {}),
      ...(context.forceSkills !== undefined ? { forceSkills: context.forceSkills } : {}),
      ...(options.mcpAvailable !== undefined ? { mcpAvailable: mcpEnabled } : {}),
    };
    return surface;
  };

  return { mcpServers, skillPreload };
}
