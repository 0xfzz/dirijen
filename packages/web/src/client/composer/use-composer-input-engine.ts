/**
 * Shared text/caret/focus engine for every composer-shaped surface (the live
 * composer and the onboarding new-conversation composer). It owns prompt text
 * and caret position, surface focus/selection, auto-grow, optional provider
 * autocomplete, and the scoped text-buffer capability. Surface-specific copy,
 * persistence, and toolbar/mention orchestration compose around it.
 */
import type { TextBufferCapability } from '@dirijen/web-sdk/client';
import { type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CompletionProvider } from './completion-providers.tsx';
import { resizeComposerTextarea } from './composer-shell.tsx';
import type { PromptSurfaceHandle } from './prompt-editor.tsx';
import { type ActiveAutocomplete, useProviderAutocomplete } from './use-autocomplete.ts';
import { useTextBufferCapability } from './use-text-buffer-capability.ts';

export type ComposerInputSurface = HTMLTextAreaElement | PromptSurfaceHandle;

export type ComposerInputSelection = { readonly start: number; readonly end: number };

export function isTextareaSurface(surface: ComposerInputSurface | null): surface is HTMLTextAreaElement {
  return surface !== null && 'value' in surface;
}

export function composerSurfaceElement(surface: ComposerInputSurface | null): HTMLElement | null {
  if (surface === null) return null;
  return isTextareaSurface(surface) ? surface : surface.element;
}

export function composerSurfaceSelection(
  surface: ComposerInputSurface | null,
  fallback: number,
): ComposerInputSelection {
  if (surface === null) return { start: fallback, end: fallback };
  if (isTextareaSurface(surface)) {
    const start = surface.selectionStart ?? fallback;
    return { start, end: surface.selectionEnd ?? start };
  }
  return surface.getSelectionRange();
}

export function setComposerSurfaceSelection(
  surface: ComposerInputSurface | null,
  start: number,
  end = start,
): void {
  surface?.setSelectionRange(start, end);
}

export function focusComposerSurface(surface: ComposerInputSurface | null): void {
  surface?.focus();
}

export interface ComposerInputCompletion<TItem> {
  readonly provider: CompletionProvider<TItem>;
  readonly hideWhenEmpty?: boolean | undefined;
  readonly disabled?: boolean | undefined;
}

export interface ComposerInputEngineOptions<TItem> {
  readonly surfaceRef: RefObject<ComposerInputSurface | null>;
  readonly initialText?: string | undefined;
  readonly initialCursorPos?: number | undefined;
  readonly autoGrow?: boolean | undefined;
  readonly completion: ComposerInputCompletion<TItem>;
  /** Fired after user/programmatic edits (not silent hydrations/resets). */
  readonly onTextChange?: ((nextText: string) => void) | undefined;
  readonly submit: (opts?: { readonly onBusy?: 'queue' | 'steer' }) => void;
}

export interface ComposerInputEngine<TItem> {
  readonly text: string;
  readonly cursorPos: number;
  readonly completion: ActiveAutocomplete<TItem>;
  readonly capability: TextBufferCapability;
  setCursorPos: (caret: number) => void;
  setText: (
    nextText: string,
    nextCaret?: number,
    options?: { readonly notify?: boolean | undefined },
  ) => void;
  handleUserChange: (nextText: string, nextCaret?: number) => void;
  focusWithCaret: (
    nextText: string,
    nextCaret: number,
    options?: { readonly notify?: boolean | undefined; readonly forceSelection?: boolean | undefined },
  ) => void;
  focusCaret: (caret: number, options?: { readonly focus?: boolean | undefined }) => void;
  focus: () => void;
  resize: () => void;
}

export function useComposerInputEngine<TItem>(
  options: ComposerInputEngineOptions<TItem>,
): ComposerInputEngine<TItem> {
  const { surfaceRef, autoGrow = false, completion, onTextChange, submit } = options;
  const initialText = options.initialText ?? '';
  const [text, setTextState] = useState(initialText);
  const [cursorPos, setCursorPosState] = useState(options.initialCursorPos ?? initialText.length);
  const onTextChangeRef = useRef(onTextChange);
  onTextChangeRef.current = onTextChange;
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const caretFrameRef = useRef<number | null>(null);
  const caretGenerationRef = useRef(0);

  const invalidateCaretFrame = useCallback((): void => {
    caretGenerationRef.current += 1;
    if (caretFrameRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(caretFrameRef.current);
    }
    caretFrameRef.current = null;
  }, []);

  const scheduleCaretFrame = useCallback(
    (callback: () => void): void => {
      invalidateCaretFrame();
      const generation = caretGenerationRef.current;
      const run = (): void => {
        caretFrameRef.current = null;
        if (generation === caretGenerationRef.current) callback();
      };
      if (typeof requestAnimationFrame === 'function') {
        caretFrameRef.current = requestAnimationFrame(run);
      } else {
        run();
      }
    },
    [invalidateCaretFrame],
  );

  useLayoutEffect(() => invalidateCaretFrame, [invalidateCaretFrame]);

  const resize = useCallback((): void => {
    const surface = surfaceRef.current;
    if (isTextareaSurface(surface)) resizeComposerTextarea(surface);
  }, [surfaceRef]);

  const setCursorPos = useCallback(
    (caret: number): void => {
      invalidateCaretFrame();
      setCursorPosState(caret);
    },
    [invalidateCaretFrame],
  );

  const setText = useCallback(
    (nextText: string, nextCaret?: number, setOptions?: { readonly notify?: boolean | undefined }): void => {
      invalidateCaretFrame();
      setTextState(nextText);
      if (nextCaret !== undefined) {
        setCursorPosState(nextCaret);
      } else {
        setCursorPosState((previous) => Math.min(previous, nextText.length));
      }
      if (setOptions?.notify !== false) {
        onTextChangeRef.current?.(nextText);
      }
    },
    [invalidateCaretFrame],
  );

  const handleUserChange = useCallback(
    (nextText: string, nextCaret?: number): void => {
      setText(nextText, nextCaret ?? nextText.length, { notify: true });
    },
    [setText],
  );

  const focusWithCaret = useCallback(
    (
      nextText: string,
      nextCaret: number,
      focusOptions?: { readonly notify?: boolean | undefined; readonly forceSelection?: boolean | undefined },
    ): void => {
      setText(nextText, nextCaret, { notify: focusOptions?.notify });
      const surface = surfaceRef.current;
      if (surface !== null && !isTextareaSurface(surface)) {
        surface.setSelectionRange(nextCaret, nextCaret);
      }
      scheduleCaretFrame(() => {
        const current = surfaceRef.current;
        if (current === null) return;
        const rich = !isTextareaSurface(current);
        const element = composerSurfaceElement(current);
        const alreadyFocused = element?.ownerDocument?.activeElement === element;
        focusComposerSurface(current);
        if (!rich || !alreadyFocused || focusOptions?.forceSelection === true) {
          setComposerSurfaceSelection(current, nextCaret, nextCaret);
        }
        resize();
      });
    },
    [resize, scheduleCaretFrame, setText, surfaceRef],
  );

  const focusCaret = useCallback(
    (caret: number, caretOptions?: { readonly focus?: boolean | undefined }): void => {
      scheduleCaretFrame(() => {
        const current = surfaceRef.current;
        if (current === null) return;
        if (caretOptions?.focus !== false) focusComposerSurface(current);
        setComposerSurfaceSelection(current, caret, caret);
        resize();
      });
    },
    [resize, scheduleCaretFrame, surfaceRef],
  );

  const focus = useCallback((): void => {
    focusComposerSurface(surfaceRef.current);
  }, [surfaceRef]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: text is the resize trigger
  useLayoutEffect(() => {
    if (autoGrow) resize();
  }, [autoGrow, resize, text]);

  const completionMenu = useProviderAutocomplete(completion.provider, {
    text,
    cursorPos,
    ...(completion.disabled !== undefined ? { disabled: completion.disabled } : {}),
    ...(completion.hideWhenEmpty !== undefined ? { hideWhenEmpty: completion.hideWhenEmpty } : {}),
    onApply: (nextText, nextCaret) => focusWithCaret(nextText, nextCaret),
  });

  const capability = useTextBufferCapability({
    text,
    element: composerSurfaceElement(surfaceRef.current),
    getSelection: () => composerSurfaceSelection(surfaceRef.current, text.length),
    setText: (next, caret) => focusWithCaret(next, caret),
    submit: (opts) => submitRef.current(opts),
  });

  return useMemo(
    () => ({
      text,
      cursorPos,
      completion: completionMenu,
      capability,
      setCursorPos,
      setText,
      handleUserChange,
      focusWithCaret,
      focusCaret,
      focus,
      resize,
    }),
    [
      capability,
      completionMenu,
      cursorPos,
      focus,
      focusCaret,
      focusWithCaret,
      handleUserChange,
      resize,
      setCursorPos,
      setText,
      text,
    ],
  );
}
