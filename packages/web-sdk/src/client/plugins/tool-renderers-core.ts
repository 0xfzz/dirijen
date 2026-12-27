/**
 * Declarative, reactive custom tool-renderer registry backed by `createExtensionPoint`.
 *
 * Declarative `ToolContent` blocks cover the common structured views across
 * Web, CLI, and Markdown export. When a plugin genuinely needs interactive
 * custom React UI for a tool call, it registers a `ToolRendererSpec` here via
 * `sdk.transcript.registerToolRenderer(...)` in either:
 *   - `mode: 'body'` — reuses Dirijen's `ToolCardShell` (collapse, status, exit
 *     code, diff stats) with optional header overrides and `DefaultBody`.
 *   - `mode: 'card'` — replaces the entire card with `DefaultCard` fallback.
 */

import type { ToolActivity, ToolOperation } from '@dirijen/protocol';
import type { ComponentType, ReactNode } from 'react';
import type { Block, Session } from '../../contracts/api.ts';
import type { PluginLayer } from '../../plugins/manifest.ts';
import type { ExtensionPoint, ExtensionPointRegistry } from '../../shared/extension-registry.ts';

export type ToolCallBlockDto = Extract<Block, { type: 'tool_call' }>;

export interface ToolRendererMatchContext {
  readonly adapterId?: string | undefined;
  readonly block: ToolCallBlockDto;
  readonly activity: ToolActivity;
  readonly session?: Session | undefined;
  readonly sessionId?: string | undefined;
}

export interface ToolRendererHeaderOverride {
  readonly action?: string | undefined;
  readonly target?: string | undefined;
  readonly targetTitle?: string | undefined;
  readonly icon?: ReactNode | undefined;
  readonly metrics?: ReactNode | undefined;
  readonly hasBody?: boolean | undefined;
  readonly showAsCard?: boolean | undefined;
}

export interface ToolBodyRendererProps extends ToolRendererMatchContext {
  readonly live: boolean;
  readonly DefaultBody: ComponentType;
}

export interface ToolCardRendererProps extends ToolRendererMatchContext {
  readonly live: boolean;
  readonly autoOpenFailed: boolean;
  readonly DefaultCard: ComponentType;
}

export type ToolRendererSpec = {
  readonly id: string;
  /** Optional adapter id filter (exact id or list). */
  readonly adapterId?: string | readonly string[] | undefined;
  /** Optional native tool name filter (exact name, list, or RegExp). */
  readonly nativeName?: string | readonly string[] | RegExp | undefined;
  /** Optional canonical operation filter. */
  readonly operation?: ToolOperation | readonly ToolOperation[] | undefined;
  /** Optional fine-grained predicate. */
  readonly match?: ((ctx: ToolRendererMatchContext) => boolean) | undefined;
  /** Higher runs first. Default 0. */
  readonly priority?: number | undefined;
} & (
  | {
      readonly mode: 'body';
      readonly describeHeader?:
        | ((ctx: ToolRendererMatchContext) => ToolRendererHeaderOverride | undefined)
        | undefined;
      readonly renderBody: ComponentType<ToolBodyRendererProps>;
    }
  | {
      readonly mode: 'card';
      readonly renderCard: ComponentType<ToolCardRendererProps>;
    }
);

export interface ToolRendererRuntime {
  readonly point: ExtensionPoint<ToolRendererSpec>;
  register(
    spec: ToolRendererSpec,
    options?: { readonly pluginId?: string; readonly layer?: PluginLayer },
  ): () => void;
  list(): readonly ToolRendererSpec[];
  resolve(ctx: ToolRendererMatchContext): ToolRendererSpec | undefined;
  subscribe(listener: () => void): () => void;
  getSnapshot(): number;
  clear(): void;
  dispose(): void;
}

function matchesValue(filter: string | readonly string[] | undefined, actual: string | undefined): boolean {
  if (filter === undefined) return true;
  if (actual === undefined || actual === '') return false;
  return typeof filter === 'string' ? actual === filter : filter.includes(actual);
}

function matchesNativeName(filter: string | readonly string[] | RegExp | undefined, actual: string): boolean {
  if (filter === undefined) return true;
  if (actual === '') return false;
  if (filter instanceof RegExp) return filter.test(actual);
  return typeof filter === 'string' ? actual === filter : filter.includes(actual);
}

export function matchesToolRenderer(spec: ToolRendererSpec, ctx: ToolRendererMatchContext): boolean {
  if (!matchesValue(spec.adapterId, ctx.adapterId)) return false;
  const nativeName = (ctx.activity.nativeName ?? ctx.block.name ?? '').trim();
  if (!matchesNativeName(spec.nativeName, nativeName)) return false;
  if (!matchesValue(spec.operation, ctx.activity.operation)) return false;
  if (spec.match !== undefined && !spec.match(ctx)) return false;
  return true;
}

export function createToolRendererExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<ToolRendererSpec> {
  return registry.create<ToolRendererSpec>({
    id: 'transcript.toolRenderer',
    capability: ['display:translate', 'ui:contribute'],
    dedupeById: true,
    sort: (a, b) => b.priority - a.priority || a.seq - b.seq,
  });
}

export function createToolRendererRuntime(point: ExtensionPoint<ToolRendererSpec>): ToolRendererRuntime {
  const activeDisposers = new Map<string, () => void>();
  let version = 0;

  const unsubscribeInternal = point.subscribe(() => {
    version += 1;
  });

  const runtime: ToolRendererRuntime = {
    point,
    register(
      spec: ToolRendererSpec,
      options: { readonly pluginId?: string; readonly layer?: PluginLayer } = {},
    ): () => void {
      if (typeof spec.id !== 'string' || spec.id.trim() === '') {
        throw new Error('registerToolRenderer: spec.id must be a non-empty string');
      }
      if (spec.mode === 'body' && typeof spec.renderBody !== 'function') {
        throw new Error(`registerToolRenderer(${spec.id}): renderBody must be a function`);
      }
      if (spec.mode === 'card' && typeof spec.renderCard !== 'function') {
        throw new Error(`registerToolRenderer(${spec.id}): renderCard must be a function`);
      }
      activeDisposers.get(spec.id)?.();

      const innerDispose = point.contribute({
        id: spec.id,
        pluginId: options.pluginId,
        layer: options.layer ?? 'user',
        priority: spec.priority ?? 0,
        spec,
      });

      const wrappedDispose = (): void => {
        if (activeDisposers.get(spec.id) === wrappedDispose) {
          activeDisposers.delete(spec.id);
        }
        innerDispose();
      };
      activeDisposers.set(spec.id, wrappedDispose);
      return wrappedDispose;
    },
    list(): readonly ToolRendererSpec[] {
      return point.resolved().map((entry) => entry.spec);
    },
    resolve(ctx: ToolRendererMatchContext): ToolRendererSpec | undefined {
      for (const entry of point.resolved()) {
        if (matchesToolRenderer(entry.spec, ctx)) return entry.spec;
      }
      return undefined;
    },
    subscribe(listener) {
      return point.subscribe(listener);
    },
    getSnapshot() {
      return version;
    },
    clear() {
      for (const dispose of [...activeDisposers.values()]) dispose();
      activeDisposers.clear();
    },
    dispose() {
      runtime.clear();
      unsubscribeInternal();
      point.dispose();
    },
  };
  return runtime;
}
