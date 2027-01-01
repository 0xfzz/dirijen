/**
 * Decides whether a stored search row is still readable from a harness
 * transcript. Pure: it errs towards "no", which only means the row is kept.
 */
import type { Message } from '@dirijen/protocol';
import { stringifyValue } from '../text.ts';
import type { StoredRow } from './search-text.ts';

/** Streamed text is split and joined differently by each harness. */
const squash = (text: string): string => text.replace(/\s+/g, '');

/** Every string in `value`, plus each object as the index would have written it. */
function collect(value: unknown, into: string[]): void {
  if (typeof value === 'string') {
    into.push(value);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  if (!Array.isArray(value)) into.push(stringifyValue(value));
  for (const child of Object.values(value)) collect(child, into);
}

/**
 * Characters hashed to find where a needle could be; a needle is looked for in
 * the pass of the longest size it fills. Shorter ones are searched directly.
 */
const GRAM_SIZES = [16, 8, 4] as const;
const BASE = 16_777_619;

const gramHash = (text: string, at: number, size: number): number => {
  let hash = 0;
  for (let i = at; i < at + size; i += 1) hash = (Math.imul(hash, BASE) + text.charCodeAt(i)) | 0;
  return hash;
};

interface Probe {
  readonly needle: string;
  /** Where in the needle the hashed characters start. */
  readonly offset: number;
}

/**
 * Lines of one session often start alike (JSON inputs, paths), so each needle
 * is filed under whichever of its substrings the fewest others use.
 */
function fileProbe(pending: Map<number, Probe[]>, needle: string, size: number): void {
  const last = needle.length - size;
  let best = 0;
  let bestHash = 0;
  let fewest = Number.POSITIVE_INFINITY;
  for (let quarter = 0; quarter <= 4 && fewest > 0; quarter += 1) {
    const offset = Math.floor((last * quarter) / 4);
    const hash = gramHash(needle, offset, size);
    const count = pending.get(hash)?.length ?? 0;
    if (count < fewest) {
      fewest = count;
      best = offset;
      bestHash = hash;
    }
  }
  const probes = pending.get(bestHash);
  if (probes === undefined) pending.set(bestHash, [{ needle, offset: best }]);
  else probes.push({ needle, offset: best });
}

/** Take out of `probes` every needle that occurs at its place around `at`. */
function matchAt(text: string, at: number, probes: Probe[], present: Set<string>): void {
  for (let i = probes.length - 1; i >= 0; i -= 1) {
    const { needle, offset } = probes[i] as Probe;
    if (at < offset || !text.startsWith(needle, at - offset)) continue;
    present.add(needle);
    probes[i] = probes[probes.length - 1] as Probe;
    probes.pop();
  }
}

/** One rolling-hash pass over `text` for every needle filed at `size`. */
function scan(text: string, size: number, pending: Map<number, Probe[]>, present: Set<string>): void {
  if (pending.size === 0 || text.length < size) return;
  // `BASE ** (size - 1)` modulo 2^32: what the leaving character was weighted by.
  let weight = 1;
  for (let i = 1; i < size; i += 1) weight = Math.imul(weight, BASE);
  let hash = gramHash(text, 0, size);
  for (let at = 0; ; at += 1) {
    const probes = pending.get(hash);
    if (probes !== undefined) {
      matchAt(text, at, probes, present);
      if (probes.length === 0) pending.delete(hash);
    }
    if (at + size >= text.length || pending.size === 0) return;
    const leaving = Math.imul(text.charCodeAt(at), weight);
    hash = (Math.imul(hash - leaving, BASE) + text.charCodeAt(at + size)) | 0;
  }
}

/**
 * Which of `needles` occur in `text`: `includes` for all of them in a few passes.
 * Searching one by one rescans megabytes for every row the transcript lacks.
 */
export function presentIn(text: string, needles: Iterable<string>): Set<string> {
  const present = new Set<string>();
  const passes = GRAM_SIZES.map((size) => ({ size, pending: new Map<number, Probe[]>() }));
  for (const needle of new Set(needles)) {
    const pass = passes.find(({ size }) => needle.length >= size);
    if (pass !== undefined) fileProbe(pass.pending, needle, pass.size);
    else if (text.includes(needle)) present.add(needle);
  }
  for (const { size, pending } of passes) scan(text, size, pending, present);
  return present;
}

/** Text a person or the model wrote must appear whole. */
const isProse = (row: StoredRow): boolean =>
  (row.role === 'user' || row.role === 'assistant') && row.block_type !== 'error';

/** One line of a row, and the strings that stand in for it if it is JSON. */
interface Wanted {
  readonly line: string;
  readonly leaves: readonly string[];
}

/**
 * A tool row joins several fields with newlines, and a harness may order the
 * keys of a JSON input differently, so each line is matched on its own.
 */
function wantedOf(row: StoredRow): Wanted[] {
  if (isProse(row)) return [{ line: squash(row.content), leaves: [] }];
  return row.content
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => ({ line: squash(line), leaves: jsonStrings(line) }));
}

function jsonStrings(line: string): string[] {
  if (!line.startsWith('{') && !line.startsWith('[')) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const leaves: string[] = [];
  collect(parsed, leaves);
  return leaves.filter((leaf) => !leaf.startsWith('{')).map(squash);
}

function transcriptString(messages: readonly Message[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type === 'compaction') parts.push(`[compaction: ${block.status}]`);
      // Field by field: stringifying the whole block would hold it all twice.
      for (const value of Object.values(block)) collect(value, parts);
    }
  }
  // Squashed part by part: one replace over the whole would double the peak.
  for (let i = 0; i < parts.length; i += 1) parts[i] = squash(parts[i] as string);
  return parts.join('');
}

/** The rows the transcript does not fully hold, which Dirijen must keep. */
export function missingFromTranscript(rows: readonly StoredRow[], messages: readonly Message[]): StoredRow[] {
  const wanted = rows.map(wantedOf);
  const present = presentIn(
    transcriptString(messages),
    wanted.flatMap((lines) => lines.flatMap(({ line, leaves }) => [line, ...leaves])),
  );
  const held = ({ line, leaves }: Wanted): boolean =>
    present.has(line) || (leaves.length > 0 && leaves.every((leaf) => present.has(leaf)));
  return rows.filter((_, index) => !(wanted[index] as Wanted[]).every(held));
}
