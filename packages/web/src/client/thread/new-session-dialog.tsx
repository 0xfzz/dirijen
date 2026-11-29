import { ArrowsClockwise, Plus } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { Field } from '@/components/field.tsx';
import { IconButton } from '@/components/icon-button.tsx';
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
import { Select } from '@/components/ui/select.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs.tsx';
import type { AdapterInfo, AdapterNativeResponse, Model, ServerInfo, Session } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import { importAvailability } from './controls/capability.ts';
import { DisabledReason } from './controls/control-section.tsx';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';

interface NewSessionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the created or imported session. */
  onCreated?: ((session: Session) => void) | undefined;
  initialTab?: 'create' | 'import' | undefined;
}

type NativeSession = AdapterNativeResponse[number];

/**
 * Start a conversation or adopt an existing harness session.
 *
 * Couples both ways to open a thread into one focused dialog so users never
 * have to hunt through a side inspector just to import a session.
 */
export function NewSessionDialog({
  open,
  onOpenChange,
  onCreated,
  initialTab = 'create',
}: NewSessionDialogProps) {
  const { client } = useApp();
  const toast = useToast();

  const [tab, setTab] = useState<'create' | 'import'>(initialTab);
  const [info, setInfo] = useState<ServerInfo | undefined>(undefined);
  const [infoLoading, setInfoLoading] = useState(false);
  const [infoRefusal, setInfoRefusal] = useState<Refusal | null>(null);

  const [adapterId, setAdapterId] = useState('');
  const [adapter, setAdapter] = useState<AdapterInfo | undefined>(undefined);
  const [models, setModels] = useState<Model[] | undefined>(undefined);

  const [cwd, setCwd] = useState('');
  const [model, setModel] = useState('');
  const [freeModel, setFreeModel] = useState('');
  const [mode, setMode] = useState('');
  const [freeMode, setFreeMode] = useState('');

  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  // Native import state
  const [nativeList, setNativeList] = useState<NativeSession[] | undefined>(undefined);
  const [nativeLoading, setNativeLoading] = useState(false);
  const [nativeNonce, setNativeNonce] = useState(0);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [nativeRefusal, setNativeRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [initialTab, open]);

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
        setCwd((current) => (current === '' ? server.cwd : current));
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
      return;
    }

    let live = true;
    void Promise.all([client.adapter(adapterId), client.adapterModels(adapterId)])
      .then(([declaration, list]) => {
        if (!live) return;
        setAdapter(declaration);
        setModels(list);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setRefusal(refusalOf(error));
      });

    return () => {
      live = false;
    };
  }, [adapterId, client, open]);

  const importGate = importAvailability(adapter);

  useEffect(() => {
    if (!open || tab !== 'import' || adapterId === '' || !importGate.available) {
      return;
    }

    // `nativeNonce` triggers a deliberate re-list when the refresh button is clicked.
    void nativeNonce;
    let live = true;
    setNativeLoading(true);
    const trimmedCwd = cwd.trim();
    void client
      .adapterNative(adapterId, trimmedCwd === '' ? {} : { cwd: trimmedCwd })
      .then((sessions) => {
        if (!live) return;
        setNativeList(sessions);
        setNativeRefusal(null);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setNativeRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setNativeLoading(false);
      });

    return () => {
      live = false;
    };
  }, [adapterId, client, cwd, importGate.available, nativeNonce, open, tab]);

  const chooseAdapter = (next: string): void => {
    setAdapterId(next);
    setModel('');
    setFreeModel('');
    setMode('');
    setFreeMode('');
    setRefusal(null);
    setNativeList(undefined);
    setNativeRefusal(null);
  };

  const modes = adapter?.permissions.modes ?? [];
  const modelChoices = models ?? [];
  const usesFreeModel = modelChoices.length === 0;
  const usesFreeMode = modes.length === 0;

  const chosenModel = usesFreeModel ? freeModel.trim() : model;
  const chosenMode = usesFreeMode ? freeMode.trim() : mode;

  const create = (): void => {
    if (adapterId === '' || pending) return;
    setPending(true);
    setRefusal(null);

    void client
      .createSession({
        adapterId,
        cwd: cwd.trim(),
        ...(chosenModel === '' ? {} : { model: chosenModel }),
        ...(chosenMode === '' ? {} : { permissionMode: chosenMode }),
      })
      .then((created) => {
        onCreated?.(created);
        onOpenChange(false);
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setPending(false));
  };

  const adopt = (nativeId: string): void => {
    if (adapterId === '' || importingId !== null) return;
    setImportingId(nativeId);
    setNativeRefusal(null);

    const targetCwd = cwd.trim() !== '' ? cwd.trim() : (info?.cwd ?? '');
    void client
      .importSession({
        adapterId,
        nativeId,
        cwd: targetCwd,
      })
      .then((created) => {
        toast.push('Session imported.', 'success');
        onCreated?.(created);
        onOpenChange(false);
      })
      .catch((error: unknown) => setNativeRefusal(refusalOf(error)))
      .finally(() => setImportingId(null));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} aria-label="New conversation">
      <DialogHeader>
        <DialogTitle>Start a conversation</DialogTitle>
        <DialogClose label="Close new conversation" onClick={() => onOpenChange(false)} />
      </DialogHeader>

      <DialogBody>
        <Tabs value={tab} onValueChange={(next) => setTab(next as 'create' | 'import')}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="create">Create new</TabsTrigger>
            <TabsTrigger value="import">Import existing</TabsTrigger>
          </TabsList>

          <div className="space-y-3 pt-1">
            <RefusalNotice refusal={infoRefusal ?? (tab === 'create' ? refusal : nativeRefusal)} />

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field
                label="Harness"
                error={
                  info !== undefined && info.adapters.length === 0
                    ? 'No harnesses installed. Install and sign in to one, then refresh.'
                    : null
                }
              >
                <Select
                  id="new-session-adapter"
                  value={adapterId}
                  onChange={(event) => chooseAdapter(event.target.value)}
                  disabled={infoLoading || (info?.adapters.length ?? 0) === 0}
                >
                  {(info?.adapters ?? []).map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.name}
                    </option>
                  ))}
                </Select>
              </Field>

              <Field label="Folder" hint="Working directory for the session.">
                <Input
                  id="new-session-cwd"
                  value={cwd}
                  onChange={(event) => setCwd(event.target.value)}
                  placeholder={info?.cwd ?? '/path/to/project'}
                  spellCheck={false}
                  autoComplete="off"
                />
              </Field>
            </div>

            <TabsContent value="create" className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                  label="Model"
                  hint={
                    usesFreeModel
                      ? 'Not listed by this harness — enter an id or leave blank.'
                      : 'Leave blank for harness default.'
                  }
                >
                  {usesFreeModel ? (
                    <Input
                      id="new-session-model"
                      value={freeModel}
                      onChange={(event) => setFreeModel(event.target.value)}
                      placeholder="harness default"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  ) : (
                    <Select
                      id="new-session-model"
                      value={model}
                      onChange={(event) => setModel(event.target.value)}
                    >
                      <option value="">Harness default</option>
                      {modelChoices.map((choice) => (
                        <option key={choice.id} value={choice.id}>
                          {choice.name ?? choice.id}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>

                <Field
                  label="Permission mode"
                  hint={
                    usesFreeMode
                      ? 'None declared — enter a mode id or leave blank.'
                      : 'Autonomy level for tool requests.'
                  }
                >
                  {usesFreeMode ? (
                    <Input
                      id="new-session-mode"
                      value={freeMode}
                      onChange={(event) => setFreeMode(event.target.value)}
                      placeholder="harness default"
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

            <TabsContent value="import" className="space-y-2.5">
              {!importGate.available ? (
                <DisabledReason reason={importGate.reason} />
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ui-xs text-muted-foreground">
                      Existing {adapter?.name ?? adapterId} sessions in this folder
                    </span>
                    <IconButton
                      label="Re-list native sessions"
                      size="icon-sm"
                      disabled={nativeLoading}
                      onClick={() => setNativeNonce((value) => value + 1)}
                    >
                      <ArrowsClockwise size={14} aria-hidden="true" />
                    </IconButton>
                  </div>

                  {nativeLoading && nativeList === undefined ? (
                    <p className="py-4 text-center text-ui-sm text-muted-foreground">Reading sessions…</p>
                  ) : nativeList === undefined || nativeList.length === 0 ? (
                    <p className="rounded-lg border border-border/60 bg-muted/20 py-4 text-center text-ui-sm text-muted-foreground">
                      No native sessions found for this folder.
                    </p>
                  ) : (
                    <ul className="max-h-60 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                      {nativeList.map((native) => (
                        <li key={native.nativeId} className="flex items-center gap-2 px-3 py-2">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-ui-sm font-medium text-foreground">
                              {native.title ?? native.nativeId}
                            </div>
                            <div className="truncate font-mono text-ui-2xs text-muted-foreground">
                              {native.nativeId}
                              {native.updatedAt === undefined
                                ? ''
                                : ` · ${new Date(native.updatedAt).toLocaleString()}`}
                            </div>
                          </div>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => adopt(native.nativeId)}
                            disabled={importingId !== null}
                          >
                            {importingId === native.nativeId ? 'Importing…' : 'Import'}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </TabsContent>
          </div>
        </Tabs>
      </DialogBody>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
          Cancel
        </Button>
        {tab === 'create' ? (
          <Button type="button" onClick={create} disabled={pending || adapterId === '' || cwd.trim() === ''}>
            <Plus size={15} aria-hidden="true" />
            {pending ? 'Creating…' : 'Create conversation'}
          </Button>
        ) : null}
      </DialogFooter>
    </Dialog>
  );
}
