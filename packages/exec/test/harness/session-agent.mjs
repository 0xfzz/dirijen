#!/usr/bin/env node
/**
 * A stand-in LONG-LIVED harness for the exec session tests: one process, many turns,
 * frames on stdin, and control frames for interrupt, model and mode.
 *
 * Frames it reads:
 *   {"type":"turn","prompt":"..."}                       one turn
 *   {"type":"control_request","request_id":"r","request":{"subtype":"interrupt"}}
 *   {"type":"control_request","request_id":"r","request":{"subtype":"set_model","model":"m"}}
 *   {"type":"control_request","request_id":"r","request":{"subtype":"set_mode","mode":"m"}}
 *
 * A prompt containing "slow" takes five seconds unless interrupted; "die" exits the
 * process mid-turn. Every turn reports this process's pid, so a test can tell one
 * process from a restarted one.
 */
import { createInterface } from 'node:readline';

const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
let model = flag('--model', 'base-model');
let mode = flag('--mode', 'default');
let turns = 0;
let running = null; // { finish(stopReason), timer }
// A resumed conversation keeps its id, as a real harness does.
const sessionId = flag('--resume', `sess-${process.pid}`);

out({ type: 'init', session_id: sessionId, pid: process.pid, model });

function finish(stopReason, subtype = 'success') {
  if (!running) return;
  clearTimeout(running.timer);
  const done = running;
  running = null;
  out({ type: 'result', subtype, stop_reason: stopReason, turns, pid: process.pid });
  done.resolve?.();
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const frame = JSON.parse(line);
  if (frame.type === 'turn') {
    turns += 1;
    running = { timer: null };
    out({ type: 'delta', text: `pid=${process.pid} model=${model} mode=${mode} echo=${frame.prompt}` });
    if (frame.prompt.includes('die')) process.exit(7);
    if (frame.prompt.includes('slow')) {
      running.timer = setTimeout(() => finish('end_turn'), 5000);
    } else {
      finish('end_turn');
    }
    return;
  }
  if (frame.type === 'control_request') {
    const request = frame.request;
    if (request.subtype === 'interrupt') {
      finish('cancelled');
      return;
    }
    if (request.subtype === 'set_model') {
      model = request.model;
      out({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id } });
      return;
    }
    if (request.subtype === 'set_mode') {
      if (request.mode === 'nope') {
        out({
          type: 'control_response',
          response: { subtype: 'error', request_id: frame.request_id, error: 'no such mode' },
        });
        return;
      }
      mode = request.mode;
      out({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id } });
    }
  }
});
rl.on('close', () => process.exit(0));
