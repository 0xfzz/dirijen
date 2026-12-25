/**
 * Model-owned reveal registry for folded activity groups. The transcript
 * viewport opens a group by asking this registry instead of scraping the DOM
 * for a group element and synthesizing a button click.
 */

interface ActivityGroupRevealHandle {
  readonly taskIds: readonly string[];
  open(): void;
}

const handles = new Set<ActivityGroupRevealHandle>();

export function registerActivityGroupReveal(handle: ActivityGroupRevealHandle): () => void {
  handles.add(handle);
  return () => {
    handles.delete(handle);
  };
}

/** Open every mounted activity group containing `taskId`; returns whether one matched. */
export function revealActivityGroupForTask(taskId: string): boolean {
  let matched = false;
  for (const handle of [...handles]) {
    if (!handle.taskIds.includes(taskId)) continue;
    handle.open();
    matched = true;
  }
  return matched;
}
