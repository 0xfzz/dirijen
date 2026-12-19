/**
 * The interactive agent lifecycle root ("Living Crew"): coordinates the
 * session's shared coordination run with presentation preferences and mounts
 * Surface A (dock/pill) or Surface B (expanded world) in the chosen placement,
 * plus compact bottom-sheet variants for touch viewports.
 */

import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { Sheet, SheetBody, SheetClose, SheetHeader, SheetTitle } from '@dirijen/web-sdk/ui';
import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useOptionalApp } from '../../hooks/app-context.tsx';
import { useShellActions } from '../../lib/shell-actions.ts';
import {
  agentsFocusParticipantSignal,
  agentsPanelTabSignal,
  registerCrewGlanceHandler,
} from '../../lib/shell-signals.ts';
import { useCoordinationRun } from '../use-coordination-run.ts';
import { playCrewChime } from './chime.ts';
import type { CrewMascotTarget } from './crew-customizer.tsx';
import { CrewDock, CrewPill } from './crew-dock.tsx';
import { CrewGlanceCard } from './crew-glance-card.tsx';
import type { CrewInteractions, CrewMotion, CrewReplyPayload } from './crew-shared.ts';
import { CrewWorld } from './crew-world.tsx';
import { buildCrewModel, filterSettledViews, splitCrewOverflow } from './model.ts';
import { patchCrewPreferences, useCrewPreferences } from './preferences.ts';
import { useCrewNow, useReducedMotion } from './use-crew-now.ts';

export type CrewPlacement = 'composer' | 'header' | 'float';

export const CREW_AUTO_PILL_GRACE_MS = 5_000;

export interface LiveCrewLifecycleProps {
  readonly placement: CrewPlacement;
  readonly sessionId: string | undefined;
  /** Optional fixed clock for SSR tests and the component gallery. */
  readonly now?: number | undefined;
}

function useContainerWidth(ref: RefObject<HTMLDivElement | null>, fallback = 900): number {
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const update = (): void => {
      const next = Math.round(element.getBoundingClientRect().width);
      if (next > 0) setWidth(next);
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

function useComposerClearance(enabled: boolean): number {
  const [clearance, setClearance] = useState(96);
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;
    const update = (): void => {
      const shell = document.querySelector<HTMLElement>('[data-ui="composer-shell"]');
      if (shell === null) return;
      const rect = shell.getBoundingClientRect();
      if (rect.height <= 0 || typeof window === 'undefined' || window.innerHeight <= 0) return;
      setClearance(Math.max(16, Math.round(window.innerHeight - rect.top + 8)));
    };
    update();
    const shell = document.querySelector<HTMLElement>('[data-ui="composer-shell"]');
    if (typeof ResizeObserver !== 'undefined' && shell !== null) {
      const observer = new ResizeObserver(update);
      observer.observe(shell);
      window.addEventListener('resize', update);
      return () => {
        observer.disconnect();
        window.removeEventListener('resize', update);
      };
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [enabled]);
  return clearance;
}

function useCrewConnected(): boolean {
  const app = useOptionalApp();
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (app === null) return () => {};
      return app.events.observeStatus(onChange);
    },
    [app],
  );
  return useSyncExternalStore(
    subscribe,
    () => (app === null ? true : app.events.status().connected),
    () => true,
  );
}

function useCrewSoundCues(enabled: boolean, needsYou: number, settled: boolean): void {
  const previousRef = useRef<{ readonly needsYou: number; readonly settled: boolean } | null>(null);
  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = { needsYou, settled };
    if (!enabled || previous === null) return;
    if (needsYou > previous.needsYou) {
      playCrewChime('needs-you');
      return;
    }
    if (settled && !previous.settled) {
      playCrewChime('settled');
    }
  }, [enabled, needsYou, settled]);
}

export function LiveCrewLifecycle({ placement, sessionId, now: fixedNow }: LiveCrewLifecycleProps) {
  const prefs = useCrewPreferences();
  const run = useCoordinationRun(sessionId);
  const connected = useCrewConnected();
  const touchOrCompact = useTouchOrCompact();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const containerWidth = useContainerWidth(containerRef, 900);
  const floatClearance = useComposerClearance(placement === 'float');
  const wide = containerWidth >= 900;
  const narrow = containerWidth < 620;
  const reducedMotion = useReducedMotion();
  const shellActions = useShellActions();
  const tickingNow = useCrewNow(1000, fixedNow === undefined);
  const now = fixedNow ?? tickingNow;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [thanksId, setThanksId] = useState<string | null>(null);
  const [pillExpanded, setPillExpanded] = useState(false);
  const [stageSheetOpen, setStageSheetOpen] = useState(false);
  const thanksTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const model = useMemo(
    () =>
      buildCrewModel({
        participants: run.participants,
        messages: run.messages,
        events: run.events,
        selfParticipant: run.selfParticipant,
        run: run.run,
        stateEntries: run.stateEntries,
        caps: run.caps,
        now,
      }),
    [
      now,
      run.caps,
      run.events,
      run.messages,
      run.participants,
      run.run,
      run.selfParticipant,
      run.stateEntries,
    ],
  );

  useEffect(() => {
    if (!model.hasCrew) {
      setSelectedId(null);
      setPillExpanded(false);
      setStageSheetOpen(false);
    } else if (selectedId !== null && !model.byId.has(selectedId)) {
      setSelectedId(null);
    }
  }, [model, selectedId]);

  useEffect(() => {
    if (prefs.mode !== 'pill') setPillExpanded(false);
  }, [prefs.mode]);

  useEffect(() => {
    if (!touchOrCompact) setStageSheetOpen(false);
  }, [touchOrCompact]);

  useEffect(() => {
    if (!touchOrCompact || prefs.mode !== 'stage') return;
    setStageSheetOpen(true);
    patchCrewPreferences({ mode: 'dock' });
  }, [prefs.mode, touchOrCompact]);

  useEffect(
    () => () => {
      if (thanksTimerRef.current !== null) clearTimeout(thanksTimerRef.current);
    },
    [],
  );

  const effectiveMotion: CrewMotion = reducedMotion || prefs.motion === 'still' ? 'still' : prefs.motion;

  useCrewSoundCues(prefs.sound && prefs.position === placement, model.summary.needsYou, model.settled);

  const timeFiltered = useMemo(
    () => filterSettledViews(model.views, prefs.settled, now),
    [model.views, prefs.settled, now],
  );

  const effectiveMode = touchOrCompact ? (prefs.mode === 'pill' ? 'pill' : 'dock') : prefs.mode;

  const maxVisible = touchOrCompact
    ? 8
    : effectiveMode === 'stage'
      ? narrow
        ? 4
        : 6
      : narrow
        ? 4
        : wide
          ? 6
          : 5;
  const split = useMemo(
    () => splitCrewOverflow(timeFiltered.visible, maxVisible),
    [maxVisible, timeFiltered.visible],
  );
  const overflow = useMemo(
    () => [...timeFiltered.folded, ...split.overflow],
    [split.overflow, timeFiltered.folded],
  );
  const displayViews = useMemo(
    () => [...split.visible, ...timeFiltered.folded],
    [split.visible, timeFiltered.folded],
  );

  const openDetails = useCallback(
    (participantId: string): void => {
      agentsPanelTabSignal.emit('run');
      agentsFocusParticipantSignal.request(participantId);
      shellActions?.openInspectorPanel('agents');
      setSelectedId(null);
      setStageSheetOpen(false);
    },
    [shellActions],
  );

  const openChat = useCallback(
    (targetSessionId: string): void => {
      shellActions?.openSessions([targetSessionId]);
      setSelectedId(null);
      setStageSheetOpen(false);
    },
    [shellActions],
  );

  const handleReply = useCallback(
    async (messageId: string, payload: CrewReplyPayload): Promise<void> => {
      await run.replyMessage(messageId, payload);
    },
    [run.replyMessage],
  );

  const openAgentsPanel = useCallback((): void => {
    agentsPanelTabSignal.emit('run');
    shellActions?.openInspectorPanel('agents');
  }, [shellActions]);

  const handleResponded = useCallback((participantId: string): void => {
    setThanksId(participantId);
    if (thanksTimerRef.current !== null) clearTimeout(thanksTimerRef.current);
    thanksTimerRef.current = setTimeout(() => setThanksId(null), 1600);
    setSelectedId(null);
    setStageSheetOpen(false);
  }, []);

  const interactions = useMemo<CrewInteractions>(
    () => ({
      onSelect: (participantId) => {
        if (participantId !== null && touchOrCompact && stageSheetOpen) {
          setStageSheetOpen(false);
        }
        setSelectedId(participantId);
      },
      onOpenDetails: (participantId) => openDetails(participantId),
      onOpenChat: (targetSessionId) => openChat(targetSessionId),
      onReply: handleReply,
      onResponded: handleResponded,
      onOpenAgentsPanel: openAgentsPanel,
    }),
    [handleReply, handleResponded, openAgentsPanel, openChat, openDetails, stageSheetOpen, touchOrCompact],
  );

  useEffect(() => {
    if (prefs.position !== placement || prefs.mode === 'off' || !sessionId || !model.hasCrew) {
      return;
    }
    return registerCrewGlanceHandler((participantId) => {
      if (!model.byId.has(participantId)) return false;
      if (touchOrCompact && stageSheetOpen) setStageSheetOpen(false);
      setSelectedId(participantId);
      return true;
    });
  }, [model, placement, prefs.mode, prefs.position, sessionId, stageSheetOpen, touchOrCompact]);

  const mascotTargets = useMemo<readonly CrewMascotTarget[]>(
    () =>
      model.views.map((view) => ({
        id: view.id,
        avatarId: view.avatarId,
        label: view.name,
        roleLabel: view.roleLabel,
        role: view.role,
      })),
    [model.views],
  );

  const selectedView = selectedId !== null ? (model.byId.get(selectedId) ?? null) : null;
  const selectedViewIndex =
    selectedView !== null ? model.views.findIndex((view) => view.id === selectedView.id) : -1;

  if (prefs.position !== placement) return null;
  if (prefs.mode === 'off' || !sessionId || !model.hasCrew) return null;
  if (displayViews.length === 0 && overflow.length === 0) return null;

  const surfaceProps = {
    prefs,
    motion: effectiveMotion,
    now,
    connected,
    thanksId,
    selectedId,
    interactions,
  };

  const expandStage = (): void => {
    if (touchOrCompact) {
      setStageSheetOpen(true);
      return;
    }
    patchCrewPreferences({ mode: 'stage' });
  };

  const expandPill = (): void => {
    const urgent = model.views.find((view) => view.state === 'needs-you');
    if (urgent !== undefined) {
      setSelectedId(urgent.id);
      if (!touchOrCompact) setPillExpanded(true);
      return;
    }
    setPillExpanded(true);
  };

  const minimizeStage = (): void => {
    patchCrewPreferences({ mode: 'dock' });
  };

  const settledLongEnough =
    model.settled && model.latestAt > 0 && now - model.latestAt >= CREW_AUTO_PILL_GRACE_MS;
  const autoFoldedPill =
    effectiveMode === 'dock' && prefs.settled !== 'dim' && settledLongEnough && !pillExpanded;
  const showPill = (effectiveMode === 'pill' && !pillExpanded) || autoFoldedPill;
  const showDock = !showPill && effectiveMode !== 'stage';

  let content: React.ReactNode;
  if (showPill) {
    content = (
      <CrewPill
        {...surfaceProps}
        model={model}
        views={displayViews.length > 0 ? displayViews : overflow}
        compact={touchOrCompact}
        onExpand={expandPill}
        mascotTargets={mascotTargets}
      />
    );
  } else if (showDock) {
    content = (
      <CrewDock
        {...surfaceProps}
        model={model}
        visible={split.visible}
        overflow={overflow}
        compact={touchOrCompact}
        onExpand={expandStage}
        {...(pillExpanded ? { onCollapsePill: () => setPillExpanded(false) } : {})}
        mascotTargets={mascotTargets}
      />
    );
  } else {
    content = (
      <CrewWorld
        {...surfaceProps}
        model={model}
        visible={split.visible}
        overflow={overflow}
        onMinimize={minimizeStage}
        narrow={narrow}
        mascotTargets={mascotTargets}
      />
    );
  }

  return (
    <>
      {placement === 'composer' ? (
        <div
          ref={containerRef}
          data-ui="crew-surface"
          data-placement="composer"
          className="mb-2 flex w-full justify-center"
        >
          {content}
        </div>
      ) : placement === 'header' ? (
        <div
          ref={containerRef}
          data-ui="crew-surface"
          data-placement="header"
          className="mx-auto w-full max-w-[var(--chat-content-max-width)] px-4 pt-2 max-compact:px-3"
        >
          {content}
        </div>
      ) : (
        <div
          ref={containerRef}
          data-ui="crew-surface"
          data-placement="float"
          data-corner={prefs.floatCorner}
          style={prefs.floatCorner === 'top-right' ? { top: '4rem' } : { bottom: `${floatClearance}px` }}
          className={
            prefs.floatCorner === 'bottom-right'
              ? 'fixed right-4 z-30 w-[min(28rem,calc(100vw-2rem))] max-compact:right-2'
              : prefs.floatCorner === 'top-right'
                ? 'fixed right-4 z-30 w-[min(28rem,calc(100vw-2rem))] max-compact:right-2'
                : 'fixed left-4 z-30 w-[min(28rem,calc(100vw-2rem))] max-compact:left-2'
          }
        >
          {content}
        </div>
      )}

      {touchOrCompact ? (
        <Sheet open={stageSheetOpen} onOpenChange={setStageSheetOpen} side="responsive">
          {stageSheetOpen ? (
            <>
              <SheetHeader>
                <SheetTitle>Agents</SheetTitle>
                <SheetClose label="Close agents" />
              </SheetHeader>
              <SheetBody className="p-0">
                <CrewWorld
                  {...surfaceProps}
                  model={model}
                  visible={split.visible}
                  overflow={overflow}
                  onMinimize={() => setStageSheetOpen(false)}
                  inSheet
                  narrow={touchOrCompact || narrow}
                  mascotTargets={mascotTargets}
                />
              </SheetBody>
            </>
          ) : null}
        </Sheet>
      ) : null}

      {touchOrCompact ? (
        <Sheet
          open={selectedView !== null}
          onOpenChange={(open) => {
            if (!open) setSelectedId(null);
          }}
          side="responsive"
        >
          {selectedView !== null ? (
            <>
              <SheetHeader>
                <SheetTitle>{selectedView.name}</SheetTitle>
                <SheetClose label={`Close ${selectedView.name} glance card`} />
              </SheetHeader>
              <SheetBody>
                <CrewGlanceCard
                  key={selectedView.id}
                  view={selectedView}
                  motion={effectiveMotion}
                  thanks={thanksId === selectedView.id}
                  embedded
                  compact
                  connected={connected}
                  run={run.run}
                  stateCount={run.stateEntries.length}
                  onReply={handleReply}
                  onResponded={handleResponded}
                  {...(selectedViewIndex >= 0 && model.views.length > 1
                    ? {
                        pager: {
                          index: selectedViewIndex,
                          total: model.views.length,
                          onPrev: () => {
                            const previous =
                              model.views[(selectedViewIndex - 1 + model.views.length) % model.views.length];
                            if (previous !== undefined) interactions.onSelect(previous.id);
                          },
                          onNext: () => {
                            const next = model.views[(selectedViewIndex + 1) % model.views.length];
                            if (next !== undefined) interactions.onSelect(next.id);
                          },
                        },
                      }
                    : {})}
                  onOpenChat={(targetSessionId) => {
                    setSelectedId(null);
                    openChat(targetSessionId);
                  }}
                  onOpenDetails={(participantId) => openDetails(participantId)}
                />
              </SheetBody>
            </>
          ) : null}
        </Sheet>
      ) : null}
    </>
  );
}
