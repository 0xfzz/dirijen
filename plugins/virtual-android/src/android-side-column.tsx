import { FactList } from '@dirijen/web-sdk/ui';

export interface AndroidLogLine {
  readonly id: number;
  readonly text: string;
}

export interface AndroidSideColumnProps {
  readonly deviceName: string;
  readonly serial: string | null;
  readonly stateLabel: string;
  readonly androidVersion: string | null;
  readonly resolutionLabel: string | null;
  readonly logs: readonly AndroidLogLine[];
}

/** Body content for the template-managed Android details & logs drawer. */
export function AndroidSideColumn({
  deviceName,
  serial,
  stateLabel,
  androidVersion,
  resolutionLabel,
  logs,
}: AndroidSideColumnProps) {
  const facts = [
    { label: 'Device', value: deviceName, mono: false },
    ...(serial !== null ? [{ label: 'Serial', value: serial, copyable: true }] : []),
    ...(androidVersion !== null && androidVersion !== ''
      ? [{ label: 'Android', value: androidVersion, mono: false }]
      : []),
    ...(resolutionLabel !== null ? [{ label: 'Resolution', value: resolutionLabel, mono: false }] : []),
    { label: 'Status', value: stateLabel, mono: false },
  ];

  return (
    <div data-slot="android-side-column" className="flex min-h-0 flex-1 flex-col gap-4 p-4">
      <FactList items={facts} />

      <section className="flex min-h-0 flex-1 flex-col gap-2">
        <h3 className="type-caption font-medium text-muted-foreground">Session log</h3>
        <div
          role="log"
          className="type-code flex min-h-36 flex-1 flex-col gap-1 overflow-y-auto rounded-lg border border-border-subtle bg-surface-subtle p-3 text-muted-foreground"
        >
          {logs.length === 0 ? (
            <span>No activity yet.</span>
          ) : (
            logs.map((line) => <span key={line.id}>{line.text}</span>)
          )}
        </div>
      </section>
    </div>
  );
}
