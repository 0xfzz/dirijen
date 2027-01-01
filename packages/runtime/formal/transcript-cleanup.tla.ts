/**
 * MIXED — the one-time removal of old message copies. DIRECT calls to
 * `missingFromTranscript` (`src/store/transcript-compare.ts`) decides
 * what is kept; the step order of `runTranscriptCleanup`
 * (`src/store/transcript-cleanup.ts`) is MODELED, because it needs SQLite.
 *
 * State: where the session's two old rows are (`oldRows`, `keptA`, `keptB`),
 * what the harness holds, whether the backup exists, and the step the run is at.
 * Bounds: one session, two rows; harness reads none/one/both, is unreadable,
 * or can never read; a crash at any step.
 * Properties: no row is ever lost; nothing is removed before the backup; an
 * unreadable harness leaves the old rows; a row the transcript holds is not
 * kept a second time.
 * Exclusions: SQL, the old full-text table, VACUUM, more than one session.
 */
import type { StoredRow } from '../src/store/search-text.ts';
import { missingFromTranscript } from '../src/store/transcript-compare.ts';

type Harness = 'both' | 'first' | 'none' | 'unreadable' | 'unsupported';
type Step = 'start' | 'backed-up' | 'read' | 'done';

const row = (seq: number, content: string): StoredRow => ({
  session_id: 's1',
  seq,
  role: 'user',
  block_type: 'text',
  content,
});

const ROW_A = row(1, 'alpha prompt');
const ROW_B = row(2, 'beta prompt');

let harness: Harness = 'both';
let step: Step = 'start';
let oldRows = true;
let backup = false;
let keptA = false;
let keptB = false;
let crashes: 0 | 1 | 2 = 0;

const harnessText = (): string[] => {
  if (harness === 'both') return [ROW_A.content, ROW_B.content];
  if (harness === 'first') return [ROW_A.content];
  return [];
};

const held = (candidate: StoredRow): boolean =>
  missingFromTranscript(
    [candidate],
    harnessText().map((text, index) => ({
      id: `m${index}`,
      sessionId: 's1',
      seq: index,
      at: index,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text }],
    })),
  ).length === 0;

// Once the old rows are gone, a harness deleting its own file loses that chat.
// That is accepted by design, so the harness only varies while rows remain.
export const chooseHarness = (next: Harness) => {
  if (step !== 'start' || !oldRows) return;
  harness = next;
};

export const writeBackup = () => {
  if (step !== 'start') return;
  backup = true;
  step = 'backed-up';
};

export const readTranscript = () => {
  if (step !== 'backed-up' || !oldRows) return;
  step = harness === 'unreadable' ? 'done' : 'read';
};

/** One transaction: keep what is missing, then delete the old rows. */
export const moveAndDelete = () => {
  if (step !== 'read') return;
  const readable = harness !== 'unsupported';
  keptA = keptA || !(readable && held(ROW_A));
  keptB = keptB || !(readable && held(ROW_B));
  oldRows = false;
  step = 'done';
};

/** The process dies; the next start runs again from the beginning. */
export const crashAndRestart = () => {
  if (crashes === 2) return;
  crashes = crashes === 0 ? 1 : 2;
  step = 'start';
};

const survives = (candidate: StoredRow, kept: boolean): boolean =>
  oldRows || kept || harnessText().includes(candidate.content);

// A row may only rely on the harness once it was actually read.
export const noRowIsLost = () => survives(ROW_A, keptA) && survives(ROW_B, keptB);

export const nothingRemovedWithoutABackup = () => oldRows || backup;

export const unreadableKeepsTheOldRows = () => harness !== 'unreadable' || (oldRows && !keptA && !keptB);

export const heldRowsAreNotKeptTwice = () =>
  (!keptA || harness === 'unsupported' || !harnessText().includes(ROW_A.content)) &&
  (!keptB || harness === 'unsupported' || !harnessText().includes(ROW_B.content));
