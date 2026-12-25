/**
 * Convert a compiled session view into a bounded digest.
 */
import type {
  Session,
  SessionDigestOpts,
  SessionView,
  SessionViewKind,
  ViewPointer,
} from '@dirijen/protocol';
import { RUNTIME_DEFAULTS } from '../defaults.ts';

export const MIN_DIGEST_MAX_CHARS = RUNTIME_DEFAULTS.digest.minMaxChars;
/** One truncation marker shared by every digest renderer. */
export const DIGEST_TRUNCATION_SUFFIX = '\n…[truncated]';

export function clampDigestMaxChars(maxChars: number | undefined): number | undefined {
  return maxChars === undefined ? undefined : Math.max(MIN_DIGEST_MAX_CHARS, Math.floor(maxChars));
}

export function truncateDigestMarkdown(
  markdown: string,
  maxChars: number | undefined,
): { readonly markdown: string; readonly truncated: boolean } {
  const limit = clampDigestMaxChars(maxChars);
  if (limit === undefined || markdown.length <= limit) {
    return { markdown, truncated: false };
  }
  return {
    markdown: `${markdown.slice(0, limit)}${DIGEST_TRUNCATION_SUFFIX}`,
    truncated: true,
  };
}

export function digestFromView(
  session: Session,
  view: SessionView,
  opts: SessionDigestOpts & { maxChars?: number },
): {
  markdown: string;
  chars: number;
  truncated: boolean;
  view: SessionViewKind;
  pointers: ViewPointer[];
  projectionHeadSeq: number;
  tokens: number;
  redactionCount: number;
} {
  void session;
  const limited = truncateDigestMarkdown(view.markdown, opts.maxChars);
  const markdown = limited.markdown;
  const truncated = view.truncated || limited.truncated;
  return {
    markdown,
    chars: markdown.length,
    truncated,
    view: view.view,
    pointers: view.pointers,
    projectionHeadSeq: view.projectionHeadSeq,
    tokens: view.tokens,
    redactionCount: view.redactionCount ?? 0,
  };
}
