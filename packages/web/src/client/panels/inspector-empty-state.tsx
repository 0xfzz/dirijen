import { EmptyState, Overridable } from '@dirijen/web-sdk/ui';
import { Info } from '@phosphor-icons/react';
import type { ReactNode } from 'react';

/**
 * The one "no active conversation" surface for every inspector tab
 * (Archetype D): a chromeless watermark, never a card competing with the
 * content a selection would show.
 */
export function InspectorNoSessionState({
  panelId,
  hint,
  icon,
  action,
}: {
  readonly panelId: string;
  readonly hint?: string | undefined;
  readonly icon?: ReactNode | undefined;
  readonly action?: ReactNode | undefined;
}) {
  return (
    <Overridable
      id="inspector.empty.noSession"
      props={{ panelId }}
      fallback={() => (
        <div className="flex h-full items-center justify-center overflow-y-auto p-4">
          <EmptyState
            variant="watermark"
            icon={icon ?? <Info size={28} aria-hidden="true" />}
            title="No chat selected"
            {...(hint !== undefined ? { hint } : {})}
            {...(action !== undefined ? { action } : {})}
          />
        </div>
      )}
    />
  );
}
