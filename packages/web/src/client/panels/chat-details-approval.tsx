import type { AdapterInfo, Session } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { defineSurface, OptionListItem, SegmentedControl } from '@dirijen/web-sdk/ui';
import { useSessionSync } from '../hooks/app-context.tsx';
import { useAction } from '../thread/controls/action.ts';
import { availability } from '../thread/controls/capability.ts';
import { RefusalNotice } from '../thread/controls/refusal.tsx';
import { CHAT_DETAILS_SECTION, InspectorDisclosure } from './inspector-disclosure.tsx';

interface ApprovalSectionProps {
  readonly client: Pick<SessionApi, 'setMode'>;
  readonly session: Session;
  readonly adapter: AdapterInfo | undefined;
}

/** The declared modes and how to switch between them. */
function useApprovalModes({ client, session, adapter }: ApprovalSectionProps) {
  const { upsertSession } = useSessionSync();
  const action = useAction();
  const modes =
    session.availableModes.length > 0 ? session.availableModes : (adapter?.permissions.modes ?? []);
  const gate = availability(adapter, 'modes');
  const current = session.permissionMode ?? undefined;

  const choose = (id: string): void => {
    if (id === current) return;
    action.run(async () => {
      const updated = await client.setMode(session.id, { permissionMode: id });
      upsertSession(updated);
      return `Permission mode set to ${id}.`;
    });
  };

  return {
    modes,
    gate,
    current,
    choose,
    disabled: !gate.available || action.pending,
    refusal: action.refusal,
  };
}

export const ApprovalRows = defineSurface('inspector.chatDetails.approvalRows', ApprovalRowsView);

/** Phone form: one readable row per mode, with what it allows. */
function ApprovalRowsView(props: ApprovalSectionProps) {
  const { modes, gate, current, choose, disabled, refusal } = useApprovalModes(props);
  return (
    <div className="flex flex-col gap-0.5">
      {modes.map((mode) => (
        <OptionListItem
          key={mode.id}
          label={mode.name ?? mode.id}
          description={mode.detail}
          selected={current === mode.id}
          disabled={disabled}
          onClick={() => choose(mode.id)}
        />
      ))}
      {gate.available ? null : <p className="type-caption text-muted-foreground">{gate.reason}</p>}
      <RefusalNotice refusal={refusal} />
    </div>
  );
}

export const ApprovalSection = defineSurface('inspector.chatDetails.approval', ApprovalSectionView);

/**
 * "Safety · <current mode>" over one pill per mode the harness declared
 * (learned on the session, else the adapter's declaration). Picking one calls
 * the same `setMode` the mode dialog uses. Renders nothing when the harness
 * declares no modes, so the header never names a choice that does not exist.
 */
function ApprovalSectionView(props: ApprovalSectionProps) {
  const { modes, gate, current, choose, disabled, refusal } = useApprovalModes(props);
  if (modes.length === 0) return null;
  const currentName = modes.find((mode) => mode.id === current)?.name ?? current;

  return (
    <section className={CHAT_DETAILS_SECTION} data-ui="chat-details-safety">
      <InspectorDisclosure title={currentName === undefined ? 'Safety' : `Safety · ${currentName}`}>
        <SegmentedControl
          aria-label="Approval mode"
          fullWidth
          size="xs"
          value={current}
          disabled={disabled}
          onValueChange={choose}
          options={modes.map((mode) => ({ value: mode.id, label: mode.name ?? mode.id }))}
        />
        {gate.available ? null : <p className="type-caption text-muted-foreground">{gate.reason}</p>}
        <RefusalNotice refusal={refusal} />
      </InspectorDisclosure>
    </section>
  );
}
