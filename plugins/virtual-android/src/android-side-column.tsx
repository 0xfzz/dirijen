import { Button } from '@dirijen/web-sdk/ui';
import { Camera, Power } from '@phosphor-icons/react';

export interface AndroidLogLine {
  readonly id: number;
  readonly text: string;
}

export interface AndroidSideColumnProps {
  readonly deviceTitle: string;
  readonly deviceDetail: string;
  readonly running: boolean;
  readonly busy: boolean;
  readonly annotationBusy: boolean;
  readonly logs: readonly AndroidLogLine[];
  readonly onPower: () => void;
  readonly onAnnotate: () => void;
}

/** Page-only column: device facts, a session log, and the annotate entry point. */
export function AndroidSideColumn({
  deviceTitle,
  deviceDetail,
  running,
  busy,
  annotationBusy,
  logs,
  onPower,
  onAnnotate,
}: AndroidSideColumnProps) {
  return (
    <aside
      aria-label="Device details"
      data-slot="android-side-column"
      className="flex w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l border-border-subtle p-4"
    >
      <section className="flex flex-col gap-2 rounded-xl border border-border-subtle bg-surface-subtle p-3">
        <h2 className="type-label text-foreground">Device &amp; Power</h2>
        <p className="type-caption text-foreground">{deviceTitle}</p>
        <p className="type-caption text-muted-foreground">{deviceDetail}</p>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="self-start"
          disabled={!running || busy}
          onClick={onPower}
        >
          <Power size={13} aria-hidden="true" />
          Power button
        </Button>
      </section>

      <section className="flex min-h-0 flex-col gap-2">
        <h2 className="type-label text-foreground">Logs</h2>
        <div
          role="log"
          className="type-code flex h-48 flex-col gap-0.5 overflow-y-auto rounded-xl bg-surface-subtle p-3 text-muted-foreground"
        >
          {logs.length === 0 ? (
            <span>No activity yet.</span>
          ) : (
            logs.map((line) => <span key={line.id}>{line.text}</span>)
          )}
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="type-label text-foreground">Annotations</h2>
        <p className="type-caption text-muted-foreground">
          Capture a frame with Annotate to send UI feedback directly to chat.
        </p>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="self-start"
          disabled={!running || busy || annotationBusy}
          onClick={onAnnotate}
        >
          <Camera size={13} aria-hidden="true" />
          Annotate frame
        </Button>
      </section>
    </aside>
  );
}
