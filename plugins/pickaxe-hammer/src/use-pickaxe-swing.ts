import { useEffect, useRef, useState } from 'react';
import { nextCrackStage } from './shared.ts';

export type SwingPhase = 'windup' | 'strike' | 'rebound' | 'exit';

export interface PickaxeSwing {
  readonly crackStage: number;
  readonly strikeId: number;
  readonly phase: SwingPhase;
  readonly mending: boolean;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Drives pickaxe swing -> impact -> rebound for a running session. Both the
 * session-pane and sidebar-row overlays share this so they crack in lockstep.
 * Respects `prefers-reduced-motion: reduce` by halting the swing interval.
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
  const [crackStage, setCrackStage] = useState(0);
  const [strikeId, setStrikeId] = useState(0);
  const [phase, setPhase] = useState<SwingPhase>('windup');
  const [reducedMotion, setReducedMotion] = useState<boolean>(prefersReducedMotion);
  const prevSessionIdRef = useRef(sessionId);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = (): void => setReducedMotion(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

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
    }, 520);
    return () => clearTimeout(mendTimer);
  }, [running, crackStage]);

  useEffect(() => {
    if (!running) {
      setPhase('exit');
      return;
    }

    if (reducedMotion) {
      setPhase('rebound');
      return;
    }

    const windupMs = Math.max(120, Math.round(swingIntervalMs * 0.34));
    const impactMs = Math.max(85, Math.round(swingIntervalMs * 0.16));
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
  }, [running, swingIntervalMs, reducedMotion]);

  return { crackStage, strikeId, phase, mending: !running && crackStage > 0 };
}
