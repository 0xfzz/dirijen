/** Talking to the installed binary: probing, listing models, logging in. */
import { join } from 'node:path';
import type { AdapterCtx, AgentAdapter, AuthState, Model, ProbeResult } from '@dirijen/protocol/adapter';
import { mergeRuntimeEnv, resolveHomeDir, sanitizeAuthLabel } from '../data/helpers.ts';
import { uniqueModels } from '../data/models-spec.ts';
import type { AuthSpec, LoginSpec, ModelsSpec, ProbeAuthSpec, ProbeSpec } from '../spec.ts';

function compactEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

async function readStdout(
  ctx: AdapterCtx,
  binary: string,
  args: string[],
  env: Record<string, string> | undefined,
  opts: { timeoutMs?: number; cap?: number } = {},
): Promise<string> {
  const abort = new AbortController();
  const cap = opts.cap ?? 1_048_576;
  const timer = opts.timeoutMs ? setTimeout(() => abort.abort(), opts.timeoutMs) : undefined;
  timer?.unref();
  const child = ctx.spawn(binary, args, { ...(env !== undefined ? { env } : {}), signal: abort.signal });
  let text = '';
  try {
    for await (const line of ctx.lines(child.stdout)) {
      text += `${line}\n`;
      if (text.length > cap) break;
    }
  } catch {
    /* the CLI may exit before we finish reading */
  } finally {
    if (timer) clearTimeout(timer);
    await child.stop();
  }
  return text;
}

async function runCommandCapture(
  ctx: AdapterCtx,
  binary: string,
  args: readonly string[],
  env: Record<string, string>,
  timeoutMs = 3_000,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const abort = new AbortController();
  const cap = 65_536;
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  timer?.unref();
  const child = ctx.spawn(binary, [...args], { env, signal: abort.signal });
  let stdout = '';
  let stderr = '';
  const collect = async (stream: Parameters<AdapterCtx['lines']>[0], append: (chunk: string) => void) => {
    try {
      for await (const line of ctx.lines(stream)) {
        append(`${line}\n`);
      }
    } catch {
      /* stream closed on exit or abort */
    }
  };
  await Promise.allSettled([
    collect(child.stdout, (s) => {
      if (stdout.length < cap) stdout += s;
    }),
    collect(child.stderr, (s) => {
      if (stderr.length < cap) stderr += s;
    }),
  ]);
  const exitCode = await child.exited;
  clearTimeout(timer);
  await child.stop();
  return { stdout, stderr, exitCode };
}

function resolveProbeFilePath(
  specPath: string,
  configDirEnv: string | undefined,
  mergedEnv: Record<string, string | undefined>,
  home: string,
): string {
  const override = configDirEnv ? mergedEnv[configDirEnv]?.trim() : undefined;
  if (override) {
    const rel = specPath.replace(/^~\/[^/]+\//, '').replace(/^~\//, '');
    return join(override, rel);
  }
  return specPath.replace(/^~/, home);
}

async function evaluateAuthSpec(
  ctx: AdapterCtx,
  binary: string | undefined,
  spec: ProbeAuthSpec,
  auth: AuthSpec,
  mergedEnv: Record<string, string | undefined>,
): Promise<AuthState> {
  if (spec.kind === 'none') return { state: 'unknown' };
  const defaultMode = auth.allowed[0] ?? 'api-key';

  if (spec.kind === 'env') {
    const names = spec.names ?? (spec.name ? [spec.name] : []);
    for (const name of names) {
      if (mergedEnv[name]?.trim()) {
        return {
          state: 'authenticated',
          mode: spec.mode ?? 'api-key',
          provider: `env:${name}`,
        };
      }
    }
    return {
      state: 'unauthenticated',
      reason: names.length > 0 ? `${names.join(' / ')} is not set` : 'no auth env var configured',
    };
  }

  if (spec.kind === 'file') {
    const home = resolveHomeDir(mergedEnv, ctx.homeDir());
    const path = resolveProbeFilePath(spec.path, spec.configDirEnv, mergedEnv, home);
    if (!(await ctx.fs.exists(path))) {
      return { state: 'unauthenticated', reason: `no credentials at ${spec.path}` };
    }
    if (spec.nonEmptyJson) {
      try {
        const parsed = JSON.parse(await ctx.fs.read(path)) as unknown;
        const empty =
          parsed === null ||
          typeof parsed !== 'object' ||
          (Array.isArray(parsed) ? parsed.length === 0 : Object.keys(parsed).length === 0);
        if (empty) {
          return { state: 'unauthenticated', reason: `empty credentials at ${spec.path}` };
        }
      } catch {
        return { state: 'unauthenticated', reason: `invalid credentials at ${spec.path}` };
      }
    }
    return { state: 'authenticated', mode: spec.mode ?? defaultMode };
  }

  if (spec.kind === 'command') {
    if (!binary) return { state: 'unknown' };
    try {
      const result = await runCommandCapture(
        ctx,
        binary,
        spec.args,
        compactEnv(mergedEnv),
        spec.timeoutMs ?? 3_000,
      );
      const parsed = spec.parse(result);
      if (!parsed) return { state: 'unknown' };
      if (parsed.state === 'authenticated') {
        const account = sanitizeAuthLabel(parsed.account);
        const provider = sanitizeAuthLabel(parsed.provider);
        return {
          state: 'authenticated',
          mode: parsed.mode,
          ...(account ? { account } : {}),
          ...(provider ? { provider } : {}),
        };
      }
      return parsed;
    } catch {
      return { state: 'unknown' };
    }
  }

  let firstUnauthenticated: AuthState | null = null;
  for (const check of spec.checks) {
    const state = await evaluateAuthSpec(ctx, binary, check, auth, mergedEnv);
    if (state.state === 'authenticated') return state;
    if (state.state === 'unauthenticated' && !firstUnauthenticated) {
      firstUnauthenticated = state;
    }
  }
  return firstUnauthenticated ?? { state: 'unknown' };
}

async function authState(
  ctx: AdapterCtx,
  binary: string | undefined,
  probe: ProbeSpec,
  auth: AuthSpec,
  env?: Record<string, string>,
): Promise<AuthState> {
  const spec = probe.auth;
  if (!spec || spec.kind === 'none') return { state: 'unknown' };
  const mergedEnv = mergeRuntimeEnv(ctx, env);
  return evaluateAuthSpec(ctx, binary, spec, auth, mergedEnv);
}

export function probeWith(ctx: AdapterCtx, probe: ProbeSpec, auth: AuthSpec) {
  return async (env?: Record<string, string>): Promise<ProbeResult> => {
    const binary = await ctx.which(probe.binary);
    if (!binary) return { installed: false, reason: `'${probe.binary}' is not on PATH` };
    let version = 'unknown';
    if (probe.version) {
      const text = await readStdout(ctx, binary, probe.version.args, env, { cap: 8192 });
      const match = probe.version.regex.exec(text);
      version = match?.[1] ?? match?.[0] ?? 'unknown';
    }
    return { installed: true, binary, version, auth: await authState(ctx, binary, probe, auth, env) };
  };
}

export function modelsWith(
  ctx: AdapterCtx,
  probe: ProbeSpec,
  models: ModelsSpec | undefined,
): AgentAdapter['models'] {
  const list = models?.list;
  const known = models?.known;
  if (!list) {
    // Nothing can be enumerated. Report the catalogue the wrapper states, and
    // nothing at all when it states none — an empty list is not a catalogue, and
    // reporting `[]` would turn `models.listable` into a promise we cannot keep.
    if (known === undefined || known.length === 0) return undefined;
    const stated = uniqueModels(known);
    return async (): Promise<Model[]> => stated;
  }
  return async (env?: Record<string, string>): Promise<Model[]> => {
    const binary = (await ctx.which(probe.binary)) ?? probe.binary;
    const stdout = await readStdout(ctx, binary, list.args, env, {
      timeoutMs: list.timeoutMs ?? 30_000,
    });
    return uniqueModels(list.parse(stdout));
  };
}

/**
 * Run the harness's own login.
 *
 * Interactive on purpose: a login that cannot prompt is not a login, so the child
 * inherits the terminal and the only report we can honestly give is its exit code.
 */
export function loginWith(
  ctx: AdapterCtx,
  login: LoginSpec | undefined,
  defaultEnv?: Record<string, string>,
): AgentAdapter['login'] {
  if (!login) return undefined;
  return async (opts = {}) => {
    const [command, ...args] = login.argv;
    if (!command) return { ok: false, detail: 'login.argv is empty' };
    const merged = compactEnv(mergeRuntimeEnv(ctx, { ...defaultEnv, ...opts.env }));
    const interactiveTty = Boolean(process.stdin?.isTTY && process.stdout?.isTTY) && !opts.signal;
    if (interactiveTty) {
      const child = ctx.spawn(command, args, {
        env: merged,
        ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
        stdio: 'inherit',
      });
      const code = await child.exited;
      await child.stop();
      return {
        ok: code === 0,
        detail: code === 0 ? 'login completed' : `login exited with ${code}`,
      };
    }

    // Headless context (e.g. @dirijen/web HTTP request): pipe stdio with bounded
    // output capture and a bounded timeout (default 60s) so OAuth URLs / device
    // codes surface in `detail` instead of hanging on unread stdin.
    const abort = new AbortController();
    const onCallerAbort = () => abort.abort();
    opts.signal?.addEventListener('abort', onCallerAbort, { once: true });
    const timer = setTimeout(() => abort.abort(), login.timeoutMs ?? 60_000);
    timer.unref();
    const child = ctx.spawn(command, args, { env: merged, signal: abort.signal, stdio: 'pipe' });
    child.end();
    let output = '';
    const collect = async (stream: Parameters<AdapterCtx['lines']>[0]) => {
      try {
        for await (const line of ctx.lines(stream)) {
          if (output.length < 4096) output += `${line}\n`;
        }
      } catch {
        /* stream closed */
      }
    };
    await Promise.allSettled([collect(child.stdout), collect(child.stderr)]);
    const code = await child.exited;
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onCallerAbort);
    await child.stop();
    const detailText = output.trim();
    return {
      ok: code === 0,
      detail: detailText !== '' ? detailText : code === 0 ? 'login completed' : `login exited with ${code}`,
    };
  };
}
