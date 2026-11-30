import { ArrowDown, Robot } from '@phosphor-icons/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import type { Message } from '../../shared/api.ts';
import { BlockView } from '../transcript/block-view.tsx';

interface TranscriptViewProps {
  messages: readonly Message[];
  loading: boolean;
  hasOlder?: boolean | undefined;
  loadingOlder?: boolean | undefined;
  onLoadOlder?: (() => void) | undefined;
}

/** Distance from the bottom, in px, that still counts as "pinned". */
const PIN_THRESHOLD = 48;

function MessageRow({ message }: { message: Message }) {
  const isUser = message.role === 'user';
  const isSubagent = message.agentId !== undefined;

  return (
    <div
      data-role={message.role}
      data-agent-id={message.agentId ?? undefined}
      className={isUser ? 'flex justify-end' : 'flex justify-start'}
    >
      <div
        className={[
          'min-w-0',
          // The reading column: assistant text spans the capped width, a user
          // bubble is a bubble. Both live inside the same 800px column.
          isUser ? 'max-w-[85%]' : 'w-full',
          isSubagent ? 'border-l-2 border-border pl-3' : '',
        ].join(' ')}
      >
        {isSubagent ? (
          <div className="mb-1 flex items-center gap-1.5 text-ui-2xs text-muted-foreground">
            <Robot size={11} aria-hidden="true" />
            <span className="truncate font-mono">{message.agentId}</span>
            <Badge variant="outline">subagent</Badge>
          </div>
        ) : null}
        <div
          className={
            isUser
              ? 'space-y-2 rounded-2xl bg-secondary px-4 py-2.5 text-secondary-foreground'
              : 'space-y-2.5'
          }
        >
          {message.blocks.length === 0 ? (
            <div className="text-ui-sm text-muted-foreground">(empty message)</div>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: a Block carries no stable id; its position inside the message IS its identity, and blocks only ever append
            message.blocks.map((block, index) => <BlockView key={index} block={block} />)
          )}
        </div>
        {message.model === undefined || isUser ? null : (
          <div className="mt-1.5 font-mono text-ui-2xs text-subtle-foreground">{message.model}</div>
        )}
      </div>
    </div>
  );
}

/**
 * The scrolling thread.
 *
 * Stays pinned to the bottom while the user is there, and offers a jump-to-latest
 * button the moment they scroll up — so streaming text never yanks the view away
 * from something they are reading.
 */
export function TranscriptView({
  messages,
  loading,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
}: TranscriptViewProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [pinned, setPinned] = useState(true);

  const scrollToBottom = useCallback((): void => {
    const node = scrollerRef.current;
    if (node === null) return;
    node.scrollTop = node.scrollHeight;
  }, []);

  const onScroll = useCallback((): void => {
    const node = scrollerRef.current;
    if (node === null) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    const next = distance <= PIN_THRESHOLD;
    pinnedRef.current = next;
    setPinned(next);
  }, []);

  // Re-pin after new content only when the user has not scrolled away.
  useLayoutEffect(() => {
    void messages;
    if (pinned) scrollToBottom();
  }, [messages, pinned, scrollToBottom]);

  // Keep pinned when async blocks (e.g. inline attention cards) resize in place.
  useEffect(() => {
    const inner = innerRef.current;
    if (inner === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) scrollToBottom();
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [scrollToBottom]);

  // The first paint of a loaded thread should start at the bottom.
  useEffect(() => {
    if (!loading) scrollToBottom();
  }, [loading, scrollToBottom]);

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollerRef}
        onScroll={onScroll}
        data-slot="transcript"
        className="h-full overflow-y-auto overscroll-contain"
      >
        <div
          ref={innerRef}
          className="mx-auto w-full max-w-[var(--chat-content-max-width)] space-y-6 px-4 py-6 max-compact:px-3"
        >
          {hasOlder ? (
            <div className="flex justify-center">
              <Button type="button" variant="ghost" size="sm" onClick={onLoadOlder} disabled={loadingOlder}>
                {loadingOlder ? 'Loading earlier messages…' : 'Load earlier messages'}
              </Button>
            </div>
          ) : null}
          {loading && messages.length === 0 ? (
            <div className="py-8 text-center text-ui-sm text-muted-foreground">Loading conversation…</div>
          ) : messages.length === 0 ? (
            <div className="py-12 text-center text-ui-sm text-muted-foreground">
              No messages yet. Send a prompt below to get started.
            </div>
          ) : (
            messages.map((message) => <MessageRow key={message.id} message={message} />)
          )}
        </div>
      </div>
      {pinned ? null : (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <Button
            type="button"
            size="sm"
            variant="outline"
            shape="pill"
            className="pointer-events-auto shadow-raised"
            onClick={() => {
              pinnedRef.current = true;
              setPinned(true);
              scrollToBottom();
            }}
          >
            <ArrowDown size={13} aria-hidden="true" />
            Jump to latest
          </Button>
        </div>
      )}
    </div>
  );
}
