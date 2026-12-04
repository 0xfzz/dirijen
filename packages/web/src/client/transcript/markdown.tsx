import { Fragment, type ReactNode } from 'react';
import { CopyButton } from '@/components/copy-button.tsx';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Separator } from '@/components/ui/separator.tsx';
import {
  isFileUrl,
  isSafeHttpUrl,
  lexMarkdown,
  type MarkdownToken,
  type MarkdownTokenShapes,
} from '@/lib/engines/markdown.ts';
import { copyToClipboard } from '../lib/format.ts';

/**
 * Pure-React Markdown AST renderer powered by `marked.lexer()`.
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
      <pre className="overflow-x-auto p-3 font-mono text-ui-sm leading-relaxed text-foreground">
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
      className="inline-flex h-auto min-h-0 max-w-full items-center rounded bg-inline-code-bg px-1.5 py-0.5 align-baseline font-mono text-[0.88em] font-normal leading-snug text-foreground hover:bg-accent"
    >
      <span className="truncate">{label}</span>
    </Button>
  );
}

function renderInlineTokens(tokens: readonly MarkdownToken[], keyPrefix: string): ReactNode[] {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (token.type) {
      case 'codespan': {
        const t = token as MarkdownTokenShapes.Codespan;
        return (
          <code
            key={key}
            className="rounded bg-inline-code-bg px-1.5 py-0.5 font-mono text-[0.88em] text-foreground"
          >
            {t.text}
          </code>
        );
      }
      case 'strong': {
        const t = token as MarkdownTokenShapes.Strong;
        return (
          <strong key={key} className="font-semibold text-foreground">
            {renderInlineTokens(t.tokens, `${key}-b`)}
          </strong>
        );
      }
      case 'em': {
        const t = token as MarkdownTokenShapes.Em;
        return (
          <em key={key} className="italic">
            {renderInlineTokens(t.tokens, `${key}-i`)}
          </em>
        );
      }
      case 'del': {
        const t = token as MarkdownTokenShapes.Del;
        return (
          <del key={key} className="text-muted-foreground line-through">
            {renderInlineTokens(t.tokens, `${key}-s`)}
          </del>
        );
      }
      case 'br':
        return <br key={key} />;
      case 'escape':
        return <Fragment key={key}>{(token as MarkdownTokenShapes.Escape).text}</Fragment>;
      case 'link': {
        const t = token as MarkdownTokenShapes.Link;
        const inner = t.tokens.length > 0 ? renderInlineTokens(t.tokens, `${key}-l`) : t.text;
        if (isSafeHttpUrl(t.href)) {
          return (
            <a
              key={key}
              href={t.href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand underline decoration-brand/40 underline-offset-2 hover:decoration-brand"
            >
              {inner}
            </a>
          );
        }
        if (isFileUrl(t.href)) {
          return <FileChip key={key} label={t.text || t.href} url={t.href} />;
        }
        return <Fragment key={key}>{t.raw}</Fragment>;
      }
      case 'checkbox': {
        const t = token as MarkdownTokenShapes.Checkbox;
        return (
          <span
            key={key}
            aria-hidden="true"
            className="mr-1.5 inline-flex size-3.5 items-center justify-center rounded border border-border bg-muted/40 align-middle font-mono text-[10px] text-foreground"
          >
            {t.checked ? '✓' : ' '}
          </span>
        );
      }
      case 'image':
        return <Fragment key={key}>{(token as MarkdownTokenShapes.Image).raw}</Fragment>;
      case 'html':
        // Security invariant: raw HTML is emitted strictly as text, never parsed.
        return <Fragment key={key}>{token.raw}</Fragment>;
      case 'text': {
        const t = token as MarkdownTokenShapes.Text;
        if (t.tokens && t.tokens.length > 0) {
          return <Fragment key={key}>{renderInlineTokens(t.tokens, `${key}-t`)}</Fragment>;
        }
        return <Fragment key={key}>{t.text}</Fragment>;
      }
      default:
        return <Fragment key={key}>{token.raw}</Fragment>;
    }
  });
}

function renderListItemTokens(tokens: readonly MarkdownToken[], keyPrefix: string): ReactNode {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (token.type === 'text') {
      const t = token as MarkdownTokenShapes.Text;
      return t.tokens && t.tokens.length > 0 ? (
        <Fragment key={key}>{renderInlineTokens(t.tokens, `${key}-li`)}</Fragment>
      ) : (
        <Fragment key={key}>{t.text}</Fragment>
      );
    }
    if (token.type === 'paragraph') {
      const t = token as MarkdownTokenShapes.Paragraph;
      return <Fragment key={key}>{renderInlineTokens(t.tokens, `${key}-lp`)}</Fragment>;
    }
    return renderBlockToken(token, key);
  });
}

function renderBlockToken(token: MarkdownToken, key: string): ReactNode {
  switch (token.type) {
    case 'space':
    case 'def':
      return null;
    case 'code': {
      const t = token as MarkdownTokenShapes.Code;
      return <CodeBlock key={key} language={t.lang ?? ''} code={t.text} />;
    }
    case 'hr':
      return <Separator key={key} className="my-3" />;
    case 'heading': {
      const t = token as MarkdownTokenShapes.Heading;
      const level = Math.min(4, Math.max(1, t.depth));
      const cls =
        level === 1
          ? 'mt-4 mb-1.5 text-ui-xl font-semibold tracking-tight text-foreground first:mt-0'
          : level === 2
            ? 'mt-3.5 mb-1.5 text-ui-lg font-semibold text-foreground first:mt-0'
            : 'mt-3 mb-1 text-ui-md font-semibold text-foreground first:mt-0';
      const inner = t.tokens.length > 0 ? renderInlineTokens(t.tokens, `${key}-h`) : t.text;
      const Tag = level === 1 ? 'h1' : level === 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
      return (
        <Tag key={key} className={cls}>
          {inner}
        </Tag>
      );
    }
    case 'table': {
      const t = token as MarkdownTokenShapes.Table;
      return (
        <div key={key} className="my-2 overflow-x-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-left text-ui-sm">
            <thead>
              <tr className="border-b border-border bg-muted/40">
                {t.header.map((head, col) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: table header position is identity
                  <th key={col} className="px-3 py-1.5 font-semibold text-foreground">
                    {renderInlineTokens(head.tokens, `${key}-th-${col}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {t.rows.map((row, rowIdx) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: table row position is identity
                <tr key={rowIdx} className="hover:bg-muted/20">
                  {t.header.map((_, col) => {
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
    }
    case 'blockquote': {
      const t = token as MarkdownTokenShapes.Blockquote;
      return (
        <blockquote
          key={key}
          className="my-2 space-y-1 border-l-2 border-border pl-3 text-ui-md text-muted-foreground"
        >
          {t.tokens.map((inner, idx) => renderBlockToken(inner, `${key}-bq-${idx}`))}
        </blockquote>
      );
    }
    case 'list': {
      const t = token as MarkdownTokenShapes.List;
      const Tag = t.ordered ? 'ol' : 'ul';
      const startAttr = t.ordered && typeof t.start === 'number' && t.start !== 1 ? t.start : undefined;
      return (
        <Tag
          key={key}
          start={startAttr}
          className={`my-1.5 space-y-1 pl-5 text-ui-lg leading-relaxed ${
            t.ordered ? 'list-decimal' : 'list-disc'
          }`}
        >
          {t.items.map((item, idx) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: list item position
            <li key={idx} className="break-words [overflow-wrap:anywhere]">
              {item.task ? (
                <span
                  aria-hidden="true"
                  className="mr-1.5 inline-flex size-3.5 items-center justify-center rounded border border-border bg-muted/40 align-middle font-mono text-[10px] text-foreground"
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
    case 'paragraph': {
      const t = token as MarkdownTokenShapes.Paragraph;
      return (
        <p key={key} className="text-ui-lg leading-relaxed break-words [overflow-wrap:anywhere]">
          {t.tokens.length > 0 ? renderInlineTokens(t.tokens, `${key}-p`) : t.text}
        </p>
      );
    }
    case 'html':
      // Security invariant: raw HTML blocks render strictly as literal escaped text.
      return (
        <p
          key={key}
          className="text-ui-lg leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
        >
          {token.raw}
        </p>
      );
    default: {
      const generic = token as MarkdownTokenShapes.Generic;
      if (Array.isArray(generic.tokens) && generic.tokens.length > 0) {
        return <Fragment key={key}>{renderInlineTokens(generic.tokens, `${key}-g`)}</Fragment>;
      }
      return (
        <p key={key} className="text-ui-lg leading-relaxed break-words [overflow-wrap:anywhere]">
          {token.raw}
        </p>
      );
    }
  }
}

export function Markdown({ text }: { text: string }) {
  const tokens = lexMarkdown(text);
  return (
    <div data-block="text" className="space-y-2 text-foreground">
      {tokens.map((token, idx) => renderBlockToken(token, `b-${idx}`))}
    </div>
  );
}
