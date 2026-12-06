import type { AttentionRequest, Message, Session, Workspace } from '@dirijen/web-sdk';
import type { WireClient } from '@dirijen/web-sdk/client';
import type { ReactNode } from 'react';
import type { RightPanelId, RightPanelMeta } from './panel-pins.ts';

export interface InspectorPanelRenderContext {
  readonly client: WireClient;
  readonly session: Session | undefined;
  readonly workspace: Workspace | undefined;
  readonly messages?: readonly Message[] | undefined;
  readonly pending: readonly AttentionRequest[];
  readonly waiting: readonly AttentionRequest[];
  readonly open: boolean;
  readonly onOpenPolicy?: (() => void) | undefined;
}

/** Pluggable contract for inspector side panels in the launcher and detail pane. */
export interface InspectorPanelPlugin<TId extends string = RightPanelId> extends RightPanelMeta<TId> {
  /** Wide panels (Files, Changes) trigger wider default splits and sidebar auto-collapse on medium screens. */
  readonly wide?: boolean;
  readonly badgeCount?: (ctx: { readonly waitingCount: number }) => number;
  readonly renderIcon: (size: number) => ReactNode;
  readonly renderBody: (ctx: InspectorPanelRenderContext) => ReactNode;
}

export interface InspectorPanelRegistry<TId extends string = RightPanelId> {
  readonly plugins: readonly InspectorPanelPlugin<TId>[];
  get: (id: TId) => InspectorPanelPlugin<TId> | undefined;
  isWide: (id: TId) => boolean;
  resolveActiveId: (id: TId, hasSession: boolean) => TId;
}

/** Create an inspector panel registry from an ordered list of panel plugins. */
export function createInspectorPanelRegistry<TId extends string = string>(
  plugins: readonly InspectorPanelPlugin<TId>[],
  fallbackId?: TId,
): InspectorPanelRegistry<TId> {
  const byId = new Map<TId, InspectorPanelPlugin<TId>>(plugins.map((plugin) => [plugin.id, plugin]));
  const defaultPanel = plugins.find((plugin) => !plugin.sessionOnly) ?? plugins[0];
  const resolvedFallback = fallbackId ?? defaultPanel?.id;

  return {
    plugins,
    get(id) {
      return byId.get(id);
    },
    isWide(id) {
      return byId.get(id)?.wide === true;
    },
    resolveActiveId(id, hasSession) {
      const plugin = byId.get(id);
      if (plugin !== undefined && (!plugin.sessionOnly || hasSession)) {
        return plugin.id;
      }
      return resolvedFallback ?? id;
    },
  };
}
