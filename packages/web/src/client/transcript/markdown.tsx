import { Check, Copy, FileCode } from '@phosphor-icons/react';
import { Fragment, type ReactNode, useState } from 'react';
import { useToast } from '@/components/toast-provider.tsx';
import { copyToClipboard } from '../lib/format.ts';

/**
 * Pure-React Markdown renderer.
 *
 * Security invariant (PLAN §8): NEVER builds HTML strings and NEVER uses
 * `dangerouslySetInnerHTML`. Every token is emitted directly as React elements
 * with React text nodes, and link schemes are strictly allowlisted (`https://`,
 * `http://`, or `file://` rendered as a safe non-navigable file chip).
 */

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const onCopy = (): void => {
    void copyToClipboard(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-border bg-code">
      <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3 py-1.5">
        <span className="font-mono text-ui-2xs font-medium text-muted-foreground">
          {language !== '' ? language : 'code'}
        </span>
        <button
          type="button"
          onClick={onCopy}
          aria-label="Copy code"
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-ui-2xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {copied ? (
            <Check size={11} aria-hidden="true" className="text-positive" />
          ) : (
            <Copy size={11} aria-hidden="true" />
          )}
          {copied ? 'Copied' : 'Copy'}
        </button>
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
    <button
      type="button"
      title={`Copy path: ${rawPath}`}
      onClick={() => {
        void copyToClipboard(rawPath).then((ok) => {
          if (ok) toast.push(`Copied ${rawPath}`, 'info');
        });
      }}
      className="inline-flex max-w-full items-center gap-1 rounded bg-inline-code-bg px-1.5 py-0.5 align-baseline font-mono text-[0.88em] text-foreground transition-colors hover:bg-accent"
    >
      <FileCode size={12} aria-hidden="true" className="shrink-0 text-muted-foreground" />
      <span className="truncate">{label}</span>
    </button>
  );
}

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\/[^\s<>]+$/i.test(url);
}

function isFileUrl(url: string): boolean {
  return /^file:\/\/[^\s<>]+$/i.test(url);
}

/** Parse inline markdown: `code`, **bold**, *italic*, ~~strike~~, [label](url). */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let cursor = 0;
  let tokenIndex = 0;

  // Match inline code, links, bold, italic, strikethrough, or bare http(s) URLs.
  const pattern =
    /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?"'])/g;

  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) {
      out.push(text.slice(cursor, index));
    }

    const key = `${keyPrefix}-${tokenIndex++}`;
    const [full, code, linkLabel, linkHref, boldStar, boldUnder, strike, italic, bareUrl] = match;

    if (code !== undefined) {
      out.push(
        <code
          key={key}
          className="rounded bg-inline-code-bg px-1.5 py-0.5 font-mono text-[0.88em] text-foreground"
        >
          {code}
        </code>,
      );
    } else if (linkLabel !== undefined && linkHref !== undefined) {
      if (isSafeHttpUrl(linkHref)) {
        out.push(
          <a
            key={key}
            href={linkHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-brand underline decoration-brand/40 underline-offset-2 hover:decoration-brand"
          >
            {renderInline(linkLabel, `${key}-l`)}
          </a>,
        );
      } else if (isFileUrl(linkHref)) {
        out.push(<FileChip key={key} label={linkLabel} url={linkHref} />);
      } else {
        out.push(full);
      }
    } else if (boldStar !== undefined || boldUnder !== undefined) {
      const inner = boldStar ?? boldUnder ?? '';
      out.push(
        <strong key={key} className="font-semibold text-foreground">
          {renderInline(inner, `${key}-b`)}
        </strong>,
      );
    } else if (strike !== undefined) {
      out.push(
        <del key={key} className="text-muted-foreground line-through">
          {renderInline(strike, `${key}-s`)}
        </del>,
      );
    } else if (italic !== undefined) {
      out.push(
        <em key={key} className="italic">
          {renderInline(italic, `${key}-i`)}
        </em>,
      );
    } else if (bareUrl !== undefined) {
      out.push(
        <a
          key={key}
          href={bareUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-brand underline decoration-brand/40 underline-offset-2 hover:decoration-brand"
        >
          {bareUrl}
        </a>,
      );
    } else {
      out.push(full);
    }

    cursor = index + full.length;
  }

  if (cursor < text.length) {
    out.push(text.slice(cursor));
  }

  return out;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function isBlockStart(line: string): boolean {
  return (
    /^\s*```/.test(line) ||
    /^\s*#{1,4}\s+/.test(line) ||
    /^\s*>\s?/.test(line) ||
    /^\s*([-*_])\1{2,}\s*$/.test(line) ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s*\d+\.\s+/.test(line)
  );
}

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Fenced code block (supports unclosed fences during live streaming)
    const fenceMatch = line.match(/^\s*```(.*)$/);
    if (fenceMatch) {
      const lang = (fenceMatch[1] ?? '').trim();
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i] ?? '')) {
        body.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(<CodeBlock key={`code-${i}`} language={lang} code={body.join('\n')} />);
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(<hr key={`hr-${i}`} className="my-3 border-border" />);
      i += 1;
      continue;
    }

    // Heading (# .. ####)
    const headingMatch = line.match(/^\s*(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1]?.length ?? 1;
      const content = headingMatch[2] ?? '';
      const cls =
        level === 1
          ? 'mt-4 mb-1.5 text-ui-xl font-semibold tracking-tight text-foreground first:mt-0'
          : level === 2
            ? 'mt-3.5 mb-1.5 text-ui-lg font-semibold text-foreground first:mt-0'
            : 'mt-3 mb-1 text-ui-md font-semibold text-foreground first:mt-0';
      const inner = renderInline(content, `h-${i}`);
      const Tag = level === 1 ? 'h1' : level === 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
      blocks.push(
        <Tag key={`h-${i}`} className={cls}>
          {inner}
        </Tag>,
      );
      i += 1;
      continue;
    }

    // Table (header line + separator line)
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? '')) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i] ?? '';
        if (rowLine.trim() === '' || !rowLine.includes('|')) break;
        rows.push(splitTableRow(rowLine));
        i += 1;
      }
      blocks.push(
        <div key={`tbl-${i}`} className="my-2 overflow-x-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-left text-ui-sm">
            <thead>
              <tr className="border-b border-border bg-muted/40">
                {headers.map((head, col) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: table header position is identity
                  <th key={col} className="px-3 py-1.5 font-semibold text-foreground">
                    {renderInline(head, `th-${i}-${col}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {rows.map((row, rowIdx) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: table row position is identity
                <tr key={rowIdx} className="hover:bg-muted/20">
                  {headers.map((_, col) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: cell position is identity
                    <td key={col} className="px-3 py-1.5 text-foreground/90">
                      {renderInline(row[col] ?? '', `td-${i}-${rowIdx}-${col}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      const start = i;
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? '')) {
        quoteLines.push((lines[i] ?? '').replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`bq-${start}`}
          className="my-2 border-l-2 border-border pl-3 text-ui-md text-muted-foreground"
        >
          {quoteLines.map((qLine, idx) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: positional blockquote lines
            <p key={idx} className="leading-relaxed">
              {renderInline(qLine, `bq-${start}-${idx}`)}
            </p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered or ordered list
    const ulMatch = line.match(/^(\s*)[-*+]\s+(.+)$/);
    const olMatch = line.match(/^(\s*)\d+\.\s+(.+)$/);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const start = i;
      const items: { indent: number; text: string }[] = [];
      while (i < lines.length) {
        const cur = lines[i] ?? '';
        const match = ordered ? cur.match(/^(\s*)\d+\.\s+(.+)$/) : cur.match(/^(\s*)[-*+]\s+(.+)$/);
        if (match) {
          items.push({ indent: Math.min(2, Math.floor((match[1]?.length ?? 0) / 2)), text: match[2] ?? '' });
          i += 1;
          continue;
        }
        // Continuation line indented inside the previous list item
        if (cur.trim() !== '' && /^\s{2,}\S/.test(cur) && !isBlockStart(cur) && items.length > 0) {
          const prev = items[items.length - 1];
          if (prev) prev.text += ` ${cur.trim()}`;
          i += 1;
          continue;
        }
        break;
      }
      const Tag = ordered ? 'ol' : 'ul';
      blocks.push(
        <Tag
          key={`list-${start}`}
          className={`my-1.5 space-y-1 pl-5 text-ui-lg leading-relaxed ${
            ordered ? 'list-decimal' : 'list-disc'
          }`}
        >
          {items.map((item, idx) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: list item position
              key={idx}
              style={item.indent > 0 ? { marginLeft: `${item.indent * 16}px` } : undefined}
              className="break-words [overflow-wrap:anywhere]"
            >
              {renderInline(item.text, `li-${start}-${idx}`)}
            </li>
          ))}
        </Tag>,
      );
      continue;
    }

    // Paragraph: collect contiguous plain lines until blank line or next block syntax
    const paraLines: string[] = [];
    const start = i;
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      if (cur.trim() === '' || isBlockStart(cur)) break;
      if (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? '')) break;
      paraLines.push(cur);
      i += 1;
    }
    blocks.push(
      <p key={`p-${start}`} className="text-ui-lg leading-relaxed break-words [overflow-wrap:anywhere]">
        {paraLines.map((pLine, idx) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: paragraph line position
          <Fragment key={idx}>
            {idx > 0 ? <br /> : null}
            {renderInline(pLine, `p-${start}-${idx}`)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return (
    <div data-block="text" className="space-y-2 text-foreground">
      {blocks}
    </div>
  );
}
