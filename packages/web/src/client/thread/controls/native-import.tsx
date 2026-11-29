import { ArrowSquareIn, ArrowsClockwise } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx';
import type { AdapterNativeResponse } from '../../../shared/api.ts';
import { importAvailability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { GatedButton } from './control-section.tsx';
import { NoteLine, type Refusal, RefusalNotice, refusalOf } from './refusal.tsx';

type NativeSession = AdapterNativeResponse[number];

/**
 * Adopt a conversation the HARNESS already has (`adapters.listNative` →
 * `sessions.importNative`).
 *
 * Gated by the adapter's shape, `session.importable`, which core derives from
 * `listNativeSessions` being implemented — so a harness without it gets a
 * disabled button and the reason, not a hidden feature. The list is fetched only
 * when the dialog opens: listing native sessions can read the harness's disk.
 */
export function NativeImportControl({ client, session, adapter }: ControlProps) {
  const gate = importAvailability(adapter);

  const [open, setOpen] = useState(false);
  const [list, setList] = useState<NativeSession[] | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  // A deliberate re-list trigger for the refresh button (see the deps below).
  const [_nonce, setNonce] = useState(0);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // A harness keeps sessions for every folder it was ever used in. Scoping to the
  // session's own cwd is the useful default, but on its own it hid the history this
  // control exists to surface: the repo's own machine holds 474 Claude sessions
  // across 32 project dirs, and one directory showed exactly one of them.
  const [allDirs, setAllDirs] = useState(false);

  useEffect(() => {
    if (!open) return;

    let live = true;
    setLoading(true);
    // Drop the previous scope's rows, so switching scope never shows a stale list
    // under the new heading.
    setList(undefined);
    void client
      .adapterNative(session.adapterId, allDirs ? {} : { cwd: session.cwd })
      .then((sessions) => {
        if (!live) return;
        setList(sessions);
        setRefusal(null);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setLoading(false);
      });

    return () => {
      live = false;
    };
  }, [client, open, session.adapterId, session.cwd, allDirs]);

  const adopt = (native: NativeSession): void => {
    setPendingId(native.nativeId);
    setRefusal(null);
    setNote(null);
    // The session's OWN directory, when the harness reports one. Importing it under
    // the directory the user happened to open this dialog from would resume the
    // conversation somewhere it never ran — so the current session's cwd is only a
    // fallback for a harness that cannot say (agy reports no directory at all).
    void client
      .importSession({
        adapterId: session.adapterId,
        nativeId: native.nativeId,
        cwd: native.cwd ?? session.cwd,
      })
      .then((created) => {
        setNote(`Imported as ${created.id} — it is a new conversation in the sidebar.`);
        setOpen(false);
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setPendingId(null));
  };

  return (
    <div className="space-y-2">
      <span className="text-ui-sm font-medium text-foreground">Import from the harness</span>

      <GatedButton
        type="button"
        variant="outline"
        size="sm"
        reason={gate.reason}
        onClick={() => {
          setOpen(true);
          setNonce(0);
        }}
      >
        <ArrowSquareIn size={14} aria-hidden="true" />
        {gate.available ? 'List sessions this harness already has' : 'Import unavailable'}
      </GatedButton>

      <RefusalNotice refusal={refusal} />
      <NoteLine note={note} />

      <Dialog open={open} onOpenChange={setOpen} size="wide" aria-label="Import a native session">
        <DialogHeader>
          <DialogTitle>Import a session</DialogTitle>
          <DialogClose label="Close import" />
        </DialogHeader>
        <DialogBody>
          <div className="flex items-center justify-between gap-2 pb-2">
            <p className="text-ui-2xs text-muted-foreground">
              {allDirs
                ? `Every session ${adapter?.name ?? session.adapterId} has, from any folder.`
                : `Sessions ${adapter?.name ?? session.adapterId} already has in ${session.cwd}.`}
            </p>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-pressed={allDirs}
                title={allDirs ? 'Only this folder' : 'Include every folder'}
                onClick={() => setAllDirs((value) => !value)}
                disabled={loading}
              >
                {allDirs ? 'This folder' : 'All folders'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Re-list the harness's sessions"
                onClick={() => setNonce((value) => value + 1)}
                disabled={loading}
              >
                <ArrowsClockwise size={14} aria-hidden="true" />
              </Button>
            </div>
          </div>

          {loading && list === undefined ? (
            <p className="py-3 text-ui-sm text-muted-foreground">Reading…</p>
          ) : list === undefined || list.length === 0 ? (
            <p className="py-3 text-ui-sm text-muted-foreground">
              {allDirs
                ? 'The harness listed no sessions at all.'
                : 'The harness listed no sessions for this folder — try All folders.'}
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {list.map((native) => (
                <li key={native.nativeId} className="flex items-start gap-2 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-ui-sm font-medium text-foreground">
                      {native.title ?? native.nativeId}
                    </div>
                    <div className="truncate font-mono text-ui-2xs text-muted-foreground">
                      {native.nativeId}
                      {native.cwd === undefined ? '' : ` · ${native.cwd}`}
                      {native.updatedAt === undefined
                        ? ''
                        : ` · ${new Date(native.updatedAt).toLocaleString()}`}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => adopt(native)}
                    disabled={pendingId !== null}
                  >
                    {pendingId === native.nativeId ? 'Importing…' : 'Import'}
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <RefusalNotice refusal={refusal} />
          <NoteLine note={note} />
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            Close
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
