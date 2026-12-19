import { usePluginSettings } from '@dirijen/web-sdk/client/plugins/react';
import { CrackOverlay } from './crack-overlay.tsx';
import { PickaxeSprite } from './pickaxe-sprite.tsx';
import { isSessionRunningContext, readTranscriptSlotContext, resolvePickaxeSettings } from './shared.ts';
import { usePickaxeSwing } from './use-pickaxe-swing.ts';

export function PickaxeHammerOverlay({ context }: { readonly context: unknown }) {
  const [rawSettings] = usePluginSettings();
  const settings = resolvePickaxeSettings(rawSettings);

  const slotCtx = readTranscriptSlotContext(context);
  const sessionId = slotCtx.session?.id ?? '';
  const running = settings.enabled && settings.hammerTarget === 'session' && isSessionRunningContext(slotCtx);

  const { crackStage, strikeId, phase, mending } = usePickaxeSwing({
    sessionId,
    running,
    swingIntervalMs: settings.swingIntervalMs,
  });

  if (!running && crackStage === 0) return null;

  const pickaxeSize = settings.pickaxeSizePx;
  const cappedSize = `min(${pickaxeSize}px, 38vw, 38vh)`;

  return (
    <div
      aria-hidden="true"
      data-slot="pickaxe-hammer-overlay"
      data-running={running ? 'true' : 'false'}
      data-crack-stage={crackStage}
      className="pointer-events-none absolute inset-0 z-(--z-overlay) overflow-hidden select-none"
    >
      <CrackOverlay stage={crackStage} strikeId={strikeId} mending={mending} />

      {/* Big Enchanted Diamond Pickaxe poised to slam right into the crack center */}
      <div
        className="pointer-events-none absolute left-1/2 top-[48%]"
        style={{
          width: cappedSize,
          height: cappedSize,
          marginLeft: -Math.round(pickaxeSize * 0.24),
          marginTop: -Math.round(pickaxeSize * 0.72),
        }}
      >
        <PickaxeSprite size={pickaxeSize} phase={phase} running={running} />
      </div>
    </div>
  );
}
