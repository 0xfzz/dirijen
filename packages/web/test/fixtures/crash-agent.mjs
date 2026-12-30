#!/usr/bin/env node
/**
 * A harness that builds a process tree and then never finishes its turn: itself,
 * two children and a grandchild, all in the group the host spawned. It records
 * their pids, streams one text delta and one tool call that never gets a result,
 * and idles. Used to prove the tree does not outlive a killed host.
 *
 *   --pid-file <path>  where to write `{ "pids": [...] }`
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { renameSync, writeFileSync } from 'node:fs';

/** Backstop: every process here ends by itself, so a broken test cannot leak for ever. */
const TTL_MS = 120_000;
// Ignoring SIGTERM leaves SIGKILL as the only thing that ends these early.
const IDLE = `process.on('SIGTERM', () => {}); setTimeout(() => process.exit(0), ${TTL_MS});`;
const PARENT = `
  const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(IDLE)}], { stdio: 'ignore' });
  process.stdout.write(c.pid + '\\n');
  ${IDLE}
`;

process.on('SIGTERM', () => {});
setTimeout(() => process.exit(0), TTL_MS);

const pidFile = process.argv[process.argv.indexOf('--pid-file') + 1];
const leaf = spawn(process.execPath, ['-e', IDLE], { stdio: 'ignore' });
const parent = spawn(process.execPath, ['-e', PARENT], { stdio: ['ignore', 'pipe', 'ignore'] });
const [grandchild] = await once(parent.stdout, 'data');

const pids = [process.pid, leaf.pid, parent.pid, Number(String(grandchild).trim())];
writeFileSync(`${pidFile}.tmp`, JSON.stringify({ pids }));
renameSync(`${pidFile}.tmp`, pidFile);

const out = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
out({ type: 'system', subtype: 'init', session_id: 'crash-native', cwd: process.cwd() });
out({ type: 'delta', text: 'partial answer written before the crash' });
out({ type: 'tool_use', id: 'tool-1', name: 'shell', input: { command: 'long build' } });
