/**
 * Metadata helpers for cross-tree signals that focus an inspector panel.
 *
 * Panels declare which signals select them (e.g. Files listens for an open-file
 * request); `DetailPanel` subscribes through this registry instead of knowing
 * every built-in panel id.
 */
export interface PanelSignalSource {
  subscribe(listener: () => void): () => void;
}

export interface PanelSignalTarget {
  readonly panelId: string;
  readonly signal: PanelSignalSource;
}

export interface SignalPanelSpec {
  readonly id: string;
  readonly signalTargets?: readonly PanelSignalSource[] | undefined;
}

export function isPanelSignalSource(value: unknown): value is PanelSignalSource {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { subscribe?: unknown }).subscribe === 'function'
  );
}

export function readPanelSignalSources(value: unknown): readonly PanelSignalSource[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const sources = value.filter(isPanelSignalSource);
  return sources.length === value.length ? sources : undefined;
}

export function panelSignalTargets(panels: readonly SignalPanelSpec[]): readonly PanelSignalTarget[] {
  return panels.flatMap((panel) =>
    (panel.signalTargets ?? []).map((signal) => ({ panelId: panel.id, signal })),
  );
}

/** Subscribe every panel signal target; returns a disposer for all of them. */
export function subscribePanelSignals(
  panels: readonly SignalPanelSpec[],
  onPanelSelected: (panelId: string) => void,
): () => void {
  const unsubs = panelSignalTargets(panels).map(({ panelId, signal }) =>
    signal.subscribe(() => onPanelSelected(panelId)),
  );
  return () => {
    for (const unsubscribe of unsubs) unsubscribe();
  };
}
