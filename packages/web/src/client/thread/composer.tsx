import { useEffect, useRef, useState } from 'react';
import { ArrowBendDownRight, PaperPlaneTilt, Queue, Stop } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import type { AdapterInfo } from '../../shared/api.ts';
import type { WireClient } from '../lib/api.ts';
import { useSessionAdapter } from './controls/adapter-info.ts';
import { steerAvailability } from './controls/capability.ts';
import { DisabledReason } from './controls/control-section.tsx';
import { NoteLine, RefusalNotice, refusalOf, type Refusal } from './controls/refusal.tsx';

interface ComposerProps {
  client: WireClient;
  sessionId: string;
  /** A turn is running: Send becomes Queue / Steer / Stop. */
  busy: boolean;
  /** Called after a prompt is accepted, so the thread can re-sync. */
  onSubmitted: () => void;
  /**
   * Optional: an embedder that already holds the adapter declaration can pass it
   * and skip the lookup. `ThreadPane` does not, so the composer asks the wire.
   */
  adapter?: AdapterInfo | undefined;
}

/** How a prompt sent while a turn is running should behave (`PromptOpts.onBusy`). */
type BusyBehaviour = 'queue' | 'steer';

/**
 * The composer: send, interrupt while a turn runs, and — when the session is
 * busy — Queue, with Steer offered only for a long-lived harness.
 *
 * `prompt` answers `202` when the turn *starts* (PLAN §2 decision 3), so a send
 * returns as soon as the turn is running and its progress arrives on the stream.
 *
 * **Which behaviour applies is visible before the click**: the buttons name it
 * ("Queue — runs after this turn"; "Steer — injects into this turn") and the
 * hint line repeats what Enter will do. `onBusy` is only ever sent with the
 * value of the button that was pressed; an idle send sends no `onBusy` at all,
 * because there is nothing to be busy behind.
 *
 * Steer is gated on `adapter.session.longLived`, which core derives from the
 * adapter implementing `openSession` — a process-per-turn harness has no running
 * turn to steer into. PLAN §11 open question 2 records the honest limit of that
 * flag: it cannot distinguish "can steer" from "can queue and switch live", so a
 * long-lived harness may still refuse a steer, and when it does the refusal is
 * core's own `code` + `hint` (never a mapping of our invention).
 */
export function Composer({ client, sessionId, busy, onSubmitted, adapter: injectedAdapter }: ComposerProps) {
  const [text, setText] = useState('');
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [sending, setSending] = useState<BusyBehaviour | 'send' | null>(null);
  const [stopping, setStopping] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const fetched = useSessionAdapter(client, sessionId);
  const adapter = injectedAdapter ?? fetched.adapter;
  const steer = steerAvailability(adapter);

  // Switching conversations must not carry a half-typed prompt across. `sessionId`
  // is the trigger, not a value the body reads — the same idiom the other hooks use.
  useEffect(() => {
    setText('');
    setRefusal(null);
    setNote(null);
  }, [sessionId]);

  const send = (onBusy?: BusyBehaviour): void => {
    const trimmed = text.trim();
    if (trimmed === '' || sending !== null) return;

    setSending(onBusy ?? 'send');
    setRefusal(null);
    setNote(null);

    void client
      .prompt(sessionId, { text: trimmed, ...(onBusy === undefined ? {} : { onBusy }) })
      .then((accepted) => {
        setText('');
        if (accepted.queued === true) setNote('Queued — it runs when the current turn ends.');
        else if (onBusy === 'steer') setNote('Sent into the running turn.');
        else setNote('Turn started.');
        onSubmitted();
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setSending(null));
  };

  const stop = (): void => {
    if (stopping) return;
    setStopping(true);
    setRefusal(null);
    setNote(null);
    void client
      .interrupt(sessionId)
      .then(() => setNote('Interrupt requested — the harness is unwinding the turn.'))
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setStopping(false));
  };

  const placeholder = busy
    ? 'The agent is working — Queue a follow-up, Steer into this turn, or Stop'
    : 'Send a prompt';

  return (
    <div className="shrink-0 border-t border-border bg-background pb-[env(safe-area-inset-bottom)]">
      <div className="mx-auto w-full max-w-[var(--chat-content-max-width)] px-4 py-3 max-compact:px-3">
        <RefusalNotice refusal={refusal ?? fetched.refusal} className="mb-2" />
        <NoteLine note={note} className="mb-2" />

        <div className="flex items-end gap-2">
          <Textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                // Enter repeats the primary behaviour for the current state:
                // an ordinary turn when idle, a Queue when a turn is running.
                send(busy ? 'queue' : undefined);
              }
            }}
            placeholder={placeholder}
            rows={1}
            aria-label="Prompt"
            className="min-h-11 max-h-48 resize-none text-ui-xl"
          />
          {busy ? (
            <Button
              type="button"
              variant="destructive"
              onClick={stop}
              disabled={stopping}
              aria-label="Stop the running turn"
            >
              <Stop size={15} aria-hidden="true" />
              {stopping ? 'Stopping…' : 'Stop'}
            </Button>
          ) : (
            <Button
              type="button"
              onClick={() => send()}
              disabled={sending !== null || text.trim() === ''}
              aria-label="Send prompt"
            >
              <PaperPlaneTilt size={15} aria-hidden="true" />
              {sending === 'send' ? 'Sending…' : 'Send'}
            </Button>
          )}
        </div>

        {busy ? (
          <div className="mt-2 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => send('queue')}
                disabled={sending !== null || text.trim() === ''}
                title="Queue this text behind the running turn"
              >
                <Queue size={14} aria-hidden="true" />
                {sending === 'queue' ? 'Queueing…' : 'Queue'}
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => send('steer')}
                disabled={sending !== null || text.trim() === '' || !steer.available}
                title={
                  steer.available
                    ? 'Send this text into the running turn'
                    : 'This harness has no long-lived session, so there is nothing to steer into'
                }
              >
                <ArrowBendDownRight size={14} aria-hidden="true" />
                {sending === 'steer' ? 'Steering…' : 'Steer'}
              </Button>
            </div>

            <p className="text-ui-2xs text-muted-foreground">
              Queue runs after this turn · Steer injects into it. Enter queues.
            </p>

            <DisabledReason reason={steer.reason} />
          </div>
        ) : (
          <div className="mt-1.5 text-ui-2xs text-muted-foreground">
            Enter to send · Shift+Enter for a new line. When a turn is running, Enter queues behind it.
          </div>
        )}
      </div>
    </div>
  );
}