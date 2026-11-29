import { ArrowBendDownRight, PaperPlaneTilt, Queue, Stop } from '@phosphor-icons/react';
import { useRef, useState } from 'react';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import type { AdapterInfo, Message, Session } from '../../shared/api.ts';
import type { WireClient } from '../lib/api.ts';
import { useAdapterInfo, useSessionAdapter } from './controls/adapter-info.ts';
import { steerAvailability } from './controls/capability.ts';
import { ContextMeter } from './controls/context-meter.tsx';
import { ModeChip } from './controls/mode-control.tsx';
import { ModelChip } from './controls/model-control.tsx';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';

interface ComposerProps {
  client: WireClient;
  /** The live transcript, for the context meter. */
  messages: readonly Message[];
  sessionId: string;
  session?: Session | undefined;
  /** A turn is running: Send becomes Queue / Steer / Stop. */
  busy: boolean;
  /** Called after a prompt is accepted, so the thread can re-sync. */
  onSubmitted: () => void;
  /** Optional: an embedder that already holds the adapter declaration can pass it. */
  adapter?: AdapterInfo | undefined;
}

/** How a prompt sent while a turn is running should behave (`PromptOpts.onBusy`). */
type BusyBehaviour = 'queue' | 'steer';

/**
 * The composer card: prompt textarea + coupled Model & Permission Mode chips +
 * Send / Queue / Steer / Stop actions.
 */
export function Composer({
  client,
  messages,
  sessionId,
  session,
  busy,
  onSubmitted,
  adapter: injectedAdapter,
}: ComposerProps) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [sending, setSending] = useState<BusyBehaviour | 'send' | null>(null);
  const [stopping, setStopping] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const directAdapter = useAdapterInfo(
    client,
    injectedAdapter === undefined ? session?.adapterId : undefined,
  );
  const fallbackAdapter = useSessionAdapter(
    client,
    injectedAdapter === undefined && session === undefined ? sessionId : undefined,
  );
  const adapter =
    injectedAdapter ?? (session !== undefined ? directAdapter.adapter : fallbackAdapter.adapter);
  const adapterRefusal = session !== undefined ? directAdapter.refusal : fallbackAdapter.refusal;
  const steer = steerAvailability(adapter);

  const send = (onBusy?: BusyBehaviour): void => {
    const trimmed = text.trim();
    if (trimmed === '' || sending !== null) return;

    setSending(onBusy ?? 'send');
    setRefusal(null);

    void client
      .prompt(sessionId, { text: trimmed, ...(onBusy === undefined ? {} : { onBusy }) })
      .then((accepted) => {
        setText('');
        if (accepted.queued === true) toast.push('Queued behind current turn.', 'info');
        else if (onBusy === 'steer') toast.push('Sent into the running turn.', 'info');
        onSubmitted();
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setSending(null));
  };

  const stop = (): void => {
    if (stopping) return;
    setStopping(true);
    setRefusal(null);
    void client
      .interrupt(sessionId)
      .then(() => toast.push('Interrupt requested.', 'info'))
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setStopping(false));
  };

  const placeholder = busy
    ? 'Working — queue a follow-up, steer, or stop…'
    : 'Ask anything or run a /command…';

  const hasText = text.trim() !== '';

  return (
    <div className="shrink-0 bg-background pb-[env(safe-area-inset-bottom)]">
      <div className="mx-auto w-full max-w-[var(--chat-content-max-width)] px-4 pt-1 pb-4 max-compact:px-3 max-compact:pb-3">
        <RefusalNotice refusal={refusal ?? adapterRefusal} className="mb-2" />

        <div className="rounded-xl border border-border bg-card shadow-composer transition-colors focus-within:border-ring/60">
          <div className="px-3.5 pt-3 pb-2">
            <Textarea
              ref={textareaRef}
              variant="bare"
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  send(busy ? 'queue' : undefined);
                }
              }}
              placeholder={placeholder}
              rows={1}
              aria-label="Prompt"
              className="min-h-10 max-h-48 text-ui-lg max-compact:text-base"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 px-2.5 py-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-0.5">
              {session === undefined ? null : (
                <>
                  <ModelChip client={client} session={session} adapter={adapter} />
                  <ModeChip client={client} session={session} adapter={adapter} />
                </>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <ContextMeter messages={messages} busy={busy} />
              {busy ? (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    onClick={() => send('queue')}
                    disabled={sending !== null || !hasText}
                    title="Queue this prompt behind the running turn (Enter)"
                  >
                    <Queue size={13} aria-hidden="true" />
                    {sending === 'queue' ? 'Queueing…' : 'Queue'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => send('steer')}
                    disabled={sending !== null || !hasText || !steer.available}
                    title={steer.available ? 'Inject into the running turn' : (steer.reason ?? undefined)}
                  >
                    <ArrowBendDownRight size={13} aria-hidden="true" />
                    {sending === 'steer' ? 'Steering…' : 'Steer'}
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="xs"
                    onClick={stop}
                    disabled={stopping}
                    aria-label="Stop the running turn"
                  >
                    <Stop size={13} aria-hidden="true" />
                    {stopping ? 'Stopping…' : 'Stop'}
                  </Button>
                </>
              ) : (
                <>
                  <span className="mr-1 hidden text-ui-2xs text-muted-foreground wide:inline">
                    Enter to send
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant={hasText ? 'default' : 'secondary'}
                    onClick={() => send()}
                    disabled={sending !== null || !hasText}
                    aria-label="Send prompt"
                  >
                    <PaperPlaneTilt size={13} aria-hidden="true" />
                    {sending === 'send' ? 'Sending…' : 'Send'}
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
