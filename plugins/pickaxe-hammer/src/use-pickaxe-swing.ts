import { useMotionEnabled } from '@dirijen/web-sdk/ui';
import { useEffect, useRef, useState } from 'react';
import { nextCrackStage, PICKAXE_TIMING } from './shared.ts';

export type SwingPhase = 'windup' | 'strike' | 'rebound' | 'exit';

export interface PickaxeSwing {
  readonly crackStage: number;
  readonly strikeId: number;
  readonly phase: SwingPhase;
  readonly mending: boolean;
}

/**
 * Drives pickaxe swing -> impact -> rebound for a running session. Both the
 * session-pane and sidebar-row overlays share this so they crack in lockstep.
 * Respects the host animation setting and `prefers-reduced-motion: reduce` via
 * the shared `useMotionEnabled` runtime hook.
 */
export function usePickaxeSwing({
  sessionId,
  running,
  swingIntervalMs,
}: {
  readonly sessionId: string;
  readonly running: boolean;
  readonly swingIntervalMs: number;
}): PickaxeSwing {
  const motionEnabled = useMotionEnabled();
  const [crackStage, setCrackStage] = useState(0);
  const [strikeId, setStrikeId] = useState(0);
  const [phase, setPhase] = useState<SwingPhase>('windup');
  const prevSessionIdRef = useRef(sessionId);

  // A new session starts with an intact surface.
  useEffect(() => {
    if (prevSessionIdRef.current === sessionId) return;
    prevSessionIdRef.current = sessionId;
    setCrackStage(0);
    setStrikeId(0);
    setPhase('windup');
  }, [sessionId]);

  // Let the fractures close once the turn finishes.
  useEffect(() => {
    if (running || crackStage === 0) return;
    const mendTimer = setTimeout(() => {
      setCrackStage(0);
      setStrikeId(0);
    }, PICKAXE_TIMING.mendMs);
    return () => clearTimeout(mendTimer);
  }, [running, crackStage]);

  useEffect(() => {
    if (!running) {
      setPhase('exit');
      return;
    }

    if (!motionEnabled) {
      setPhase('rebound');
      return;
    }

    const windupMs = Math.max(
      PICKAXE_TIMING.minWindupMs,
      Math.round(swingIntervalMs * PICKAXE_TIMING.windupRatio),
    );
    const impactMs = Math.max(
      PICKAXE_TIMING.minImpactMs,
      Math.round(swingIntervalMs * PICKAXE_TIMING.impactRatio),
    );
    let cancelled = false;
    const pendingTimers: ReturnType<typeof setTimeout>[] = [];

    const runOneSwing = () => {
      if (cancelled) return;
      setPhase('windup');

      const strikeTimer = setTimeout(() => {
        if (cancelled) return;
        setPhase('strike');

        const impactTimer = setTimeout(() => {
          if (cancelled) return;
          setCrackStage((prev) => nextCrackStage(prev));
          setStrikeId((prev) => prev + 1);
          setPhase('rebound');
        }, impactMs);
        pendingTimers.push(impactTimer);
      }, windupMs);
      pendingTimers.push(strikeTimer);
    };

    runOneSwing();
    const loop = setInterval(runOneSwing, swingIntervalMs);

    return () => {
      cancelled = true;
      clearInterval(loop);
      for (const timer of pendingTimers) clearTimeout(timer);
    };
  }, [motionEnabled, running, swingIntervalMs]);

  return { crackStage, strikeId, phase, mending: !running && crackStage > 0 };
}
