/**
 * The zones shown while a chat is dragged over the composer: one per registered
 * drop action, so the choice is visible before release.
 */
import type { SessionDropActionSpec, SessionDropSource } from '@dirijen/web-sdk/client';
import { defineSurface } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type DragEvent, useState } from 'react';

export interface SessionDropZonesProps {
  readonly actions: readonly SessionDropActionSpec[];
  /** `null` when the drag started in another window: the chat is unknown until the drop. */
  readonly source: SessionDropSource | null;
  readonly onDropAction: (action: SessionDropActionSpec, event: DragEvent<HTMLElement>) => void;
}

const UNKNOWN_SOURCE: SessionDropSource = {
  sessionId: '',
  adapterId: '',
  title: '',
  current: false,
  archived: false,
};

export const SessionDropZones = defineSurface('composer.dropZones', SessionDropZonesView);

function SessionDropZonesView({ actions, source, onDropAction }: SessionDropZonesProps) {
  const [over, setOver] = useState<string | null>(null);
  return (
    <div
      data-ui="composer-drop-zones"
      className="absolute inset-0 z-10 flex gap-1.5 rounded-2xl bg-background p-1.5"
    >
      {actions.map((action) => {
        const named = source ?? UNKNOWN_SOURCE;
        const refusal = action.refusal?.(named) ?? null;
        return (
          // biome-ignore lint/a11y/noStaticElementInteractions: a pointer drop target; the same choices are menu items
          <div
            key={action.id}
            data-ui="composer-drop-zone"
            data-action={action.id}
            data-refused={refusal === null ? undefined : 'true'}
            onDragEnter={() => setOver(action.id)}
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = refusal === null ? 'copy' : 'none';
              setOver(action.id);
            }}
            onDrop={(event) => onDropAction(action, event)}
            className={cn(
              'flex min-w-0 flex-1 flex-col items-center justify-center rounded-xl border-2 border-dashed px-2 text-center',
              refusal === null && over === action.id
                ? 'border-foreground bg-accent'
                : 'border-muted-foreground/70',
              refusal === null ? '' : 'opacity-60',
            )}
          >
            <span className="max-w-full truncate type-label text-foreground">{action.label(named)}</span>
            <span className="max-w-full truncate type-caption text-muted-foreground">
              {refusal ?? action.hint}
            </span>
          </div>
        );
      })}
    </div>
  );
}
