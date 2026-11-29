import { Separator } from '@/components/ui/separator.tsx';
import type { Session } from '../../../shared/api.ts';
import type { WireClient } from '../../lib/api.ts';
import { useAdapterInfo } from './adapter-info.ts';
import { ConfigControl } from './config-control.tsx';
import type { ControlProps } from './control-props.ts';
import { ControlSection } from './control-section.tsx';
import { NativeImportControl } from './native-import.tsx';
import { OperationsControl } from './operations-control.tsx';
import { RefusalNotice } from './refusal.tsx';
import { RollbackControl } from './rollback-control.tsx';

/**
 * Advanced per-session harness tools (shown inside the Inspector's Tools tab).
 *
 * Model & permission mode live in the composer; conversation actions & export
 * live in the header menu; global policy lives in PolicyDialog.
 */
export function SessionControlsBody({ client, session, adapter }: ControlProps) {
  return (
    <div className="space-y-4">
      <ControlSection title="Configuration">
        <ConfigControl client={client} session={session} adapter={adapter} />
      </ControlSection>

      <Separator />

      <ControlSection title="Shell & Tasks">
        <OperationsControl client={client} session={session} adapter={adapter} />
      </ControlSection>

      <Separator />

      <ControlSection title="Recovery & Import">
        <div className="space-y-4">
          <RollbackControl client={client} session={session} adapter={adapter} />
          <NativeImportControl client={client} session={session} adapter={adapter} />
        </div>
      </ControlSection>
    </div>
  );
}

/**
 * The controls, with the harness declaration read once.
 */
export function SessionControls({ client, session }: { client: WireClient; session: Session }) {
  const { adapter, loading, refusal } = useAdapterInfo(client, session.adapterId);

  return (
    <div className="space-y-3">
      {loading && adapter === undefined ? (
        <p className="text-ui-xs text-muted-foreground">Reading harness capabilities…</p>
      ) : null}
      {refusal === null ? null : <RefusalNotice refusal={refusal} />}
      <SessionControlsBody client={client} session={session} adapter={adapter} />
    </div>
  );
}
