import { useEffect, useState } from 'react';
import { Plus } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select } from '@/components/ui/select.tsx';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx';
import type { AdapterInfo, Model, ServerInfo, Session } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import { refusalOf, RefusalNotice, NoteLine, type Refusal } from './controls/refusal.tsx';

interface NewSessionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the created session. The caller decides what to do with it. */
  onCreated?: ((session: Session) => void) | undefined;
}

/**
 * The new-conversation form: harness, folder, model, permission mode.
 *
 * The four fields are the four launch facts core's `CreateSession` accepts, in
 * the order a person thinks about them:
 *
 *   - **harness** from `adapters()` — every installed wrapper, none invented;
 *   - **folder** prefilled from `/api/info`'s `cwd` (the server's own working
 *     directory is the least surprising default for a local app);
 *   - **model** from `adapterModels(id)` for the chosen harness — a free-text id
 *     when the harness cannot list models, because `[]` means "unknown";
 *   - **permission mode** from `adapter.permissions.modes`, and free text when
 *     that list is empty: `[]` means the harness declares none, and a vocabulary
 *     we made up would be one its harness never accepts.
 *
 * Creating is one `POST /api/sessions`; a refusal is core's own `code` + `hint`.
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

  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [note, setNote] = useState<string | null>(null);

  // Server facts (cwd + the harness list) are read when the dialog opens: the
  // list is cheap (`adapters.list()` never probes) but needless while closed.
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

  // The chosen harness decides the model list and the permission vocabulary.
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

  /**
   * A different harness may not offer the model or mode the previous one did, so
   * switching resets the two dependent fields. Done in the handler rather than in
   * an effect: there is no state to derive, only a decision to make on the click.
   */
  const chooseAdapter = (next: string): void => {
    setAdapterId(next);
    setModel('');
    setFreeModel('');
    setMode('');
    setFreeMode('');
    setRefusal(null);
    setNote(null);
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
    setNote(null);

    void client
      .createSession({
        adapterId,
        cwd: cwd.trim(),
        ...(chosenModel === '' ? {} : { model: chosenModel }),
        ...(chosenMode === '' ? {} : { permissionMode: chosenMode }),
      })
      .then((created) => {
        setNote(
          `Created ${created.id}. It appears in the conversation list — pick it there to open it.`,
        );
        onCreated?.(created);
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setPending(false));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} aria-label="New conversation">
      <DialogHeader>
        <DialogTitle>New conversation</DialogTitle>
        <DialogClose label="Close new conversation" />
      </DialogHeader>

      <DialogBody>
        <div className="space-y-3">
          <RefusalNotice refusal={refusal ?? infoRefusal} />

          <div className="space-y-1">
            <label htmlFor="new-session-adapter" className="text-ui-sm font-medium text-foreground">
              Harness
            </label>
            <Select
              id="new-session-adapter"
              value={adapterId}
              onChange={(event) => chooseAdapter(event.target.value)}
              disabled={infoLoading || (info?.adapters.length ?? 0) === 0}
            >
              {(info?.adapters ?? []).map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name} ({candidate.id})
                </option>
              ))}
            </Select>
            {info !== undefined && info.adapters.length === 0 ? (
              <p className="text-ui-2xs text-muted-foreground">
                No harnesses are installed. Install and log into a coding agent, then refresh.
              </p>
            ) : null}
          </div>

          <div className="space-y-1">
            <label htmlFor="new-session-cwd" className="text-ui-sm font-medium text-foreground">
              Folder
            </label>
            <Input
              id="new-session-cwd"
              value={cwd}
              onChange={(event) => setCwd(event.target.value)}
              placeholder={info?.cwd ?? '/path/to/project'}
              spellCheck={false}
              autoComplete="off"
            />
            <p className="text-ui-2xs text-muted-foreground">
              Where the agent works. One workspace per folder.
            </p>
          </div>

          <div className="space-y-1">
            <label htmlFor="new-session-model" className="text-ui-sm font-medium text-foreground">
              Model
            </label>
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
              <Select id="new-session-model" value={model} onChange={(event) => setModel(event.target.value)}>
                <option value="">Harness default</option>
                {modelChoices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.name === undefined ? choice.id : `${choice.name} (${choice.id})`}
                  </option>
                ))}
              </Select>
            )}
            <p className="text-ui-2xs text-muted-foreground">
              {usesFreeModel
                ? 'This harness lists no models, so type the id its CLI accepts, or leave it blank for its default.'
                : 'Leave it on the harness default to let the agent choose.'}
            </p>
          </div>

          <div className="space-y-1">
            <label htmlFor="new-session-mode" className="text-ui-sm font-medium text-foreground">
              Permission mode
            </label>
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
              <Select id="new-session-mode" value={mode} onChange={(event) => setMode(event.target.value)}>
                <option value="">Harness default</option>
                {modes.map((choice) => (
                  <option key={choice.id} value={choice.id} title={choice.detail ?? undefined}>
                    {choice.name} ({choice.id})
                  </option>
                ))}
              </Select>
            )}
            <p className="text-ui-2xs text-muted-foreground">
              {usesFreeMode
                ? 'This harness declares no permission modes (adapter.permissions.modes is empty), so this is free text — leave it blank for its own default.'
                : 'How much autonomy the agent is granted. Modes are the harness’s own ids.'}
            </p>
          </div>

          <NoteLine note={note} />
        </div>
      </DialogBody>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
          Close
        </Button>
        <Button
          type="button"
          onClick={create}
          disabled={pending || adapterId === '' || cwd.trim() === ''}
        >
          <Plus size={15} aria-hidden="true" />
          {pending ? 'Creating…' : 'Create conversation'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}