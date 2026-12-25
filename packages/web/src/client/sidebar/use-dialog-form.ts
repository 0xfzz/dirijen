/**
 * Shared form-state controller for sidebar modal forms: attempted/touched
 * validation visibility, first-invalid focus, pending guard, and server refusal
 * capture. Keeps the three workspace/worktree/pane dialogs on one scaffold.
 */
import { type FormEvent, useCallback, useState } from 'react';
import { shouldShowFieldError } from '../lib/form-validation.ts';
import { type Refusal, refusalOf } from '../thread/controls/refusal.tsx';

export interface DialogFormCheck {
  readonly error: string | null;
  readonly focus?: (() => void) | undefined;
}

export interface DialogFormController<TField extends string = string> {
  readonly pending: boolean;
  readonly attempted: boolean;
  readonly refusal: Refusal | null;
  readonly setRefusal: (refusal: Refusal | null) => void;
  readonly clearRefusal: () => void;
  readonly markTouched: (field: TField) => void;
  readonly fieldError: (field: TField, rawError: string | null) => string | null;
  /** Clear validation/refusal state when the dialog closes or switches target. */
  readonly reset: () => void;
  /** Run an arbitrary dialog mutation with the same pending/refusal handling. */
  readonly run: <TResult>(request: () => Promise<TResult>, onSuccess: (result: TResult) => void) => void;
  readonly submit: <TResult>(
    event: FormEvent<HTMLFormElement>,
    checks: readonly DialogFormCheck[],
    request: () => Promise<TResult>,
    onSuccess: (result: TResult) => void,
  ) => void;
}

export function useDialogForm<TField extends string = string>(): DialogFormController<TField> {
  const [attempted, setAttempted] = useState(false);
  const [touched, setTouched] = useState<Partial<Record<TField, boolean>>>({});
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  const markTouched = useCallback((field: TField): void => {
    setTouched((prev) => (prev[field] === true ? prev : { ...prev, [field]: true }));
  }, []);

  const clearRefusal = useCallback((): void => {
    setRefusal(null);
  }, []);

  const reset = useCallback((): void => {
    setAttempted(false);
    setTouched({});
    setRefusal(null);
  }, []);

  const fieldError = (field: TField, rawError: string | null): string | null =>
    shouldShowFieldError(touched[field] === true, attempted, rawError);

  const run = <TResult>(request: () => Promise<TResult>, onSuccess: (result: TResult) => void): void => {
    setRefusal(null);
    setPending(true);
    void request()
      .then((result) => {
        onSuccess(result);
      })
      .catch((error: unknown) => {
        setRefusal(refusalOf(error));
      })
      .finally(() => {
        setPending(false);
      });
  };

  const submit = <TResult>(
    event: FormEvent<HTMLFormElement>,
    checks: readonly DialogFormCheck[],
    request: () => Promise<TResult>,
    onSuccess: (result: TResult) => void,
  ): void => {
    event.preventDefault();
    if (pending) return;
    setAttempted(true);
    setRefusal(null);
    const firstInvalid = checks.find((check) => check.error !== null);
    if (firstInvalid !== undefined) {
      firstInvalid.focus?.();
      return;
    }
    run(request, onSuccess);
  };

  return {
    pending,
    attempted,
    refusal,
    setRefusal,
    clearRefusal,
    markTouched,
    fieldError,
    reset,
    run,
    submit,
  };
}
