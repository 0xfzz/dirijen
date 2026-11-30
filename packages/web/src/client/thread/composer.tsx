import {
  ArrowBendDownRight,
  Command as CommandIcon,
  PaperPlaneTilt,
  Queue,
  Stop,
} from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { cn } from '@/lib/utils.ts';
import type { AdapterInfo, Command, Message, Session } from '../../shared/api.ts';
import { useSessionSync } from '../hooks/app-context.tsx';
import type { WireClient } from '../lib/api.ts';
import { deriveTitleFromText } from '../lib/format.ts';
import { useAdapterInfo } from './controls/adapter-info.ts';
import { steerAvailability } from './controls/capability.ts';
import { ContextMeter } from './controls/context-meter.tsx';
import { ModeChip } from './controls/mode-control.tsx';
import { ModelChip } from './controls/model-control.tsx';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';
import { rememberSessionTitle } from './session-title.ts';

interface ComposerProps {
  client: WireClient;
  /** The live transcript, for the context meter. */
  messages: readonly Message[];
  sessionId: string;
  session?: Session | undefined;
  /** A turn is running: Send becomes Queue / Steer / Stop. */
  busy: boolean;
  /** Optional: an embedder that already holds the adapter declaration can pass it. */
  adapter?: AdapterInfo | undefined;
}

/** How a prompt sent while a turn is running should behave (`PromptOpts.onBusy`). */
type BusyBehaviour = 'queue' | 'steer';

/**
 * The composer card: prompt textarea + `/` command autocomplete + coupled Model &
 * Permission Mode chips + Send / Queue / Steer / Stop actions.
 */
export function Composer({
  client,
  messages,
  sessionId,
  session,
  busy,
  adapter: injectedAdapter,
}: ComposerProps) {
  const toast = useToast();
  const { upsertSession } = useSessionSync();
  const [text, setText] = useState('');
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [sending, setSending] = useState<BusyBehaviour | 'send' | null>(null);
  const [stopping, setStopping] = useState(false);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const directAdapter = useAdapterInfo(
    client,
    injectedAdapter === undefined ? session?.adapterId : undefined,
  );
  const adapter = injectedAdapter ?? directAdapter.adapter;
  const adapterRefusal = directAdapter.refusal;
  const steer = steerAvailability(adapter);

  const commands = session?.commands ?? [];
  const slashQuery = useMemo(() => {
    if (!text.startsWith('/') || text.includes('\n') || /\s/.test(text)) return null;
    return text.slice(1).toLowerCase();
  }, [text]);

  const matchingCommands = useMemo(() => {
    if (slashQuery === null || commands.length === 0) return [];
    return commands
      .filter(
        (cmd) =>
          cmd.name.toLowerCase().includes(slashQuery) || cmd.description.toLowerCase().includes(slashQuery),
      )
      .slice(0, 8);
  }, [commands, slashQuery]);

  const showSlashMenu = slashQuery !== null && !menuDismissed && matchingCommands.length > 0;

  const resizeTextarea = (el: HTMLTextAreaElement | null = textareaRef.current): void => {
    if (el === null) return;
    el.style.height = 'auto';
    const next = Math.min(192, Math.max(40, el.scrollHeight));
    el.style.height = `${next}px`;
  };

  // Focus composer and size textarea when a new session's Composer mounts.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!window.matchMedia('(min-width: 768px)').matches) return;
    textareaRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    resizeTextarea(textareaRef.current);
  });

  const applyCommand = (command: Command): void => {
    const suffix = command.input ? ' ' : '';
    setText(`/${command.name}${suffix}`);
    setActiveIndex(0);
    setMenuDismissed(true);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      resizeTextarea(textareaRef.current);
    });
  };

  const send = (onBusy?: BusyBehaviour): void => {
    const trimmed = text.trim();
    if (trimmed === '' || sending !== null) return;

    setSending(onBusy ?? 'send');
    setRefusal(null);
    setMenuDismissed(false);

    // Best-effort auto-title untitled sessions from the first natural-language prompt.
    if (
      session !== undefined &&
      (session.title === undefined || session.title.trim() === '') &&
      !trimmed.startsWith('/')
    ) {
      const derived = deriveTitleFromText(trimmed, 72);
      if (derived !== null) {
        rememberSessionTitle(session.id, derived);
        void client
          .rename(session.id, { title: derived })
          .then(upsertSession)
          .catch(() => {});
      }
    }

    void client
      .prompt(sessionId, { text: trimmed, ...(onBusy === undefined ? {} : { onBusy }) })
      .then((accepted) => {
        setText('');
        if (accepted.queued === true) toast.push('Queued behind current turn.', 'info');
        else if (onBusy === 'steer') toast.push('Sent into the running turn.', 'info');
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
    : commands.length > 0
      ? 'Ask anything, or type / for commands…'
      : 'Ask anything…';

  const hasText = text.trim() !== '';

  return (
    <div className="shrink-0 bg-background pb-[env(safe-area-inset-bottom)]">
      <div className="relative mx-auto w-full max-w-[var(--chat-content-max-width)] px-4 pt-1 pb-4 max-compact:px-3 max-compact:pb-3">
        <RefusalNotice refusal={refusal ?? adapterRefusal} className="mb-2" />

        {showSlashMenu ? (
          <div
            role="listbox"
            aria-label="Slash commands"
            className="mb-2 max-h-60 overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg"
          >
            <div className="px-2 py-1 text-ui-2xs font-medium text-muted-foreground">
              Commands — Tab or Enter to fill, Esc to dismiss
            </div>
            {matchingCommands.map((command, index) => {
              const selected = index === activeIndex;
              return (
                <button
                  key={command.name}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    applyCommand(command);
                  }}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={cn(
                    'flex w-full items-baseline justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left transition-colors',
                    selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                  )}
                >
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span className="font-mono text-ui-xs font-medium text-foreground">/{command.name}</span>
                    {command.input?.hint ? (
                      <span className="truncate font-mono text-ui-2xs text-muted-foreground">
                        {command.input.hint}
                      </span>
                    ) : null}
                  </span>
                  {command.description ? (
                    <span className="min-w-0 truncate text-ui-2xs text-muted-foreground">
                      {command.description}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="rounded-xl border border-border bg-card shadow-composer transition-colors focus-within:border-ring/60">
          <div className="px-3.5 pt-3 pb-2">
            <Textarea
              ref={textareaRef}
              variant="bare"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setActiveIndex(0);
                setMenuDismissed(false);
              }}
              onKeyDown={(event) => {
                if (showSlashMenu) {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setActiveIndex((idx) => (idx + 1) % matchingCommands.length);
                    return;
                  }
                  if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setActiveIndex((idx) => (idx - 1 + matchingCommands.length) % matchingCommands.length);
                    return;
                  }
                  if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
                    const picked = matchingCommands[activeIndex];
                    if (picked !== undefined && text.trim() !== `/${picked.name}`) {
                      event.preventDefault();
                      applyCommand(picked);
                      return;
                    }
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setMenuDismissed(true);
                    return;
                  }
                }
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
              {commands.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setText((current) => (current.startsWith('/') ? current : `/${current}`));
                    setMenuDismissed(false);
                    textareaRef.current?.focus();
                  }}
                  title={`Slash commands (${commands.length})`}
                  className="h-7 gap-1 px-2 text-ui-xs font-normal text-muted-foreground hover:text-foreground"
                >
                  <CommandIcon size={12} aria-hidden="true" />
                  <span className="hidden compact:inline">Commands</span>
                </Button>
              ) : null}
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
