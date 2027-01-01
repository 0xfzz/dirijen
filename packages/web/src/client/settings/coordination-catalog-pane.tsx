import type {
  CatalogCostTier,
  CatalogProfileDto,
  DiscoveredCatalogAdapterDto,
} from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  defineSurface,
  EmptyState,
  Field,
  IconButton,
  Input,
  Label,
  ListFrame,
  SearchInput,
  SegmentedControl,
  Select,
  SelectItem,
  Skeleton,
  StatusBadge,
} from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, CaretDown, CaretRight, PencilSimple, Plus, Trash } from '@phosphor-icons/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AgentIcon } from '../coordination/agent-icon.tsx';
import { useApp } from '../hooks/app-context.tsx';
import { requestComposerMention } from '../lib/composer-mention.ts';
import { coordinationErrorCopy } from '../lib/coordination-target-errors.ts';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import { useFieldFocus } from '../lib/use-field-focus.ts';
import { SettingsPaneTemplate } from '../templates/index.ts';
import { scheduleFrame } from '../thread/frame-port.ts';
import { useSettingsHost } from './settings-host.tsx';

const COST_OPTIONS: readonly { readonly value: CatalogCostTier; readonly label: string }[] = [
  { value: 'free', label: 'Free' },
  { value: 'economy', label: 'Economy' },
  { value: 'standard', label: 'Standard' },
  { value: 'frontier', label: 'Frontier' },
];

function slugifyProfileId(adapterId: string, model: string, goodFor: string): string {
  const seed = model.trim() !== '' ? model : goodFor;
  const cleaned = seed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || `${adapterId}-agent`;
}

function inferCapabilities(goodFor: string): string[] {
  const words = goodFor
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter((w) => w.length >= 3 && !['and', 'the', 'for', 'with', 'fast', 'good'].includes(w));
  return [...new Set(words.slice(0, 5))];
}

export const CoordinationCatalogPane = defineSurface(
  'settingsPane.coordinationCatalog',
  CoordinationCatalogPaneView,
);

function CoordinationCatalogPaneView() {
  const { client } = useApp();
  const { sessionId, onClose } = useSettingsHost();

  const [cwd, setCwd] = useState<string | undefined>(undefined);
  const cwdRef = useRef<string | undefined>(undefined);
  const [entries, setEntries] = useState<readonly CatalogProfileDto[]>([]);
  const [adapters, setAdapters] = useState<readonly DiscoveredCatalogAdapterDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [readinessFilter, setReadinessFilter] = useState<'all' | 'ready' | 'unready'>('all');

  const [adapterId, setAdapterId] = useState('');
  const adapterIdRef = useRef('');
  adapterIdRef.current = adapterId;
  const [model, setModel] = useState('');
  const [costTier, setCostTier] = useState<CatalogCostTier>('standard');
  const [goodFor, setGoodFor] = useState('');

  const [showMore, setShowMore] = useState(false);
  const [customId, setCustomId] = useState('');
  const [capabilities, setCapabilities] = useState('');
  const [avoidFor, setAvoidFor] = useState('');
  const [effort, setEffort] = useState('');
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const focusField = useFieldFocus(formRef);
  const goodForRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      let resolvedCwd = cwdRef.current;
      if (resolvedCwd === undefined && sessionId !== undefined) {
        try {
          const s = await client.session(sessionId);
          resolvedCwd = s.cwd;
          cwdRef.current = s.cwd;
          setCwd(s.cwd);
        } catch {
          // Optional cwd lookup.
        }
      }
      const [catRes, discRes] = await Promise.all([
        client.coordinationCatalog(resolvedCwd !== undefined ? { cwd: resolvedCwd } : undefined),
        client.discoverCoordinationCatalog(),
      ]);
      setEntries(catRes.entries ?? []);
      const list = discRes.adapters ?? [];
      setAdapters(list);
      if (list.length > 0 && adapterIdRef.current === '') {
        const preferred = list.find((a) => a.ready) ?? list[0];
        if (preferred) {
          setAdapterId(preferred.adapterId);
          setModel(preferred.models[0]?.id ?? '');
        }
      }
    } catch (err) {
      setError(coordinationErrorCopy(err).message);
    } finally {
      setLoading(false);
    }
  }, [client, sessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const selectedAdapter = adapters.find((a) => a.adapterId === adapterId);
  const adapterError = attempted && !adapterId.trim() ? 'Choose a harness for this profile.' : null;
  const goodForError = attempted && !goodFor.trim() ? 'Describe what this profile is good for.' : null;
  const editing = editingId !== null;
  const removalBusy = removingId !== null;

  const resetForm = useCallback(() => {
    setCustomId('');
    setGoodFor('');
    setAvoidFor('');
    setCapabilities('');
    setEffort('');
    setEditingId(null);
    setFormOpen(false);
    setAttempted(false);
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setAttempted(true);
    if (saving) return;
    if (!adapterId.trim()) {
      focusField('catalog-harness-select');
      return;
    }
    if (!goodFor.trim()) {
      goodForRef.current?.focus();
      return;
    }
    const profileId = customId.trim() !== '' ? customId.trim() : slugifyProfileId(adapterId, model, goodFor);
    const caps =
      capabilities.trim() !== ''
        ? capabilities
            .split(',')
            .map((c) => c.trim())
            .filter((c) => c !== '')
        : inferCapabilities(goodFor);

    setSaving(true);
    setError(null);
    try {
      await client.upsertCoordinationCatalog(profileId, {
        adapterId: adapterId.trim(),
        model: selectedAdapter?.selectable === false ? null : model.trim() || null,
        costTier,
        capabilities: caps,
        goodFor: goodFor.trim(),
        ...(avoidFor.trim() !== '' ? { avoidFor: avoidFor.trim() } : {}),
        ...(effort.trim() !== '' ? { effort: effort.trim() } : {}),
      });
      resetForm();
      await refresh();
    } catch (err) {
      setError(coordinationErrorCopy(err).message);
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async (entry: CatalogProfileDto) => {
    if (removingId !== null) return;
    setError(null);
    setRemovingId(entry.id);
    try {
      const scope = entry.source === '' ? 'db' : entry.source;
      await client.removeCoordinationCatalog(entry.id, {
        scope,
        ...(cwd !== undefined ? { cwd } : {}),
      });
      await refresh();
    } catch (err) {
      setError(coordinationErrorCopy(err).message);
    } finally {
      setRemovingId(null);
    }
  };

  const openForm = () => {
    resetForm();
    setFormOpen(true);
    scheduleFrame(() => formRef.current?.scrollIntoView({ block: 'nearest' }));
  };

  const startEdit = (entry: CatalogProfileDto) => {
    setEditingId(entry.id);
    setFormOpen(true);
    setAttempted(false);
    setConfirmRemoveId(null);
    setCustomId(entry.id);
    setAdapterId(entry.adapterId);
    setModel(entry.model ?? '');
    setCostTier(entry.costTier);
    setGoodFor(entry.goodFor);
    setCapabilities(entry.capabilities.join(', '));
    setAvoidFor(entry.avoidFor ?? '');
    setEffort(entry.effort ?? '');
    setShowMore(true);
    scheduleFrame(() => {
      formRef.current?.scrollIntoView({ block: 'nearest' });
      goodForRef.current?.focus();
    });
  };

  return (
    <SettingsPaneTemplate
      slot="coordination-catalog"
      className="space-y-4"
      title="Agent Catalog"
      description="Model-bound agent profiles, readiness, and cost tiers."
      action={
        <div className="flex flex-wrap items-center gap-1.5">
          <IconButton
            type="button"
            variant="ghost"
            size="icon-sm"
            label="Refresh catalog"
            title="Refresh catalog"
            disabled={loading}
            onClick={() => void refresh()}
          >
            <ArrowsClockwise size={13} aria-hidden="true" />
          </IconButton>
          <Button
            type="button"
            variant="default"
            size="xs"
            data-ui="catalog-new-profile"
            onClick={openForm}
            disabled={saving}
          >
            <Plus size={13} aria-hidden="true" />
            <span>New profile</span>
          </Button>
        </div>
      }
    >
      {error ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 flex-1">{error}</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={loading}
              onClick={() => void refresh()}
              className="shrink-0 gap-1"
            >
              <ArrowsClockwise size={12} aria-hidden="true" />
              <span>Retry</span>
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            aria-label="Search catalog profiles"
            placeholder="Search profiles, models, capabilities…"
            value={search}
            onValueChange={setSearch}
            surface="subtle"
            size="sm"
            wrapperClassName="w-full"
          />
          <SegmentedControl
            aria-label="Readiness filter"
            size="xs"
            value={readinessFilter}
            onValueChange={setReadinessFilter}
            options={[
              { value: 'all', label: 'All' },
              { value: 'ready', label: 'Ready' },
              { value: 'unready', label: 'Needs setup' },
            ]}
          />
        </div>
        {(() => {
          const needle = search.trim().toLowerCase();
          const visible = entries.filter((entry) => {
            if (readinessFilter === 'ready' && !entry.ready) return false;
            if (readinessFilter === 'unready' && entry.ready) return false;
            if (needle === '') return true;
            return [
              entry.id,
              entry.title,
              entry.adapterId,
              entry.model ?? '',
              entry.goodFor,
              entry.source,
              ...entry.capabilities,
            ]
              .join(' ')
              .toLowerCase()
              .includes(needle);
          });
          if (visible.length === 0) {
            if (loading && entries.length === 0) {
              return (
                <div role="status" className="space-y-2 py-2">
                  <Skeleton className="h-4 w-1/3" />
                  <Skeleton className="h-12 w-full" />
                </div>
              );
            }
            return (
              <EmptyState
                variant="list"
                title={entries.length === 0 ? 'No profiles saved yet.' : 'No profiles match these filters.'}
              />
            );
          }
          return (
            <ListFrame>
              {visible.map((entry) => (
                <div
                  key={entry.id}
                  data-ui="catalog-profile-row"
                  className="flex flex-wrap items-start justify-between gap-3 px-3 py-3"
                >
                  <div className="flex min-w-56 flex-1 items-start gap-3">
                    <AgentIcon adapterId={entry.adapterId} size={24} />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-ui-sm font-medium text-foreground">{entry.id}</span>
                        <StatusBadge tone={entry.ready ? 'success' : 'warning'} size="sm">
                          {entry.ready ? 'Ready' : 'Needs setup'}
                        </StatusBadge>
                        <Badge variant="outline" size="sm">
                          {entry.costTier}
                        </Badge>
                      </div>
                      <p className="text-ui-xs text-muted-foreground">
                        {`${entry.adapterId} · ${entry.model ?? 'fixed'} · ${entry.goodFor}`}
                      </p>
                      {!entry.ready && entry.unavailableReason !== undefined ? (
                        <p className="text-ui-xs text-destructive">{entry.unavailableReason}</p>
                      ) : null}
                      {entry.avoidFor !== undefined ? (
                        <p className="text-ui-xs text-muted-foreground">{`Avoid: ${entry.avoidFor}`}</p>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={!entry.ready || saving}
                          data-ui="catalog-mention-in-composer"
                          onClick={() => {
                            requestComposerMention('agent-profile', {
                              profileId: entry.id,
                              label: entry.id,
                            });
                            onClose();
                          }}
                        >
                          <span>Mention in composer</span>
                        </Button>
                      </div>
                    </div>
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-0.5">
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      label={`Edit ${entry.id}`}
                      disabled={saving || removalBusy}
                      onClick={() => startEdit(entry)}
                    >
                      <PencilSimple size={13} aria-hidden="true" />
                    </IconButton>
                    {confirmRemoveId === entry.id ? (
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="destructive"
                          loading={removingId === entry.id}
                          disabled={removalBusy}
                          onClick={() => {
                            setConfirmRemoveId(null);
                            void handleRemove(entry);
                          }}
                        >
                          Confirm
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={removalBusy}
                          onClick={() => setConfirmRemoveId(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <IconButton
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        label={`Remove ${entry.id}`}
                        disabled={saving || removalBusy}
                        onClick={() => setConfirmRemoveId(entry.id)}
                      >
                        <Trash size={13} aria-hidden="true" />
                      </IconButton>
                    )}
                  </div>
                </div>
              ))}
            </ListFrame>
          );
        })()}
      </div>

      {formOpen ? (
        <form
          ref={formRef}
          onSubmit={(e) => void handleSave(e)}
          aria-label={editing ? `Edit profile ${editingId}` : 'Add catalog profile'}
          className="space-y-3 rounded-lg border border-border bg-surface-panel p-4"
        >
          <p className="text-ui-sm font-medium text-foreground">
            {editing ? `Edit profile · ${editingId}` : 'New profile'}
          </p>
          <div className="grid grid-cols-1 gap-3 compact:grid-cols-2">
            <div className="space-y-1">
              <span className="block text-ui-xs font-medium text-muted-foreground">Harness</span>
              <Select
                id="catalog-harness-select"
                aria-label="Harness"
                searchable
                searchPlaceholder="Search harnesses…"
                aria-invalid={adapterError !== null ? true : undefined}
                aria-describedby={adapterError === null ? undefined : 'catalog-harness-error'}
                value={adapterId}
                onValueChange={(next) => {
                  setAdapterId(next);
                  const found = adapters.find((a) => a.adapterId === next);
                  setModel(found?.models[0]?.id ?? '');
                }}
                placeholder={adapters.length === 0 ? 'No harnesses discovered' : 'Select harness'}
                disabled={adapters.length === 0 || saving}
              >
                {adapters.map((a) => (
                  <SelectItem key={a.adapterId} value={a.adapterId} label={a.adapterName}>
                    <span className="flex min-w-0 items-center gap-2">
                      <HarnessGlyph adapterId={a.adapterId} size={14} />
                      <span className="truncate">{a.adapterName}</span>
                    </span>
                  </SelectItem>
                ))}
              </Select>
              {adapterError === null ? null : (
                <p id="catalog-harness-error" role="alert" className="text-ui-xs text-destructive">
                  {adapterError}
                </p>
              )}
            </div>

            <div className="space-y-1">
              <span className="block text-ui-xs font-medium text-muted-foreground">Model</span>
              {selectedAdapter && selectedAdapter.models.length > 0 ? (
                <Select
                  aria-label="Model"
                  searchable
                  searchPlaceholder="Search models…"
                  value={model}
                  onValueChange={setModel}
                  placeholder="Select model"
                  disabled={saving}
                >
                  {selectedAdapter.models.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name ?? m.id}
                    </SelectItem>
                  ))}
                </Select>
              ) : (
                <Input
                  id="catalog-model-input"
                  type="text"
                  aria-label="Model"
                  placeholder={selectedAdapter?.selectable === false ? 'Fixed by harness' : 'Model id'}
                  disabled={selectedAdapter?.selectable === false || saving}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="h-8 w-full text-ui-xs"
                />
              )}
            </div>
          </div>

          <div className="space-y-1">
            <span className="block text-ui-xs font-medium text-muted-foreground">Cost tier</span>
            <SegmentedControl
              aria-label="Cost tier"
              value={costTier}
              onValueChange={setCostTier}
              options={COST_OPTIONS}
              fullWidth
            />
          </div>

          <div className="block space-y-1">
            <Label htmlFor="catalog-good-for" className="block text-ui-xs font-medium text-muted-foreground">
              What is it good for?
            </Label>
            <div className="flex items-center gap-2">
              <Input
                ref={goodForRef}
                id="catalog-good-for"
                type="text"
                aria-invalid={goodForError !== null ? true : undefined}
                aria-describedby={goodForError === null ? undefined : 'catalog-good-for-error'}
                placeholder="e.g. Fast codebase search, docs, and quick fixes"
                value={goodFor}
                onChange={(e) => setGoodFor(e.target.value)}
                disabled={saving}
                className="h-8 flex-1 text-ui-xs"
              />
            </div>
            {goodForError === null ? null : (
              <p id="catalog-good-for-error" role="alert" className="text-ui-xs text-destructive">
                {goodForError}
              </p>
            )}
          </div>

          <div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setShowMore((prev) => !prev)}
              className="h-auto min-h-7 gap-1 px-1 text-ui-xs text-muted-foreground touch-or-compact:min-h-11 hover:text-foreground"
            >
              {showMore ? (
                <CaretDown size={11} aria-hidden="true" />
              ) : (
                <CaretRight size={11} aria-hidden="true" />
              )}
              <span>More options (custom id, tags, effort)</span>
            </Button>
            {showMore ? (
              <div className="mt-2 grid grid-cols-1 gap-2.5 compact:grid-cols-2">
                <Field label="Profile id" htmlFor="catalog-custom-id">
                  <Input
                    id="catalog-custom-id"
                    type="text"
                    placeholder="Auto-generated if empty"
                    value={customId}
                    onChange={(e) => setCustomId(e.target.value)}
                    className="h-8 text-ui-xs"
                  />
                </Field>
                <Field label="Tags" htmlFor="catalog-capabilities">
                  <Input
                    id="catalog-capabilities"
                    type="text"
                    placeholder="e.g. explore, tests"
                    value={capabilities}
                    onChange={(e) => setCapabilities(e.target.value)}
                    className="h-8 text-ui-xs"
                  />
                </Field>
                <Field label="Avoid for" htmlFor="catalog-avoid-for">
                  <Input
                    id="catalog-avoid-for"
                    type="text"
                    placeholder="Optional"
                    value={avoidFor}
                    onChange={(e) => setAvoidFor(e.target.value)}
                    className="h-8 text-ui-xs"
                  />
                </Field>
                <Field label="Effort" htmlFor="catalog-effort">
                  <Input
                    id="catalog-effort"
                    type="text"
                    placeholder="e.g. low, high"
                    value={effort}
                    onChange={(e) => setEffort(e.target.value)}
                    className="h-8 text-ui-xs"
                  />
                </Field>
              </div>
            ) : null}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={resetForm}>
              Cancel
            </Button>
            <Button type="submit" size="sm" loading={saving}>
              <span>{editing ? 'Save changes' : 'Save profile'}</span>
            </Button>
          </div>
        </form>
      ) : null}
    </SettingsPaneTemplate>
  );
}
