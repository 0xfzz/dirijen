/**
 * Pure chronological native-transcript loader used by recall. The Node/path
 * wrapper (`native-loader.ts`) owns artifact path construction; this module
 * owns adapter lookup, pagination, cursor stop, and fail-open error handling.
 */
import type { AdapterCtx, AgentAdapter, Message, Session } from '@dirijen/protocol';
import { RUNTIME_DEFAULTS } from '../../defaults.ts';
import { withoutInjectedContext } from './injected-context.ts';

export interface NativeHistoryCoreDeps {
  readonly log: AdapterCtx['log'];
  readonly getAdapter: (adapterId: string) => AgentAdapter;
  readonly env?: Record<string, string>;
  readonly artifactDir?: string;
  /** Maximum pages fetched from one native transcript; defaults to RUNTIME_DEFAULTS. */
  readonly maxPages?: number;
  /** Requested page size; defaults to RUNTIME_DEFAULTS. */
  readonly pageLimit?: number;
}

export async function loadNativeHistory(
  session: Session,
  deps: NativeHistoryCoreDeps,
): Promise<Message[] | undefined> {
  if (!session.nativeId) return undefined;
  let adapter: AgentAdapter;
  try {
    adapter = deps.getAdapter(session.adapterId);
  } catch {
    return undefined;
  }
  if (!adapter.readNativeHistory) return undefined;
  try {
    const all: Message[] = [];
    let cursor: string | undefined;
    const maxPages = deps.maxPages ?? RUNTIME_DEFAULTS.recall.nativeHistoryMaxPages;
    const pageLimit = deps.pageLimit ?? RUNTIME_DEFAULTS.recall.nativeHistoryPageLimit;
    for (let page = 0; page < maxPages; page += 1) {
      const result = await adapter.readNativeHistory({
        nativeId: session.nativeId,
        cwd: session.cwd,
        ...(deps.env !== undefined ? { env: deps.env } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
        limit: pageLimit,
        ...(deps.artifactDir !== undefined ? { artifactDir: deps.artifactDir } : {}),
      });
      all.unshift(...result.messages.map(withoutInjectedContext));
      if (result.nextCursor === undefined || result.nextCursor === cursor) break;
      cursor = result.nextCursor;
    }
    return all.length > 0 ? all : undefined;
  } catch (error) {
    deps.log.debug({
      msg: 'native transcript read for recall failed',
      sessionId: session.id,
      error: String(error),
    });
    return undefined;
  }
}
