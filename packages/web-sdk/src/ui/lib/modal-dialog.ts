/**
 * Shared native `<dialog>` lifecycle for Dialog and Sheet: `.showModal()`
 * top-layer activation, initial focus safety, drag-out-safe backdrop click,
 * Escape/cancel dismissal, and focus restoration on close.
 */

import * as React from 'react';

export interface UseModalDialogOptions {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly dismissible?: boolean | undefined;
  /** Separate backdrop click dismissal from Escape cancellation (defaults to `dismissible`). */
  readonly dismissOnBackdrop?: boolean | undefined;
  /**
   * When the element focused on open is inside this selector, move focus to the
   * dialog surface instead so touch pickers/headers do not steal initial focus.
   */
  readonly focusContainerSelector: string;
}

export interface ModalDialogController {
  readonly dialogRef: React.RefObject<HTMLDialogElement | null>;
  readonly titleId: string;
  readonly descriptionId: string;
  readonly titleMounted: boolean;
  readonly descriptionMounted: boolean;
  readonly registerTitle: (mounted: boolean) => void;
  readonly registerDescription: (mounted: boolean) => void;
  readonly close: () => void;
  readonly handleCancel: (
    event: React.SyntheticEvent<HTMLDialogElement>,
    onCancel?: ((event: React.SyntheticEvent<HTMLDialogElement>) => void) | undefined,
  ) => void;
}

export function useModalDialog({
  open,
  onOpenChange,
  dismissible = true,
  dismissOnBackdrop = dismissible,
  focusContainerSelector,
}: UseModalDialogOptions): ModalDialogController {
  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const titleId = React.useId();
  const descriptionId = React.useId();
  const [titleCount, setTitleCount] = React.useState(0);
  const [descriptionCount, setDescriptionCount] = React.useState(0);
  const onOpenChangeRef = React.useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const dismissibleRef = React.useRef(dismissible);
  dismissibleRef.current = dismissible;
  const dismissOnBackdropRef = React.useRef(dismissOnBackdrop);
  dismissOnBackdropRef.current = dismissOnBackdrop;

  const registerTitle = React.useCallback((mounted: boolean) => {
    setTitleCount((count) => Math.max(0, count + (mounted ? 1 : -1)));
  }, []);
  const registerDescription = React.useCallback((mounted: boolean) => {
    setDescriptionCount((count) => Math.max(0, count + (mounted ? 1 : -1)));
  }, []);

  const close = React.useCallback(() => {
    onOpenChangeRef.current(false);
  }, []);

  React.useLayoutEffect(() => {
    const node = dialogRef.current;
    if (!open || node === null) return;
    if (!node.open) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      node.showModal();
      // If no body control grabbed focus on open (e.g. touch pickers), move
      // initial modal focus off header buttons onto the dialog container.
      if (document.activeElement?.closest(focusContainerSelector) !== null) {
        node.focus({ preventScroll: true });
      }
    }
    let pointerDownTarget: EventTarget | null = null;
    const handlePointerDown = (event: PointerEvent): void => {
      pointerDownTarget = event.target;
    };
    const handleBackdropClick = (event: MouseEvent): void => {
      const startedOnBackdrop = pointerDownTarget === node;
      pointerDownTarget = null;
      if (dismissOnBackdropRef.current && event.target === node && startedOnBackdrop) {
        onOpenChangeRef.current(false);
      }
    };
    node.addEventListener('pointerdown', handlePointerDown);
    node.addEventListener('click', handleBackdropClick);
    return () => {
      node.removeEventListener('pointerdown', handlePointerDown);
      node.removeEventListener('click', handleBackdropClick);
      if (node.open) node.close();
      const target = returnFocusRef.current;
      if (target?.isConnected === true) {
        returnFocusRef.current = null;
        requestAnimationFrame(() => target.focus({ preventScroll: true }));
      }
    };
  }, [focusContainerSelector, open]);

  const handleCancel = React.useCallback(
    (
      event: React.SyntheticEvent<HTMLDialogElement>,
      onCancel?: (event: React.SyntheticEvent<HTMLDialogElement>) => void,
    ) => {
      onCancel?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (dismissibleRef.current) onOpenChangeRef.current(false);
    },
    [],
  );

  return {
    dialogRef,
    titleId,
    descriptionId,
    titleMounted: titleCount > 0,
    descriptionMounted: descriptionCount > 0,
    registerTitle,
    registerDescription,
    close,
    handleCancel,
  };
}
