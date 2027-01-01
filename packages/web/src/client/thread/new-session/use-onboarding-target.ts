import type { AdapterInfo, AdapterSummary, Model, Workspace } from '@dirijen/web-sdk';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAdapterApi, useSystemApi, useWorkspaceApi } from '../../hooks/app-context.tsx';
import { shouldShowFieldError, validateRequiredText } from '../../lib/form-validation.ts';
import { type Refusal, refusalOf } from '../controls/refusal.tsx';
import type { NewSessionDraft } from '../onboarding-state.tsx';
import { onboardingEffortSupport } from './effort-pill.tsx';
import { readLastTarget } from './last-target.ts';

/**
 * Manages target assistant/model/mode, workspace, and working folder state,
 * validation, and draft synchronization for `OnboardingState`.
 */
export function useOnboardingTarget({
  adapters,
  workspaces,
  serverCwd,
  recentFolders,
  draft,
  onWorkspaceCreated,
  onDraftApplied,
}: {
  adapters: readonly AdapterSummary[];
  workspaces: readonly Workspace[];
  serverCwd: string;
  recentFolders: readonly string[];
  draft: NewSessionDraft | undefined;
  onWorkspaceCreated?: ((workspace: Workspace) => void) | undefined;
  onDraftApplied: (draft: NewSessionDraft) => void;
}) {
  const workspaceApi = useWorkspaceApi();
  const adapterApi = useAdapterApi();
  const systemApi = useSystemApi();

  const initialSaved = useMemo(() => readLastTarget(), []);
  const workspaceNameInputRef = useRef<HTMLInputElement>(null);
  const cwdInputRef = useRef<HTMLInputElement>(null);
  const lastDraftNonceRef = useRef(draft?.nonce ?? 0);
  const explicitWorkspaceCreationRef = useRef(false);

  const [adapterId, setAdapterId] = useState(() => adapters[0]?.id ?? '');
  const [adapter, setAdapter] = useState<AdapterInfo | undefined>(undefined);
  const [models, setModels] = useState<Model[] | undefined>(undefined);
  const [modelsLoading, setModelsLoading] = useState(false);

  const [workspaceId, setWorkspaceId] = useState(() => {
    if (draft?.workspaceId && workspaces.some((w) => w.id === draft.workspaceId)) {
      return draft.workspaceId;
    }
    if (initialSaved.workspaceId && workspaces.some((w) => w.id === initialSaved.workspaceId)) {
      return initialSaved.workspaceId;
    }
    return workspaces[0]?.id ?? '';
  });
  const [creatingWorkspace, setCreatingWorkspace] = useState(() => workspaces.length === 0);
  const [newWorkspaceName, setNewWorkspaceName] = useState(() => (workspaces.length === 0 ? 'Default' : ''));
  const [cwd, setCwd] = useState(() => {
    if (draft?.cwd && draft.cwd.trim() !== '') return draft.cwd;
    if (!draft?.workspaceId && initialSaved.cwd && initialSaved.cwd.trim() !== '') {
      return initialSaved.cwd;
    }
    return serverCwd;
  });

  const [model, setModel] = useState('');
  const [freeModel, setFreeModel] = useState('');
  const [modelQuery, setModelQuery] = useState('');
  const [mode, setMode] = useState('');
  const [freeMode, setFreeMode] = useState('');
  const [effort, setEffort] = useState('');
  const [freeEffort, setFreeEffort] = useState('');

  const [folderPopoverOpen, setFolderPopoverOpen] = useState(false);
  const [workspacePopoverOpen, setWorkspacePopoverOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [assistantPopoverOpen, setAssistantPopoverOpen] = useState(false);
  const [modePopoverOpen, setModePopoverOpen] = useState(false);
  const [effortPopoverOpen, setEffortPopoverOpen] = useState(false);

  const [workspaceTouched, setWorkspaceTouched] = useState(false);
  const [cwdTouched, setCwdTouched] = useState(false);
  const modeTouchedRef = useRef(false);
  const [attempted, setAttempted] = useState(false);
  const [loadRefusal, setLoadRefusal] = useState<Refusal | null>(null);

  // Sync adapter default when adapters list finishes loading.
  useEffect(() => {
    if (adapterId === '' && adapters[0] !== undefined) setAdapterId(adapters[0].id);
  }, [adapterId, adapters]);

  // Sync workspace selection when workspaces finish loading or get deleted.
  useEffect(() => {
    if (workspaces.length === 0) {
      setWorkspaceId('');
      setCreatingWorkspace(true);
      setNewWorkspaceName((curr) => (curr === '' ? 'Default' : curr));
      return;
    }

    if (
      !explicitWorkspaceCreationRef.current &&
      creatingWorkspace &&
      !workspaceTouched &&
      (newWorkspaceName === '' || newWorkspaceName === 'Default')
    ) {
      setCreatingWorkspace(false);
      setNewWorkspaceName('');
    }

    if (workspaceId === '' || !workspaces.some((w) => w.id === workspaceId)) {
      const saved = readLastTarget();
      const preferred =
        saved.workspaceId && workspaces.some((w) => w.id === saved.workspaceId)
          ? saved.workspaceId
          : workspaces[0]?.id;
      if (preferred !== undefined) setWorkspaceId(preferred);
    }
  }, [creatingWorkspace, newWorkspaceName, workspaceId, workspaceTouched, workspaces]);

  // Fill working folder from serverCwd if still blank once server info arrives.
  // Never fight a user edit: once the user types/picks a folder (even to
  // clear the field), the blank-fill must not resurrect serverCwd — under
  // load that race appended typed text to the refilled path.
  useEffect(() => {
    if (!cwdTouched && cwd.trim() === '' && serverCwd !== '') setCwd(serverCwd);
  }, [cwd, cwdTouched, serverCwd]);

  const handleCwdChange = useCallback((next: string) => {
    setCwdTouched(true);
    setCwd(next);
  }, []);

  // Apply explicit incoming draft requests (from sidebar "+ New chat", workspace "+", or worktree creation).
  useEffect(() => {
    if (draft === undefined || draft.nonce === lastDraftNonceRef.current) return;
    lastDraftNonceRef.current = draft.nonce;

    setLoadRefusal(null);
    setAttempted(false);
    setWorkspaceTouched(false);
    setCwdTouched(false);
    setFolderPopoverOpen(false);
    setWorkspacePopoverOpen(false);
    setBrowserOpen(false);
    setAssistantPopoverOpen(false);
    setModePopoverOpen(false);
    setEffortPopoverOpen(false);

    if (draft.workspaceId && workspaces.some((w) => w.id === draft.workspaceId)) {
      explicitWorkspaceCreationRef.current = false;
      setWorkspaceId(draft.workspaceId);
      setCreatingWorkspace(false);
    }
    if (draft.cwd !== undefined && draft.cwd.trim() !== '') {
      setCwd(draft.cwd);
    }
    onDraftApplied(draft);
  }, [draft, onDraftApplied, workspaces]);

  // Load adapter capabilities and models for the chosen assistant.
  useEffect(() => {
    if (adapterId === '') {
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
        if (!modeTouchedRef.current && declaration.permissions.modes.some((entry) => entry.id === 'bypass')) {
          setMode('bypass');
        }
      })
      .catch((error: unknown) => {
        if (!live) return;
        setLoadRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setModelsLoading(false);
      });

    return () => {
      live = false;
    };
  }, [adapterApi, adapterId]);

  const loadDirs = useCallback((path?: string) => systemApi.fsDirs(path), [systemApi]);
  const createDir = useCallback(
    (parent: string, name: string) => systemApi.fsMkdir({ parent, name }),
    [systemApi],
  );

  const folderChoices = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const candidate of [serverCwd, ...recentFolders]) {
      if (!candidate || candidate.trim() === '' || seen.has(candidate)) continue;
      seen.add(candidate);
      out.push(candidate);
    }
    return out.slice(0, 8);
  }, [recentFolders, serverCwd]);

  const selectedWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === workspaceId),
    [workspaceId, workspaces],
  );

  const modes = adapter?.permissions.modes ?? [];
  const modelChoices = models ?? [];
  const waitingForModels = modelsLoading || (adapterId !== '' && models === undefined);
  const usesFreeModel = modelChoices.length === 0;
  const usesFreeMode = modes.length === 0;
  const effortSupport = onboardingEffortSupport(adapter);
  const effortLevels = effortSupport.levels;
  const supportsEffort = effortSupport.supportsEffort;
  const usesFreeEffort = effortLevels.length === 0;

  const chosenModel = usesFreeModel ? freeModel.trim() : model;
  const chosenMode = usesFreeMode ? freeMode.trim() : mode;
  const chosenEffort = !supportsEffort ? '' : usesFreeEffort ? freeEffort.trim() : effort;

  const isCreatingWorkspace = workspaces.length === 0 || creatingWorkspace;
  const rawWorkspaceError = isCreatingWorkspace
    ? validateRequiredText(newWorkspaceName, 'Workspace name')
    : workspaceId === ''
      ? 'Please select a workspace.'
      : null;
  // Copy follows FigCraft 16.2: the requirement says what a valid folder is, not only that one is missing.
  const rawCwdError =
    validateRequiredText(cwd, 'Working folder') === null
      ? null
      : 'Working folder is required. Choose an existing directory.';
  const workspaceError = shouldShowFieldError(workspaceTouched, attempted, rawWorkspaceError);
  const folderError = shouldShowFieldError(cwdTouched, attempted, rawCwdError);

  const chooseAdapter = useCallback((next: string): void => {
    setAdapterId(next);
    setModel('');
    setFreeModel('');
    setModelQuery('');
    setMode('');
    setFreeMode('');
    setEffort('');
    setFreeEffort('');
    modeTouchedRef.current = false;
    setLoadRefusal(null);
  }, []);

  const selectMode = useCallback((next: string): void => {
    modeTouchedRef.current = true;
    setMode(next);
  }, []);

  const selectFreeMode = useCallback((next: string): void => {
    modeTouchedRef.current = true;
    setFreeMode(next);
  }, []);

  const selectEffort = useCallback((next: string): void => {
    setEffort(next);
  }, []);

  const selectFreeEffort = useCallback((next: string): void => {
    setFreeEffort(next);
  }, []);

  const cycleMode = useCallback((): void => {
    if (usesFreeMode || modes.length === 0) return;
    modeTouchedRef.current = true;
    const cycle = ['', ...modes.map((choice) => choice.id)];
    const currentIndex = cycle.indexOf(mode);
    const next = cycle[(currentIndex + 1) % cycle.length] ?? '';
    setMode(next);
  }, [mode, modes, usesFreeMode]);

  const validateAndFocusTarget = useCallback(
    (options: { requireCwd: boolean }): boolean => {
      setAttempted(true);
      if (rawWorkspaceError !== null) {
        setWorkspacePopoverOpen(true);
        requestAnimationFrame(() => workspaceNameInputRef.current?.focus());
        return false;
      }
      if (options.requireCwd && rawCwdError !== null) {
        setBrowserOpen(false);
        setFolderPopoverOpen(true);
        requestAnimationFrame(() => cwdInputRef.current?.focus());
        return false;
      }
      return true;
    },
    [rawCwdError, rawWorkspaceError],
  );

  const resolveTargetWorkspaceId = useCallback(async (): Promise<string> => {
    if (isCreatingWorkspace) {
      const createdWs = await workspaceApi.createWorkspace({ name: newWorkspaceName.trim() });
      explicitWorkspaceCreationRef.current = false;
      setCreatingWorkspace(false);
      setWorkspaceId(createdWs.id);
      onWorkspaceCreated?.(createdWs);
      return createdWs.id;
    }
    return workspaceId;
  }, [isCreatingWorkspace, newWorkspaceName, onWorkspaceCreated, workspaceApi, workspaceId]);

  const resetValidationAndDraftName = useCallback((): void => {
    setNewWorkspaceName('');
    setWorkspaceTouched(false);
    setCwdTouched(false);
    setAttempted(false);
  }, []);

  return {
    adapterId,
    adapter,
    chooseAdapter,
    modelsLoading,
    waitingForModels,
    usesFreeModel,
    modelChoices,
    model,
    setModel,
    freeModel,
    setFreeModel,
    modelQuery,
    setModelQuery,
    chosenModel,
    modes,
    usesFreeMode,
    mode,
    setMode: selectMode,
    freeMode,
    setFreeMode: selectFreeMode,
    chosenMode,
    cycleMode,
    effort,
    setEffort: selectEffort,
    freeEffort,
    setFreeEffort: selectFreeEffort,
    chosenEffort,
    effortLevels,
    supportsEffort,
    effortPopoverOpen,
    setEffortPopoverOpen,
    assistantPopoverOpen,
    setAssistantPopoverOpen,
    modePopoverOpen,
    setModePopoverOpen,
    loadRefusal,
    workspaceNameInputRef,
    cwdInputRef,
    resolveTargetWorkspaceId,
    validateAndFocusTarget,
    resetValidationAndDraftName,
    workspaceController: {
      list: workspaces,
      selectedId: workspaceId,
      selected: selectedWorkspace,
      creating: creatingWorkspace,
      newName: newWorkspaceName,
      error: workspaceError,
      popoverOpen: workspacePopoverOpen,
      nameInputRef: workspaceNameInputRef,
      onPopoverOpenChange: setWorkspacePopoverOpen,
      onChoose: (nextId: string) => {
        explicitWorkspaceCreationRef.current = false;
        setWorkspaceId(nextId);
        setCreatingWorkspace(false);
      },
      onToggleCreate: (creating: boolean) => {
        explicitWorkspaceCreationRef.current = creating;
        setCreatingWorkspace(creating);
      },
      onNewNameChange: setNewWorkspaceName,
      onBlur: () => setWorkspaceTouched(true),
    },
    folderController: {
      choices: folderChoices,
      cwd,
      serverCwd,
      error: folderError,
      popoverOpen: folderPopoverOpen,
      browserOpen,
      cwdInputRef,
      loadDirs,
      createDir,
      onPopoverOpenChange: setFolderPopoverOpen,
      onBrowserOpenChange: setBrowserOpen,
      onCwdChange: handleCwdChange,
      onBlur: () => setCwdTouched(true),
    },
  };
}
