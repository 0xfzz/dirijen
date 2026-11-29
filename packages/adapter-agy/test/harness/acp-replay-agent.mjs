#!/usr/bin/env node
/**
 * Replays a recorded ACP session as if it were the real agent.
 *
 * Fixture lines are `{ dir: "c2a" | "a2c", frame }`. For each recorded client
 * request we wait for the live client's request with the same method, then emit
 * the recorded agent frames that followed it, rewriting the response id to the
 * live request's id. Everything else is byte-for-byte what `agy` sent.
 *
 *   ACP_FIXTURE=path/to/fixture.ndjson node acp-replay-agent.mjs
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const steps = readFileSync(process.env.ACP_FIXTURE, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));

let cursor = 0;
const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);

const emitUntilNextClientFrame = (liveId, recordedId) => {
  while (cursor < steps.length && steps[cursor].dir === 'a2c') {
    const { frame } = steps[cursor++];
    send(
      frame.id !== undefined && frame.id === recordedId && !frame.method ? { ...frame, id: liveId } : frame,
    );
  }
};

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const live = JSON.parse(line);
  if (!live.method) return; // a response to an agent request; nothing recorded follows it
  const step = steps[cursor];
  if (step?.dir !== 'c2a' || step.frame.method !== live.method) {
    process.stderr.write(`replay: unexpected ${live.method} at step ${cursor}\n`);
    process.exit(2);
  }
  cursor += 1;
  emitUntilNextClientFrame(live.id, step.frame.id);
});
