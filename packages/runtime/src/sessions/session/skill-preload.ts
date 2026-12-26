/**
 * Per-session, memory-only builtin/dynamic skill preload pipeline.
 *
 * A compact trusted `<dirijen_skills>` index is injected once per session;
 * full builtin or rendered recipe skill bodies are injected when their triggers
 * fire across `prompt()`, queued turns, and `steer()`. Tracking is keyed by
 * session + skill version/digest and cleared on close/delete/reset (including
 * after a successful compaction).
 */

import { sha256Hex } from '@dirijen/platform';
import type { FileSystem, PromptOpts, Session } from '@dirijen/protocol';
import { DirijenError, errorMessage } from '@dirijen/protocol';
import { createDirijenBlockPrompt, createDirijenCustomBlock } from '@dirijen/protocol/prompt-block';
import { createSkillAssetLoader, type SkillAssetLoader } from '../../skills/assets.ts';
import { recipeSkillName } from '../../skills/constants.ts';
import { createSkillRegistry, type SkillRegistry, type SkillSummary } from '../../skills/registry.ts';
import { requestedSkillNames, type SkillRenderContext, selectRecipeId } from '../../skills/render.ts';

export interface SkillPreloadInput {
  readonly session: Session;
  readonly text: string;
  readonly opts?: PromptOpts;
  readonly phase: 'prompt' | 'queued' | 'steer';
  readonly recallInjected?: boolean;
}

export interface ActivePluginPreloadEntry {
  readonly id: string;
  readonly displayName?: string;
  readonly summary?: string;
  readonly tools: readonly string[];
  readonly stateScopes?: readonly string[];
}

export interface SessionSkillPreloadSurface {
  /** Optional asset loader override; defaults to the runtime canonical bundle. */
  readonly loader?: SkillAssetLoader;
  /** Static live context for this session (run/role/workspace). */
  readonly context?: SkillRenderContext;
  /** Per-prompt live context resolver (host can read coordination state). */
  readonly contextFor?: (input: SkillPreloadInput) => SkillRenderContext | undefined;
  /** Optional live snapshot of active plugins holding `agent:tools` capability. */
  readonly activePlugins?: () =>
    | Promise<readonly ActivePluginPreloadEntry[]>
    | readonly ActivePluginPreloadEntry[];
  /** Explicitly forced skill names (coordinator/participant/recall). */
  readonly forceSkills?: readonly string[];
  /** Whether this harness can consume MCP tools (renders fallback guidance). */
  readonly mcpAvailable?: boolean;
  /** Bound on skill bodies injected in one turn (default 3). */
  readonly maxSkillsPerTurn?: number;
}

export type SessionSkillPreloadProvider = (session: Session) => SessionSkillPreloadSurface | undefined;

export interface SkillPreloadResult {
  /** Trusted prompt-block context to prepend to the outbound prompt. */
  readonly context?: string;
  readonly injected: readonly string[];
  readonly indexInjected: boolean;
  readonly pluginsIndexInjected?: boolean;
  readonly digests: Readonly<Record<string, string>>;
}

export interface SkillPreloadTracker {
  readonly prepare: (input: SkillPreloadInput) => Promise<SkillPreloadResult>;
  /** Clear injected tracking for one session (close/delete/reset/compaction). */
  reset(sessionId: string): void;
  /** Clear all tracked session state (runtime dispose). */
  clear(): void;
  /** The last injected skill digests for a session (observability/tests). */
  injectedDigests(sessionId: string): Readonly<Record<string, string>>;
}

interface SessionTrackState {
  indexDigest?: string;
  pluginsDigest?: string | undefined;
  readonly injected: Map<string, string>;
}

const MAX_PRELOAD_PLUGINS = 12;
const MAX_PRELOAD_TOOLS = 12;
const MAX_PRELOAD_SUMMARY_CHARS = 140;

function sanitizeInline(raw: string, maxChars?: number): string {
  const clean = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (maxChars === undefined || clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/** Build a compact trusted `<dirijen_plugins>` block for active `agent:tools` plugins. */
export function buildActivePluginsBlock(
  plugins: readonly ActivePluginPreloadEntry[],
  mcpAvailable = true,
): string | null {
  const valid: ActivePluginPreloadEntry[] = [];
  const seen = new Set<string>();
  for (const entry of plugins) {
    const id = sanitizeInline(entry.id, 64);
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    valid.push({ ...entry, id });
  }
  if (valid.length === 0) return null;
  const shown = valid.slice(0, MAX_PRELOAD_PLUGINS);
  const overflow = valid.length - shown.length;
  const note = mcpAvailable
    ? 'Active host plugins holding the `agent:tools` capability. Call `plugin_guide({ plugin })` ' +
      'for tool schemas/instructions and `plugin_execute({ plugin, tool, args })` to invoke a tool.' +
      (overflow > 0 ? ` (+${overflow} more active plugins; call plugin_guide({}) to list all.)` : '')
    : 'Active host plugins holding the `agent:tools` capability (MCP tools are unavailable on this harness).';
  const block = createDirijenBlockPrompt('dirijen_plugins', { note });
  for (const plugin of shown) {
    const tools = plugin.tools.map((name) => sanitizeInline(name, 64)).filter((name) => name !== '');
    const shownTools = tools.slice(0, MAX_PRELOAD_TOOLS);
    const toolOverflow = tools.length - shownTools.length;
    const toolsAttr =
      toolOverflow > 0 ? `${shownTools.join(', ')}, +${toolOverflow} more` : shownTools.join(', ');
    const scopes = (plugin.stateScopes ?? [])
      .map((scope) => sanitizeInline(scope, 32))
      .filter((scope) => scope !== '');
    const displayName = plugin.displayName !== undefined ? sanitizeInline(plugin.displayName, 64) : undefined;
    const summary =
      plugin.summary !== undefined ? sanitizeInline(plugin.summary, MAX_PRELOAD_SUMMARY_CHARS) : '';
    createDirijenCustomBlock(block, 'plugin', {
      attributes: {
        id: plugin.id,
        ...(displayName !== undefined && displayName !== '' ? { displayName } : {}),
        ...(toolsAttr !== '' ? { tools: toolsAttr } : {}),
        ...(scopes.length > 0 ? { stateScopes: scopes.join(', ') } : {}),
      },
      ...(summary !== '' ? { body: summary } : {}),
    });
  }
  return block.render();
}

export interface SkillPreloadTrackerOptions {
  readonly ctxFs?: Pick<FileSystem, 'readFile' | 'readdir' | 'lstat'>;
  readonly provider?: SessionSkillPreloadProvider;
  readonly defaultSurface?: () => SessionSkillPreloadSurface | undefined;
}

const MAX_SKILLS_PER_TURN_DEFAULT = 3;
const RECALL_TAG_RE = /<dirijen_recalled_sessions\b|<recall_instructions\b/;

function isRecallTriggered(input: SkillPreloadInput, text: string): boolean {
  if (input.recallInjected === true) return true;
  if (RECALL_TAG_RE.test(text)) return true;
  return requestedSkillNames(text).includes('dirijen-recall');
}

function isCoordinationTriggered(
  text: string,
  context: SkillRenderContext,
  force: readonly string[],
): boolean {
  if (force.includes('dirijen-agent')) return true;
  if (text.includes('<dirijen_coordination_mentions')) return true;
  if (/^\[Dirijen Agent\]/m.test(text)) return true;
  if (context.role === 'coordinator') return true;
  if (requestedSkillNames(text).includes('dirijen-agent')) return true;
  return false;
}

export function createSkillPreloadTracker(options: SkillPreloadTrackerOptions = {}): SkillPreloadTracker {
  const states = new Map<string, SessionTrackState>();
  const registries = new Map<SkillAssetLoader, SkillRegistry>();
  let defaultLoader: SkillAssetLoader | null = null;

  const loaderFor = (surface: SessionSkillPreloadSurface): SkillAssetLoader => {
    if (surface.loader !== undefined) return surface.loader;
    if (defaultLoader === null) {
      if (options.ctxFs === undefined) {
        throw new DirijenError(
          'INVALID_STATE',
          'skill preload requires an injected filesystem or asset loader',
        );
      }
      defaultLoader = createSkillAssetLoader({ fs: options.ctxFs });
    }
    return defaultLoader;
  };

  const registryFor = (surface: SessionSkillPreloadSurface): SkillRegistry => {
    const loader = loaderFor(surface);
    let registry = registries.get(loader);
    if (registry === undefined) {
      registry = createSkillRegistry(loader);
      registries.set(loader, registry);
    }
    return registry;
  };

  const stateFor = (sessionId: string): SessionTrackState => {
    let state = states.get(sessionId);
    if (state === undefined) {
      state = { injected: new Map() };
      states.set(sessionId, state);
    }
    return state;
  };

  const surfaceFor = (session: Session): SessionSkillPreloadSurface | undefined => {
    const provided = options.provider?.(session);
    if (provided !== undefined) return provided;
    return options.defaultSurface?.();
  };

  const contextForInput = (
    surface: SessionSkillPreloadSurface,
    input: SkillPreloadInput,
  ): SkillRenderContext => {
    const dynamic = surface.contextFor?.(input);
    return {
      ...(surface.context ?? {}),
      ...(dynamic ?? {}),
      sessionId: input.session.id,
      cwd: input.session.cwd,
      ...(surface.mcpAvailable !== undefined ? { toolSurface: surface.mcpAvailable ? 'mcp' : 'cli' } : {}),
    };
  };

  const selectedSkillNames = (
    input: SkillPreloadInput,
    context: SkillRenderContext,
    force: readonly string[],
  ): string[] => {
    const selected: string[] = [];
    const text = input.opts?.referencedContext
      ? `${input.text}\n${input.opts.referencedContext}`
      : input.text;
    if (isCoordinationTriggered(text, context, force)) selected.push('dirijen-agent');
    const recipeId = selectRecipeId({ text, context });
    if (recipeId !== undefined) selected.push(recipeSkillName(recipeId));
    if (isRecallTriggered(input, text)) selected.push('dirijen-recall');
    const requested = [...requestedSkillNames(text), ...force];
    for (let index = 0; index < requested.length; index += 1) {
      const name = requested[index];
      if (name !== undefined && name.startsWith('dirijen-')) selected.push(name);
    }
    return [...new Set(selected)];
  };

  const appendSkillBodies = async (
    registry: SkillRegistry,
    state: SessionTrackState,
    context: SkillRenderContext,
    names: readonly string[],
    maxSkills: number,
  ): Promise<{ blocks: string[]; injected: string[]; digests: Record<string, string> }> => {
    const blocks: string[] = [];
    const injected: string[] = [];
    const digests: Record<string, string> = {};
    for (let index = 0; index < names.length; index += 1) {
      if (injected.length >= maxSkills) break;
      const name = names[index];
      if (name === undefined) continue;
      const rendered = await registry.get(name, context);
      if (rendered === undefined) continue;
      const key = `${rendered.name}@${rendered.version ?? '0'}`;
      if (state.injected.get(key) === rendered.digest) continue;
      blocks.push(registry.renderSkillBlock(rendered));
      state.injected.set(key, rendered.digest);
      digests[rendered.name] = rendered.digest;
      injected.push(rendered.name);
    }
    return { blocks, injected, digests };
  };

  return {
    async prepare(input) {
      const surface = surfaceFor(input.session);
      if (surface === undefined) {
        return { injected: [], indexInjected: false, digests: {} };
      }
      const context = contextForInput(surface, input);
      const force = [...new Set([...(surface.forceSkills ?? []), ...(context.forceSkills ?? [])])];
      const registry = registryFor(surface);
      const state = stateFor(input.session.id);
      const blocks: string[] = [];
      let indexInjected = false;

      // 1. Compact one-time skill index (stable template digests, tool-surface aware).
      try {
        const indexContext: SkillRenderContext =
          surface.mcpAvailable !== undefined ? { toolSurface: surface.mcpAvailable ? 'mcp' : 'cli' } : {};
        const indexBlock = await registry.buildIndexBlock(indexContext);
        const indexDigest = sha256Hex(indexBlock);
        if (state.indexDigest !== indexDigest) {
          blocks.push(indexBlock);
          state.indexDigest = indexDigest;
          indexInjected = true;
        }
      } catch (error) {
        throw new DirijenError('INVALID_STATE', `failed to build skill index: ${errorMessage(error)}`);
      }

      // 1b. Compact active-plugin index (only when >=1 plugin holds `agent:tools`; re-injects on change).
      let pluginsIndexInjected = false;
      if (surface.activePlugins !== undefined) {
        let activeEntries: readonly ActivePluginPreloadEntry[] = [];
        try {
          activeEntries = await surface.activePlugins();
        } catch {
          activeEntries = [];
        }
        const pluginsBlock = buildActivePluginsBlock(activeEntries, surface.mcpAvailable !== false);
        if (pluginsBlock !== null) {
          const pluginsDigest = sha256Hex(pluginsBlock);
          if (state.pluginsDigest !== pluginsDigest) {
            blocks.push(pluginsBlock);
            state.pluginsDigest = pluginsDigest;
            pluginsIndexInjected = true;
          }
        } else {
          state.pluginsDigest = undefined;
        }
      }

      // 2. Trigger-selected full skill bodies (deduped, bounded per turn).
      const maxSkills = Math.max(0, Math.floor(surface.maxSkillsPerTurn ?? MAX_SKILLS_PER_TURN_DEFAULT));
      const appended = await appendSkillBodies(
        registry,
        state,
        context,
        selectedSkillNames(input, context, force),
        maxSkills,
      );
      blocks.push(...appended.blocks);
      if (blocks.length === 0) {
        return {
          injected: [],
          indexInjected: false,
          ...(pluginsIndexInjected ? { pluginsIndexInjected } : {}),
          digests: {},
        };
      }
      return {
        context: blocks.join('\n\n'),
        injected: appended.injected,
        indexInjected,
        ...(pluginsIndexInjected ? { pluginsIndexInjected } : {}),
        digests: appended.digests,
      };
    },

    reset(sessionId) {
      states.delete(sessionId);
    },

    clear() {
      states.clear();
    },

    injectedDigests(sessionId) {
      const state = states.get(sessionId);
      if (state === undefined) return {};
      return Object.fromEntries(state.injected);
    },
  };
}

/** List skill summaries plus rendered resources for MCP Skills extension. */
export async function listRenderedSkills(
  registry: SkillRegistry,
  context?: SkillRenderContext,
): Promise<readonly SkillSummary[]> {
  return registry.list(context);
}
