import { usePluginSettings } from '@dirijen/web-sdk/client/plugins/react';
import { Hammer } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { CrackOverlay } from './crack-overlay.tsx';
import {
  isSessionRunningContext,
  nextCrackStage,
  PICKAXE_ASSET_URL,
  readTranscriptSlotContext,
  resolvePickaxeSettings,
} from './shared.ts';

type SwingPhase = 'windup' | 'strike' | 'rebound' | 'exit';

export function PickaxeHammerOverlay({ context }: { readonly context: unknown }) {
  const [rawSettings] = usePluginSettings();
  const settings = resolvePickaxeSettings(rawSettings);

  const slotCtx = readTranscriptSlotContext(context);
  const sessionId = slotCtx.session?.id ?? '';
  const running = settings.enabled && isSessionRunningContext(slotCtx);

  const [crackStage, setCrackStage] = useState(0);
  const [strikeId, setStrikeId] = useState(0);
  const [phase, setPhase] = useState<SwingPhase>('windup');
  const [assetError, setAssetError] = useState(false);

  const prevSessionIdRef = useRef(sessionId);

  // Reset immediately when switching between open sessions.
  useEffect(() => {
    if (prevSessionIdRef.current !== sessionId) {
      prevSessionIdRef.current = sessionId;
      setCrackStage(0);
      setStrikeId(0);
      setPhase('windup');
    }
  }, [sessionId]);

  // Smoothly fade cracks out when a running session finishes.
  useEffect(() => {
    if (running || crackStage === 0) return;
    const mendTimer = setTimeout(() => {
      setCrackStage(0);
      setStrikeId(0);
    }, 520);
    return () => clearTimeout(mendTimer);
  }, [running, crackStage]);

  // Drive pickaxe swing -> impact -> rebound loop for as long as the session stays running.
  useEffect(() => {
    if (!running) {
      setPhase('exit');
      return;
    }

    const windupMs = Math.max(120, Math.round(settings.swingIntervalMs * 0.34));
    const impactMs = Math.max(85, Math.round(settings.swingIntervalMs * 0.16));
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
    const loop = setInterval(runOneSwing, settings.swingIntervalMs);

    return () => {
      cancelled = true;
      clearInterval(loop);
      for (const timer of pendingTimers) clearTimeout(timer);
    };
  }, [running, settings.swingIntervalMs]);

  const mending = !running && crackStage > 0;
  if (!running && crackStage === 0) return null;

  const pickaxeSize = settings.pickaxeSizePx;

  return (
    <div
      aria-hidden="true"
      data-slot="pickaxe-hammer-overlay"
      data-running={running ? 'true' : 'false'}
      data-crack-stage={crackStage}
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden select-none"
    >
      <CrackOverlay stage={crackStage} strikeId={strikeId} mending={mending} />

      {/* Big Enchanted Diamond Pickaxe poised to slam right into the crack center */}
      <div
        className="pointer-events-none absolute left-1/2 top-[48%]"
        style={{
          width: pickaxeSize,
          height: pickaxeSize,
          marginLeft: -Math.round(pickaxeSize * 0.24),
          marginTop: -Math.round(pickaxeSize * 0.72),
        }}
      >
        <div
          data-slot="pickaxe-arm"
          data-phase={phase}
          className={`pickaxe-arm h-full w-full ${running ? 'opacity-100' : 'opacity-0'}`}
        >
          {assetError ? (
            <div className="flex h-full w-full items-center justify-center text-brand">
              <Hammer size={Math.round(pickaxeSize * 0.6)} weight="duotone" />
            </div>
          ) : (
            <img
              src={PICKAXE_ASSET_URL}
              alt=""
              draggable={false}
              onError={() => setAssetError(true)}
              className="pickaxe-sprite h-full w-full object-contain"
            />
          )}
        </div>
      </div>
    </div>
  );
}
