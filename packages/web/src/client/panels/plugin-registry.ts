import type { AttentionRequest, Message, Session, Workspace } from '@dirijen/web-sdk';
import type { WireClient } from '@dirijen/web-sdk/client';
import type { ReactNode } from 'react';
import type { RightPanelId, RightPanelMeta } from './panel-pins.ts';
import type { PanelSignalSource } from './panel-signals.ts';

export interface InspectorPanelRenderContext {
  readonly client: WireClient;
  readonly session: Session | undefined;
  readonly workspace: Workspace | undefined;
  readonly messages?: readonly Message[] | undefined;
  readonly pending: readonly AttentionRequest[];
  readonly waiting: readonly AttentionRequest[];
  readonly open: boolean;
  readonly onOpenPolicy?: (() => void) | undefined;
  readonly onClose?: (() => void) | undefined;
}

/** A direct shortcut in the header launcher, declared by the panel that wants it. */
export interface InspectorPanelPin {
  /** Lower first. Ties fall back to the panel's own order. */
  readonly order: number;
  /** Visibility class when the thread is full-width. */
  readonly className: string;
  /** Visibility class inside a split pane, where space is tighter. */
  readonly compactClassName: string;
}

/** Pluggable contract for inspector side panels in the launcher and detail pane. */
export interface InspectorPanelPlugin<TId extends string = RightPanelId> extends RightPanelMeta<TId> {
  /** Wide panels (Files, Changes) trigger wider default splits and sidebar auto-collapse on medium screens. */
  readonly wide?: boolean;
  /** Opt in to a one-click header shortcut; absence means "reachable only from the inspector". */
  readonly pin?: InspectorPanelPin;
  /** Cross-tree signals that select this panel when emitted. */
  readonly signalTargets?: readonly PanelSignalSource[] | undefined;
  readonly badgeCount?: (ctx: {
    readonly waitingCount: number;
    readonly coordinationPendingCount?: number | undefined;
  }) => number;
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
