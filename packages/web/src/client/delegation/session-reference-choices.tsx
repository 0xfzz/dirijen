/**
 * One row per chat mentioned in the draft: switch it between Delegate and
 * Recall, and see what a delegation means.
 */
import { findReferenceTokenIndex, type PromptReference } from '@dirijen/web-sdk';
import { Badge, Checkbox, defineSurface, IconButton, Label, SegmentedControl } from '@dirijen/web-sdk/ui';
import { folderName } from '@dirijen/web-sdk/ui/format';
import { WarningCircle, X } from '@phosphor-icons/react';
import type { DelegationSendPlan } from './delegation-send.ts';
import {
  delegateRefusal,
  type SessionChoice,
  sessionChoiceOf,
  switchSessionChoice,
} from './session-drop-actions.ts';

export interface SessionReferenceChoicesProps {
  readonly references: readonly PromptReference[];
  readonly currentSessionId: string;
  readonly cwd: string | undefined;
  readonly text: string;
  readonly plan: DelegationSendPlan;
  /** Why this chat cannot delegate at all, when it cannot. */
  readonly handOverRefused?: string | null | undefined;
  readonly onUpdate: (id: string, updater: (reference: PromptReference) => PromptReference) => void;
  readonly onRemove: (id: string) => void;
  readonly onInsert: (reference: PromptReference, caret?: number) => void;
}

export const SessionReferenceChoices = defineSurface('composer.sessionChoices', SessionReferenceChoicesView);

function SessionReferenceChoicesView(props: SessionReferenceChoicesProps) {
  const rows = props.references.filter((reference) => sessionChoiceOf(reference) !== null);
  if (rows.length === 0) return null;
  return (
    <div
      data-ui="composer-session-choices"
      className="space-y-1.5 border-b border-border-subtle px-3.5 py-1.5"
    >
      {rows.map((reference) => (
        <SessionChoiceRow key={reference.id} {...props} reference={reference} />
      ))}
      {props.plan.kind === 'blocked' ? (
        <p role="status" className="flex items-center gap-1.5 type-caption text-destructive">
          <WarningCircle size={13} aria-hidden="true" />
          {props.plan.message}
        </p>
      ) : null}
    </div>
  );
}

function SessionChoiceRow({
  reference,
  currentSessionId,
  cwd,
  text,
  onUpdate,
  onRemove,
  onInsert,
  handOverRefused = null,
}: SessionReferenceChoicesProps & { readonly reference: PromptReference }) {
  const choice = sessionChoiceOf(reference) as SessionChoice;
  const targetCwd = typeof reference.data?.['cwd'] === 'string' ? reference.data['cwd'] : undefined;
  const refusedByTarget = delegateRefusal({
    sessionId: reference.sessionId ?? reference.path,
    adapterId: reference.adapterId ?? '',
    title: reference.name,
    current: (reference.sessionId ?? reference.path) === currentSessionId,
    archived: false,
  });
  const refused = handOverRefused ?? refusedByTarget;
  const change = (next: SessionChoice): void => {
    if (next === choice) return;
    const replacement = switchSessionChoice(reference, next);
    if (replacement === null) return;
    const caret = findReferenceTokenIndex(text, reference.token);
    onRemove(reference.id);
    onInsert(replacement, caret < 0 ? undefined : caret);
  };
  const includeId = `include-context-${reference.id}`;

  return (
    <div data-ui="composer-session-choice" data-choice={choice} className="space-y-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <SegmentedControl<SessionChoice>
          aria-label={`Delegate or recall ${reference.name}`}
          value={choice}
          onValueChange={change}
          options={[
            {
              value: 'delegate',
              label: 'Delegate',
              ...(refused === null ? {} : { disabled: true, title: refused }),
            },
            { value: 'recall', label: 'Recall' },
          ]}
        />
        <span className="min-w-0 flex-1 truncate type-label text-foreground" title={reference.name}>
          {reference.name}
        </span>
        {targetCwd === undefined ? null : (
          <Badge variant="outline" size="sm" className="shrink-0">
            {folderName(targetCwd)}
          </Badge>
        )}
        <IconButton
          type="button"
          variant="ghost"
          size="icon-xs"
          label={`Remove ${reference.name}`}
          onClick={() => onRemove(reference.id)}
        >
          <X size={12} aria-hidden="true" />
        </IconButton>
      </div>
      {choice === 'delegate' ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          {targetCwd !== undefined && cwd !== undefined && targetCwd !== cwd ? (
            <span className="flex items-center gap-1 type-caption text-warning">
              <WarningCircle size={12} aria-hidden="true" />
              Works in a different folder
            </span>
          ) : (
            <span className="type-caption text-muted-foreground">This agent hands it over when ready</span>
          )}
          <Label htmlFor={includeId} className="flex items-center gap-1.5 type-caption text-muted-foreground">
            <Checkbox
              id={includeId}
              checked={reference.data?.['includeContext'] === true}
              onCheckedChange={(checked) =>
                onUpdate(reference.id, (current) => ({
                  ...current,
                  data: { ...current.data, includeContext: checked === true },
                }))
              }
            />
            Include this chat’s context
          </Label>
        </div>
      ) : null}
    </div>
  );
}
