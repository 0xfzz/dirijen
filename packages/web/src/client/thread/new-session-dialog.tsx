import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChoiceChipGroup } from '@/components/choice-chips.tsx';
import { Field } from '@/components/field.tsx';
import { useToast } from '@/components/toast-provider.tsx';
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
import { Select, SelectItem } from '@/components/ui/select.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs.tsx';
import type {
  AdapterInfo,
  AdapterNativeResponse,
  Model,
  ServerInfo,
  Session,
  Workspace,
} from '../../shared/api.ts';
import { useAdapterApi, useSessionApi, useSystemApi, useWorkspaceApi } from '../hooks/app-context.tsx';
import { createBrowserStorage, readJsonStorage, writeJsonStorage } from '../lib/storage.ts';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';
import { ModelModeSelectors } from './new-session/model-mode-selectors.tsx';
import { NativeResumeTab } from './new-session/native-resume-tab.tsx';
import { TargetFolderField } from './new-session/target-folder-field.tsx';

export interface NewSessionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Which tab to open onto (`new` by default). */
  defaultTab?: 'new' | 'resume';
  /** Optional initial folder path override. */
  defaultCwd?: string;
  /** Optional initial workspace id override. */
  defaultWorkspaceId?: string;
  /** Configured workspaces. */
  workspaces?: readonly Workspace[];
  /** Folders from recent sessions for 1-click selection. */
  recentFolders?: readonly string[];
  /** Called if a new workspace is created inline from this dialog. */
  onWorkspaceCreated?: ((workspace: Workspace) => void) | undefined;
  /** Open the new git branch worktree dialog for the chosen workspace. */
  onCreateWorktree?: ((workspace: Workspace) => void) | undefined;
  /** Called with the created or resumed session. */
  onCreated?: ((session: Session) => void) | undefined;
}

const LAST_TARGET_KEY = 'dirijen:last-target';

function readLastTarget(): { workspaceId?: string; cwd?: string } {
  const parsed = readJsonStorage<{ workspaceId?: unknown; cwd?: unknown }>(
    createBrowserStorage(),
    LAST_TARGET_KEY,
  );
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return {
    ...(typeof parsed.workspaceId === 'string' ? { workspaceId: parsed.workspaceId } : {}),
    ...(typeof parsed.cwd === 'string' ? { cwd: parsed.cwd } : {}),
  };
}

function saveLastTarget(workspaceId: string, cwd: string): void {
  writeJsonStorage(createBrowserStorage(), LAST_TARGET_KEY, { workspaceId, cwd });
}

/**
 * Start or resume a conversation: pick a harness, choose a workspace & working folder,
 * or browse past native conversations.
 */
export function NewSessionDialog({
  open,
  onOpenChange,
  defaultTab = 'new',
  defaultCwd,
  defaultWorkspaceId,
  workspaces = [],
  recentFolders = [],
  onWorkspaceCreated,
  onCreateWorktree,
  onCreated,
}: NewSessionDialogProps) {
  const systemApi = useSystemApi();
  const adapterApi = useAdapterApi();
  const sessionApi = useSessionApi();
  const workspaceApi = useWorkspaceApi();
  const toast = useToast();

  const [tab, setTab] = useState<'new' | 'resume'>(defaultTab);
  const [info, setInfo] = useState<ServerInfo | undefined>(undefined);
  const [infoLoading, setInfoLoading] = useState(false);
  const [infoRefusal, setInfoRefusal] = useState<Refusal | null>(null);

  const [adapterId, setAdapterId] = useState('');
  const [adapter, setAdapter] = useState<AdapterInfo | undefined>(undefined);
  const [models, setModels] = useState<Model[] | undefined>(undefined);
  const [modelsLoading, setModelsLoading] = useState(false);

  const [cwd, setCwd] = useState('');
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState('');
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [browserOpen, setBrowserOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [model, setModel] = useState('');
  const [freeModel, setFreeModel] = useState('');
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [mode, setMode] = useState('');
  const [freeMode, setFreeMode] = useState('');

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
      setBrowserOpen(false);
      setCreatingWorkspace(false);
      setNewWorkspaceName('');
      setRefusal(null);
      return;
    }
    setTab(defaultTab);
    setRefusal(null);
    setBrowserOpen(false);
    const saved = readLastTarget();
    const initialWsId =
      defaultWorkspaceId && workspaces.some((ws) => ws.id === defaultWorkspaceId)
        ? defaultWorkspaceId
        : saved.workspaceId && workspaces.some((ws) => ws.id === saved.workspaceId)
          ? saved.workspaceId
          : (workspaces[0]?.id ?? '');
    setSelectedWorkspaceId(initialWsId);
    setCreatingWorkspace(workspaces.length === 0);
    setNewWorkspaceName(workspaces.length === 0 ? 'Default' : '');
    if (defaultCwd && defaultCwd.trim() !== '') {
      setCwd(defaultCwd);
    } else if (!defaultWorkspaceId && saved.cwd && saved.cwd.trim() !== '') {
      setCwd(saved.cwd);
    }
  }, [defaultCwd, defaultTab, defaultWorkspaceId, open, workspaces]);

  const loadDirs = useCallback((path?: string) => systemApi.fsDirs(path), [systemApi]);

  useEffect(() => {
    if (!open) return;

    let live = true;
    setInfoLoading(true);
    void systemApi
      .info()
      .then((server) => {
        if (!live) return;
        setInfo(server);
        setInfoRefusal(null);
        setCwd((current) => (current.trim() === '' ? server.cwd : current));
        setAdapterId((current) => (current !== '' ? current : (server.adapters[0]?.id ?? '')));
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
  }, [open, systemApi]);

  useEffect(() => {
    if (!open || adapterId === '') {
      setAdapter(undefined);
      setModels(undefined);
      setModelsLoading(false);
      return;
    }

    let live = true;
    setModelsLoading(true);
    void Promise.all([adapterApi.adapter(adapterId), adapterApi.adapterModels(adapterId)])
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
  }, [adapterApi, adapterId, open]);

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
    void adapterApi
      .adapterNative(adapterId, resumeScope === 'folder' ? { cwd: folder } : {})
      .then((list) => live && setPast(list))
      .catch(() => live && setPast(undefined))
      .finally(() => live && setPastLoading(false));
    return () => {
      live = false;
    };
  }, [adapterApi, adapterId, canResume, cwd, open, resumeScope, tab]);

  const selectedWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === selectedWorkspaceId),
    [selectedWorkspaceId, workspaces],
  );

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

  const chooseWorkspace = (nextId: string): void => {
    setSelectedWorkspaceId(nextId);
    setCreatingWorkspace(false);
    setBrowserOpen(false);
  };

  const resolveTargetWorkspaceId = async (): Promise<string> => {
    if (workspaces.length === 0 || creatingWorkspace) {
      const wsName = newWorkspaceName.trim();
      if (wsName === '') {
        throw new Error('Please enter a workspace name.');
      }
      const createdWs = await workspaceApi.createWorkspace({ name: wsName });
      onWorkspaceCreated?.(createdWs);
      return createdWs.id;
    }
    if (selectedWorkspaceId === '') {
      throw new Error('Please select a workspace.');
    }
    return selectedWorkspaceId;
  };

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
    void resolveTargetWorkspaceId()
      .then((workspaceId) =>
        sessionApi.resumeNative({
          adapterId,
          nativeId,
          cwd: targetCwd,
          workspaceId,
          ...(nativeTitle ? { title: nativeTitle } : {}),
        }),
      )
      .then((opened) => {
        saveLastTarget(opened.workspaceId, targetCwd);
        onCreated?.(opened);
        onOpenChange(false);
        toast.push('Conversation resumed.', 'success');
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

  const hasWorkspaceTarget =
    workspaces.length === 0 || creatingWorkspace
      ? newWorkspaceName.trim() !== ''
      : selectedWorkspaceId !== '';

  const create = (): void => {
    if (adapterId === '' || cwd.trim() === '' || !hasWorkspaceTarget || pending) return;
    setPending(true);
    setRefusal(null);

    const targetCwd = cwd.trim();
    const trimmedTitle = title.trim();
    void resolveTargetWorkspaceId()
      .then((workspaceId) =>
        sessionApi.createSession({
          adapterId,
          cwd: targetCwd,
          workspaceId,
          ...(trimmedTitle === '' ? {} : { title: trimmedTitle }),
          ...(chosenModel === '' ? {} : { model: chosenModel }),
          ...(chosenMode === '' ? {} : { permissionMode: chosenMode }),
        }),
      )
      .then((created) => {
        saveLastTarget(created.workspaceId, targetCwd);
        setTitle('');
        onCreated?.(created);
        onOpenChange(false);
        toast.push('Conversation created.', 'success');
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setPending(false));
  };

  const adapters = info?.adapters ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange} aria-label="New conversation">
      <DialogHeader>
        <DialogTitle>Start or resume a chat</DialogTitle>
        <DialogClose label="Close new conversation" onClick={() => onOpenChange(false)} />
      </DialogHeader>

      <DialogBody>
        <div className="space-y-3 pt-1">
          <RefusalNotice refusal={infoRefusal ?? refusal} />

          <Field
            label="AI assistant"
            error={
              info !== undefined && adapters.length === 0
                ? 'No AI assistants detected. Install and sign in to one, then refresh.'
                : null
            }
          >
            {adapters.length <= 4 ? (
              <ChoiceChipGroup
                aria-label="Harness"
                selectedId={adapterId}
                disabled={infoLoading}
                onSelect={chooseAdapter}
                items={adapters.map((candidate) => ({
                  id: candidate.id,
                  label: candidate.name,
                  badge: candidate.tier !== 'T0' ? candidate.tier : undefined,
                }))}
              />
            ) : (
              <Select
                id="new-session-adapter"
                value={adapterId}
                onValueChange={chooseAdapter}
                disabled={infoLoading || adapters.length === 0}
              >
                {adapters.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </SelectItem>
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
              <TargetFolderField
                workspaces={workspaces}
                selectedWorkspaceId={selectedWorkspaceId}
                selectedWorkspace={selectedWorkspace}
                creatingWorkspace={creatingWorkspace}
                newWorkspaceName={newWorkspaceName}
                folderChoices={folderChoices}
                cwd={cwd}
                serverCwd={info?.cwd}
                browserOpen={browserOpen}
                loadDirs={loadDirs}
                onChooseWorkspace={chooseWorkspace}
                onToggleCreateWorkspace={setCreatingWorkspace}
                onNewWorkspaceNameChange={setNewWorkspaceName}
                onCwdChange={setCwd}
                onToggleBrowser={(next) => setBrowserOpen((prev) => (next === undefined ? !prev : next))}
                onSubmitEnter={create}
                onCreateWorktree={onCreateWorktree}
              />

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

              <ModelModeSelectors
                waitingForModels={waitingForModels}
                usesFreeModel={usesFreeModel}
                usesFreeMode={usesFreeMode}
                model={model}
                freeModel={freeModel}
                modelPickerOpen={modelPickerOpen}
                modelQuery={modelQuery}
                modelChoices={modelChoices}
                mode={mode}
                freeMode={freeMode}
                modes={modes}
                onModelChange={setModel}
                onFreeModelChange={setFreeModel}
                onModelPickerOpenChange={setModelPickerOpen}
                onModelQueryChange={setModelQuery}
                onModeChange={setMode}
                onFreeModeChange={setFreeMode}
              />
            </TabsContent>

            <TabsContent value="resume" className="space-y-2.5">
              <NativeResumeTab
                adapter={adapter}
                canResume={canResume}
                resumeQuery={resumeQuery}
                resumeScope={resumeScope}
                cwd={cwd}
                pastLoading={pastLoading}
                filteredPast={filteredPast}
                resumingId={resumingId}
                onResumeQueryChange={setResumeQuery}
                onResumeScopeChange={setResumeScope}
                onResume={resume}
              />
            </TabsContent>
          </Tabs>
        </div>
      </DialogBody>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
          Cancel
        </Button>
        {tab === 'new' ? (
          <Button
            type="button"
            onClick={create}
            disabled={pending || adapterId === '' || cwd.trim() === '' || !hasWorkspaceTarget}
          >
            {pending ? 'Creating…' : 'Create conversation'}
          </Button>
        ) : null}
      </DialogFooter>
    </Dialog>
  );
}
