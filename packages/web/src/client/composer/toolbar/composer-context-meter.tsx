import type { AdapterInfo, Message, Session } from '@dirijen/web-sdk';
import type { ReactNode } from 'react';
import { ContextMeter } from '../../thread/controls/context-meter.tsx';
import { useThreadMessages } from '../../thread/thread-snapshot-store.ts';
import type { ComposerToolbarSessionContext } from './types.ts';

export function ComposerContextMeter({
  client,
  adapter,
  session,
  messages: explicitMessages,
  busy,
  compact,
  hasIssue,
  status,
  compactDetails,
}: {
  readonly client: ComposerToolbarSessionContext['client'];
  readonly adapter: AdapterInfo | undefined;
  readonly session: Session | undefined;
  readonly messages?: readonly Message[] | undefined;
  readonly busy: boolean;
  readonly compact: boolean;
  readonly hasIssue: boolean;
  readonly status: ReactNode;
  readonly compactDetails: boolean;
}) {
  const liveMessages = useThreadMessages(session?.id, explicitMessages === undefined);
  return (
    <ContextMeter
      {...(session?.usage !== undefined ? { usage: session.usage } : {})}
      messages={explicitMessages ?? liveMessages}
      busy={busy}
      compact={compact}
      hasIssue={hasIssue}
      status={status}
      {...(session !== undefined && compactDetails ? { details: { client, session, adapter } } : {})}
    />
  );
}
