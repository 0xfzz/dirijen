import { Separator } from '@/components/ui/separator.tsx';
import type { Session } from '../../../shared/api.ts';
import type { WireClient } from '../../lib/api.ts';
import { useAdapterInfo } from './adapter-info.ts';
import { CommandsList } from './commands-list.tsx';
import { ConfigControl } from './config-control.tsx';
import type { ControlProps } from './control-props.ts';
import { ControlSection } from './control-section.tsx';
import { ExportControl } from './export-control.tsx';
import { ModeControl } from './mode-control.tsx';
import { ModelControl } from './model-control.tsx';
import { NativeImportControl } from './native-import.tsx';
import { OperationsControl } from './operations-control.tsx';
import { RefusalNotice } from './refusal.tsx';
import { RollbackControl } from './rollback-control.tsx';
import { SessionActions } from './session-actions.tsx';

/**
 * Everything this conversation can be told to do, in one column.
 *
 * The controls take the adapter's declaration as a prop (`adapter`), so a leaf
 * can be rendered and asserted without a server; this body is the composition.
 */
export function SessionControlsBody({ client, session, adapter }: ControlProps) {
  return (
    <div className="space-y-4">
      <ControlSection title="Model & permission mode">
        <div className="space-y-3">
          <ModelControl client={client} session={session} adapter={adapter} />
          <ModeControl client={client} session={session} adapter={adapter} />
        </div>
      </ControlSection>

      <Separator />

      <ControlSection title="Harness configuration">
        <ConfigControl client={client} session={session} adapter={adapter} />
      </ControlSection>

      <Separator />

      <ControlSection title="Conversation">
        <div className="space-y-3">
          <SessionActions client={client} session={session} adapter={adapter} />
          <RollbackControl client={client} session={session} adapter={adapter} />
        </div>
      </ControlSection>

      <Separator />

      <ControlSection title="Harness integration">
        <div className="space-y-3">
          <CommandsList client={client} session={session} adapter={adapter} />
          <OperationsControl client={client} session={session} adapter={adapter} />
          <NativeImportControl client={client} session={session} adapter={adapter} />
        </div>
      </ControlSection>

      <Separator />

      <ControlSection title="Export">
        <ExportControl client={client} session={session} adapter={adapter} />
      </ControlSection>
    </div>
  );
}

/**
 * The controls, with the harness declaration read once.
 *
 * `GET /api/adapters/:id` reports what the harness can do; every control below
 * is gated on that declaration and shows its absence rather than hiding.
 */
export function SessionControls({ client, session }: { client: WireClient; session: Session }) {
  const { adapter, loading, refusal } = useAdapterInfo(client, session.adapterId);

  return (
    <div className="space-y-3">
      {loading && adapter === undefined ? (
        <p className="text-ui-2xs text-muted-foreground">Reading what this harness declares…</p>
      ) : null}
      {refusal === null ? null : <RefusalNotice refusal={refusal} />}
      <SessionControlsBody client={client} session={session} adapter={adapter} />
    </div>
  );
}
