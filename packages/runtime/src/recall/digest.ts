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
  const maxChars = opts.maxChars === undefined ? undefined : Math.max(200, Math.floor(opts.maxChars));
  let markdown = view.markdown;
  let truncated = view.truncated;
  if (maxChars !== undefined && markdown.length > maxChars) {
    markdown = `${markdown.slice(0, maxChars)}\n...(truncated)`;
    truncated = true;
  }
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
