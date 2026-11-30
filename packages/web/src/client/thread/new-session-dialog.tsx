import { ArrowClockwise, Plus } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { Field } from '@/components/field.tsx';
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
import type { AdapterInfo, AdapterNativeResponse, Model, ServerInfo, Session } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';

interface NewSessionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the created session. */
  onCreated?: ((session: Session) => void) | undefined;
}

/**
 * Start a new conversation: pick a harness and a folder.
 */
export function NewSessionDialog({ open, onOpenChange, onCreated }: NewSessionDialogProps) {
  const { client } = useApp();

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

  // Sessions the harness already has in the chosen folder, to resume.
  const [past, setPast] = useState<AdapterNativeResponse | undefined>(undefined);
  const [resumingId, setResumingId] = useState<string | null>(null);

  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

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

  const canResume = adapter?.session.importable === true;
  useEffect(() => {
    const folder = cwd.trim();
    if (!open || adapterId === '' || folder === '' || !canResume) {
      setPast(undefined);
      return;
    }
    let live = true;
    void client
      .adapterNative(adapterId, { cwd: folder })
      .then((list) => live && setPast(list))
      .catch(() => live && setPast(undefined));
    return () => {
      live = false;
    };
  }, [adapterId, canResume, client, cwd, open]);

  const resume = (nativeId: string, title: string | undefined): void => {
    if (resumingId !== null) return;
    setResumingId(nativeId);
    setRefusal(null);
    void client
      .resumeNative({ adapterId, nativeId, cwd: cwd.trim(), ...(title ? { title } : {}) })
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
    setMode('');
    setFreeMode('');
    setRefusal(null);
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange} aria-label="New conversation">
      <DialogHeader>
        <DialogTitle>Start a conversation</DialogTitle>
        <DialogClose label="Close new conversation" onClick={() => onOpenChange(false)} />
      </DialogHeader>

      <DialogBody>
        <div className="space-y-3 pt-1">
          <RefusalNotice refusal={infoRefusal ?? refusal} />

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

          <div className="space-y-3">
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
          </div>
        </div>
        {past === undefined || past.length === 0 ? null : (
          <div className="space-y-1.5 pt-3">
            <div className="flex items-center gap-1.5 text-ui-xs font-medium text-muted-foreground">
              <ArrowClockwise size={12} aria-hidden="true" />
              Or resume one {adapter?.name ?? 'this harness'} already has in this folder
            </div>
            <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border">
              {past.map((native) => (
                <li key={native.nativeId} className="flex items-center gap-2 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-ui-sm font-medium text-foreground">
                      {native.title ?? native.nativeId}
                    </div>
                    <div className="truncate font-mono text-ui-2xs text-muted-foreground">
                      {native.updatedAt === undefined
                        ? native.nativeId
                        : new Date(native.updatedAt).toLocaleString()}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={resumingId !== null}
                    onClick={() => resume(native.nativeId, native.title)}
                  >
                    {resumingId === native.nativeId ? 'Resuming…' : 'Resume'}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </DialogBody>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
          Cancel
        </Button>
        <Button type="button" onClick={create} disabled={pending || adapterId === '' || cwd.trim() === ''}>
          <Plus size={15} aria-hidden="true" />
          {pending ? 'Creating…' : 'Create conversation'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
