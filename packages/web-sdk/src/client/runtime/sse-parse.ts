/**
 * Pure SSE frame parsing helpers for the browser wire transport.
 *
 * The transport owns the reader and UTF-8 decoding; these helpers split the
 * accumulated text buffer into complete frames, extract the `data:` payload,
 * and validate/advance the resume cursor. Keeping them pure makes the framing
 * rules independently modelable without `TextDecoder`/`ReadableStream`.
 */
import { WireDecodeError } from './wire-decode.ts';

export interface SseFrameSplit {
  readonly frames: readonly string[];
  readonly remainder: string;
}

/** Split complete `\n\n`-delimited frames from a text buffer, keeping the tail. */
export function splitSseFrames(buffer: string): SseFrameSplit {
  const frames: string[] = [];
  let rest = buffer;
  for (;;) {
    const cut = rest.indexOf('\n\n');
    if (cut < 0) break;
    frames.push(rest.slice(0, cut));
    rest = rest.slice(cut + 2);
  }
  return { frames, remainder: rest };
}

/**
 * Extract the joined `data: ` lines of one frame. Non-data lines (event, id,
 * comments) are ignored, matching the EventSource text framing rules used by
 * the client stream.
 */
export function parseSseFrameData(frame: string): string {
  return frame
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => line.slice(6))
    .join('\n');
}

/**
 * Validate a decoded SSE item's cursor and return the next resume sequence.
 * Invalid cursors throw `WireDecodeError` so the caller skips the frame.
 */
export function nextSseCursor(lastSeq: number, cursor: number): number {
  if (!Number.isFinite(cursor) || cursor < 0) {
    throw new WireDecodeError('SSE cursor was not a non-negative finite number');
  }
  return Math.max(cursor, lastSeq);
}
