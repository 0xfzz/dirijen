import type { ToastVariant } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type Refusal, refusalOf } from './refusal.tsx';

/**
 * A note with a tone.
 *
 * A server mutation can COMPLETE and still have failed ("the harness refused to
 * compact"), which is neither a thrown refusal nor a success. Without a tone a
 * control has to choose between lying green and staying silent.
 */
export interface ActionNote {
  note: string;
  variant?: ToastVariant;
}

/**
 * One server mutation, with the three states a control actually needs.
 *
 * A refusal is DATA here (core's `code` + `hint`), never a thrown error that
 * reaches a boundary: a control that fails must stay on screen, disabled-free,
 * with the reason visible next to it.
 */
export interface ActionState {
  pending: boolean;
  refusal: Refusal | null;
  /** A one-line note. The task's resolved string, or "Done." */
  note: string | null;
  /** How that note should read; a completed-but-failed action is not a success. */
  noteVariant: ToastVariant;
  clear: () => void;
  /** Run one mutation. Resolve a string for a success note, or an {@link ActionNote} to set the tone. */
  run: (task: () => Promise<string | ActionNote | undefined>) => void;
}

export function useAction(): ActionState {
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [noteVariant, setNoteVariant] = useState<ToastVariant>('success');

  // A control unmounted mid-flight must not set state afterwards.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clear = useCallback((): void => {
    setRefusal(null);
    setNote(null);
  }, []);

  const run = useCallback((task: () => Promise<string | ActionNote | undefined>): void => {
    setPending(true);
    setRefusal(null);
    setNote(null);
    setNoteVariant('success');
    void task()
      .then((result) => {
        if (!mountedRef.current) return;
        if (typeof result === 'string') {
          setNote(result);
          return;
        }
        if (result === undefined) {
          setNote('Done.');
          return;
        }
        setNote(result.note);
        setNoteVariant(result.variant ?? 'success');
      })
      .catch((error: unknown) => {
        if (!mountedRef.current) return;
        setRefusal(refusalOf(error));
      })
      .finally(() => {
        if (mountedRef.current) setPending(false);
      });
  }, []);

  return { pending, refusal, note, noteVariant, clear, run };
}

/**
 * A form value staged in the browser and applied to the server on demand.
 *
 * `truth` is what the session currently says; when it changes (our write landed,
 * another tab wrote, a turn reported a new model) the staged value follows it.
 * A failed apply leaves the staged value alone but the refusal explains why.
 */
export function useStaged<T>(truth: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(truth);
  const key = JSON.stringify(truth === undefined ? null : truth);
  const lastKey = useRef(key);

  useEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    setValue(truth);
  }, [key, truth]);

  return [value, setValue];
}
