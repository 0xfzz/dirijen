/**
 * Built-in harness tool catalog offered from the web UI.
 *
 * Each entry is a declarative tool contribution (a portable skill, an MCP
 * server, or a future harness integration kind). Adding a new Dirijen tool
 * only requires registering its target payload here; the HTTP routes, adapter
 * inspection/install contract, and Tools settings pane stay generic.
 *
 * Skill assets live under the resolved host resources directory (`skills/` in a
 * repository checkout or packaged install, `.agents/skills/` as a fallback, or
 * an injected `skillsDir`) — never at a monorepo-relative path.
 *
 * A host creates one `IntegrationRegistry` at its composition root. The
 * registry owns its contributions, captured host configuration (env/bin/fs),
 * and a per-host coalescing cache with an explicit invalidation seam. Plugins
 * (or embedding hosts) can register additional contributions through
 * `register()`; disposing the registration invalidates the cache and removes
 * the contribution. No host configuration or target list is cached in module
 * scope.
 *
 * Payloads stay server-side; the client receives only metadata and
 * inspection/install statuses.
 */

import { join, resolve } from 'node:path';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import type { IntegrationKind, IntegrationTarget } from '@dirijen/protocol';
import { TtlCoalescingCache } from './caches.ts';
import { type HostResourceOptions, resolveHostResources } from './plugins/host-resources.ts';

export interface BuiltinToolPayload {
  readonly skill?: IntegrationTarget['skill'];
  readonly mcp?: IntegrationTarget['mcp'];
}

export interface BuiltinToolLoadContext {
  readonly bin: string;
  readonly skillsDir: string | null;
  readonly fs: FileSystem;
}

export interface BuiltinToolContribution {
  readonly id: string;
  readonly kind: IntegrationKind;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly load: (ctx: BuiltinToolLoadContext) => Promise<BuiltinToolPayload>;
}

export interface BuiltinIntegrationOptions {
  /** Explicit host resource resolution overrides (packaged layout / tests). */
  readonly hostResources?: HostResourceOptions;
  /** Shorthand for `hostResources.skillsDir`. */
  readonly skillsDir?: string;
  /** Environment used for `DIRIJEN_BIN`; captured when the registry is created. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fs?: FileSystem;
}

export interface IntegrationRegistryOptions extends BuiltinIntegrationOptions {
  /** Initial contributions beyond the host-shipped catalog (tests / embedding). */
  readonly contributions?: readonly BuiltinToolContribution[];
  /** Cache TTL; defaults to no expiry (explicit invalidation still applies). */
  readonly ttlMs?: number;
  /** Max cached target lists (the registry uses one key per host). */
  readonly maxEntries?: number;
  /** Clock, injectable for tests. */
  readonly now?: () => number;
}

export interface IntegrationRegistry {
  /** Register an additional contribution; returns an idempotent disposer. */
  register(contribution: BuiltinToolContribution): () => void;
  /** Currently registered contributions in registration order. */
  contributions(): readonly BuiltinToolContribution[];
  /** Resolved targets, coalescing concurrent loads and caching per registry. */
  targets(): Promise<IntegrationTarget[]>;
  /** Drop the settled/in-flight target cache (e.g. after host config changes). */
  invalidate(): void;
  readonly size: number;
}

function loadSkillFile(
  ctx: BuiltinToolLoadContext,
  dir: string,
  fileName: string,
  missingMessage: string,
): Promise<string> {
  if (ctx.skillsDir === null) {
    return Promise.reject(new Error(missingMessage));
  }
  return ctx.fs.readFile(join(ctx.skillsDir, dir, fileName), 'utf8').catch(() => {
    throw new Error(missingMessage);
  });
}

/**
 * Host-shipped tools. Keep each item self-contained so adding future skills or
 * MCP servers is one registry entry, never a UI or route branch.
 */
export const BUILTIN_TOOL_CONTRIBUTIONS: readonly BuiltinToolContribution[] = [
  {
    id: 'dirijen-recall-skill',
    kind: 'skill',
    name: 'dirijen-recall',
    title: 'Recall skill',
    description: 'Optional explicit-invocation guidance for searching past sessions and expanding pointers.',
    async load(ctx) {
      const content = await loadSkillFile(
        ctx,
        'dirijen-recall',
        'SKILL.md',
        'built-in recall skill is unavailable',
      );
      return { skill: { content } };
    },
  },
  {
    id: 'dirijen-agent-skill',
    kind: 'skill',
    name: 'dirijen-agent',
    title: 'Agent coordination skill',
    description: 'Guidance for catalog-routed spawning, peer messaging, worktrees, and reporting.',
    async load(ctx) {
      const content = await loadSkillFile(
        ctx,
        'dirijen-agent',
        'SKILL.md',
        'built-in dirijen-agent skill is unavailable',
      );
      return { skill: { content } };
    },
  },
  {
    id: 'dirijen-recall-mcp',
    kind: 'mcp',
    name: 'dirijen-recall',
    title: 'Recall MCP server',
    description: 'Read-only stdio MCP server exposing recall search, view, and session tools.',
    async load({ bin }) {
      return {
        mcp: {
          name: 'dirijen-recall',
          transport: 'stdio',
          command: bin,
          args: ['recall', 'mcp'],
        },
      };
    },
  },
];

async function resolveSkillsDir(options: BuiltinIntegrationOptions, fs: FileSystem): Promise<string | null> {
  if (options.skillsDir !== undefined) return resolve(options.skillsDir);
  const resolved = await resolveHostResources(options.hostResources ?? {}, fs);
  return resolved.skillsDir;
}

async function loadTargets(
  contributions: readonly BuiltinToolContribution[],
  options: BuiltinIntegrationOptions,
  bin: string,
  fs: FileSystem,
): Promise<IntegrationTarget[]> {
  const skillsDir = await resolveSkillsDir(options, fs);
  const ctx: BuiltinToolLoadContext = { bin, skillsDir, fs };
  return Promise.all(
    contributions.map(async (contribution): Promise<IntegrationTarget> => {
      const payload = await contribution.load(ctx);
      const target: IntegrationTarget = {
        id: contribution.id,
        kind: contribution.kind,
        name: contribution.name,
        title: contribution.title,
        description: contribution.description,
      };
      if (payload.skill !== undefined) return { ...target, skill: payload.skill };
      if (payload.mcp !== undefined) return { ...target, mcp: payload.mcp };
      return target;
    }),
  );
}

export function createIntegrationRegistry(options: IntegrationRegistryOptions = {}): IntegrationRegistry {
  const fs = options.fs ?? nodeFileSystem;
  // Capture host configuration at composition time: a registry is bound to one
  // host's env/resources and never reads mutable process-wide state later.
  const env = { ...(options.env ?? process.env) };
  const bin = env['DIRIJEN_BIN']?.trim() || 'dirijen';
  const registryOptions: BuiltinIntegrationOptions = {
    ...(options.hostResources !== undefined ? { hostResources: { ...options.hostResources } } : {}),
    ...(options.skillsDir !== undefined ? { skillsDir: options.skillsDir } : {}),
    env,
    fs,
  };
  const contributions = new Map<string, BuiltinToolContribution>();
  for (const contribution of options.contributions ?? BUILTIN_TOOL_CONTRIBUTIONS) {
    if (contributions.has(contribution.id)) {
      throw new Error(`integration contribution '${contribution.id}' is already registered`);
    }
    contributions.set(contribution.id, contribution);
  }
  const cache = new TtlCoalescingCache<IntegrationTarget[]>({
    ttlMs: options.ttlMs ?? Number.POSITIVE_INFINITY,
    maxEntries: Math.max(1, options.maxEntries ?? 1),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });

  return {
    register(contribution) {
      if (contributions.has(contribution.id)) {
        throw new Error(`integration contribution '${contribution.id}' is already registered`);
      }
      contributions.set(contribution.id, contribution);
      cache.clear();
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        if (contributions.get(contribution.id) === contribution) {
          contributions.delete(contribution.id);
          cache.clear();
        }
      };
    },
    contributions() {
      return [...contributions.values()];
    },
    targets() {
      const snapshot = [...contributions.values()];
      return cache.getOrLoad('targets', () => loadTargets(snapshot, registryOptions, bin, fs));
    },
    invalidate() {
      cache.clear();
    },
    get size() {
      return contributions.size;
    },
  };
}

/**
 * Convenience loader for callers without a host composition root.
 *
 * Each call creates a fresh single-use registry so host config/env is never
 * cached in module scope. Hosts that serve multiple requests or register
 * plugin contributions should create one registry and call `targets()`.
 */
export function builtinIntegrationTargets(
  options: BuiltinIntegrationOptions & { readonly registry?: IntegrationRegistry } = {},
): Promise<IntegrationTarget[]> {
  if (options.registry !== undefined) return options.registry.targets();
  return createIntegrationRegistry(options).targets();
}
