import { ArrowClockwise, CaretDown, FolderSimple, MagnifyingGlass, Plus } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { Field } from '@/components/field.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select } from '@/components/ui/select.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs.tsx';
import { cn } from '@/lib/utils.ts';
import type { AdapterInfo, AdapterNativeResponse, Model, ServerInfo, Session } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import { folderName, formatRelativeTime, shortPath } from '../lib/format.ts';
import { ModelSearchList, modelDisplayName } from './controls/model-picker.tsx';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';

export interface NewSessionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Which tab to open onto (`new` by default). */
  defaultTab?: 'new' | 'resume';
  /** Optional initial folder path override. */
  defaultCwd?: string;
  /** Folders from recent sessions/workspaces for 1-click selection. */
  recentFolders?: readonly string[];
  /** Called with the created or resumed session. */
  onCreated?: ((session: Session) => void) | undefined;
}

/**
 * Start or resume a conversation: pick a harness, choose a folder (with 1-click
 * recent folder chips), or browse past native conversations across folders.
 */
export function NewSessionDialog({
  open,
  onOpenChange,
  defaultTab = 'new',
  defaultCwd,
  recentFolders = [],
  onCreated,
}: NewSessionDialogProps) {
  const { client } = useApp();

  const [tab, setTab] = useState<'new' | 'resume'>(defaultTab);
  const [info, setInfo] = useState<ServerInfo | undefined>(undefined);
  const [infoLoading, setInfoLoading] = useState(false);
  const [infoRefusal, setInfoRefusal] = useState<Refusal | null>(null);

  const [adapterId, setAdapterId] = useState('');
  const [adapter, setAdapter] = useState<AdapterInfo | undefined>(undefined);
  const [models, setModels] = useState<Model[] | undefined>(undefined);
  const [modelsLoading, setModelsLoading] = useState(false);

  const [cwd, setCwd] = useState('');
  const [title, setTitle] = useState('');
  const [model, setModel] = useState('');
  const [freeModel, setFreeModel] = useState('');
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [mode, setMode] = useState('');
  const [freeMode, setFreeMode] = useState('');

  // Past native sessions for the chosen harness (either all folders or just `cwd`).
  const [resumeScope, setResumeScope] = useState<'all' | 'folder'>('all');
  const [resumeQuery, setResumeQuery] = useState('');
  const [past, setPast] = useState<AdapterNativeResponse | undefined>(undefined);
  const [pastLoading, setPastLoading] = useState(false);
  const [resumingId, setResumingId] = useState<string | null>(null);

  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    if (!open) {
      setTitle('');
      setModel('');
      setFreeModel('');
      setModelPickerOpen(false);
      setModelQuery('');
      setMode('');
      setFreeMode('');
      setRefusal(null);
      return;
    }
    setTab(defaultTab);
    setRefusal(null);
    if (defaultCwd && defaultCwd.trim() !== '') setCwd(defaultCwd);
  }, [defaultCwd, defaultTab, open]);

  useEffect(() => {
    if (!open) return;

    let live = true;
    setInfoLoading(true);
    void client
      .info()
      .then((server) => {
        if (!live) return;
        setInfo(server);
        setInfoRefusal(null);
        setCwd((current) => (current.trim() === '' ? server.cwd : current));
        setAdapterId((current) => {
          if (current !== '') return current;
          return server.adapters[0]?.id ?? '';
        });
      })
      .catch((error: unknown) => {
        if (!live) return;
        setInfoRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setInfoLoading(false);
      });

    return () => {
      live = false;
    };
  }, [client, open]);

  useEffect(() => {
    if (!open || adapterId === '') {
      setAdapter(undefined);
      setModels(undefined);
      setModelsLoading(false);
      return;
    }

    let live = true;
    setModelsLoading(true);
    void Promise.all([client.adapter(adapterId), client.adapterModels(adapterId)])
      .then(([declaration, list]) => {
        if (!live) return;
        setAdapter(declaration);
        setModels(list);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setModelsLoading(false);
      });

    return () => {
      live = false;
    };
  }, [adapterId, client, open]);

  const canResume = adapter?.session.importable === true;
  useEffect(() => {
    if (!open || tab !== 'resume' || adapterId === '' || !canResume) {
      if (!canResume) setPast(undefined);
      return;
    }
    const folder = cwd.trim();
    if (resumeScope === 'folder' && folder === '') {
      setPast([]);
      return;
    }

    let live = true;
    setPastLoading(true);
    void client
      .adapterNative(adapterId, resumeScope === 'folder' ? { cwd: folder } : {})
      .then((list) => live && setPast(list))
      .catch(() => live && setPast(undefined))
      .finally(() => live && setPastLoading(false));
    return () => {
      live = false;
    };
  }, [adapterId, canResume, client, cwd, open, resumeScope, tab]);

  const folderChoices = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const candidate of [info?.cwd, ...recentFolders]) {
      if (!candidate || candidate.trim() === '' || seen.has(candidate)) continue;
      seen.add(candidate);
      out.push(candidate);
    }
    return out.slice(0, 6);
  }, [info?.cwd, recentFolders]);

  const filteredPast = useMemo(() => {
    const list = past ?? [];
    const q = resumeQuery.trim().toLowerCase();
    if (q === '') return list;
    return list.filter(
      (item) =>
        (item.title ?? '').toLowerCase().includes(q) ||
        item.nativeId.toLowerCase().includes(q) ||
        (item.cwd ?? '').toLowerCase().includes(q),
    );
  }, [past, resumeQuery]);

  const resume = (nativeId: string, nativeCwd: string | undefined, nativeTitle: string | undefined): void => {
    const targetCwd = (nativeCwd && nativeCwd.trim() !== '' ? nativeCwd : cwd).trim();
    if (resumingId !== null || targetCwd === '') return;
    setResumingId(nativeId);
    setRefusal(null);
    void client
      .resumeNative({
        adapterId,
        nativeId,
        cwd: targetCwd,
        ...(nativeTitle ? { title: nativeTitle } : {}),
      })
      .then((opened) => {
        onCreated?.(opened);
        onOpenChange(false);
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setResumingId(null));
  };

  const chooseAdapter = (next: string): void => {
    setAdapterId(next);
    setModel('');
    setFreeModel('');
    setModelPickerOpen(false);
    setModelQuery('');
    setMode('');
    setFreeMode('');
    setPast(undefined);
    setRefusal(null);
  };

  const modes = adapter?.permissions.modes ?? [];
  const modelChoices = models ?? [];
  const waitingForModels =
    modelsLoading ||
    (adapterId === '' && (infoLoading || info === undefined)) ||
    (adapterId !== '' && models === undefined);
  const usesFreeModel = modelChoices.length === 0;
  const usesFreeMode = modes.length === 0;

  const chosenModel = usesFreeModel ? freeModel.trim() : model;
  const chosenMode = usesFreeMode ? freeMode.trim() : mode;

  const create = (): void => {
    if (adapterId === '' || cwd.trim() === '' || pending) return;
    setPending(true);
    setRefusal(null);

    const trimmedTitle = title.trim();
    void client
      .createSession({
        adapterId,
        cwd: cwd.trim(),
        ...(trimmedTitle === '' ? {} : { title: trimmedTitle }),
        ...(chosenModel === '' ? {} : { model: chosenModel }),
        ...(chosenMode === '' ? {} : { permissionMode: chosenMode }),
      })
      .then((created) => {
        setTitle('');
        onCreated?.(created);
        onOpenChange(false);
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setPending(false));
  };

  const adapters = info?.adapters ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange} aria-label="New conversation">
      <DialogHeader>
        <DialogTitle>Conversations</DialogTitle>
        <DialogClose label="Close new conversation" onClick={() => onOpenChange(false)} />
      </DialogHeader>

      <DialogBody>
        <div className="space-y-3 pt-1">
          <RefusalNotice refusal={infoRefusal ?? refusal} />

          <Field
            label="Harness"
            error={
              info !== undefined && adapters.length === 0
                ? 'No harnesses installed. Install and sign in to one, then refresh.'
                : null
            }
          >
            {adapters.length <= 4 ? (
              <fieldset className="flex flex-wrap gap-1.5 border-0 p-0" aria-label="Harness">
                {adapters.map((candidate) => {
                  const active = candidate.id === adapterId;
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      aria-pressed={active}
                      disabled={infoLoading}
                      onClick={() => chooseAdapter(candidate.id)}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-ui-sm font-medium transition-colors',
                        active
                          ? 'border-ring bg-accent text-accent-foreground'
                          : 'border-border bg-background text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                      )}
                    >
                      <span>{candidate.name}</span>
                      {candidate.tier !== 'T0' ? (
                        <Badge variant="secondary" size="sm" className="text-[10px]">
                          {candidate.tier}
                        </Badge>
                      ) : null}
                    </button>
                  );
                })}
              </fieldset>
            ) : (
              <Select
                id="new-session-adapter"
                value={adapterId}
                onChange={(event) => chooseAdapter(event.target.value)}
                disabled={infoLoading || adapters.length === 0}
              >
                {adapters.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          <Tabs value={tab} onValueChange={(next) => setTab(next as 'new' | 'resume')} className="gap-3">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="new">New conversation</TabsTrigger>
              <TabsTrigger value="resume">Resume existing</TabsTrigger>
            </TabsList>

            <TabsContent value="new" className="space-y-3">
              <Field label="Folder">
                <div className="space-y-2">
                  <Input
                    id="new-session-cwd"
                    value={cwd}
                    onChange={(event) => setCwd(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        create();
                      }
                    }}
                    placeholder={info?.cwd ?? '/path/to/project'}
                    spellCheck={false}
                    autoComplete="off"
                    className="font-mono text-ui-sm"
                  />
                  {folderChoices.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {folderChoices.map((path) => {
                        const active = cwd.trim() === path;
                        return (
                          <button
                            key={path}
                            type="button"
                            title={path}
                            onClick={() => setCwd(path)}
                            className={cn(
                              'inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-ui-2xs transition-colors',
                              active
                                ? 'border-ring bg-accent text-accent-foreground'
                                : 'border-border/80 bg-muted/40 text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                            )}
                          >
                            <FolderSimple size={11} aria-hidden="true" className="shrink-0" />
                            <span className="truncate">{folderName(path)}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              </Field>

              <Field label="Title" hint="Optional — otherwise derived from your first prompt.">
                <Input
                  id="new-session-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      create();
                    }
                  }}
                  placeholder="e.g. Fix sidebar layout"
                  autoComplete="off"
                />
              </Field>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Model">
                  {waitingForModels ? (
                    <button
                      id="new-session-model"
                      type="button"
                      disabled
                      className="flex h-9 w-full items-center justify-between gap-2 rounded-md border border-border bg-background px-3 text-left text-ui-sm text-muted-foreground opacity-70"
                    >
                      <span className="truncate">Loading models…</span>
                    </button>
                  ) : usesFreeModel ? (
                    <Input
                      id="new-session-model"
                      value={freeModel}
                      onChange={(event) => setFreeModel(event.target.value)}
                      placeholder="Harness default"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  ) : (
                    <div className="space-y-1.5">
                      <button
                        id="new-session-model"
                        type="button"
                        aria-expanded={modelPickerOpen}
                        onClick={() => setModelPickerOpen((current) => !current)}
                        className="flex h-9 w-full items-center justify-between gap-2 rounded-md border border-border bg-background px-3 text-left text-ui-sm text-foreground transition-colors hover:border-foreground/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        <span
                          className={cn(
                            'min-w-0 flex-1 truncate',
                            model === '' ? 'text-muted-foreground' : '',
                          )}
                        >
                          {model === '' ? 'Harness default' : modelDisplayName(modelChoices, model)}
                        </span>
                        <CaretDown
                          size={13}
                          aria-hidden="true"
                          className={cn(
                            'shrink-0 text-muted-foreground transition-transform',
                            modelPickerOpen ? 'rotate-180' : '',
                          )}
                        />
                      </button>
                      {modelPickerOpen ? (
                        <div className="rounded-md border border-border bg-card p-2 shadow-sm">
                          <ModelSearchList
                            models={modelChoices}
                            value={model === '' ? null : model}
                            query={modelQuery}
                            onQueryChange={setModelQuery}
                            onSelect={(selected) => {
                              setModel(selected ?? '');
                              setModelPickerOpen(false);
                              setModelQuery('');
                            }}
                            allowDirectCustom
                            autoFocusSearch
                            maxListClassName="max-h-44"
                          />
                        </div>
                      ) : null}
                    </div>
                  )}
                </Field>

                <Field label="Permission mode">
                  {usesFreeMode ? (
                    <Input
                      id="new-session-mode"
                      value={freeMode}
                      onChange={(event) => setFreeMode(event.target.value)}
                      placeholder="Harness default"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  ) : (
                    <Select
                      id="new-session-mode"
                      value={mode}
                      onChange={(event) => setMode(event.target.value)}
                    >
                      <option value="">Harness default</option>
                      {modes.map((choice) => (
                        <option key={choice.id} value={choice.id} title={choice.detail ?? undefined}>
                          {choice.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
            </TabsContent>

            <TabsContent value="resume" className="space-y-2.5">
              {adapter !== undefined && !canResume ? (
                <div className="rounded-lg border border-border bg-muted/30 px-3 py-4 text-center text-ui-sm text-muted-foreground">
                  {adapter.name} does not list past conversations to resume.
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative min-w-0 flex-1">
                      <MagnifyingGlass
                        size={14}
                        aria-hidden="true"
                        className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                      />
                      <Input
                        value={resumeQuery}
                        onChange={(event) => setResumeQuery(event.target.value)}
                        placeholder="Search by title, folder, or id…"
                        aria-label="Search past conversations"
                        className="h-8 pl-8 text-ui-sm"
                      />
                    </div>
                    <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-ui-2xs">
                      <button
                        type="button"
                        onClick={() => setResumeScope('all')}
                        className={cn(
                          'rounded px-2 py-1 font-medium transition-colors',
                          resumeScope === 'all'
                            ? 'bg-background text-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        All folders
                      </button>
                      <button
                        type="button"
                        onClick={() => setResumeScope('folder')}
                        className={cn(
                          'rounded px-2 py-1 font-medium transition-colors',
                          resumeScope === 'folder'
                            ? 'bg-background text-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        Selected folder
                      </button>
                    </div>
                  </div>

                  {pastLoading ? (
                    <div className="flex items-center gap-2 rounded-lg border border-border px-3 py-6 text-ui-sm text-muted-foreground">
                      <ArrowClockwise size={14} aria-hidden="true" className="animate-spin" />
                      <span>Loading past {adapter?.name ?? 'harness'} conversations…</span>
                    </div>
                  ) : filteredPast.length === 0 ? (
                    <div className="rounded-lg border border-border px-3 py-6 text-center text-ui-sm text-muted-foreground">
                      {resumeQuery.trim() !== ''
                        ? 'No matching past conversations.'
                        : resumeScope === 'folder'
                          ? `No past conversations found in ${shortPath(cwd.trim() || '.', 2)}.`
                          : 'No past conversations found.'}
                    </div>
                  ) : (
                    <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                      {filteredPast.map((native) => {
                        const targetCwd = (native.cwd && native.cwd.trim() !== '' ? native.cwd : cwd).trim();
                        return (
                          <li key={native.nativeId} className="flex items-center gap-2 px-3 py-2">
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-ui-sm font-medium text-foreground">
                                {native.title ?? native.nativeId}
                              </div>
                              <div className="flex items-center gap-1.5 truncate font-mono text-ui-2xs text-muted-foreground">
                                {targetCwd !== '' ? (
                                  <span className="truncate" title={targetCwd}>
                                    {shortPath(targetCwd, 3)}
                                  </span>
                                ) : null}
                                {native.updatedAt !== undefined ? (
                                  <>
                                    {targetCwd !== '' ? <span aria-hidden="true">·</span> : null}
                                    <span className="shrink-0">{formatRelativeTime(native.updatedAt)}</span>
                                  </>
                                ) : null}
                              </div>
                            </div>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={resumingId !== null || targetCwd === ''}
                              onClick={() => resume(native.nativeId, native.cwd, native.title)}
                            >
                              {resumingId === native.nativeId ? 'Resuming…' : 'Resume'}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              )}
            </TabsContent>
          </Tabs>
        </div>
      </DialogBody>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
          Cancel
        </Button>
        {tab === 'new' ? (
          <Button type="button" onClick={create} disabled={pending || adapterId === '' || cwd.trim() === ''}>
            <Plus size={15} aria-hidden="true" />
            {pending ? 'Creating…' : 'Create conversation'}
          </Button>
        ) : null}
      </DialogFooter>
    </Dialog>
  );
}
