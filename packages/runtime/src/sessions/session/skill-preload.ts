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
import { findDirijenPromptBlocks } from '@dirijen/protocol/prompt-block';
import { createSkillAssetLoader, type SkillAssetLoader } from '../../skills/assets.ts';
import { isSkillName, recipeSkillName } from '../../skills/constants.ts';
import { createSkillRegistry, type SkillRegistry, type SkillSummary } from '../../skills/registry.ts';
import {
  disabledSkillSet,
  requestedSkillNames,
  type SkillRenderContext,
  selectRecipeId,
} from '../../skills/render.ts';

export interface SkillPreloadInput {
  readonly session: Session;
  readonly text: string;
  readonly opts?: PromptOpts;
  readonly phase: 'prompt' | 'queued' | 'steer';
  readonly recallInjected?: boolean;
}

export interface SessionSkillPreloadSurface {
  /** Optional asset loader override; defaults to the runtime canonical bundle. */
  readonly loader?: SkillAssetLoader;
  /** Static live context for this session (run/role/workspace). */
  readonly context?: SkillRenderContext;
  /** Per-prompt live context resolver (host can read coordination state). */
  readonly contextFor?: (input: SkillPreloadInput) => SkillRenderContext | undefined;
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
  readonly injected: Map<string, string>;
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
  if (/(?:^|\s)@(?:spawn|agent|attach):/.test(text)) return true;
  if (/^\[Dirijen Agent\]/m.test(text)) return true;
  if (context.role === 'coordinator') return true;
  if (requestedSkillNames(text).includes('dirijen-agent')) return true;
  return false;
}

function isPluginTriggered(input: SkillPreloadInput, text: string): boolean {
  if (requestedSkillNames(text).includes('dirijen-plugin')) return true;
  const referencedContext = input.opts?.referencedContext ?? '';
  return findDirijenPromptBlocks(referencedContext).some(
    ({ block }) => block.slug === 'plugin_mentions' || block.slug === 'plugin_index',
  );
}

function purgeDisabledInjected(state: SessionTrackState, disabled: ReadonlySet<string>): void {
  if (disabled.size === 0) return;
  for (const key of [...state.injected.keys()]) {
    const atIdx = key.indexOf('@');
    const skillName = atIdx >= 0 ? key.slice(0, atIdx) : key;
    if (disabled.has(skillName)) state.injected.delete(key);
  }
}

function buildIndexContext(
  surface: SessionSkillPreloadSurface,
  disabled: ReadonlySet<string>,
): SkillRenderContext {
  const disabledList = [...disabled].sort((a, b) => a.localeCompare(b));
  return {
    ...(surface.mcpAvailable !== undefined ? { toolSurface: surface.mcpAvailable ? 'mcp' : 'cli' } : {}),
    ...(disabledList.length > 0 ? { disabledSkills: disabledList } : {}),
  };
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
    if (isPluginTriggered(input, text)) selected.push('dirijen-plugin');
    const requested = [...requestedSkillNames(text), ...force];
    for (let index = 0; index < requested.length; index += 1) {
      const name = requested[index];
      if (name !== undefined && isSkillName(name)) selected.push(name);
    }
    const disabled = disabledSkillSet(context);
    const unique = [...new Set(selected)];
    return disabled.size === 0 ? unique : unique.filter((name) => !disabled.has(name));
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
      const disabled = disabledSkillSet(context);
      purgeDisabledInjected(state, disabled);
      const blocks: string[] = [];
      let indexInjected = false;

      // 1. Compact one-time skill index (stable template digests, tool-surface and toggle aware).
      try {
        const indexBlock = await registry.buildIndexBlock(buildIndexContext(surface, disabled));
        const indexDigest = sha256Hex(indexBlock);
        if (state.indexDigest !== indexDigest) {
          blocks.push(indexBlock);
          state.indexDigest = indexDigest;
          indexInjected = true;
        }
      } catch (error) {
        throw new DirijenError('INVALID_STATE', `failed to build skill index: ${errorMessage(error)}`);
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
        return { injected: [], indexInjected: false, digests: {} };
      }
      return {
        context: blocks.join('\n\n'),
        injected: appended.injected,
        indexInjected,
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
