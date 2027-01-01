import type { Message } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { Button, Checkbox, defineSurface, Label, Select, SelectItem } from '@dirijen/web-sdk/ui';
import { ClockCounterClockwise } from '@phosphor-icons/react';
import { useEffect, useId, useMemo, useState } from 'react';
import { useAction } from './action.ts';
import { availability, firstReason, idleAvailability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { NoteLine, type Refusal, RefusalNotice, refusalOf } from './refusal.tsx';

interface TurnOption {
  turnId: string;
  label: string;
  at: number;
}

const LABEL_MAX = 60;

/** The first text the turn said, whichever role said it — enough to recognise it. */
function firstText(message: Message): string | null {
  for (const block of message.blocks) {
    if (block.type !== 'text') continue;
    const text = block.text.replace(/\s+/g, ' ').trim();
    if (text !== '') return text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX)}…` : text;
  }
  return null;
}

/**
 * The turns a rollback can aim at, newest first.
 *
 * Built from `messages()` rather than from the event stream: the transcript is
 * core's own projection and carries each message's `turnId`, so the ids offered
 * here are exactly the ids `sessions.rollback()` accepts.
 */
function turnsOf(messages: readonly Message[]): TurnOption[] {
  const found = new Map<string, TurnOption>();

  for (const message of messages) {
    if (message.turnId === undefined) continue;
    const text = firstText(message);
    const existing = found.get(message.turnId);
    if (existing === undefined) {
      found.set(message.turnId, { turnId: message.turnId, label: text ?? '(no text)', at: message.at });
    } else if (existing.label === '(no text)' && text !== null) {
      existing.label = text;
    }
  }

  return [...found.values()].sort((a, b) => b.at - a.at);
}

export const RollbackControl = defineSurface('session.rollback', RollbackControlView);

/**
 * Drop the conversation back to just BEFORE a turn (`capabilities.rollback`).
 *
 * The log keeps the removed turns — only the projection stops showing them — so
 * the confirmation is a checkbox about consequence, not a scare dialog. A turn is
 * addressed by the id core already stamped on its messages.
 *
 * When the harness does not declare `rollback` the select and button are still
 * rendered, disabled, with that declaration as the reason.
 */
function RollbackControlView({
  client,
  session,
  adapter,
  messages,
}: ControlProps<Pick<SessionApi, 'messages' | 'rollback'>> & {
  messages?: readonly Message[] | undefined;
}) {
  const gate = availability(adapter, 'rollback');
  const idle = idleAvailability(session.state);
  const blockReason = firstReason(gate, idle);
  const blocked = blockReason !== null;

  const [fetchedTurns, setFetchedTurns] = useState<TurnOption[] | undefined>(undefined);
  const [loading, setLoading] = useState(messages === undefined);
  const [loadRefusal, setLoadRefusal] = useState<Refusal | null>(null);
  const [nonce, setNonce] = useState(0);
  const [selected, setSelected] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const confirmId = useId();
  const turnSelectId = useId();
  const action = useAction();

  useEffect(() => {
    if (messages !== undefined) {
      setLoading(false);
      setLoadRefusal(null);
      return;
    }

    let live = true;
    void nonce;
    setLoading(true);
    void client
      .messages(session.id)
      .then((list) => {
        if (!live) return;
        setFetchedTurns(turnsOf(list));
        setLoadRefusal(null);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setLoadRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setLoading(false);
      });

    return () => {
      live = false;
    };
  }, [client, messages, nonce, session.id]);

  const turns = useMemo(
    () => (messages === undefined ? fetchedTurns : turnsOf(messages)),
    [fetchedTurns, messages],
  );

  // The newest turn is the useful default: "undo what just happened".
  const chosen = selected === '' ? (turns?.[0]?.turnId ?? '') : selected;
  const chosenLabel = turns?.find((turn) => turn.turnId === chosen)?.label ?? null;
  const busy = blocked || action.pending;
  const hasTurns = turns !== undefined && turns.length > 0;

  const rollback = (): void => {
    action.run(async () => {
      await client.rollback(session.id, { turnId: chosen });
      setConfirmed(false);
      setSelected('');
      if (messages === undefined) setNonce((value) => value + 1);
      return `Rolled back to just before ${chosen}. The log keeps the removed turns.`;
    });
  };

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && confirmed && chosen !== '') rollback();
      }}
      className="space-y-1.5"
    >
      <Label htmlFor={turnSelectId} className="block text-ui-sm font-medium text-foreground">
        Roll back
      </Label>

      {hasTurns ? (
        <Select
          id={turnSelectId}
          aria-label="Turn to roll back to"
          searchable
          searchPlaceholder="Search turns…"
          value={chosen}
          onValueChange={(next) => {
            setSelected(next);
            setConfirmed(false);
          }}
          disabled={busy}
        >
          {turns.map((turn) => (
            <SelectItem key={turn.turnId} value={turn.turnId}>
              {`${turn.turnId} — ${turn.label}`}
            </SelectItem>
          ))}
        </Select>
      ) : loadRefusal !== null ? (
        <div className="space-y-1.5">
          <RefusalNotice refusal={loadRefusal} />
          <Button
            type="button"
            variant="outline"
            size="xs"
            loading={loading}
            onClick={() => setNonce((value) => value + 1)}
          >
            Retry
          </Button>
        </div>
      ) : (
        <Select id={turnSelectId} aria-label="Turn to roll back to" value="" disabled>
          <SelectItem value="">{loading ? 'Reading turns…' : 'No turns yet'}</SelectItem>
        </Select>
      )}

      <div className="flex items-start gap-2 text-ui-xs text-muted-foreground">
        <Checkbox
          id={confirmId}
          checked={confirmed}
          onCheckedChange={setConfirmed}
          disabled={busy || !hasTurns}
          aria-label="Confirm the rollback"
        />
        <Label htmlFor={confirmId} className="cursor-pointer type-caption text-muted-foreground">
          {`Discard this turn and every later one from the conversation${
            chosenLabel === null ? '' : ` (“${chosenLabel}”)`
          }.`}
        </Label>
      </div>

      <Button
        type="submit"
        variant="outline"
        size="sm"
        loading={busy}
        disabled={!confirmed || chosen === ''}
        className="gap-1.5"
      >
        <ClockCounterClockwise size={14} aria-hidden="true" />
        <span>Roll back</span>
      </Button>

      {hasTurns || blocked || loading || loadRefusal !== null || turns === undefined ? null : (
        <p className="type-caption text-muted-foreground">No turns yet — there is nothing to roll back to.</p>
      )}

      <DisabledReason reason={blockReason} />
      <RefusalNotice refusal={action.refusal} />
      <NoteLine note={action.note} />
    </form>
  );
}
