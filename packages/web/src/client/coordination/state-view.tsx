/**
 * State tab: shared run key-value inspector and an optimistic, version-checked
 * editor. The editor opens inline under the list; deletes still confirm in a dialog.
 */

import type { CoordParticipantDto, CoordStateEntryDto } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  IconButton,
  SearchInput,
  Slot,
} from '@dirijen/web-sdk/ui';
import { Database, PencilSimple, Plus, Trash } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { coordinationErrorCopy } from '../lib/coordination-target-errors.ts';
import { buildParticipantIndex } from './activity-model.ts';
import { StateConflictNotice, StateEditor } from './roster/state-editor.tsx';
import { isInternalStateKey, selectParticipantByRef } from './selectors.ts';
import { AgentsTabEmptyState } from './tab-empty-state.tsx';

const SHARED_STATE_HINT = 'Keys agents share during a run, such as tasks, claims and verdicts, show up here.';

function formatEntryValue(value: unknown, pretty = false): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, pretty ? 2 : undefined) ?? 'null';
  } catch {
    return String(value);
  }
}

/** One-line card preview: strings as written, an object's summary field, else compact JSON. */
function entryPreview(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const summary = (value as Record<string, unknown>)['summary'];
    if (typeof summary === 'string' && summary.trim() !== '') return summary;
  }
  return formatEntryValue(value, false);
}

function parseInputValue(raw: string, asPlainString: boolean): unknown {
  if (asPlainString) return raw;
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  return JSON.parse(trimmed) as unknown;
}

function isVersionConflictError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const code = (err as { code?: unknown }).code;
    const status = (err as { status?: unknown }).status;
    if (code === 'VERSION_CONFLICT' || status === 409) return true;
  }
  const msg = describeError(err);
  return /VERSION_CONFLICT|version conflict|409/i.test(msg);
}

export interface StateViewProps {
  readonly rootId: string | null;
  readonly entries: readonly CoordStateEntryDto[];
  readonly participants: readonly CoordParticipantDto[];
  readonly onPut: (key: string, value: unknown, expectedVersion?: number) => Promise<void>;
  readonly onDelete: (key: string, expectedVersion?: number) => Promise<boolean>;
  readonly onRefresh: () => Promise<readonly CoordStateEntryDto[] | undefined>;
  readonly onOpenAgent?: ((participant: CoordParticipantDto) => void) | undefined;
}

export function StateView({
  rootId,
  entries,
  participants,
  onPut,
  onDelete,
  onRefresh,
  onOpenAgent,
}: StateViewProps) {
  const [prefix, setPrefix] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [editMode, setEditMode] = useState<'create' | 'edit'>('create');
  const [editKey, setEditKey] = useState('');
  const [editRawValue, setEditRawValue] = useState('{\n  \n}');
  const [editExpectedVersion, setEditExpectedVersion] = useState<number | undefined>(undefined);
  const [asPlainString, setAsPlainString] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictDetected, setConflictDetected] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CoordStateEntryDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [editorSession, setEditorSession] = useState(0);

  const participantIndex = useMemo(() => buildParticipantIndex(participants), [participants]);
  const visibleEntries = useMemo(() => entries.filter((entry) => !isInternalStateKey(entry.key)), [entries]);

  // Another agent saving the key we are editing makes our expected version stale.
  const editedVersion =
    editOpen && editMode === 'edit' ? visibleEntries.find((e) => e.key === editKey)?.version : undefined;
  useEffect(() => {
    if (
      editedVersion !== undefined &&
      editExpectedVersion !== undefined &&
      editedVersion > editExpectedVersion
    ) {
      setConflictDetected(true);
    }
  }, [editedVersion, editExpectedVersion]);

  const filtered = useMemo(() => {
    const q = prefix.trim().toLowerCase();
    if (q === '') return visibleEntries;
    return visibleEntries.filter((entry) => {
      const updater = selectParticipantByRef(participantIndex, entry.updatedBy);
      const updaterLabel = updater?.name?.trim() || updater?.role || entry.updatedBy;
      return (
        entry.key.toLowerCase().includes(q) ||
        updaterLabel.toLowerCase().includes(q) ||
        entry.updatedBy.toLowerCase().includes(q)
      );
    });
  }, [visibleEntries, participantIndex, prefix]);

  const openCreate = (): void => {
    setEditorSession((n) => n + 1);
    setEditMode('create');
    setEditKey('');
    setEditRawValue('{\n  "status": "ready"\n}');
    setEditExpectedVersion(0);
    setAsPlainString(false);
    setFormError(null);
    setConflictDetected(false);
    setEditOpen(true);
  };

  const openEdit = (entry: CoordStateEntryDto): void => {
    setEditorSession((n) => n + 1);
    setEditMode('edit');
    setEditKey(entry.key);
    const isString = typeof entry.value === 'string';
    setAsPlainString(isString);
    setEditRawValue(formatEntryValue(entry.value, true));
    setEditExpectedVersion(entry.version);
    setFormError(null);
    setConflictDetected(false);
    setEditOpen(true);
  };

  const closeEditor = (): void => {
    if (saving) return;
    setEditOpen(false);
  };

  const submitSave = async (): Promise<void> => {
    const key = editKey.trim();
    if (key === '') {
      setFormError('Key is required.');
      return;
    }
    let parsedValue: unknown;
    try {
      parsedValue = parseInputValue(editRawValue, asPlainString);
    } catch (caught) {
      setFormError(`Invalid JSON: ${describeError(caught)}`);
      return;
    }
    setSaving(true);
    setFormError(null);
    setConflictDetected(false);
    try {
      await onPut(key, parsedValue, editExpectedVersion);
      setEditOpen(false);
    } catch (caught) {
      const conflict = isVersionConflictError(caught);
      setConflictDetected(conflict);
      setFormError(coordinationErrorCopy(caught).message);
    } finally {
      setSaving(false);
    }
  };

  const reloadLatestForEdit = async (): Promise<void> => {
    const refreshed = await onRefresh();
    const latest = (refreshed ?? entries).find((entry) => entry.key === editKey.trim());
    if (latest !== undefined) {
      setEditExpectedVersion(latest.version);
      setEditRawValue(formatEntryValue(latest.value, true));
      setAsPlainString(typeof latest.value === 'string');
    }
    setConflictDetected(false);
    setFormError(null);
  };

  const confirmDelete = async (): Promise<void> => {
    if (deleteTarget === null) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await onDelete(deleteTarget.key, deleteTarget.version);
      setDeleteTarget(null);
    } catch (caught) {
      setDeleteError(coordinationErrorCopy(caught).message);
    } finally {
      setDeleting(false);
    }
  };

  if (rootId === null) {
    return (
      <AgentsTabEmptyState
        dataUi="coordination-state-empty"
        icon={<Database size={18} aria-hidden="true" />}
        title="No coordination run yet"
        hint={SHARED_STATE_HINT}
      />
    );
  }

  // Before the first key there is nothing to head or filter.
  const blank = visibleEntries.length === 0 && !editOpen;
  const headerSlot = <Slot id="agents.state.header.actions" context={{ rootId, entries }} />;
  const addKeyButton = (
    <Button type="button" size="xs" variant="outline" responsiveTouch onClick={openCreate}>
      <Plus size={12} aria-hidden="true" />
      <span>Add key</span>
    </Button>
  );

  return (
    <div data-ui="coordination-state-view" className="flex min-h-0 flex-1 flex-col">
      {blank ? null : (
        <div className="flex items-start justify-between gap-2 px-3 pt-4 pb-2">
          <div className="min-w-0">
            <h2 className="m-0 text-ui-xs font-semibold text-foreground">Shared state</h2>
            <p className="m-0 type-dense-table text-muted-foreground">Run key-value, versioned</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {headerSlot}
            {addKeyButton}
          </div>
        </div>
      )}
      {visibleEntries.length > 4 ? (
        <div className="px-3 pb-2">
          <SearchInput
            aria-label="Filter state keys"
            value={prefix}
            onValueChange={setPrefix}
            placeholder="Filter prefix or agent…"
            wrapperClassName="w-full"
            className="h-7 text-ui-xs"
          />
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-3">
        {blank ? (
          <AgentsTabEmptyState
            dataUi="coordination-state-blank"
            icon={<Database size={18} aria-hidden="true" />}
            title="No shared state yet"
            hint={SHARED_STATE_HINT}
            action={
              <div className="flex items-center justify-center gap-1.5">
                {headerSlot}
                {addKeyButton}
              </div>
            }
          />
        ) : filtered.length === 0 && visibleEntries.length > 0 ? (
          <EmptyState
            variant="list"
            title="No entries match your filter."
            action={
              <Button type="button" size="xs" variant="outline" responsiveTouch onClick={() => setPrefix('')}>
                Clear filter
              </Button>
            }
          />
        ) : (
          <div className="flex flex-col gap-2">
            {filtered.map((entry) => (
              <StateEntryCard
                key={entry.key}
                entry={entry}
                participantIndex={participantIndex}
                onEdit={() => openEdit(entry)}
                onDelete={() => {
                  setDeleteError(null);
                  setDeleteTarget(entry);
                }}
                onOpenAgent={onOpenAgent}
              />
            ))}
          </div>
        )}

        {editOpen ? (
          <div className="mt-3 flex flex-col gap-2">
            {conflictDetected ? (
              <StateConflictNotice saving={saving} onReload={() => void reloadLatestForEdit()} />
            ) : null}
            <StateEditor
              key={editorSession}
              mode={editMode}
              keyName={editKey}
              rawValue={editRawValue}
              asPlainString={asPlainString}
              saving={saving}
              formError={formError}
              onKeyChange={setEditKey}
              onRawValueChange={setEditRawValue}
              onTogglePlainString={() => setAsPlainString((prev) => !prev)}
              onSave={() => void submitSave()}
              onCancel={closeEditor}
            />
          </div>
        ) : null}
      </div>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        {deleteTarget !== null ? (
          <>
            <DialogHeader>
              <DialogTitle>{`Delete "${deleteTarget.key}"?`}</DialogTitle>
              <DialogDescription>
                Removes this shared key (currently at version {deleteTarget.version}).
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              {deleteError !== null ? (
                <Alert variant="destructive">
                  <AlertDescription className="text-ui-xs">{deleteError}</AlertDescription>
                </Alert>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="xs"
                variant="destructive"
                loading={deleting}
                onClick={() => void confirmDelete()}
              >
                Delete key
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </Dialog>
    </div>
  );
}

function StateEntryCard({
  entry,
  participantIndex,
  onEdit,
  onDelete,
  onOpenAgent,
}: {
  readonly entry: CoordStateEntryDto;
  readonly participantIndex: ReturnType<typeof buildParticipantIndex>;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
  readonly onOpenAgent?: ((participant: CoordParticipantDto) => void) | undefined;
}) {
  const updater = selectParticipantByRef(participantIndex, entry.updatedBy);
  const updaterLabel = updater?.name?.trim() || updater?.role || entry.updatedBy;

  return (
    <div
      data-ui="coordination-state-entry"
      data-state-key={entry.key}
      className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-card px-3 py-2 text-ui-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 truncate type-identifier font-semibold text-foreground" title={entry.key}>
            {entry.key}
          </span>
          <Badge variant="secondary" size="sm" className="shrink-0 tabular-nums" mono>
            {`v${entry.version}`}
          </Badge>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            type="button"
            size="icon-xs"
            variant="outline"
            label={`Edit ${entry.key}`}
            onClick={onEdit}
            className="rounded-lg text-muted-foreground hover:text-foreground touch-or-compact:size-9"
          >
            <PencilSimple size={12} aria-hidden="true" />
          </IconButton>
          <IconButton
            type="button"
            size="icon-xs"
            variant="outline"
            label={`Delete ${entry.key}`}
            onClick={onDelete}
            className="rounded-lg text-muted-foreground hover:text-destructive touch-or-compact:size-9"
          >
            <Trash size={12} aria-hidden="true" />
          </IconButton>
        </div>
      </div>

      <div className="min-w-0 text-ui-xs text-foreground">
        <DisplayTarget
          input={{
            id: `coord-state:${entry.rootId}:${entry.key}`,
            domain: 'coordination.state',
            kind: 'state-entry',
            surface: 'inspector',
            payload: entry,
            context: { compact: true },
          }}
          fallback={
            <span className="line-clamp-2 break-words text-ui-xs text-foreground">
              {entryPreview(entry.value)}
            </span>
          }
        />
      </div>

      <div className="flex min-w-0 items-center gap-1 whitespace-nowrap type-dense-table text-muted-foreground">
        <span className="shrink-0">Updated by</span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={updater === undefined || onOpenAgent === undefined}
          onClick={() => {
            if (updater !== undefined) onOpenAgent?.(updater);
          }}
          className="h-5 min-h-0 min-w-0 truncate px-1 py-0 type-dense-table text-muted-foreground hover:text-foreground disabled:opacity-100 touch-or-compact:min-h-9"
          title={entry.updatedBy}
        >
          {updaterLabel}
        </Button>
        <span className="shrink-0" aria-hidden="true">
          ·
        </span>
        <span className="shrink-0 tabular-nums" title={new Date(entry.updatedAt).toISOString()}>
          {`expectedVersion ${entry.version}`}
        </span>
      </div>
    </div>
  );
}
