import type { AdapterInfo, Message, Session } from '@dirijen/web-sdk';
import { defineSurface } from '@dirijen/web-sdk/ui';
import type { ReactNode } from 'react';
import { compactionInFlight, completeReading, contextDisplay, liveContext } from '../../lib/context-usage.ts';
import { ContextMeter } from '../../thread/controls/context-meter.tsx';
import { useThreadLoaded, useThreadMessages } from '../../thread/thread-snapshot-store.ts';
import type { ComposerToolbarSessionContext } from './types.ts';

/** How full the context window is, as the meter, the model pill and the send ring all read it. */
export function useContextReading(
  session: Session | undefined,
  explicitMessages: readonly Message[] | undefined,
  busy: boolean,
) {
  const liveMessages = useThreadMessages(session?.id, explicitMessages === undefined);
  const activeModel = session?.activeModel ?? session?.model;
  // A live reading with occupancy but no window is the post-switch state: core
  // cleared the previous model's denominator on purpose, so the transcript's
  // older usage block must not restore it.
  const effectiveMessages = explicitMessages ?? liveMessages;
  const windowInvalidated =
    session?.usage?.contextTokens !== undefined && session.usage.contextWindow === undefined;
  // A host may hand in its own messages; an empty list alone does not prove they arrived.
  const storeLoaded = useThreadLoaded(session?.id);
  const transcriptLoaded = storeLoaded || (explicitMessages?.length ?? 0) > 0;
  const view = contextDisplay(
    completeReading(
      liveContext(effectiveMessages, busy, session?.usage, {
        ...(activeModel !== undefined ? { activeModel } : {}),
        ...(windowInvalidated ? { windowInvalidated: true } : {}),
      }),
      effectiveMessages,
      transcriptLoaded,
    ),
  );
  return { view, activeModel, effectiveMessages, windowInvalidated, transcriptLoaded };
}

export const ComposerContextMeter = defineSurface('composer.contextMeter', ComposerContextMeterView);

function ComposerContextMeterView({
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
  const { view, activeModel, effectiveMessages, windowInvalidated, transcriptLoaded } = useContextReading(
    session,
    explicitMessages,
    busy,
  );
  const hasReading = view.hasPercent || view.tokensLabel !== '—' || view.hasWindow;
  if (!hasReading && !compactionInFlight(effectiveMessages) && !hasIssue && !busy) {
    return null;
  }
  return (
    <ContextMeter
      {...(session?.usage !== undefined ? { usage: session.usage } : {})}
      {...(activeModel !== undefined ? { activeModel } : {})}
      {...(windowInvalidated ? { windowInvalidated: true } : {})}
      messages={effectiveMessages}
      transcriptLoaded={transcriptLoaded}
      busy={busy}
      compact={compact}
      hasIssue={hasIssue}
      status={status}
      {...(session !== undefined && compactDetails ? { details: { client, session, adapter } } : {})}
    />
  );
}
