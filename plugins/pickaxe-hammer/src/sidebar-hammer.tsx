import { usePluginSettings } from '@dirijen/web-sdk/client/plugins/react';
import { CrackOverlay } from './crack-overlay.tsx';
import { PickaxeSprite } from './pickaxe-sprite.tsx';
import { isRunningSessionState, resolvePickaxeSettings } from './shared.ts';
import { usePickaxeSwing } from './use-pickaxe-swing.ts';

/**
 * Context the host passes to `<Slot id="sidebar.session.overlay" />`.
 *
 * The host row owns the element; the plugin only paints inside the slot. No
 * `document.querySelector`, no `MutationObserver`, and no portal into host nodes —
 * so the overlay keeps working when the sidebar is overridden.
 */
export interface SidebarSessionOverlayContext {
  readonly session?: {
    readonly id: string;
    readonly state?: string;
  };
}

export function readSidebarSessionContext(raw: unknown): SidebarSessionOverlayContext {
  return typeof raw === 'object' && raw !== null ? (raw as SidebarSessionOverlayContext) : {};
}

/** One compact hammer overlay, rendered by the host inside a single sidebar session row. */
export function SidebarRowHammer({ context }: { readonly context: SidebarSessionOverlayContext }) {
  const [rawSettings] = usePluginSettings();
  const settings = resolvePickaxeSettings(rawSettings);
  const sessionId = context.session?.id;
  const running = isRunningSessionState(context.session?.state);
  const sidebarTarget = settings.enabled && settings.hammerTarget === 'sidebar';

  const { crackStage, strikeId, phase, mending } = usePickaxeSwing({
    sessionId: sessionId ?? '',
    running: sidebarTarget && running,
    swingIntervalMs: settings.swingIntervalMs,
  });

  if (!sidebarTarget || sessionId === undefined || (!running && crackStage === 0)) return null;

  const size = settings.sidebarPickaxeSizePx;

  return (
    <div
      aria-hidden="true"
      data-slot="pickaxe-hammer-sidebar-row"
      data-session-id={sessionId}
      data-running={running ? 'true' : 'false'}
      data-crack-stage={crackStage}
      className="pointer-events-none absolute inset-0 z-(--z-sticky) overflow-hidden rounded-lg select-none"
    >
      <CrackOverlay stage={crackStage} strikeId={strikeId} mending={mending} compact />

      <div
        className="pointer-events-none absolute"
        style={{
          width: size,
          height: size,
          left: '64%',
          top: '52%',
          marginLeft: -Math.round(size * 0.5),
          marginTop: -Math.round(size * 0.45),
        }}
      >
        <PickaxeSprite size={size} phase={phase} running={running} compact />
      </div>
    </div>
  );
}
