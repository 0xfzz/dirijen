import type { Session } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Overridable,
  useToast,
} from '@dirijen/web-sdk/ui';
import { copyToClipboard } from '@dirijen/web-sdk/ui/format';
import { Copy } from '@phosphor-icons/react';
import { useState } from 'react';
import type { ControlProps } from './control-props.ts';
import { type Refusal, RefusalNotice, refusalOf } from './refusal.tsx';

export type ExportFormat = 'json' | 'markdown';
export type ExportClient = Pick<SessionApi, 'exportSession'>;

/**
 * The export as text the dialog can render.
 */
export function exportTextFor(result: unknown): string {
  if (typeof result === 'string') return result;
  return JSON.stringify(result, null, 2);
}

/** Shared hook so both header menus and the inspector can export a session. */
export function useSessionExport(client: ExportClient, sessionId: string | undefined) {
  const toast = useToast();
  const [pending, setPending] = useState<ExportFormat | null>(null);
  const [format, setFormat] = useState<ExportFormat>('json');
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  const load = (next: ExportFormat): void => {
    if (sessionId === undefined) return;
    setPending(next);
    setRefusal(null);
    void client
      .exportSession(sessionId, next)
      .then((result) => {
        setFormat(next);
        setText(exportTextFor(result));
        setOpen(true);
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setPending(null));
  };

  const copy = (): void => {
    void copyToClipboard(text).then((ok) => {
      if (ok) {
        toast.push('Export copied to clipboard.', 'success');
      } else {
        toast.push('No clipboard access — select the text and copy it.', 'warning');
      }
    });
  };

  return { pending, format, text, open, setOpen, refusal, load, copy };
}

export function ExportDialog({
  session,
  format,
  text,
  open,
  onOpenChange,
  onCopy,
}: {
  session: Session;
  format: ExportFormat;
  text: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCopy: () => void;
}) {
  return (
    <Overridable
      id="dialog.export"
      props={{ session, format, text, open, onOpenChange, onCopy }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} size="wide" aria-label="Session export">
          <DialogHeader>
            <DialogTitle>{session.title ?? session.id}</DialogTitle>
            <DialogClose label="Close export" onClick={() => onOpenChange(false)} />
          </DialogHeader>
          <DialogBody>
            <p className="pb-2 text-ui-xs text-muted-foreground">
              Exported as {format} · {text.length} characters
            </p>
            <pre className="max-h-[50vh] overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-ui-sm whitespace-pre-wrap break-words">
              {text}
            </pre>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button type="button" onClick={onCopy} className="gap-1.5">
              <Copy size={14} aria-hidden="true" />
              <span>Copy</span>
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    />
  );
}

/**
 * The transcript as a file the user can keep.
 */
export function ExportControl({ client, session }: ControlProps<ExportClient>) {
  const exp = useSessionExport(client, session.id);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => exp.load('json')}
          disabled={exp.pending !== null}
        >
          {exp.pending === 'json' ? 'Exporting…' : 'Export JSON'}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => exp.load('markdown')}
          disabled={exp.pending !== null}
        >
          {exp.pending === 'markdown' ? 'Exporting…' : 'Export Markdown'}
        </Button>
      </div>

      <RefusalNotice refusal={exp.refusal} />

      <ExportDialog
        session={session}
        format={exp.format}
        text={exp.text}
        open={exp.open}
        onOpenChange={exp.setOpen}
        onCopy={exp.copy}
      />
    </div>
  );
}
