import { useEffect, useRef, useState } from 'react';
import { PaperPlaneTilt, Stop } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import type { WireClient } from '../lib/api.ts';
import { describeError } from '../hooks/errors.ts';

interface ComposerProps {
  client: WireClient;
  sessionId: string;
  /** A turn is running: Send becomes Stop. */
  busy: boolean;
  /** Called after a prompt is accepted, so the thread can re-sync. */
  onSubmitted: () => void;
}

/**
 * The composer: send, and interrupt while a turn runs.
 *
 * Send posts `prompt` — which answers `202` when the turn *starts*, because a
 * turn may legitimately block for minutes on a human (PLAN §2 decision 3). Stop
 * calls `interrupt` on the one route that maps to it.
 *
 * Enter sends, Shift+Enter inserts a newline. Queue/Steer are W5; `onBusy` is
 * deliberately not sent here.
 */
export function Composer({ client, sessionId, busy, onSubmitted }: ComposerProps) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Switching conversations must not carry a half-typed prompt across.
  useEffect(() => {
    setText('');
    setError(null);
  }, [sessionId]);

  const send = async (): Promise<void> => {
    const trimmed = text.trim();
    if (trimmed === '' || sending) return;
    setSending(true);
    setError(null);
    try {
      await client.prompt(sessionId, { text: trimmed });
      setText('');
      onSubmitted();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setSending(false);
    }
  };

  const stop = async (): Promise<void> => {
    if (stopping) return;
    setStopping(true);
    setError(null);
    try {
      await client.interrupt(sessionId);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className="shrink-0 border-t border-border bg-background pb-[env(safe-area-inset-bottom)]">
      <div className="mx-auto w-full max-w-[var(--chat-content-max-width)] px-4 py-3 max-compact:px-3">
        {error === null ? null : (
          <div role="alert" className="mb-2 text-ui-sm text-destructive">
            {error}
          </div>
        )}
        <div className="flex items-end gap-2">
          <Textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
            placeholder={busy ? 'The agent is working — Stop, or type a follow-up' : 'Send a prompt'}
            rows={1}
            aria-label="Prompt"
            className="min-h-11 max-h-48 resize-none text-ui-xl"
          />
          {busy ? (
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                void stop();
              }}
              disabled={stopping}
              aria-label="Stop the running turn"
            >
              <Stop size={15} aria-hidden="true" />
              Stop
            </Button>
          ) : (
            <Button
              type="button"
              onClick={() => {
                void send();
              }}
              disabled={sending || text.trim() === ''}
              aria-label="Send prompt"
            >
              <PaperPlaneTilt size={15} aria-hidden="true" />
              Send
            </Button>
          )}
        </div>
        <div className="mt-1.5 text-ui-2xs text-muted-foreground">
          Enter to send · Shift+Enter for a new line
        </div>
      </div>
    </div>
  );
}