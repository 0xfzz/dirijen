import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Select,
  SelectItem,
} from '@dirijen/web-sdk/ui';
import { DotsThree, FolderPlus, PencilSimple, Trash } from '@phosphor-icons/react';
import { useState } from 'react';
import { DeleteProjectDialog, ProjectDialog } from './project-dialogs.tsx';
import type { KanbanProjectSummary } from './shared.ts';
import type { KanbanBoardController } from './use-kanban-board.ts';

export interface ProjectControlsProps {
  readonly state: KanbanBoardController;
  readonly variant: 'page' | 'panel';
}

interface ProjectDialogState {
  readonly open: boolean;
  readonly mode: 'create' | 'edit';
  readonly project: KanbanProjectSummary | null;
}

export function ProjectControls({ state, variant }: ProjectControlsProps) {
  const [dialog, setDialog] = useState<ProjectDialogState>({
    open: false,
    mode: 'create',
    project: null,
  });
  const [deleteTarget, setDeleteTarget] = useState<KanbanProjectSummary | null>(null);

  return (
    <>
      <Select
        aria-label="Kanban project"
        value={state.project.id}
        onValueChange={(value) => {
          if (value !== state.project.id) void state.selectProject(value);
        }}
        wrapperClassName={variant === 'page' ? 'w-56 shrink-0' : 'min-w-0 flex-1'}
        className="h-7 min-h-7"
        disabled={state.busy}
      >
        {state.projects.map((project) => (
          <SelectItem key={project.id} value={project.id} label={`${project.name} (${project.key})`}>
            {project.name} ({project.key})
          </SelectItem>
        ))}
      </Select>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton variant="outline" size="icon-xs" label="Project actions" disabled={state.busy}>
            <DotsThree size={16} aria-hidden="true" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem onSelect={() => setDialog({ open: true, mode: 'create', project: null })}>
            <FolderPlus size={14} aria-hidden="true" />
            New project…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog({ open: true, mode: 'edit', project: state.project })}>
            <PencilSimple size={14} aria-hidden="true" />
            Edit project…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={state.projects.length <= 1 || state.busy}
            onSelect={() => setDeleteTarget(state.project)}
          >
            <Trash size={14} aria-hidden="true" />
            Delete project…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ProjectDialog
        open={dialog.open}
        mode={dialog.mode}
        project={dialog.project}
        busy={state.busy}
        onClose={() => setDialog((prev) => ({ ...prev, open: false }))}
        onCreate={state.createProject}
        onUpdate={state.updateProject}
      />
      <DeleteProjectDialog
        open={deleteTarget !== null}
        project={deleteTarget}
        canDelete={state.projects.length > 1}
        busy={state.busy}
        onClose={() => setDeleteTarget(null)}
        onConfirm={state.deleteProject}
      />
    </>
  );
}
