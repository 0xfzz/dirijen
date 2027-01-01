/**
 * Inline editor for one shared-state key. Sits under the key list (not in a
 * dialog) so the version-checked save and its conflict callout stay in view.
 */

import { Alert, AlertDescription, Button, defineSurface, Input, Label, Textarea } from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useRef } from 'react';

export function isValidJsonText(raw: string): boolean {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

export const StateConflictNotice = defineSurface('agents.stateConflict', StateConflictNoticeView);

/** Shown above the editor when another agent saved the key while it was open. */
function StateConflictNoticeView({
  saving,
  onReload,
}: {
  readonly saving: boolean;
  readonly onReload: () => void;
}) {
  return (
    <div
      data-ui="coordination-state-conflict"
      className="flex flex-col items-start gap-2 rounded-lg border border-transparent bg-muted px-3 py-2"
    >
      <WarningCircle size={14} className="shrink-0 text-warning" aria-hidden="true" />
      <p className="m-0 type-caption text-foreground">
        Updated by another agent while you edited. Reload latest before saving.
      </p>
      <Button type="button" size="xs" variant="outline" disabled={saving} onClick={onReload}>
        <ArrowsClockwise size={12} aria-hidden="true" />
        <span>Reload</span>
      </Button>
    </div>
  );
}

export interface StateEditorProps {
  readonly mode: 'create' | 'edit';
  readonly keyName: string;
  readonly rawValue: string;
  readonly asPlainString: boolean;
  readonly saving: boolean;
  readonly formError: string | null;
  readonly onKeyChange: (key: string) => void;
  readonly onRawValueChange: (raw: string) => void;
  readonly onTogglePlainString: () => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}

function modeStatusLabel(asPlainString: boolean, rawValue: string): string {
  if (asPlainString) return 'Plain string mode';
  return isValidJsonText(rawValue) ? 'JSON mode · valid' : 'JSON mode · invalid JSON';
}

export const StateEditor = defineSurface('agents.stateEditor', StateEditorView);

function StateEditorView({
  mode,
  keyName,
  rawValue,
  asPlainString,
  saving,
  formError,
  onKeyChange,
  onRawValueChange,
  onTogglePlainString,
  onSave,
  onCancel,
}: StateEditorProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const valueRef = useRef<HTMLTextAreaElement>(null);
  // Mounted fresh per open (see state-view), so this brings the editor into view and focuses it once.
  useEffect(() => {
    sectionRef.current?.scrollIntoView?.({ block: 'nearest' });
    valueRef.current?.focus();
  }, []);
  const title = mode === 'edit' ? `Edit ${keyName}` : 'New shared key';
  const saveLabel = mode === 'edit' && keyName.trim() !== '' ? `Save ${keyName.trim()}` : 'Save entry';

  return (
    <section
      ref={sectionRef}
      data-ui="coordination-state-editor"
      aria-label={title}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-surface-subtle px-3 py-2"
      // Escape is the editor's cancel; the design has no visible cancel control.
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !saving) onCancel();
      }}
    >
      <div className="flex flex-col gap-0.5">
        <h3 className="m-0 text-ui-xs font-normal text-foreground">{title}</h3>
        <p className="m-0 type-dense-table text-muted-foreground">Value · JSON or plain string</p>
      </div>

      {mode === 'create' ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor="state-key-input" className="type-dense-table text-muted-foreground">
            Key
          </Label>
          <Input
            id="state-key-input"
            value={keyName}
            disabled={saving}
            onChange={(event) => onKeyChange(event.target.value)}
            placeholder="plan.phase"
            className="h-8 type-identifier"
          />
        </div>
      ) : null}

      {formError !== null ? (
        <Alert variant="destructive">
          <WarningCircle size={15} aria-hidden="true" />
          <AlertDescription className="text-ui-xs">{formError}</AlertDescription>
        </Alert>
      ) : null}

      <Textarea
        ref={valueRef}
        id="state-value-input"
        aria-label={`Value for ${keyName.trim() === '' ? 'new key' : keyName.trim()}`}
        value={rawValue}
        disabled={saving}
        onChange={(event) => onRawValueChange(event.target.value)}
        className="min-h-48 bg-card type-code"
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={saving}
          onClick={onTogglePlainString}
          className="h-6 min-h-6 px-1.5 type-dense-table text-muted-foreground hover:text-foreground touch-or-compact:min-h-11"
        >
          {modeStatusLabel(asPlainString, rawValue)}
        </Button>
        <div className="flex items-center gap-1.5">
          <Button type="button" size="compact" loading={saving} onClick={onSave}>
            {saveLabel}
          </Button>
        </div>
      </div>
    </section>
  );
}
