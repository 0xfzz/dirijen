import { moveReferenceToken, type PromptReference, segmentPromptText } from '@dirijen/web-sdk';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  forwardRef,
  type KeyboardEvent,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { hasDraggedSessionType } from '../sidebar/session-drag.ts';
import { hasDraggedReferenceType, readDraggedReferenceId } from './drag-mime.ts';
import {
  charOffsetFromDomPoint,
  domChildrenMatchSegments,
  domPointForCharOffset,
  serializeEditorDom,
  setDomSelectionRange,
} from './editor/editor-dom.ts';
import { InlineMentionChip } from './editor/inline-mention-chip.tsx';

export { charOffsetFromDomPoint, serializeEditorDom } from './editor/editor-dom.ts';

export interface PromptSurfaceHandle {
  readonly element: HTMLElement | null;
  readonly focus: () => void;
  readonly getSelectionRange: () => { start: number; end: number };
  readonly setSelectionRange: (start: number, end?: number) => void;
  readonly offsetFromPoint: (clientX: number, clientY: number) => number;
}

interface PortalChipEntry {
  readonly key: string;
  readonly ref: PromptReference;
  readonly host: HTMLSpanElement;
}

interface DropIndicator {
  readonly left: number;
  readonly top: number;
  readonly height: number;
}

interface PromptEditorProps {
  readonly text: string;
  readonly references: readonly PromptReference[];
  readonly cwd?: string | undefined;
  readonly placeholder: string;
  readonly ariaLabel?: string;
  readonly enterKeyHint?: string;
  readonly className?: string;
  readonly onTextAndReferencesChange: (
    nextText: string,
    nextCaret: number,
    survivingRefIds?: Set<string>,
  ) => void;
  readonly onCursorChange: (caret: number) => void;
  readonly onMoveReference: (referenceId: string, caret: number) => void;
  readonly onRemoveReference: (referenceId: string) => void;
  readonly onRemoveFromText?: ((referenceId: string) => void) | undefined;
  readonly onUpdateReference?:
    | ((id: string, updater: (reference: PromptReference) => PromptReference) => void)
    | undefined;
  readonly onDropSession?: ((event: DragEvent<HTMLElement>, caret: number) => void) | undefined;
  readonly onPaste?: ((event: ClipboardEvent<HTMLDivElement>) => void) | undefined;
  readonly onKeyDown?: ((event: KeyboardEvent<HTMLDivElement>) => void) | undefined;
  readonly comboboxExpanded?: boolean | undefined;
  readonly comboboxControls?: string | undefined;
  readonly comboboxActiveDescendant?: string | undefined;
}

export const PromptEditor = forwardRef<PromptSurfaceHandle, PromptEditorProps>(function PromptEditor(
  {
    text,
    references,
    cwd,
    placeholder,
    ariaLabel = 'Prompt',
    enterKeyHint,
    className,
    onTextAndReferencesChange,
    onCursorChange,
    onMoveReference,
    onRemoveReference,
    onRemoveFromText,
    onUpdateReference,
    onDropSession,
    onPaste,
    onKeyDown,
    comboboxExpanded = false,
    comboboxControls,
    comboboxActiveDescendant,
  },
  forwardedRef,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const hostMapRef = useRef<Map<string, HTMLSpanElement>>(new Map());
  const pendingSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const draggedChipIdRef = useRef<string | null>(null);
  const [portals, setPortals] = useState<PortalChipEntry[]>([]);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null);

  const segments = useMemo(() => segmentPromptText(text, references), [references, text]);
  const textRef = useRef(text);
  textRef.current = text;
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;

  const touchOrCompact = useTouchOrCompact();
  const readSelectionRange = useCallback((): { start: number; end: number } => {
    const root = editorRef.current;
    if (!root) return { start: text.length, end: text.length };
    const sel = root.ownerDocument.defaultView?.getSelection() ?? document.getSelection();
    if (!sel || sel.rangeCount === 0) return { start: text.length, end: text.length };
    const range = sel.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
      return { start: text.length, end: text.length };
    }
    const start = charOffsetFromDomPoint(root, range.startContainer, range.startOffset);
    const end = range.collapsed ? start : charOffsetFromDomPoint(root, range.endContainer, range.endOffset);
    return start <= end ? { start, end } : { start: end, end: start };
  }, [text.length]);

  const pointToCharOffsetAndRect = useCallback(
    (clientX: number, clientY: number): { offset: number; indicator: DropIndicator | null } => {
      const root = editorRef.current;
      const box = containerRef.current;
      if (!root) return { offset: text.length, indicator: null };
      const doc = root.ownerDocument;
      let domNode: Node | null = null;
      let domOffset = 0;
      let caretRect: DOMRect | null = null;

      const docWithCaret = doc as Document & {
        caretPositionFromPoint?: (
          x: number,
          y: number,
        ) => { offsetNode: Node; offset: number; getClientRect?: () => DOMRect | null } | null;
      };
      if (typeof docWithCaret.caretPositionFromPoint === 'function') {
        const pos = docWithCaret.caretPositionFromPoint(clientX, clientY);
        if (pos && root.contains(pos.offsetNode)) {
          domNode = pos.offsetNode;
          domOffset = pos.offset;
          caretRect = pos.getClientRect?.() ?? null;
        }
      } else if (typeof doc.caretRangeFromPoint === 'function') {
        const range = doc.caretRangeFromPoint(clientX, clientY);
        if (range && root.contains(range.startContainer)) {
          domNode = range.startContainer;
          domOffset = range.startOffset;
          caretRect = range.getBoundingClientRect();
        }
      }

      if (domNode === null) {
        return { offset: text.length, indicator: null };
      }

      const offset = charOffsetFromDomPoint(root, domNode, domOffset);
      if (caretRect === null) {
        const mapped = domPointForCharOffset(root, offset);
        const r = doc.createRange();
        r.setStart(mapped.node, mapped.offset);
        r.collapse(true);
        caretRect = r.getBoundingClientRect();
      }
      let indicator: DropIndicator | null = null;
      if (box && caretRect && (caretRect.height > 0 || caretRect.top > 0)) {
        const boxRect = box.getBoundingClientRect();
        indicator = {
          left: Math.max(2, Math.min(boxRect.width - 4, caretRect.left - boxRect.left)),
          top: Math.max(2, caretRect.top - boxRect.top),
          height: Math.max(16, caretRect.height || 18),
        };
      }
      return { offset, indicator };
    },
    [text.length],
  );

  useImperativeHandle(
    forwardedRef,
    () => ({
      get element() {
        return editorRef.current;
      },
      focus() {
        editorRef.current?.focus();
      },
      getSelectionRange: readSelectionRange,
      setSelectionRange(start: number, end = start) {
        const root = editorRef.current;
        const target = { start, end };
        pendingSelectionRef.current = target;
        if (root && domChildrenMatchSegments(root, textRef.current, segmentsRef.current)) {
          setDomSelectionRange(root, start, end);
          queueMicrotask(() => {
            if (pendingSelectionRef.current === target) pendingSelectionRef.current = null;
          });
        }
      },
      offsetFromPoint(clientX: number, clientY: number) {
        return pointToCharOffsetAndRect(clientX, clientY).offset;
      },
    }),
    [pointToCharOffsetAndRect, readSelectionRange],
  );

  // Sync top-level DOM nodes with `(text, segments)` only when out of sync (external edits/chips/moves).
  useLayoutEffect(() => {
    const root = editorRef.current;
    if (!root) return;
    const doc = root.ownerDocument;
    const alreadySynced = domChildrenMatchSegments(root, text, segments);

    if (alreadySynced) {
      if (pendingSelectionRef.current !== null) {
        const { start, end } = pendingSelectionRef.current;
        pendingSelectionRef.current = null;
        if (doc.activeElement === root) {
          setDomSelectionRange(root, start, end);
        }
      }
      return;
    }

    const activeSelection =
      pendingSelectionRef.current ?? (doc.activeElement === root ? readSelectionRange() : null);
    pendingSelectionRef.current = null;

    const nextPortals: PortalChipEntry[] = [];
    const seenKeys = new Map<string, number>();
    const nextNodes: Node[] = [];

    for (const seg of segments) {
      if (seg.kind === 'text') {
        if (seg.text !== '') nextNodes.push(doc.createTextNode(seg.text));
      } else {
        const count = (seenKeys.get(seg.reference.id) ?? 0) + 1;
        seenKeys.set(seg.reference.id, count);
        const key = `${seg.reference.id}#${count}`;
        let host = hostMapRef.current.get(key);
        if (!host) {
          host = doc.createElement('span');
          host.contentEditable = 'false';
          hostMapRef.current.set(key, host);
        }
        host.setAttribute('data-mention-id', seg.reference.id);
        host.setAttribute('data-mention-token', seg.rawToken);
        host.setAttribute('data-mention-kind', seg.reference.kind);
        nextNodes.push(host);
        nextPortals.push({ key, ref: seg.reference, host });
      }
    }
    if (text.endsWith('\n')) {
      const br = doc.createElement('br');
      br.setAttribute('data-trailing-br', 'true');
      nextNodes.push(br);
    }

    // Prune unused host entries so removed chips clean up cleanly.
    const activeKeys = new Set(nextPortals.map((p) => p.key));
    for (const key of hostMapRef.current.keys()) {
      if (!activeKeys.has(key)) hostMapRef.current.delete(key);
    }

    root.replaceChildren(...nextNodes);
    setPortals((prev) => {
      if (
        prev.length === nextPortals.length &&
        prev.every(
          (p, idx) =>
            p.key === nextPortals[idx]?.key &&
            p.ref === nextPortals[idx]?.ref &&
            p.host === nextPortals[idx]?.host,
        )
      ) {
        return prev;
      }
      return nextPortals;
    });

    if (activeSelection !== null && doc.activeElement === root) {
      setDomSelectionRange(root, activeSelection.start, activeSelection.end);
    }
  }, [readSelectionRange, segments, text]);

  const handleInput = (): void => {
    pendingSelectionRef.current = null;
    const root = editorRef.current;
    if (!root) return;
    const { text: nextText, presentIds } = serializeEditorDom(root);
    const { start } = readSelectionRange();
    onTextAndReferencesChange(nextText, start, presentIds);
  };

  const updateCursorFromDom = (): void => {
    const { start } = readSelectionRange();
    onCursorChange(start);
  };

  const insertPlainTextAtSelection = (chunk: string): void => {
    const { start, end } = readSelectionRange();
    const nextText = `${text.slice(0, start)}${chunk}${text.slice(end)}`;
    const nextCaret = start + chunk.length;
    pendingSelectionRef.current = { start: nextCaret, end: nextCaret };
    onTextAndReferencesChange(nextText, nextCaret);
  };

  const handlePasteEvent = (event: ClipboardEvent<HTMLDivElement>): void => {
    onPaste?.(event);
    if (event.defaultPrevented) return;
    const plain = event.clipboardData?.getData('text/plain');
    if (plain === undefined) return;
    event.preventDefault();
    insertPlainTextAtSelection(plain.replace(/\r\n?/g, '\n'));
  };

  const handleKeyDownEvent = (event: KeyboardEvent<HTMLDivElement>): void => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;

    if (
      (event.key === 'Backspace' || event.key === 'Delete') &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      const { start, end } = readSelectionRange();
      if (start === end) {
        if (event.key === 'Backspace') {
          const hit = segments.find((seg) => seg.kind === 'reference' && seg.end === start);
          if (hit?.kind === 'reference') {
            event.preventDefault();
            pendingSelectionRef.current = { start: hit.start, end: hit.start };
            onRemoveReference(hit.reference.id);
            return;
          }
        } else {
          const hit = segments.find((seg) => seg.kind === 'reference' && seg.start === start);
          if (hit?.kind === 'reference') {
            event.preventDefault();
            pendingSelectionRef.current = { start: hit.start, end: hit.start };
            onRemoveReference(hit.reference.id);
            return;
          }
        }
      }
    }

    // On touch/compact, plain Enter inserts a newline cleanly instead of letting
    // contentEditable split DOM blocks and trigger a full replaceChildren teardown.
    if (
      event.key === 'Enter' &&
      !event.nativeEvent.isComposing &&
      (event.shiftKey || (touchOrCompact && !event.metaKey && !event.ctrlKey))
    ) {
      event.preventDefault();
      insertPlainTextAtSelection('\n');
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    const isRef = hasDraggedReferenceType(event.dataTransfer) || draggedChipIdRef.current !== null;
    if (!isRef && onDropSession === undefined) return;
    if (!isRef) {
      const hasSession = hasDraggedSessionType(event.dataTransfer);
      if (!hasSession) return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = isRef ? 'move' : 'copy';
    const { indicator } = pointToCharOffsetAndRect(event.clientX, event.clientY);
    setDropIndicator(indicator);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    setDropIndicator(null);
    const refId = readDraggedReferenceId(event.dataTransfer) ?? draggedChipIdRef.current;
    draggedChipIdRef.current = null;
    if (refId !== null && references.some((r) => r.id === refId)) {
      event.preventDefault();
      event.stopPropagation();
      const { offset } = pointToCharOffsetAndRect(event.clientX, event.clientY);
      const refObj = references.find((r) => r.id === refId);
      if (refObj) {
        const moved = moveReferenceToken(text, refObj, offset);
        pendingSelectionRef.current = { start: moved.caret, end: moved.caret };
      }
      editorRef.current?.focus();
      onMoveReference(refId, offset);
      return;
    }
    if (onDropSession !== undefined) {
      const hasSession = hasDraggedSessionType(event.dataTransfer);
      if (hasSession) {
        event.preventDefault();
        event.stopPropagation();
        const { offset } = pointToCharOffsetAndRect(event.clientX, event.clientY);
        editorRef.current?.focus();
        onDropSession(event, offset);
      }
    }
  };

  const focusEditorAtEnd = (event: { preventDefault: () => void }): void => {
    event.preventDefault();
    const root = editorRef.current;
    if (root === null) return;
    root.focus();
    const end = textRef.current.length;
    pendingSelectionRef.current = { start: end, end };
    setDomSelectionRange(root, end, end);
    onCursorChange(end);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: padding wrapper delegates click-to-focus to the contentEditable combobox textbox
    <div
      ref={containerRef}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) focusEditorAtEnd(event);
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) focusEditorAtEnd(event);
      }}
      className="relative cursor-text px-3.5 pt-2.5 pb-1 @[520px]/thread:px-4 @[520px]/thread:pt-3"
    >
      {text === '' ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2.5 left-3.5 select-none text-muted-foreground text-ui-md touch-or-compact:text-ui-xl @[520px]/thread:top-3 @[520px]/thread:left-4"
        >
          {placeholder}
        </span>
      ) : null}
      {dropIndicator !== null ? (
        <span
          aria-hidden="true"
          style={
            {
              '--drop-left': `${dropIndicator.left}px`,
              '--drop-top': `${dropIndicator.top}px`,
              '--drop-height': `${dropIndicator.height}px`,
            } as CSSProperties
          }
          className="pointer-events-none absolute top-(--drop-top) left-(--drop-left) h-(--drop-height) z-10 w-0.5 rounded-full bg-primary"
        />
      ) : null}
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        tabIndex={0}
        role="combobox"
        aria-expanded={comboboxExpanded}
        aria-controls={comboboxControls}
        aria-autocomplete="list"
        aria-activedescendant={comboboxActiveDescendant}
        aria-label={ariaLabel}
        data-ui="composer-input"
        data-prompt-text={text}
        enterKeyHint={enterKeyHint as 'enter' | 'send' | undefined}
        onInput={handleInput}
        onClick={updateCursorFromDom}
        onKeyUp={updateCursorFromDom}
        onPaste={handlePasteEvent}
        onKeyDown={handleKeyDownEvent}
        onDragOver={handleDragOver}
        onDragLeave={() => setDropIndicator(null)}
        onDrop={handleDrop}
        className={cn(
          'max-h-48 min-h-6 w-full overflow-y-auto whitespace-pre-wrap break-words text-foreground outline-none text-ui-md touch-or-compact:text-ui-xl coarse:min-h-11 short-landscape:max-h-24 @[520px]/thread:min-h-8',
          className,
        )}
      />
      {portals.map((entry) =>
        createPortal(
          <InlineMentionChip
            key={entry.key}
            refItem={entry.ref}
            cwd={cwd}
            onRemove={onRemoveReference}
            onRemoveFromText={onRemoveFromText}
            onUpdateReference={onUpdateReference}
            onDragChipStart={(id) => {
              draggedChipIdRef.current = id;
            }}
            onDragChipEnd={() => {
              draggedChipIdRef.current = null;
              setDropIndicator(null);
            }}
          />,
          entry.host,
        ),
      )}
    </div>
  );
});
