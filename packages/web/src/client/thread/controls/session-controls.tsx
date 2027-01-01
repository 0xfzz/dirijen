import type { Message, Session } from '@dirijen/web-sdk';
import type { AdapterApi, SessionApi } from '@dirijen/web-sdk/client';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  defineSurface,
  Separator,
} from '@dirijen/web-sdk/ui';
import { CaretRight } from '@phosphor-icons/react';
import { lazy, type ReactNode, Suspense, useState } from 'react';
import { useAdapterInfo } from './adapter-info.ts';
import { availability } from './capability.ts';
import { ConfigControl } from './config-control.tsx';
import type { ControlProps } from './control-props.ts';
import { ControlSection } from './control-section.tsx';
import { OperationsControl } from './operations-control.tsx';
import { RefusalNotice } from './refusal.tsx';

// Recovery is one of many inspector sections; its chunk loads with the inspector, not at boot.
const LazyRollbackControl = lazy(() =>
  import('./rollback-control.tsx').then((mod) => ({ default: mod.RollbackControl })),
);

export type SessionControlsBodyClient = Pick<
  SessionApi,
  'setConfig' | 'shell' | 'stopTask' | 'messages' | 'rollback'
>;

export type SessionControlsClient = SessionControlsBodyClient & Pick<AdapterApi, 'adapter'>;

export const SessionControlsBody = defineSurface('session.controlsBody', SessionControlsBodyView);

/**
 * Advanced per-session harness tools (shown inside the Inspector's Tools tab).
 * Supported capabilities render directly; unsupported ones collapse neatly so
 * users can still inspect what the harness does not declare without noise.
 */
function SessionControlsBodyView({
  client,
  session,
  adapter,
  messages,
}: ControlProps<SessionControlsBodyClient> & { messages?: readonly Message[] | undefined }) {
  const [showUnsupported, setShowUnsupported] = useState(false);

  const sections: Array<{ key: string; title: string; supported: boolean; node: ReactNode }> = [
    {
      key: 'config',
      title: 'Configuration',
      supported: adapter === undefined || availability(adapter, 'config').available,
      node: <ConfigControl client={client} session={session} adapter={adapter} />,
    },
    {
      key: 'operations',
      title: 'Shell & Tasks',
      supported:
        adapter === undefined ||
        availability(adapter, 'shell').available ||
        availability(adapter, 'tasks').available,
      node: <OperationsControl client={client} session={session} adapter={adapter} />,
    },
    {
      key: 'rollback',
      title: 'Recovery',
      supported: adapter === undefined || availability(adapter, 'rollback').available,
      node: (
        <Suspense fallback={null}>
          <LazyRollbackControl client={client} session={session} adapter={adapter} messages={messages} />
        </Suspense>
      ),
    },
  ];

  const supported = sections.filter((section) => section.supported);
  const unsupported = sections.filter((section) => !section.supported);

  return (
    <div className="space-y-4">
      {supported.map((section, index) => (
        <div key={section.key} className="space-y-4">
          {index > 0 ? <Separator /> : null}
          <ControlSection title={section.title}>{section.node}</ControlSection>
        </div>
      ))}

      {unsupported.length > 0 ? (
        <Collapsible
          open={showUnsupported}
          onOpenChange={setShowUnsupported}
          className="rounded-lg border border-border bg-muted/20"
        >
          <CollapsibleTrigger className="group/unsupported flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-ui-xs font-medium text-muted-foreground hover:text-foreground">
            <span>Not declared by this harness ({unsupported.length})</span>
            <CaretRight
              size={12}
              className="shrink-0 transition-transform group-data-[state=open]/unsupported:rotate-90"
              aria-hidden="true"
            />
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-4 border-t border-border p-3">
            {unsupported.map((section, index) => (
              <div key={section.key} className="space-y-4">
                {index > 0 ? <Separator /> : null}
                <ControlSection title={section.title}>{section.node}</ControlSection>
              </div>
            ))}
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}

export const SessionControls = defineSurface('session.controls', SessionControlsView);

/**
 * The controls, with the harness declaration read once.
 */
function SessionControlsView({
  client,
  session,
  messages,
}: {
  client: SessionControlsClient;
  session: Session;
  messages?: readonly Message[] | undefined;
}) {
  const { adapter, loading, refusal } = useAdapterInfo(client, session.adapterId);

  return (
    <div className="space-y-3">
      {loading && adapter === undefined ? (
        <p className="type-caption text-muted-foreground">Reading harness capabilities…</p>
      ) : null}
      {refusal === null ? null : <RefusalNotice refusal={refusal} />}
      <SessionControlsBody client={client} session={session} adapter={adapter} messages={messages} />
    </div>
  );
}
