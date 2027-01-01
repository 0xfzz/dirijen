import type { FsDirsResponse } from '@dirijen/web-sdk';
import { describeError } from '@dirijen/web-sdk/client';
import { useAsyncResource } from '@dirijen/web-sdk/client/hooks/use-async-resource';
import {
  Alert,
  AlertDescription,
  Button,
  defineSurface,
  IconButton,
  Input,
  SearchInput,
  Skeleton,
} from '@dirijen/web-sdk/ui';
import { folderName, shortPath } from '@dirijen/web-sdk/ui/format';
import { ArrowUp, CaretRight, FolderPlus, FolderSimple, House } from '@phosphor-icons/react';
import { type FormEvent, useState } from 'react';
import type { FolderTargetController } from '../thread/new-session/target-selectors.tsx';

interface FolderManagerProps {
  readonly folder: FolderTargetController;
  /** Picks a directory and hands control back to the setup sheet. */
  readonly onUse: (path: string) => void;
}

export const FolderManager = defineSurface('shell.folderManager', FolderManagerView);

/**
 * Phone folder browser: where you are, a filter, subfolders, and a footer that
 * stays on screen. Uses the same loadDirs/createDir ports as the shared
 * FolderBrowser, so desktop popovers keep their own layout.
 */
function FolderManagerView({ folder, onUse }: FolderManagerProps) {
  const [request, setRequest] = useState<{ readonly path: string | undefined; readonly nonce: number }>(
    () => ({
      path: folder.cwd.trim() || folder.serverCwd || undefined,
      nonce: 0,
    }),
  );
  const [filter, setFilter] = useState('');
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const resource = useAsyncResource<FsDirsResponse>({
    load: () => folder.loadDirs(request.path),
    deps: [folder.loadDirs, request],
    formatError: (caught) => describeError(caught, "Couldn't read this folder."),
    onStart: () => setCreateError(null),
    onSuccess: () => setFilter(''),
  });
  const data = resource.data ?? null;
  const loading = resource.loading || (data === null && resource.error === null);
  const refreshing = loading && data !== null;

  const visit = (target: string | undefined): void => {
    setRequest((previous) => ({ path: target, nonce: previous.nonce + 1 }));
  };

  const trimmedFilter = filter.trim().toLowerCase();
  const entries = data?.entries ?? [];
  const visibleEntries =
    trimmedFilter === ''
      ? entries
      : entries.filter((entry) => entry.name.toLowerCase().includes(trimmedFilter));

  const trimmedName = newName.trim();
  const createPreviewPath =
    data !== null && trimmedName !== ''
      ? `${data.path.endsWith('/') ? data.path : `${data.path}/`}${trimmedName}`
      : null;

  const submitCreate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (data === null || trimmedName === '' || creatingBusy) return;
    setCreatingBusy(true);
    setCreateError(null);
    folder
      .createDir(data.path, trimmedName)
      .then((next) => {
        setCreating(false);
        setNewName('');
        onUse(next.path);
      })
      .catch((caught: unknown) => setCreateError(describeError(caught, 'Unable to create folder.')))
      .finally(() => setCreatingBusy(false));
  };

  const openCreate = (): void => {
    setCreating(true);
    setNewName('');
    setCreateError(null);
  };
  const closeCreate = (): void => {
    setCreating(false);
    setNewName('');
    setCreateError(null);
  };

  return (
    <div data-slot="folder-manager" className="flex min-h-0 flex-1 flex-col gap-2">
      <FolderPathBar
        data={data}
        requestPath={request.path}
        loading={loading}
        refreshing={refreshing}
        onVisit={visit}
      />

      <SearchInput
        value={filter}
        onValueChange={setFilter}
        placeholder="Filter folders here…"
        aria-label="Filter subfolders"
        clearLabel="Clear folder filter"
        wrapperClassName="shrink-0"
      />

      {resource.error === null ? null : (
        <div className="space-y-2">
          <Alert variant="destructive" className="px-3 py-2">
            <AlertDescription className="text-ui-xs">{resource.error}</AlertDescription>
          </Alert>
          <Button type="button" variant="outline" onClick={resource.retry} className="h-11 rounded-xl px-4">
            Try again
          </Button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <FolderEntries
          data={data}
          loading={loading}
          hasError={resource.error !== null}
          visibleEntries={visibleEntries}
          filtering={trimmedFilter !== ''}
          refreshing={refreshing}
          onVisit={visit}
        />
      </div>

      {creating ? (
        <FolderCreateForm
          newName={newName}
          onNameChange={setNewName}
          createPreviewPath={createPreviewPath}
          trimmedName={trimmedName}
          busy={creatingBusy}
          error={createError}
          onSubmit={submitCreate}
          onCancel={closeCreate}
        />
      ) : (
        <div className="flex shrink-0 gap-2">
          <Button
            type="button"
            variant="outline"
            size="touch"
            disabled={loading || data === null}
            onClick={openCreate}
            className="flex-1"
          >
            <FolderPlus size={14} aria-hidden="true" />
            <span>New folder</span>
          </Button>
          <Button
            type="button"
            size="touch"
            disabled={data === null}
            onClick={() => {
              if (data !== null) onUse(data.path);
            }}
            className="flex-1"
          >
            Use folder
          </Button>
        </div>
      )}
    </div>
  );
}

/** Up, the folder's name over where it sits, and home. */
function FolderPathBar({
  data,
  requestPath,
  loading,
  refreshing,
  onVisit,
}: {
  readonly data: FsDirsResponse | null;
  readonly requestPath: string | undefined;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly onVisit: (target: string | undefined) => void;
}) {
  const path = data?.path ?? requestPath;
  return (
    <div className="flex shrink-0 items-center gap-1">
      <IconButton
        label="Parent folder"
        size="icon-touch"
        disabled={loading || data?.parent == null}
        onClick={() => onVisit(data?.parent ?? undefined)}
      >
        <ArrowUp size={16} aria-hidden="true" />
      </IconButton>
      <div className="min-w-0 flex-1" aria-busy={refreshing ? true : undefined}>
        <p className="truncate text-ui-md font-medium text-foreground">
          {path === undefined ? 'Loading…' : folderName(path)}
        </p>
        <p className="truncate text-ui-xs text-muted-foreground">
          {path === undefined ? '' : shortPath(path, 3)}
        </p>
      </div>
      <IconButton
        label="Home folder"
        size="icon-touch"
        disabled={loading || data === null}
        onClick={() => {
          if (data !== null) onVisit(data.home);
        }}
      >
        <House size={16} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

function FolderEntries({
  data,
  loading,
  hasError,
  visibleEntries,
  filtering,
  refreshing,
  onVisit,
}: {
  readonly data: FsDirsResponse | null;
  readonly loading: boolean;
  readonly hasError: boolean;
  readonly visibleEntries: FsDirsResponse['entries'];
  readonly filtering: boolean;
  readonly refreshing: boolean;
  readonly onVisit: (target: string | undefined) => void;
}) {
  if (loading && data === null && !hasError) {
    return (
      <div className="space-y-2 py-1" aria-busy="true">
        <Skeleton className="h-11 w-full rounded-lg" />
        <Skeleton className="h-11 w-full rounded-lg" />
        <Skeleton className="h-11 w-full rounded-lg" />
      </div>
    );
  }
  if (data === null) return null;
  if (visibleEntries.length === 0) {
    return (
      <div className="flex flex-col items-center gap-1 py-10 text-center">
        <FolderSimple size={24} className="text-muted-foreground" aria-hidden="true" />
        {filtering ? (
          <p className="text-ui-sm text-muted-foreground">No matching subfolders.</p>
        ) : (
          <>
            <p className="pt-2 text-ui-sm font-medium text-foreground">
              No subfolders inside this directory.
            </p>
            <p className="text-ui-xs text-muted-foreground">Create a new folder or go up one level.</p>
          </>
        )}
      </div>
    );
  }
  return (
    <ul aria-busy={refreshing ? true : undefined}>
      {visibleEntries.map((entry) => (
        <li key={entry.path}>
          <Button
            type="button"
            variant="ghost"
            data-folder-open="true"
            onClick={() => onVisit(entry.path)}
            className="h-11 w-full justify-start gap-2 px-2.5 text-left font-normal"
          >
            <FolderSimple size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-ui-md text-foreground">{entry.name}</span>
            {entry.isWorktree ? (
              <span className="shrink-0 text-ui-xs text-muted-foreground">worktree</span>
            ) : entry.isGitRepo ? (
              <span className="shrink-0 text-ui-xs text-muted-foreground">git</span>
            ) : null}
            <CaretRight size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </Button>
        </li>
      ))}
    </ul>
  );
}

function FolderCreateForm({
  newName,
  onNameChange,
  createPreviewPath,
  trimmedName,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  readonly newName: string;
  readonly onNameChange: (next: string) => void;
  readonly createPreviewPath: string | null;
  readonly trimmedName: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  readonly onCancel: () => void;
}) {
  return (
    <form noValidate onSubmit={onSubmit} className="space-y-2 pt-1">
      <Input
        autoFocus
        value={newName}
        onChange={(event) => onNameChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
        placeholder="New folder name…"
        aria-label="New folder name"
        aria-invalid={error !== null ? true : undefined}
        spellCheck={false}
        autoComplete="off"
        disabled={busy}
        className="h-11 rounded-xl border-ring text-ui-xl"
      />
      {createPreviewPath === null ? null : (
        <p className="truncate text-ui-xs text-muted-foreground">
          Creates <span className="type-identifier text-foreground">{createPreviewPath}</span>
        </p>
      )}
      {error === null ? null : (
        <p role="alert" className="text-ui-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onCancel}
          className="h-11 flex-1 rounded-xl"
        >
          Cancel
        </Button>
        <Button type="submit" disabled={trimmedName === '' || busy} className="h-11 flex-1 rounded-xl">
          {busy ? 'Creating…' : 'Create folder'}
        </Button>
      </div>
    </form>
  );
}
