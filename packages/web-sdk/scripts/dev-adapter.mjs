#!/usr/bin/env bun
/**
 * Validate and probe a BYO harness without booting a host.
 *
 *   bun run adapter:dev                  # the harness in the current directory
 *   bun run adapter:dev ./adapters/mine  # or an explicit path
 *
 * It reads the SAME manifest the host reads, imports the entry module the host
 * imports, calls `createAdapter()` the way the host calls it, and runs `probe()`.
 * Every failure a host would report at install time is reported here instead —
 * in a second, with a stack trace, while you edit.
 *
 * `--watch` re-runs on every change under the package.
 */
import { watch } from 'node:fs';
import { stat } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readAdapterManifestResult } from '../src/plugins/manifest-reader.ts';

const argv = process.argv.slice(2);
const watchMode = argv.includes('--watch') || argv.includes('-w');
const targetArg = argv.find((arg) => !arg.startsWith('-'));
const target = resolve(process.cwd(), targetArg ?? '.');

const paint = (code, text) => `\u001b[${code}m${text}\u001b[0m`;
const ok = (text) => console.log(`${paint(32, 'ok')} ${text}`);
const bad = (text) => console.log(`${paint(31, 'fail')} ${text}`);
const dim = (text) => console.log(paint(90, text));

class HarnessProblem extends Error {}

/**
 * Read the manifest through the SAME validator the host uses.
 *
 * Hand-rolling the checks here let `..` traversal, absolute entries, invalid ids,
 * and a missing `displayName` pass locally and fail at install time instead.
 */
async function readManifest(root) {
  const result = await readAdapterManifestResult(root);
  if (result.manifest === null) {
    const detail = result.diagnostics
      .map((diagnostic) =>
        diagnostic.kind === 'schema'
          ? (diagnostic.reason ?? 'invalid manifest')
          : diagnostic.kind === 'parse'
            ? `invalid JSON in ${diagnostic.path}`
            : `failed to read ${diagnostic.path}`,
      )
      .join('\n  - ');
    throw new HarnessProblem(
      `no valid adapter manifest in ${root} (dirijen.adapter.json, package.json#dirijenAdapter, or package.json#dirijen)${detail ? `:\n  - ${detail}` : ''}`,
    );
  }
  const manifest = result.manifest;
  const entryPath = resolve(root, manifest.entry);
  const entryStat = await stat(entryPath).catch(() => null);
  if (entryStat === null) throw new HarnessProblem(`entry does not exist: ${entryPath}`);
  return { manifest, entryPath };
}

async function loadAdapter(entryPath) {
  // A query string busts the module cache so `--watch` sees the edit.
  const module = await import(`${pathToFileURL(entryPath).href}?t=${Date.now()}`);
  const factory = typeof module.createAdapter === 'function' ? module.createAdapter : module.default;
  if (typeof factory !== 'function') {
    throw new HarnessProblem('entry must export createAdapter() (or a default factory)');
  }
  const adapter = await factory({});
  if (adapter === null || typeof adapter !== 'object') {
    throw new HarnessProblem('createAdapter() did not return an adapter object');
  }
  if (typeof adapter.run !== 'function') {
    throw new HarnessProblem('the adapter has no run() — it cannot stream a turn');
  }
  if (typeof adapter.id !== 'string' || adapter.id.trim() === '') {
    throw new HarnessProblem('the adapter has no id');
  }
  return adapter;
}

function describeProbe(probe) {
  if (probe === null || probe === undefined) return 'no probe() — the host will treat it as unknown';
  if (probe.installed === false) return `not installed: ${probe.reason}`;
  const version = probe.version === undefined ? '' : ` ${probe.version}`;
  const auth = probe.auth?.state === undefined ? '' : ` (auth: ${probe.auth.state})`;
  return `installed: ${probe.binary ?? '(binary)'}${version}${auth}`;
}

async function check() {
  console.log('');
  dim(`checking ${relative(process.cwd(), target) || '.'}`);
  let problems = 0;

  const { manifest, entryPath } = await readManifest(target);
  ok(
    `manifest: ${manifest.id} (${manifest.displayName ?? manifest.id}) · contract ${manifest.contractVersion}`,
  );

  const adapter = await loadAdapter(entryPath);
  if (adapter.id !== manifest.id) {
    throw new HarnessProblem(
      `manifest id '${manifest.id}' does not match the adapter id '${adapter.id}' — installs would collide`,
    );
  }
  ok(`adapter: ${adapter.name ?? adapter.id} · tier ${adapter.tier ?? '(unset)'}`);

  const capabilities = Object.entries(adapter.capabilities ?? {})
    .filter(([, value]) => value === true)
    .map(([name]) => name);
  ok(`capabilities: ${capabilities.length === 0 ? '(none declared)' : capabilities.join(', ')}`);

  const attention = adapter.attention;
  if (attention !== undefined && attention.structured !== true && adapter.onNoAnswer === undefined) {
    bad(
      'this harness cannot ask a human and declares no onNoAnswer — the host will refuse to start a session',
    );
    dim('  add onNoAnswer: "deny" (or "cancel") to the adapter');
    problems += 1;
  }

  if (typeof adapter.probe !== 'function') {
    dim('probe: skipped (the adapter declares none)');
    return problems;
  }
  const probe = await adapter.probe();
  if (probe?.installed === false) {
    bad(`probe: ${describeProbe(probe)}`);
    dim('  install the binary, or set `binary` in the manifest settings');
    problems += 1;
  } else {
    ok(`probe: ${describeProbe(probe)}`);
  }
  return problems;
}

async function run(label) {
  try {
    const problems = await check();
    if (problems === 0 && label !== undefined) {
      ok(`${label} is ready to install (Settings → Harnesses)`);
    } else if (problems > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.exitCode = 1;
    if (error instanceof HarnessProblem) bad(error.message);
    else bad(error?.stack ?? String(error));
  }
}

await run(watchMode ? undefined : 'harness');

if (watchMode) {
  console.log('');
  dim('watching for changes — Ctrl-C to stop');
  let timer;
  watch(target, { recursive: true }, (_event, file) => {
    if (typeof file === 'string' && (file.includes('node_modules') || file.includes('.git'))) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      dim(`changed: ${file ?? 'unknown'}`);
      void run();
    }, 120);
  });
}
