import { Button, CopyButton, Separator, useToast } from '@dirijen/web-sdk/ui';
import { copyToClipboard } from '@dirijen/web-sdk/ui/format';
import { Fragment, memo, type ReactNode, useRef } from 'react';
import {
  isFileUrl,
  isSafeHttpUrl,
  lexMarkdown,
  type MarkdownToken,
  type MarkdownTokens,
} from '@/lib/engines/markdown.ts';

/**
 * Pure-React Markdown AST renderer powered by `lexMarkdown()`.
 *
 * Security invariant (PLAN §8): NEVER builds HTML strings and NEVER uses
 * `dangerouslySetInnerHTML`. Raw HTML tokens are emitted as literal plain text,
 * and link schemes are strictly allowlisted (`https://`, `http://`, or
 * `file://` rendered as a safe non-navigable file chip).
 */

function CodeBlock({ language, code }: { language: string; code: string }) {
  return (
    <div className="my-2 overflow-hidden rounded-lg border border-border bg-code">
      <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3 py-1.5">
        <span className="font-mono text-ui-2xs font-medium text-muted-foreground">
          {language !== '' ? language : 'code'}
        </span>
        <CopyButton text={code} label="Copy code" />
      </div>
      <pre
        data-scrollable-x="true"
        data-no-swipe="true"
        className="overflow-x-auto overscroll-x-contain p-3 font-mono text-ui-sm leading-relaxed text-foreground"
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

function FileChip({ label, url }: { label: string; url: string }) {
  const toast = useToast();
  const rawPath = url.replace(/^file:\/\//, '');
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      title={`Copy path: ${rawPath}`}
      onClick={() => {
        void copyToClipboard(rawPath).then((ok) => {
          if (ok) toast.push(`Copied ${rawPath}`, 'info');
        });
      }}
      className="inline-flex h-auto min-h-0 max-w-full min-w-0 items-center overflow-hidden rounded bg-inline-code-bg px-1.5 py-0.5 align-baseline font-mono text-[0.88em] font-normal leading-snug text-foreground hover:bg-accent"
    >
      <span className="truncate">{label}</span>
    </Button>
  );
}

function renderInlineTokens(tokens: readonly MarkdownToken[], keyPrefix: string): ReactNode[] {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (token.type) {
      case 'codespan':
        return (
          <code
            key={key}
            className="rounded bg-inline-code-bg px-1.5 py-0.5 font-mono text-[0.88em] text-foreground [overflow-wrap:anywhere]"
          >
            {token.text}
          </code>
        );
      case 'strong':
        return (
          <strong key={key} className="font-semibold text-foreground">
            {renderInlineTokens(token.tokens, `${key}-b`)}
          </strong>
        );
      case 'em':
        return (
          <em key={key} className="italic">
            {renderInlineTokens(token.tokens, `${key}-i`)}
          </em>
        );
      case 'del':
        return (
          <del key={key} className="text-muted-foreground line-through">
            {renderInlineTokens(token.tokens, `${key}-s`)}
          </del>
        );
      case 'br':
        return <br key={key} />;
      case 'escape':
        return <Fragment key={key}>{token.text}</Fragment>;
      case 'link': {
        const inner = token.tokens.length > 0 ? renderInlineTokens(token.tokens, `${key}-l`) : token.text;
        if (isSafeHttpUrl(token.href)) {
          return (
            <a
              key={key}
              href={token.href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand underline decoration-brand/40 underline-offset-2 hover:decoration-brand"
            >
              {inner}
            </a>
          );
        }
        if (isFileUrl(token.href)) {
          return <FileChip key={key} label={token.text || token.href} url={token.href} />;
        }
        return <Fragment key={key}>{token.raw}</Fragment>;
      }
      case 'checkbox':
        return (
          <span
            key={key}
            aria-hidden="true"
            className="mr-1.5 inline-flex size-3.5 items-center justify-center rounded border border-border bg-muted/40 align-middle font-mono text-ui-2xs text-foreground"
          >
            {token.checked ? '✓' : ' '}
          </span>
        );
      case 'image':
      case 'html':
        // Security invariant: raw HTML is emitted strictly as text, never parsed.
        return <Fragment key={key}>{token.raw}</Fragment>;
      case 'text':
        if (token.tokens && token.tokens.length > 0) {
          return <Fragment key={key}>{renderInlineTokens(token.tokens, `${key}-t`)}</Fragment>;
        }
        return <Fragment key={key}>{token.text}</Fragment>;
      default:
        return <Fragment key={key}>{token.raw}</Fragment>;
    }
  });
}

function renderListItemTokens(tokens: readonly MarkdownToken[], keyPrefix: string): ReactNode {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (token.type === 'text') {
      return token.tokens && token.tokens.length > 0 ? (
        <Fragment key={key}>{renderInlineTokens(token.tokens, `${key}-li`)}</Fragment>
      ) : (
        <Fragment key={key}>{token.text}</Fragment>
      );
    }
    if (token.type === 'paragraph') {
      return <Fragment key={key}>{renderInlineTokens(token.tokens, `${key}-lp`)}</Fragment>;
    }
    return renderBlockToken(token, key);
  });
}

function renderBlockToken(token: MarkdownToken, key: string): ReactNode {
  switch (token.type) {
    case 'space':
    case 'def':
      return null;
    case 'code':
      return <CodeBlock key={key} language={token.lang} code={token.text} />;
    case 'hr':
      return <Separator key={key} className="my-3" />;
    case 'heading': {
      const level = Math.min(4, Math.max(1, token.depth));
      const cls =
        level === 1
          ? 'mt-4 mb-1.5 text-ui-xl font-semibold tracking-tight text-foreground first:mt-0'
          : level === 2
            ? 'mt-3.5 mb-1.5 text-ui-lg font-semibold text-foreground first:mt-0'
            : 'mt-3 mb-1 text-ui-md font-semibold text-foreground first:mt-0';
      const inner = token.tokens.length > 0 ? renderInlineTokens(token.tokens, `${key}-h`) : token.text;
      const Tag = level === 1 ? 'h1' : level === 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
      return (
        <Tag key={key} className={cls}>
          {inner}
        </Tag>
      );
    }
    case 'table':
      return (
        <div
          key={key}
          data-scrollable-x="true"
          data-no-swipe="true"
          className="my-2 overflow-x-auto overscroll-x-contain rounded-lg border border-border"
        >
          <table className="w-full border-collapse text-left text-ui-sm">
            <thead>
              <tr className="border-b border-border bg-muted/40">
                {token.header.map((head, col) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: table header position is identity
                  <th key={col} className="px-3 py-1.5 font-semibold text-foreground">
                    {renderInlineTokens(head.tokens, `${key}-th-${col}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {token.rows.map((row, rowIdx) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: table row position is identity
                <tr key={rowIdx} className="hover:bg-muted/20">
                  {token.header.map((_, col) => {
                    const cell = row[col];
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: cell position is identity
                      <td key={col} className="px-3 py-1.5 text-foreground">
                        {cell ? renderInlineTokens(cell.tokens, `${key}-td-${rowIdx}-${col}`) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'blockquote':
      return (
        <blockquote
          key={key}
          className="my-2 space-y-1 border-l-2 border-border pl-3 text-ui-md text-muted-foreground"
        >
          {token.tokens.map((inner, idx) => renderBlockToken(inner, `${key}-bq-${idx}`))}
        </blockquote>
      );
    case 'list': {
      const Tag = token.ordered ? 'ol' : 'ul';
      const startAttr =
        token.ordered && typeof token.start === 'number' && token.start !== 1 ? token.start : undefined;
      return (
        <Tag
          key={key}
          start={startAttr}
          className={`my-1.5 space-y-1 pl-5 text-ui-md leading-[1.6] touch-or-compact:text-ui-lg ${
            token.ordered ? 'list-decimal' : 'list-disc'
          }`}
        >
          {token.items.map((item, idx) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: list item position
            <li key={idx} className="[overflow-wrap:anywhere]">
              {item.task ? (
                <span
                  aria-hidden="true"
                  className="mr-1.5 inline-flex size-3.5 items-center justify-center rounded border border-border bg-muted/40 align-middle font-mono text-ui-2xs text-foreground"
                >
                  {item.checked ? '✓' : ' '}
                </span>
              ) : null}
              {renderListItemTokens(item.tokens, `${key}-li-${idx}`)}
            </li>
          ))}
        </Tag>
      );
    }
    case 'paragraph':
      return (
        <p
          key={key}
          className="text-ui-md leading-[1.6] touch-or-compact:text-ui-lg [overflow-wrap:anywhere]"
        >
          {token.tokens.length > 0 ? renderInlineTokens(token.tokens, `${key}-p`) : token.text}
        </p>
      );
    case 'html':
      // Security invariant: raw HTML blocks render strictly as literal escaped text.
      return (
        <p
          key={key}
          className="text-ui-md leading-[1.6] whitespace-pre-wrap touch-or-compact:text-ui-lg [overflow-wrap:anywhere]"
        >
          {token.raw}
        </p>
      );
    case 'generic':
      if (token.tokens && token.tokens.length > 0) {
        return <Fragment key={key}>{renderInlineTokens(token.tokens, `${key}-g`)}</Fragment>;
      }
      return (
        <p
          key={key}
          className="text-ui-md leading-[1.6] touch-or-compact:text-ui-lg [overflow-wrap:anywhere]"
        >
          {token.raw}
        </p>
      );
    default:
      return (
        <p
          key={key}
          className="text-ui-md leading-[1.6] touch-or-compact:text-ui-lg [overflow-wrap:anywhere]"
        >
          {token.raw}
        </p>
      );
  }
}

const LINK_REF_DEF_RE = /^ {0,3}\[[^\]]+\]:/m;

const MemoBlockToken = memo(function MemoBlockToken({
  token,
  blockKey,
}: {
  token: MarkdownToken;
  blockKey: string;
}) {
  return renderBlockToken(token, blockKey);
});

function incrementalLex(prev: { text: string; tokens: MarkdownTokens } | null, text: string): MarkdownTokens {
  if (prev !== null) {
    if (prev.text === text) return prev.tokens;
    if (text.startsWith(prev.text) && prev.tokens.length >= 3) {
      const stableCount = prev.tokens.length - 2;
      let stableLen = 0;
      for (let i = 0; i < stableCount; i += 1) {
        stableLen += prev.tokens[i]?.raw.length ?? 0;
      }
      if (stableLen > 0 && stableLen < prev.text.length && text.startsWith(prev.text.slice(0, stableLen))) {
        const tail = text.slice(stableLen);
        if (!LINK_REF_DEF_RE.test(tail)) {
          return [...prev.tokens.slice(0, stableCount), ...lexMarkdown(tail)];
        }
      }
    }
  }
  return lexMarkdown(text);
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const cacheRef = useRef<{ text: string; tokens: MarkdownTokens } | null>(null);
  const tokens = incrementalLex(cacheRef.current, text);
  cacheRef.current = { text, tokens };
  let offset = 0;
  return (
    <div data-block="text" className="min-w-0 max-w-full space-y-2 text-foreground">
      {tokens.map((token) => {
        const blockKey = `b-${offset}-${token.type}`;
        offset += token.raw.length;
        return <MemoBlockToken key={blockKey} token={token} blockKey={blockKey} />;
      })}
    </div>
  );
});
