import { Copy, DownloadSimple } from '@phosphor-icons/react';
import { useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx';
import type { ControlProps } from './control-props.ts';
import { NoteLine, type Refusal, RefusalNotice, refusalOf } from './refusal.tsx';

type Format = 'json' | 'markdown';

/**
 * The export as text the dialog can render.
 *
 * `client.exportSession` is TYPED `Promise<string>`, but the JSON export route
 * answers with `content-type: application/json`, so the typed client parses the
 * body and hands back the messages themselves. Rendering that object as a React
 * child throws, so it is stringified here into exactly the JSON the file holds.
 * (The honest long-term fix is in `lib/api.ts` — a union return type, or a
 * non-JSON content type on the route — and that file is outside this slice.)
 */
export function exportTextFor(result: unknown): string {
  if (typeof result === 'string') return result;
  return JSON.stringify(result, null, 2);
}

/**
 * The transcript as a file the user can keep.
 *
 * `sessions.export()` is not capability-gated — every session has a transcript —
 * so both formats are always offered. The text is fetched whole and shown in a
 * dialog as a React text node (never parsed as HTML), with a copy button that
 * degrades to "select it yourself" when the browser refuses clipboard access.
 */
export function ExportControl({ client, session }: ControlProps) {
  const [pending, setPending] = useState<Format | null>(null);
  const [format, setFormat] = useState<Format>('json');
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = (next: Format): void => {
    setPending(next);
    setRefusal(null);
    setNote(null);
    void client
      .exportSession(session.id, next)
      .then((result) => {
        setFormat(next);
        setText(exportTextFor(result));
        setOpen(true);
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setPending(null));
  };

  const copy = (): void => {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (clipboard === undefined) {
      setNote('No clipboard access here — select the text and copy it.');
      return;
    }
    void clipboard
      .writeText(text)
      .then(() => setNote('Copied.'))
      .catch(() => setNote('The browser refused clipboard access — select the text and copy it.'));
  };

  return (
    <div className="space-y-2">
      <span className="text-ui-sm font-medium text-foreground">Export</span>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => load('json')}
          disabled={pending !== null}
        >
          <DownloadSimple size={14} aria-hidden="true" />
          {pending === 'json' ? 'Exporting…' : 'JSON'}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => load('markdown')}
          disabled={pending !== null}
        >
          <DownloadSimple size={14} aria-hidden="true" />
          {pending === 'markdown' ? 'Exporting…' : 'Markdown'}
        </Button>
      </div>

      <RefusalNotice refusal={refusal} />
      <NoteLine note={note} />

      <Dialog open={open} onOpenChange={setOpen} size="wide" aria-label="Session export">
        <DialogHeader>
          <DialogTitle>{session.title ?? session.id}</DialogTitle>
          <DialogClose label="Close export" />
        </DialogHeader>
        <DialogBody>
          <p className="pb-2 text-ui-2xs text-muted-foreground">
            Exported as {format} · {text.length} characters
          </p>
          <pre className="max-h-[50vh] overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-ui-sm whitespace-pre-wrap break-words">
            {text}
          </pre>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            Close
          </Button>
          <Button type="button" onClick={copy}>
            <Copy size={14} aria-hidden="true" />
            Copy
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
