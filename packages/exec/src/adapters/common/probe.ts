/** Talking to the installed binary: probing, listing models, logging in. */
import type { AgentAdapter, AuthState, CoreCtx, Model, ProbeResult } from '@dirijen/core/adapter';
import { resolveHomeDir } from '../../data/helpers.ts';
import { uniqueModels } from '../../data/models-spec.ts';
import type { AuthSpec, LoginSpec, ModelsSpec, ProbeSpec } from '../../spec.ts';

async function readStdout(
  ctx: CoreCtx,
  binary: string,
  args: string[],
  env: Record<string, string> | undefined,
  opts: { timeoutMs?: number; cap?: number } = {},
): Promise<string> {
  const abort = new AbortController();
  const cap = opts.cap ?? 1_048_576;
  const timer = opts.timeoutMs ? setTimeout(() => abort.abort(), opts.timeoutMs) : undefined;
  timer?.unref();
  const child = ctx.spawn(binary, args, { env, signal: abort.signal });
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

async function authState(
  ctx: CoreCtx,
  probe: ProbeSpec,
  auth: AuthSpec,
  env?: Record<string, string>,
): Promise<AuthState> {
  const spec = probe.auth;
  if (!spec || spec.kind === 'none') return { state: 'unknown' };
  const mode = auth.allowed[0] ?? 'api-key';
  const mergedEnv = { ...ctx.env(), ...env };
  if (spec.kind === 'env') {
    const value = mergedEnv[spec.name];
    return value
      ? { state: 'authenticated', mode }
      : { state: 'unauthenticated', reason: `${spec.name} is not set` };
  }
  const home = resolveHomeDir(mergedEnv, ctx.homeDir());
  const path = spec.path.replace(/^~/, home);
  return (await ctx.fs.exists(path))
    ? { state: 'authenticated', mode }
    : { state: 'unauthenticated', reason: `no credentials at ${spec.path}` };
}

export function probeWith(ctx: CoreCtx, probe: ProbeSpec, auth: AuthSpec) {
  return async (env?: Record<string, string>): Promise<ProbeResult> => {
    const binary = await ctx.which(probe.binary);
    if (!binary) return { installed: false, reason: `'${probe.binary}' is not on PATH` };
    let version = 'unknown';
    if (probe.version) {
      const text = await readStdout(ctx, binary, probe.version.args, env, { cap: 8192 });
      const match = probe.version.regex.exec(text);
      version = match?.[1] ?? match?.[0] ?? 'unknown';
    }
    return { installed: true, binary, version, auth: await authState(ctx, probe, auth, env) };
  };
}

export function modelsWith(
  ctx: CoreCtx,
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
  ctx: CoreCtx,
  login: LoginSpec | undefined,
  defaultEnv?: Record<string, string>,
): AgentAdapter['login'] {
  if (!login) return undefined;
  return async (opts = {}) => {
    const [command, ...args] = login.argv;
    if (!command) return { ok: false, detail: 'login.argv is empty' };
    const child = ctx.spawn(command, args, {
      env: opts.env ?? defaultEnv,
      signal: opts.signal,
      stdio: 'inherit',
    });
    const code = await child.exited;
    // Idempotent and fast when it already exited; reaps anything it left behind.
    await child.stop();
    return {
      ok: code === 0,
      detail: code === 0 ? 'login completed' : `login exited with ${code}`,
    };
  };
}
