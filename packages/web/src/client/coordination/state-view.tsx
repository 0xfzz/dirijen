/**
 * State tab: shared run key-value inspector and optimistic version-checked editor.
 */

import type { CoordParticipantDto, CoordStateEntryDto } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  CopyButton,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Label,
  SearchInput,
  Slot,
  Textarea,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowsClockwise,
  CaretRight,
  Database,
  PencilSimple,
  Plus,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { coordinationErrorCopy } from './coordination-target-errors.ts';

function formatEntryValue(value: unknown, pretty = false): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, pretty ? 2 : undefined) ?? 'null';
  } catch {
    return String(value);
  }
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
  const msg = err instanceof Error ? err.message : String(err);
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
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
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

  const byId = useMemo(
    () => new Map(participants.map((participant) => [participant.id, participant])),
    [participants],
  );
  const byAddress = useMemo(
    () => new Map(participants.map((participant) => [participant.address, participant])),
    [participants],
  );

  const filtered = useMemo(() => {
    const q = prefix.trim().toLowerCase();
    if (q === '') return entries;
    return entries.filter((entry) => {
      const updater = byId.get(entry.updatedBy) ?? byAddress.get(entry.updatedBy);
      const updaterLabel = updater?.name?.trim() || updater?.role || entry.updatedBy;
      return (
        entry.key.toLowerCase().includes(q) ||
        updaterLabel.toLowerCase().includes(q) ||
        entry.updatedBy.toLowerCase().includes(q)
      );
    });
  }, [byAddress, byId, entries, prefix]);

  const toggleExpanded = (key: string): void => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const openCreate = (): void => {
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
      setFormError(`Invalid JSON: ${caught instanceof Error ? caught.message : String(caught)}`);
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
      <div className="flex min-h-0 flex-1 flex-col" data-ui="coordination-state-empty">
        <EmptyState
          icon={<Database size={22} aria-hidden="true" />}
          title="No shared state yet"
          hint="Agents can store shared keys here to coordinate tasks, claims, and verdicts."
        />
      </div>
    );
  }

  return (
    <div data-ui="coordination-state-view" className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-2">
        <SearchInput
          aria-label="Filter state keys"
          value={prefix}
          onValueChange={setPrefix}
          placeholder="Filter prefix or agent…"
          wrapperClassName="min-w-32 flex-1"
          className="h-7 text-ui-xs"
        />
        <Slot id="agents.state.header.actions" context={{ rootId, entries }} />
        <Button type="button" size="xs" variant="outline" onClick={openCreate}>
          <Plus size={12} aria-hidden="true" />
          <span>Add key</span>
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {filtered.length === 0 ? (
          <EmptyState
            variant="list"
            icon={<Database size={18} aria-hidden="true" />}
            title={entries.length === 0 ? 'No shared state yet' : 'No entries match this filter'}
            hint="Agents can store shared keys here to coordinate tasks, claims, and verdicts."
            action={
              entries.length === 0 ? (
                <Button type="button" size="xs" variant="outline" onClick={openCreate}>
                  Create first key
                </Button>
              ) : (
                <Button type="button" size="xs" variant="outline" onClick={() => setPrefix('')}>
                  Reset filter
                </Button>
              )
            }
          />
        ) : (
          <div className="space-y-2">
            {filtered.map((entry) => {
              const updater = byId.get(entry.updatedBy) ?? byAddress.get(entry.updatedBy);
              const updaterLabel = updater?.name?.trim() || updater?.role || entry.updatedBy;
              const expanded = expandedKeys.has(entry.key);
              const prettyValue = formatEntryValue(entry.value, true);
              return (
                <div
                  key={entry.key}
                  data-ui="coordination-state-entry"
                  data-state-key={entry.key}
                  className="rounded-lg border border-border/70 bg-card/50 px-3 py-2 text-ui-xs"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? 'Collapse' : 'Expand'} ${entry.key}`}
                        onClick={() => toggleExpanded(entry.key)}
                        className="h-6 min-h-6 min-w-0 gap-1 truncate px-1 py-0.5 text-left font-mono text-ui-xs font-semibold text-foreground hover:bg-muted/40 touch-or-compact:min-h-9"
                        title={entry.key}
                      >
                        <CaretRight
                          size={10}
                          aria-hidden="true"
                          className={cn(
                            'shrink-0 text-muted-foreground transition-transform',
                            expanded ? 'rotate-90' : '',
                          )}
                        />
                        <span className="truncate">{entry.key}</span>
                      </Button>
                      <Badge
                        variant="outline"
                        size="sm"
                        className="shrink-0 font-mono text-ui-2xs tabular-nums"
                      >
                        {`v${entry.version}`}
                      </Badge>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <CopyButton
                        text={prettyValue}
                        label={`Copy ${entry.key}`}
                        idleText=""
                        copiedText=""
                        iconSize={11}
                        className="h-6 min-h-0 px-1 touch-or-compact:min-h-9"
                      />
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Edit ${entry.key}`}
                        onClick={() => openEdit(entry)}
                        className="size-6 text-muted-foreground hover:text-foreground touch-or-compact:size-9"
                      >
                        <PencilSimple size={12} aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Delete ${entry.key}`}
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(entry);
                        }}
                        className="size-6 text-muted-foreground hover:text-destructive touch-or-compact:size-9"
                      >
                        <Trash size={12} aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                  <div className="mt-1 flex min-w-0 items-center gap-1.5 pl-4 text-ui-2xs text-muted-foreground">
                    {expanded ? null : (
                      <>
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
                            <span className="min-w-0 truncate font-mono">
                              {formatEntryValue(entry.value, false)}
                            </span>
                          }
                        />
                        <span className="shrink-0" aria-hidden="true">
                          ·
                        </span>
                      </>
                    )}
                    <span className="shrink-0">updated by</span>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={updater === undefined || onOpenAgent === undefined}
                      onClick={() => {
                        if (updater !== undefined) onOpenAgent?.(updater);
                      }}
                      className="h-5 min-h-0 min-w-0 truncate px-1 py-0 text-ui-2xs text-muted-foreground hover:text-foreground disabled:opacity-100 touch-or-compact:min-h-9"
                      title={entry.updatedBy}
                    >
                      {updaterLabel}
                    </Button>
                    <span className="shrink-0" aria-hidden="true">
                      ·
                    </span>
                    <span className="shrink-0 tabular-nums" title={new Date(entry.updatedAt).toISOString()}>
                      {formatRelativeTime(entry.updatedAt)}
                    </span>
                  </div>
                  {expanded ? (
                    <pre className="m-0 mt-1.5 max-h-48 overflow-auto rounded-md border border-border/60 bg-background/70 p-2 font-mono text-ui-2xs text-foreground">
                      {prettyValue}
                    </pre>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Dialog
        open={editOpen}
        onOpenChange={(open) => {
          if (!open && !saving) setEditOpen(false);
        }}
      >
        {editOpen ? (
          <>
            <DialogHeader>
              <DialogTitle>{editMode === 'create' ? 'Write state entry' : `Update ${editKey}`}</DialogTitle>
              <DialogDescription>
                Shared key-value state for this run. Updates check the current version to prevent overwriting
                newer edits.
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="state-key-input" className="text-ui-2xs text-muted-foreground">
                  Key
                </Label>
                <Input
                  id="state-key-input"
                  value={editKey}
                  disabled={editMode === 'edit' || saving}
                  onChange={(event) => setEditKey(event.target.value)}
                  placeholder="plan.phase"
                  className="h-8 font-mono text-ui-xs"
                />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <Label htmlFor="state-value-input" className="text-ui-2xs text-muted-foreground">
                    Value
                  </Label>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setAsPlainString((prev) => !prev)}
                    className="h-auto px-1 py-0 text-ui-2xs text-muted-foreground underline hover:text-foreground"
                  >
                    {asPlainString ? 'Switch to JSON mode' : 'Treat input as plain string'}
                  </Button>
                </div>
                <Textarea
                  id="state-value-input"
                  value={editRawValue}
                  disabled={saving}
                  onChange={(event) => setEditRawValue(event.target.value)}
                  className="min-h-28 font-mono text-ui-xs"
                />
              </div>
              {editExpectedVersion !== undefined ? (
                <p className="m-0 text-ui-2xs text-muted-foreground">
                  {`Updating from version ${editExpectedVersion}. If another agent saves first, you'll be asked to reload.`}
                </p>
              ) : null}
              {formError !== null ? (
                <Alert variant="destructive">
                  <WarningCircle size={13} aria-hidden="true" />
                  <AlertDescription className="flex flex-wrap items-center gap-2 text-ui-xs">
                    <span className="min-w-0 flex-1">{formError}</span>
                    {conflictDetected ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void reloadLatestForEdit()}
                      >
                        <ArrowsClockwise size={11} aria-hidden="true" />
                        <span>Reload latest</span>
                      </Button>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={() => setEditOpen(false)}
              >
                Cancel
              </Button>
              <Button type="button" size="xs" disabled={saving} onClick={() => void submitSave()}>
                {saving ? 'Saving…' : 'Save entry'}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </Dialog>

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
                disabled={deleting}
                onClick={() => void confirmDelete()}
              >
                {deleting ? 'Deleting…' : 'Delete key'}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </Dialog>
    </div>
  );
}
