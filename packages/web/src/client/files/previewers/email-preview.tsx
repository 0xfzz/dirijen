import { MENTION_LABEL_ATTRIBUTE } from '@dirijen/web-sdk';
import { Badge, Button } from '@dirijen/web-sdk/ui';
import { EnvelopeSimple, Paperclip, SpinnerGap } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { MAX_EMAIL_FETCH_BYTES, type ParsedEmail, parseEml } from './eml-parser.ts';
import { formatBytes } from './registry-types.ts';
import type { FileRef } from './types.tsx';
import { QuickLookPedestal } from './unsupported-preview.tsx';
import { useZoomScale, ZoomToolbarControls, zoomStyleForScale } from './zoom.tsx';

export interface EmailPreviewProps {
  readonly file: FileRef;
  readonly url: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
}

/**
 * Lightweight, light-DOM `.eml` viewer with selectable plain-text body
 * (compatible with `SelectionMentionAction`) and sandboxed HTML iframe toggle.
 */
export function EmailPreview({ file, url, downloadUrl, mentionLabel }: EmailPreviewProps) {
  const [email, setEmail] = useState<ParsedEmail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'plain' | 'html'>('plain');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const zoom = useZoomScale({ containerRef });

  useEffect(() => {
    const controller = new AbortController();
    setEmail(null);
    setError(null);

    if (file.size !== undefined && file.size > MAX_EMAIL_FETCH_BYTES) {
      setError(`Email exceeds ${formatBytes(MAX_EMAIL_FETCH_BYTES)} inline preview limit.`);
      return () => controller.abort();
    }

    void fetch(url, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (!controller.signal.aborted) {
          const parsed = parseEml(text);
          setEmail(parsed);
          setMode(parsed.textBody !== null ? 'plain' : 'html');
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to parse email.');
      });

    return () => controller.abort();
  }, [file.size, url]);

  if (error !== null) {
    return (
      <QuickLookPedestal file={file} downloadUrl={downloadUrl} mentionLabel={mentionLabel} note={error} />
    );
  }

  if (email === null) {
    return (
      <div
        className="flex min-h-0 flex-1 items-center justify-center gap-2 p-6 text-ui-sm text-muted-foreground"
        data-ui="email-preview-loading"
      >
        <SpinnerGap size={16} className="animate-spin" aria-hidden="true" />
        <span>Loading email…</span>
      </div>
    );
  }

  const hasPlain = email.textBody !== null && email.textBody !== '';
  const hasHtml = email.htmlBody !== null && email.htmlBody !== '';

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background" data-ui="email-preview">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card/80 px-3 py-1.5">
        <EnvelopeSimple size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 truncate text-ui-2xs font-medium text-foreground">{email.subject}</span>
        {hasPlain && hasHtml ? (
          <div className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5">
            <Button
              type="button"
              size="xs"
              variant={mode === 'plain' ? 'secondary' : 'ghost'}
              onClick={() => setMode('plain')}
            >
              Plain
            </Button>
            <Button
              type="button"
              size="xs"
              variant={mode === 'html' ? 'secondary' : 'ghost'}
              onClick={() => setMode('html')}
            >
              HTML
            </Button>
          </div>
        ) : null}
        <ZoomToolbarControls zoom={zoom} className="ml-auto" />
      </div>

      <div ref={containerRef} className="min-h-0 flex-1 overflow-auto p-3 compact:p-4">
        <div style={zoomStyleForScale(zoom.scale)} className="mx-auto max-w-4xl space-y-3">
          <div className="rounded-lg border border-border bg-card p-3 text-ui-xs shadow-elev-1">
            <div className="break-words text-ui-sm font-semibold text-foreground">{email.subject}</div>
            <dl className="mt-2 grid grid-cols-1 gap-1 text-ui-xs sm:grid-cols-[72px_1fr]">
              {email.from ? (
                <>
                  <dt className="text-muted-foreground">From</dt>
                  <dd className="min-w-0 break-words text-foreground">{email.from}</dd>
                </>
              ) : null}
              {email.to ? (
                <>
                  <dt className="text-muted-foreground">To</dt>
                  <dd className="min-w-0 break-words text-foreground">{email.to}</dd>
                </>
              ) : null}
              {email.cc ? (
                <>
                  <dt className="text-muted-foreground">Cc</dt>
                  <dd className="min-w-0 break-words text-foreground">{email.cc}</dd>
                </>
              ) : null}
              {email.date ? (
                <>
                  <dt className="text-muted-foreground">Date</dt>
                  <dd className="min-w-0 break-words text-muted-foreground">{email.date}</dd>
                </>
              ) : null}
            </dl>

            {email.attachments.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-border pt-2">
                <Paperclip size={13} className="text-muted-foreground" aria-hidden="true" />
                {email.attachments.map((att) => (
                  <Badge
                    key={`${att.filename}:${att.contentType}:${att.size}`}
                    variant="outline"
                    className="max-w-full truncate"
                  >
                    {att.filename} ({formatBytes(att.size)})
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          {mode === 'html' && hasHtml ? (
            <iframe
              title={email.subject}
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={email.htmlBody ?? ''}
              className="h-[65vh] w-full rounded-lg border border-border bg-white"
            />
          ) : (
            <div
              {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
              data-ui="email-body"
              className="whitespace-pre-wrap break-words rounded-lg border border-border bg-card p-3.5 text-ui-sm leading-relaxed text-foreground select-text"
            >
              {email.textBody ?? '(Empty message body)'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
