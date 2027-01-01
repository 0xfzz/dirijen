/** Phone folder page: search recent folders or type a path, with browse and worktree below. */
import { Button, defineSurface, Field, OptionListItem, SearchInput } from '@dirijen/web-sdk/ui';
import { folderName, shortPath } from '@dirijen/web-sdk/ui/format';
import { Check, FolderOpen, FolderSimple, GitBranch } from '@phosphor-icons/react';
import { useState } from 'react';
import type { FolderTargetController } from '../thread/new-session/target-selectors.tsx';

const parentOf = (path: string): string => path.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/';

/** Recent folders with the chosen one first; typing narrows them. */
function matching(folder: FolderTargetController, query: string): readonly string[] {
  const current = folder.cwd.trim();
  const all =
    current === '' ? folder.choices : [current, ...folder.choices.filter((path) => path !== current)];
  const needle = query.toLowerCase();
  return needle === '' ? all : all.filter((path) => path.toLowerCase().includes(needle));
}

export const FolderRecents = defineSurface('shell.folderRecents', FolderRecentsView);

function FolderRecentsView({
  folder,
  onDone,
  onNewWorktree,
}: {
  readonly folder: FolderTargetController;
  readonly onDone: () => void;
  readonly onNewWorktree: (() => void) | undefined;
}) {
  const [query, setQuery] = useState('');
  const current = folder.cwd.trim();
  const typed = query.trim();
  const rows = matching(folder, typed);
  const choose = (path: string): void => {
    folder.onCwdChange(path);
    onDone();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <Field
        label="Working folder"
        hideLabel
        htmlFor="new-session-cwd"
        error={folder.error}
        className="shrink-0"
      >
        <SearchInput
          id="new-session-cwd"
          value={query}
          onValueChange={setQuery}
          placeholder="Search, or type a path…"
          aria-label="Search recent folders or type a path"
          clearLabel="Clear folder search"
          wrapperClassName="shrink-0"
        />
      </Field>
      <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {/^[~/]/.test(typed) ? (
          <li>
            <OptionListItem
              icon={<FolderSimple size={16} />}
              label={`Use ${typed}`}
              onClick={() => choose(typed)}
            />
          </li>
        ) : null}
        {rows.map((path) => (
          <li key={path}>
            <OptionListItem
              icon={<FolderSimple size={16} />}
              label={folderName(path)}
              selected={current === path}
              onClick={() => choose(path)}
              trailing={
                <span className="flex max-w-1/2 shrink-0 items-center gap-2">
                  <span className="truncate text-ui-xs text-muted-foreground">
                    {shortPath(parentOf(path), 1)}
                  </span>
                  {current === path ? (
                    <Check size={14} className="shrink-0 text-primary" aria-hidden="true" />
                  ) : null}
                </span>
              }
            />
          </li>
        ))}
      </ul>
      <div className="flex shrink-0 gap-2">
        <Button
          type="button"
          variant="outline"
          size="touch"
          onClick={() => folder.onBrowserOpenChange(true)}
          className="flex-1"
        >
          <FolderOpen size={14} aria-hidden="true" />
          Browse
        </Button>
        {onNewWorktree === undefined ? null : (
          <Button type="button" variant="outline" size="touch" onClick={onNewWorktree} className="flex-1">
            <GitBranch size={14} aria-hidden="true" />
            New worktree
          </Button>
        )}
      </div>
    </div>
  );
}
