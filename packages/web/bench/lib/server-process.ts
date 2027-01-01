/**
 * Start the real web server as its own process with an empty home and state
 * directory, and measure how long it takes and how much memory it keeps.
 */
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WEB_ROOT } from './runner.ts';

/** The compiled program when it has been built, else what `bun run start` runs. */
const PROGRAM = join(WEB_ROOT, 'dist', 'dirijen-web');
const serverCommand = (): string[] => (existsSync(PROGRAM) ? [PROGRAM] : ['bun', 'server.ts']);
const READY_LINE = 'adapters are probed on demand';
const READY_TIMEOUT_MS = 20_000;
/** Idle time before reading memory, so start-up garbage has been collected. */
const SETTLE_MS = 2_000;

export interface ServerStart {
  readonly readyMs: number;
  readonly rssMb: number;
  readonly adapters: number;
  readonly plugins: number;
}

/** The CLI rejects port 0, so ask the OS for a free one first. */
function freePort(): number {
  const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const port = probe.port ?? 0;
  void probe.stop(true);
  return port;
}

async function residentMb(pid: number): Promise<number> {
  const status = await readFile(`/proc/${pid}/status`, 'utf8');
  const kb = Number(/VmRSS:\s+(\d+) kB/.exec(status)?.[1]);
  return kb / 1024;
}

/** Resolve once ready; keep draining so the server can still write while stopping. */
function waitForReady(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  let output = '';
  const decoder = new TextDecoder();
  const drain = async (): Promise<void> => {
    for await (const chunk of stdout) {
      output += decoder.decode(chunk, { stream: true });
      if (output.includes(READY_LINE)) resolve(output);
    }
    reject(new Error(`server exited before it was ready:\n${output}`));
  };
  void drain().catch(reject);
  return promise;
}

/**
 * A fresh HOME would also empty Bun's transpiler cache, which real installs
 * keep, so every start shares one outside the throwaway home.
 */
const TRANSPILER_CACHE = join(tmpdir(), 'dirijen-bench-transpiler');

/** Start once, check that everything loaded, measure, stop. */
export async function measureServerStart(command = serverCommand()): Promise<ServerStart> {
  const home = await mkdtemp(join(tmpdir(), 'dirijen-bench-home-'));
  const port = String(freePort());
  const started = performance.now();
  const child = Bun.spawn([...command, '--host', '127.0.0.1', '--port', port, '--no-auth'], {
    cwd: WEB_ROOT,
    env: {
      ...process.env,
      HOME: home,
      DIRIJEN_STATE_DIR: join(home, 'state'),
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: TRANSPILER_CACHE,
    },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const timeout = setTimeout(() => child.kill(), READY_TIMEOUT_MS);
  try {
    const output = await waitForReady(child.stdout);
    const readyMs = performance.now() - started;
    await Bun.sleep(SETTLE_MS);
    const rssMb = await residentMb(child.pid);
    const url = /dirijen web\s+(http\S+)/.exec(output)?.[1];
    const adapters = (await (await fetch(`${url}/api/adapters`)).json()) as unknown[];
    const { plugins } = (await (await fetch(`${url}/api/plugins`)).json()) as {
      plugins: Array<{ id: string; status: string; lastError: string | null }>;
    };
    // A server that failed to load things starts fast and small; never count it.
    const failed = plugins.filter((plugin) => plugin.status === 'error' || plugin.lastError !== null);
    if (adapters.length === 0 || plugins.length === 0 || failed.length > 0) {
      throw new Error(
        `server started incomplete: ${adapters.length} adapters, ${plugins.length} plugins, failed: ${failed.map((p) => `${p.id}: ${p.lastError}`).join('; ')}`,
      );
    }
    return { readyMs, rssMb, adapters: adapters.length, plugins: plugins.length };
  } finally {
    clearTimeout(timeout);
    child.kill();
    await child.exited;
    await rm(home, { recursive: true, force: true });
  }
}
