/**
 * The persistence port of the prompt queue.
 *
 * It records only what is needed to TELL a user that a prompt never ran. It is
 * deliberately not enough to run one: a restart never replays queued input.
 */

export interface QueuedPromptEntry {
  readonly sessionId: string;
  readonly text: string;
  readonly clientRequestId?: string;
}

export interface JournaledPrompt extends QueuedPromptEntry {
  readonly id: number;
}

export interface PromptQueueJournal {
  /** Record a waiting prompt before it is announced; returns its journal id. */
  add(entry: QueuedPromptEntry): number;
  /** Forget a prompt that started a turn or was reported as dropped. */
  remove(id: number): void;
  /** Every prompt still recorded, oldest first. */
  list(): JournaledPrompt[];
}

/** Non-durable journal for hosts and tests that supply no store-backed one. */
export function createMemoryPromptJournal(): PromptQueueJournal {
  const entries = new Map<number, JournaledPrompt>();
  let nextId = 0;
  return {
    add(entry) {
      nextId += 1;
      entries.set(nextId, { ...entry, id: nextId });
      return nextId;
    },
    remove(id) {
      entries.delete(id);
    },
    list: () => [...entries.values()],
  };
}
