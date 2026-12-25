import { createBrowserStorage, readJsonStorage, writeJsonStorage } from '@dirijen/web-sdk/client';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { Group, type Layout, Panel, useGroupRef } from 'react-resizable-panels';
import {
  SPLIT_PANE_DEFAULT_PRIMARY_PCT,
  SPLIT_PANE_MAX_PRIMARY_PCT,
  SPLIT_PANE_MIN_PRIMARY_PCT,
  SPLIT_PANE_MIN_SECONDARY_PCT,
} from '../lib/ui-geometry.ts';
import { ResizeHandle } from './resize-handle.tsx';

const SCHEMA_VERSION = 1;

interface StoredSplitRecord {
  version: number;
  primaryPct: number;
}

function clampPct(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value * 100) / 100));
}

function loadPrimaryPct(storageKey: string, minPct: number, maxPct: number): number | null {
  const parsed = readJsonStorage(createBrowserStorage(), storageKey);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Partial<StoredSplitRecord>;
  if (record.version !== SCHEMA_VERSION) return null;
  if (typeof record.primaryPct !== 'number' || !Number.isFinite(record.primaryPct)) return null;
  return clampPct(record.primaryPct, minPct, maxPct);
}

function savePrimaryPct(storageKey: string, primaryPct: number): void {
  writeJsonStorage(createBrowserStorage(), storageKey, {
    version: SCHEMA_VERSION,
    primaryPct,
  });
}

export interface ResizableSplitPaneProps {
  /** KeyValueStorage key used to persist user-adjusted split percentages. */
  readonly storageKey: string;
  /** Unique panel group identifier. */
  readonly groupId: string;
  /** Split axis. Defaults to `'horizontal'` (primary on left, secondary on right). */
  readonly orientation?: 'horizontal' | 'vertical' | undefined;
  /** Larger touch-friendly separator styling when true. */
  readonly compact?: boolean | undefined;
  /** Default primary pane percentage (0..100). */
  readonly defaultPrimaryPct?: number | undefined;
  /** Minimum primary pane percentage (0..100). */
  readonly minPrimaryPct?: number | undefined;
  /** Maximum primary pane percentage (0..100). */
  readonly maxPrimaryPct?: number | undefined;
  /** Minimum secondary pane percentage (0..100). */
  readonly minSecondaryPct?: number | undefined;
  /** When true, hides the primary pane so secondary expands to 100%. */
  readonly primaryCollapsed?: boolean | undefined;
  /** Leading/navigation pane content. */
  readonly primary: ReactNode;
  /** Reading/content pane content. */
  readonly secondary: ReactNode;
  /** Accessible label for the resize separator. */
  readonly separatorLabel?: string | undefined;
  readonly className?: string | undefined;
}

/**
 * Library-agnostic 2-pane resizable split adapter backed by `react-resizable-panels`
 * and `@dirijen/web-sdk` `KeyValueStorage` persistence.
 */
export function ResizableSplitPane({
  storageKey,
  groupId,
  orientation = 'horizontal',
  compact = false,
  defaultPrimaryPct = SPLIT_PANE_DEFAULT_PRIMARY_PCT,
  minPrimaryPct = SPLIT_PANE_MIN_PRIMARY_PCT,
  maxPrimaryPct = SPLIT_PANE_MAX_PRIMARY_PCT,
  minSecondaryPct = SPLIT_PANE_MIN_SECONDARY_PCT,
  primaryCollapsed = false,
  primary,
  secondary,
  separatorLabel,
  className,
}: ResizableSplitPaneProps) {
  const groupRef = useGroupRef();
  const clampedMinSecondary = Math.min(minSecondaryPct, Math.max(0, 100 - minPrimaryPct));
  const effectiveMaxPrimary = Math.max(minPrimaryPct, Math.min(maxPrimaryPct, 100 - clampedMinSecondary));
  const [savedPrimaryPct, setSavedPrimaryPct] = useState<number | null>(() =>
    loadPrimaryPct(storageKey, minPrimaryPct, effectiveMaxPrimary),
  );

  useEffect(() => {
    const loaded = loadPrimaryPct(storageKey, minPrimaryPct, effectiveMaxPrimary);
    setSavedPrimaryPct(loaded);
    const nextPrimary = clampPct(loaded ?? defaultPrimaryPct, minPrimaryPct, effectiveMaxPrimary);
    try {
      groupRef.current?.setLayout({
        primary: nextPrimary,
        secondary: Math.round((100 - nextPrimary) * 100) / 100,
      });
    } catch {
      // Ignore if unmounted or not yet registered.
    }
  }, [defaultPrimaryPct, effectiveMaxPrimary, groupRef, minPrimaryPct, storageKey]);

  const activePrimaryPct = clampPct(savedPrimaryPct ?? defaultPrimaryPct, minPrimaryPct, effectiveMaxPrimary);

  const defaultLayout = useMemo<Layout>(
    () => ({
      primary: activePrimaryPct,
      secondary: Math.round((100 - activePrimaryPct) * 100) / 100,
    }),
    [activePrimaryPct],
  );

  const persistPrimary = useCallback(
    (pct: number) => {
      const clamped = clampPct(pct, minPrimaryPct, effectiveMaxPrimary);
      setSavedPrimaryPct(clamped);
      savePrimaryPct(storageKey, clamped);
    },
    [effectiveMaxPrimary, minPrimaryPct, storageKey],
  );

  const handleResetSizes = useCallback(() => {
    const resetPrimary = clampPct(defaultPrimaryPct, minPrimaryPct, effectiveMaxPrimary);
    const resetLayout: Layout = {
      primary: resetPrimary,
      secondary: Math.round((100 - resetPrimary) * 100) / 100,
    };
    setSavedPrimaryPct(resetPrimary);
    savePrimaryPct(storageKey, resetPrimary);
    try {
      groupRef.current?.setLayout(resetLayout);
    } catch {
      // Ignore if unmounted.
    }
  }, [defaultPrimaryPct, effectiveMaxPrimary, groupRef, minPrimaryPct, storageKey]);

  const handleKeyboardStep = useCallback(
    (deltaPct: number): boolean => {
      const api = groupRef.current;
      if (!api) return false;
      const current = api.getLayout();
      const curPrimary = current['primary'] ?? activePrimaryPct;
      const nextPrimary = clampPct(curPrimary + deltaPct, minPrimaryPct, effectiveMaxPrimary);
      if (Math.abs(nextPrimary - curPrimary) < 0.01) return true;
      const updated: Layout = {
        primary: nextPrimary,
        secondary: Math.round((100 - nextPrimary) * 100) / 100,
      };
      api.setLayout(updated);
      persistPrimary(nextPrimary);
      return true;
    },
    [activePrimaryPct, effectiveMaxPrimary, groupRef, minPrimaryPct, persistPrimary],
  );

  if (primaryCollapsed) {
    return <div className={cn('flex min-h-0 flex-1 flex-col overflow-hidden', className)}>{secondary}</div>;
  }

  return (
    <Group
      groupRef={groupRef}
      id={groupId}
      orientation={orientation}
      className={cn('min-h-0 flex-1', className)}
      defaultLayout={defaultLayout}
      onLayoutChanged={(next, meta) => {
        if (!meta.isUserInteraction) return;
        const layout = meta.requestedLayout ?? next;
        const pct = layout['primary'];
        if (typeof pct === 'number' && Number.isFinite(pct)) {
          persistPrimary(pct);
        }
      }}
    >
      <Panel
        id="primary"
        defaultSize={`${activePrimaryPct}`}
        minSize={`${minPrimaryPct}`}
        maxSize={`${effectiveMaxPrimary}`}
        className="flex min-h-0 min-w-0 flex-col"
      >
        {primary}
      </Panel>
      <ResizeHandle
        vertical={orientation === 'vertical'}
        compact={compact}
        hasCustomSizes={savedPrimaryPct !== null && Math.abs(savedPrimaryPct - defaultPrimaryPct) >= 0.5}
        onResetSizes={handleResetSizes}
        onKeyboardStep={handleKeyboardStep}
        ariaLabel={separatorLabel}
      />
      <Panel
        id="secondary"
        defaultSize={`${Math.round((100 - activePrimaryPct) * 100) / 100}`}
        minSize={`${minSecondaryPct}`}
        className="flex min-h-0 min-w-0 flex-col"
      >
        {secondary}
      </Panel>
    </Group>
  );
}
