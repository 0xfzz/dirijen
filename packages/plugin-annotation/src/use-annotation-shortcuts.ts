import { useEffect, useRef } from 'react';
import { bindEditorShortcuts, type EditorShortcutHandlers } from './editor-logic.ts';
import type { KeyboardPort } from './ports.ts';

export interface UseAnnotationShortcutsOptions {
  readonly open: boolean;
  readonly busy: boolean;
  readonly exporting: boolean;
  readonly noteEditorOpen: boolean;
  readonly hasSelection: boolean;
  readonly keyboard: KeyboardPort;
  readonly handlers: EditorShortcutHandlers;
}

/** Bind editor keyboard shortcuts while the dialog is open. */
export function useAnnotationShortcuts({
  open,
  busy,
  exporting,
  noteEditorOpen,
  hasSelection,
  keyboard,
  handlers,
}: UseAnnotationShortcutsOptions): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    if (!open) return;
    return bindEditorShortcuts(keyboard, () => ({ noteEditorOpen, busy, exporting, hasSelection }), {
      closeNote: () => handlersRef.current.closeNote(),
      cancel: () => handlersRef.current.cancel(),
      attach: () => handlersRef.current.attach?.(),
      undo: () => handlersRef.current.undo(),
      redo: () => handlersRef.current.redo(),
      deleteSelected: () => handlersRef.current.deleteSelected(),
      selectTool: (tool) => handlersRef.current.selectTool(tool),
    });
  }, [busy, exporting, hasSelection, keyboard, noteEditorOpen, open]);
}
