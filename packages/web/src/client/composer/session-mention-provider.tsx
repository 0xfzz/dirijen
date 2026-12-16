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

/** The slice of the wire client's transport port this provider needs. */
export interface SessionSearchCall {
  call<T>(method: string, path: string, body?: unknown, asText?: boolean): Promise<T>;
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
    const raw = await call('GET', `/api/sessions/search?${params.toString()}`);
    return parseSessionSearchHits(raw);
  };
}

export function createSessionMentionProvider(
  search: SessionSearchFetcher,
  opts?: { readonly onSelect?: ((hit: SessionSearchHit) => void) | undefined },
): CompletionProvider<SessionSearchHit> {
  return {
    ...createSessionMentionProviderLogic(search, opts),
    renderItem: (hit) => {
      const label = hit.title?.trim() || hit.sessionId;
      const snippet = hit.snippets?.[0]?.excerpt.trim() ?? '';
      const age = formatRelativeTime(hit.updatedAt);
      return (
        <>
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/50 bg-muted/60 text-muted-foreground">
              <ChatCircle size={14} aria-hidden="true" />
            </span>
            <span className="min-w-0">
              <span className="block max-w-56 truncate text-ui-xs font-medium text-foreground">{label}</span>
              <span className="block max-w-56 truncate font-mono text-ui-2xs text-muted-foreground">
                {hit.sessionId}
                {snippet !== '' ? ` · ${snippet}` : ''}
              </span>
            </span>
          </span>
          <span className="flex shrink-0 flex-col items-end gap-0.5">
            {hit.adapterId !== '' ? (
              <Badge variant="outline" size="sm" className="shrink-0">
                {hit.adapterId}
              </Badge>
            ) : null}
            {age !== '' ? <span className="text-ui-2xs text-muted-foreground">{age}</span> : null}
          </span>
        </>
      );
    },
  };
}
