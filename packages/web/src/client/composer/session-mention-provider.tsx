import type { ApiCall } from '@dirijen/web-sdk/client';
import { Badge } from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { ChatCircle } from '@phosphor-icons/react';
import {
  createSessionMentionProviderLogic,
  parseSessionSearchHits,
  type SessionSearchFetcher,
  type SessionSearchHit,
} from './completion-logic.ts';
import type { CompletionProvider } from './completion-providers.tsx';

export type { SessionSearchFetcher, SessionSearchHit };

/** Legacy positional wire-call shape kept for hand-written test fakes. */
export type LegacySessionSearchCall = (
  method: string,
  path: string,
  body?: unknown,
  asText?: boolean,
) => Promise<unknown>;

/** The slice of the wire client's transport port this provider needs. */
export interface SessionSearchCall {
  readonly call?: ApiCall | LegacySessionSearchCall | undefined;
}

/**
 * `GET /api/sessions/search` through the wire client's own transport (the
 * same `call` every domain API uses), so auth/refresh handling is shared.
 * A client without `call` (gallery/tests) simply finds nothing.
 */
export function createCallSessionSearch(call: SessionSearchCall['call'] | undefined): SessionSearchFetcher {
  return async (query, opts = {}) => {
    if (call === undefined) return [];
    const params = new URLSearchParams();
    if (query !== '') params.set('q', query);
    if (opts.cwd !== undefined && opts.cwd !== '') params.set('cwd', opts.cwd);
    params.set('limit', String(opts.limit ?? 10));
    const path = `/api/sessions/search?${params.toString()}`;
    const fn = call as (...args: unknown[]) => Promise<unknown>;
    const raw = await (fn.length >= 2 ? fn('GET', path) : fn({ method: 'GET', path }));
    return parseSessionSearchHits(raw);
  };
}

export function createSessionMentionProvider(
  search: SessionSearchFetcher,
  opts?: {
    readonly onSelect?: ((hit: SessionSearchHit) => void) | undefined;
    readonly activeSession?: SessionSearchHit | undefined;
  },
): CompletionProvider<SessionSearchHit> {
  const activeSessionId = opts?.activeSession?.sessionId;
  return {
    ...createSessionMentionProviderLogic(search, opts),
    renderItem: (hit) => {
      const isNative = hit.sessionId.startsWith('native:');
      const label = hit.title?.trim() || (isNative ? hit.nativeId?.trim() : undefined) || hit.sessionId;
      const displayId = isNative ? (hit.nativeId ?? hit.sessionId) : hit.sessionId;
      const snippet = hit.snippets?.[0]?.excerpt.trim() ?? '';
      const age = formatRelativeTime(hit.updatedAt);
      const isActive = activeSessionId !== undefined && hit.sessionId === activeSessionId;
      return (
        <>
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-muted/60 text-muted-foreground">
              <ChatCircle size={14} aria-hidden="true" />
            </span>
            <span className="min-w-0">
              <span className="block max-w-56 truncate text-ui-xs font-medium text-foreground">{label}</span>
              <span className="block max-w-56 truncate type-identifier text-muted-foreground">
                {displayId}
                {snippet !== '' ? ` · ${snippet}` : ''}
              </span>
            </span>
          </span>
          <span className="flex shrink-0 flex-col items-end gap-0.5">
            <span className="flex shrink-0 items-center gap-1">
              {isActive ? (
                <Badge variant="outline" size="sm" className="shrink-0 text-primary">
                  Active
                </Badge>
              ) : null}
              {isNative ? (
                <Badge variant="outline" size="sm" className="shrink-0 text-muted-foreground">
                  native
                </Badge>
              ) : null}
              {hit.adapterId !== '' ? (
                <Badge variant="outline" size="sm" className="shrink-0">
                  {hit.adapterId}
                </Badge>
              ) : null}
            </span>
            {age !== '' ? <span className="text-ui-xs text-muted-foreground">{age}</span> : null}
          </span>
        </>
      );
    },
  };
}
