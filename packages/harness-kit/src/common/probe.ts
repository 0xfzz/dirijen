/** Talking to the installed binary: probing, listing models, logging in. */
import { join } from 'node:path';
import { resolveTimeoutMs } from '@dirijen/platform/timeouts';
import type { AdapterCtx, AgentAdapter, AuthState, Model, ProbeResult } from '@dirijen/protocol/adapter';
import {
  mergeRuntimeEnv,
  resolveHomeDir,
  sanitizeAuthLabel,
  xdgConfigHome,
  xdgDataHome,
} from '../data/helpers.ts';
import { uniqueModels } from '../data/models-spec.ts';
import {
  type AuthSpec,
  DEFAULT_PROBE_LIMITS,
  type LoginSpec,
  type ModelsSpec,
  type ProbeAuthSpec,
  type ProbeSpec,
  type SpecLimits,
} from '../spec.ts';
import { captureProcess, spawnStdioProcess } from '../transport/stdio-process.ts';

type ProbeLimits = NonNullable<SpecLimits['probe']>;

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
  const result = await captureProcess(ctx, {
    argv: [binary, ...args],
    ...(env !== undefined ? { env } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    capture: 'lines',
    captureStderr: false,
    waitForExit: false,
    maxChars: opts.cap ?? 1_048_576,
    label: 'probe',
    onReadError: (_stream, error) => ctx.log.debug({ msg: 'probe stdout read failed', error: String(error) }),
  });
  return result.stdout;
}

async function runCommandCapture(
  ctx: AdapterCtx,
  binary: string,
  args: readonly string[],
  env: Record<string, string>,
  timeoutMs = DEFAULT_PROBE_LIMITS.commandTimeoutMs,
  maxChars = DEFAULT_PROBE_LIMITS.commandMaxChars,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const result = await captureProcess(ctx, {
    argv: [binary, ...args],
    env,
    timeoutMs,
    capture: 'lines',
    maxChars,
    label: 'probe',
    onReadError: (stream, error) =>
      ctx.log.debug({ msg: `probe command ${stream} read failed`, error: String(error) }),
  });
  return {
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.timedOut || result.aborted ? -1 : (result.exitCode ?? -1),
  };
}

type FileProbeSpec = Extract<ProbeAuthSpec, { kind: 'file' }>;

const XDG_DEFAULT_PREFIX = {
  config: '~/.config/',
  data: '~/.local/share/',
} as const;

function xdgScopeForEnv(envVar: string | undefined): 'config' | 'data' | undefined {
  if (envVar === 'XDG_CONFIG_HOME') return 'config';
  if (envVar === 'XDG_DATA_HOME') return 'data';
  return undefined;
}

function xdgBase(
  scope: 'config' | 'data',
  mergedEnv: Record<string, string | undefined>,
  home: string,
): string {
  return scope === 'config' ? xdgConfigHome(mergedEnv, home) : xdgDataHome(mergedEnv, home);
}

function resolveProbeFilePath(
  spec: FileProbeSpec,
  mergedEnv: Record<string, string | undefined>,
  home: string,
): string {
  if (spec.xdg !== undefined) {
    return join(xdgBase(spec.xdg, mergedEnv, home), spec.path);
  }
  // Preserve the legacy `configDirEnv` XDG shape (`~/.local/share/...` or
  // `~/.config/...`) while resolving two-level XDG roots correctly.
  const xdgScope = xdgScopeForEnv(spec.configDirEnv);
  if (xdgScope !== undefined) {
    const prefix = XDG_DEFAULT_PREFIX[xdgScope];
    if (spec.path.startsWith(prefix)) {
      return join(xdgBase(xdgScope, mergedEnv, home), spec.path.slice(prefix.length));
    }
  }
  const override = spec.configDirEnv ? mergedEnv[spec.configDirEnv]?.trim() : undefined;
  if (override) {
    const rel = spec.path.replace(/^~\/[^/]+\//, '').replace(/^~\//, '');
    return join(override, rel);
  }
  if (spec.path === '~') return home;
  if (spec.path.startsWith('~/')) return join(home, spec.path.slice(2));
  return spec.path;
}

async function evaluateAuthSpec(
  ctx: AdapterCtx,
  binary: string | undefined,
  spec: ProbeAuthSpec,
  auth: AuthSpec,
  mergedEnv: Record<string, string | undefined>,
  limits?: ProbeLimits,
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
    const path = resolveProbeFilePath(spec, mergedEnv, home);
    if (!(await ctx.fs.exists(path))) {
      return { state: 'unauthenticated', reason: `no credentials at ${spec.path}` };
    }
    if (spec.nonEmptyJson) {
      try {
        const parsed: unknown = JSON.parse(await ctx.fs.read(path));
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
        resolveTimeoutMs(spec.timeoutMs, limits?.commandTimeoutMs ?? DEFAULT_PROBE_LIMITS.commandTimeoutMs),
        Math.max(
          1,
          Math.floor(spec.maxChars ?? limits?.commandMaxChars ?? DEFAULT_PROBE_LIMITS.commandMaxChars),
        ),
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
    const state = await evaluateAuthSpec(ctx, binary, check, auth, mergedEnv, limits);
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
  limits?: ProbeLimits,
): Promise<AuthState> {
  const spec = probe.auth;
  if (!spec || spec.kind === 'none') return { state: 'unknown' };
  const mergedEnv = mergeRuntimeEnv(ctx, env);
  return evaluateAuthSpec(ctx, binary, spec, auth, mergedEnv, limits);
}

export function probeWith(ctx: AdapterCtx, probe: ProbeSpec, auth: AuthSpec, limits?: SpecLimits) {
  return async (env?: Record<string, string>): Promise<ProbeResult> => {
    const binary = await ctx.which(probe.binary);
    if (!binary) return { installed: false, reason: `'${probe.binary}' is not on PATH` };
    let version = 'unknown';
    if (probe.version) {
      const text = await readStdout(ctx, binary, probe.version.args, env, {
        cap: Math.max(1, Math.floor(limits?.probe?.versionMaxChars ?? DEFAULT_PROBE_LIMITS.versionMaxChars)),
        timeoutMs: resolveTimeoutMs(limits?.probe?.versionTimeoutMs, DEFAULT_PROBE_LIMITS.versionTimeoutMs),
      });
      const match = probe.version.regex.exec(text);
      version = match?.[1] ?? match?.[0] ?? 'unknown';
    }
    return {
      installed: true,
      binary,
      version,
      auth: await authState(ctx, binary, probe, auth, env, limits?.probe),
    };
  };
}

export function modelsWith(
  ctx: AdapterCtx,
  probe: ProbeSpec,
  models: ModelsSpec | undefined,
  limits?: SpecLimits,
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
      timeoutMs: resolveTimeoutMs(
        list.timeoutMs,
        limits?.probe?.modelListTimeoutMs ?? DEFAULT_PROBE_LIMITS.modelListTimeoutMs,
      ),
      cap: Math.max(
        1,
        Math.floor(
          list.maxChars ?? limits?.probe?.modelListMaxChars ?? DEFAULT_PROBE_LIMITS.modelListMaxChars,
        ),
      ),
    });
    return uniqueModels(list.parse(stdout));
  };
}

/** Injectable TTY capability for login mode selection (defaults to process streams). */
export interface LoginStreams {
  readonly stdin?: { readonly isTTY?: boolean } | undefined;
  readonly stdout?: { readonly isTTY?: boolean } | undefined;
}

type LoginCtx = AdapterCtx & { readonly tty?: LoginStreams | undefined };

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
  streams?: LoginStreams,
  limits?: SpecLimits,
): AgentAdapter['login'] {
  if (!login) return undefined;
  return async (opts = {}) => {
    const [command] = login.argv;
    if (!command) return { ok: false, detail: 'login.argv is empty' };
    const merged = compactEnv(mergeRuntimeEnv(ctx, { ...defaultEnv, ...opts.env }));
    const tty = streams ?? (ctx as LoginCtx).tty ?? { stdin: process.stdin, stdout: process.stdout };
    const interactiveTty = Boolean(tty.stdin?.isTTY && tty.stdout?.isTTY) && !opts.signal;
    if (interactiveTty) {
      const spawned = spawnStdioProcess(ctx, {
        argv: login.argv,
        env: merged,
        ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
        stdio: 'inherit',
      });
      try {
        const code = await spawned.child.exited;
        return {
          ok: code === 0,
          detail: code === 0 ? 'login completed' : `login exited with ${code}`,
        };
      } finally {
        try {
          await spawned.child.stop();
        } catch (error) {
          ctx.log.debug({ msg: 'stopping probe child failed', error: String(error) });
        }
      }
    }

    // Headless context (e.g. @dirijen/web HTTP request): pipe stdio with bounded
    // output capture and a bounded timeout (default 60s) so OAuth URLs / device
    // codes surface in `detail` instead of hanging on unread stdin.
    const timeoutMs = resolveTimeoutMs(
      login.timeoutMs,
      limits?.probe?.loginTimeoutMs ?? DEFAULT_PROBE_LIMITS.loginTimeoutMs,
    );
    const result = await captureProcess(ctx, {
      argv: login.argv,
      env: merged,
      closeStdin: true,
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      timeoutMs,
      capture: 'lines',
      mergeStreams: true,
      stdio: 'pipe',
      maxChars: Math.max(
        1,
        Math.floor(login.maxChars ?? limits?.probe?.loginMaxChars ?? DEFAULT_PROBE_LIMITS.loginMaxChars),
      ),
      label: 'probe',
      onReadError: (stream, error) =>
        ctx.log.debug({ msg: `probe login ${stream} read failed`, error: String(error) }),
    });
    const code = result.timedOut || result.aborted ? -1 : (result.exitCode ?? -1);
    const detailText = result.stdout.trim();
    return {
      ok: code === 0,
      detail: detailText !== '' ? detailText : code === 0 ? 'login completed' : `login exited with ${code}`,
    };
  };
}
