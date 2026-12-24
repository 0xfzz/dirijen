/**
 * MODELED — mirrors the frame/background rules in
 * `packages/adapter-opencode/src/opencode-acp.ts` (`opencodeChildFrame`,
 * `backgroundFromMarker`, `opencodeTaskPid`) and the export-history tool status
 * rules in `opencode-history.ts` (`messagesFromExport`). The modules import
 * `@dirijen/acp`/`@dirijen/exec`/`@dirijen/platform`, whose transitive Node
 * built-ins TLA-ts cannot load, so the rules are replicated.
 *
 * State: child status preset; background case preset; export row status preset.
 * Bounds: 6 child statuses; 5 background cases; 4 export statuses.
 * No constraints or symmetry reductions.
 * Exclusions: real process liveness, JSON export I/O, capability negotiation.
 */
type ChildStatus = 'created' | 'running' | 'completed' | 'failed' | 'interrupted' | 'unknown';
type BackgroundCase =
  | 'running_shell'
  | 'explicit_exit'
  | 'moved_text_only'
  | 'non_execute'
  | 'finished_failed_message';
type ExportStatus = 'completed' | 'error' | 'pending' | 'missing';

let childStatus: ChildStatus = 'created';
let backgroundCase: BackgroundCase = 'running_shell';
let exportStatus: ExportStatus = 'completed';

const childEventFor = (status: ChildStatus): string => {
  if (status === 'created') return 'subagent.started';
  if (status === 'completed') return 'subagent.finished:ok';
  if (status === 'failed') return 'subagent.finished:failed';
  if (status === 'interrupted') return 'subagent.finished:cancelled';
  return 'none';
};

const backgroundOutcomeFor = (kind: BackgroundCase): string => {
  if (kind === 'running_shell' || kind === 'moved_text_only') return 'task.started';
  if (kind === 'finished_failed_message') return 'task.finished:failed';
  return 'none';
};

const toolStatusFor = (status: ExportStatus): string => {
  if (status === 'completed') return 'ok';
  if (status === 'error') return 'failed';
  if (status === 'pending') return 'in_progress';
  // messagesFromExport: any other status (including a missing state.status) is in_progress.
  return 'in_progress';
};

export const chooseChildStatus = (next: ChildStatus) => {
  childStatus = next;
};

export const chooseBackgroundCase = (next: BackgroundCase) => {
  backgroundCase = next;
};

export const chooseExportStatus = (next: ExportStatus) => {
  exportStatus = next;
};

export const childStatusMapping = () => {
  const event = childEventFor(childStatus);
  if (childStatus === 'created') return event === 'subagent.started';
  if (childStatus === 'completed') return event === 'subagent.finished:ok';
  if (childStatus === 'failed') return event === 'subagent.finished:failed';
  if (childStatus === 'interrupted') return event === 'subagent.finished:cancelled';
  return event === 'none';
};

export const backgroundMapping = () => {
  const outcome = backgroundOutcomeFor(backgroundCase);
  if (backgroundCase === 'running_shell' || backgroundCase === 'moved_text_only') {
    return outcome === 'task.started';
  }
  if (backgroundCase === 'finished_failed_message') return outcome === 'task.finished:failed';
  return outcome === 'none';
};

export const exportToolStatusMapping = () => {
  const mapped = toolStatusFor(exportStatus);
  if (exportStatus === 'completed') return mapped === 'ok';
  if (exportStatus === 'error') return mapped === 'failed';
  if (exportStatus === 'pending') return mapped === 'in_progress';
  return mapped === 'in_progress';
};
