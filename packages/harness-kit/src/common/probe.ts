/** Talking to the installed binary: probing, listing models, logging in. */
import { join } from 'node:path';
import { readJsonFrom } from '@dirijen/platform';
import type {
  AdapterCtx,
  AgentAdapter,
  AuthState,
  ByteStream,
  Model,
  ProbeResult,
} from '@dirijen/protocol/adapter';
import { Cause, Duration, Effect } from 'effect';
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

function stopChild(ctx: AdapterCtx, spawned: { stop(): Promise<number> }): Effect.Effect<void> {
  return Effect.promise(() => spawned.stop()).pipe(
    Effect.asVoid,
    Effect.catchCause((cause) => {
      if (!Cause.hasInterruptsOnly(cause)) {
        ctx.log.debug({ msg: 'stopping probe child failed', error: String(Cause.squash(cause)) });
      }
      return Effect.void;
    }),
  );
}

function collectLines(
  ctx: AdapterCtx,
  stream: ByteStream,
  onLine: (line: string) => void,
  stop?: () => boolean,
  onError?: (error: unknown) => void,
): Effect.Effect<void> {
  let iterator: AsyncIterator<string> | undefined;
  return Effect.gen(function* () {
    iterator = ctx.lines(stream)[Symbol.asyncIterator]();
    const activeIterator = iterator;
    for (;;) {
      const next = yield* Effect.tryPromise({
        try: () => activeIterator.next(),
        catch: (error) => error,
      }).pipe(
        Effect.catchCause((cause) => {
          if (!Cause.hasInterruptsOnly(cause)) onError?.(Cause.squash(cause));
          return Effect.succeed({ done: true, value: undefined } as IteratorResult<string>);
        }),
      );
      if (next.done) return;
      yield* Effect.sync(() => onLine(next.value));
      if (stop?.()) return;
    }
  }).pipe(
    Effect.ensuring(
      Effect.promise(() =>
        Promise.resolve(iterator?.return?.()).then(
          () => undefined,
          (error: unknown) => onError?.(error),
        ),
      ).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(50),
          orElse: () => Effect.sync(() => onError?.(new Error('probe stream iterator cleanup timed out'))),
        }),
        Effect.asVoid,
      ),
    ),
  );
}

async function readStdout(
  ctx: AdapterCtx,
  binary: string,
  args: string[],
  env: Record<string, string> | undefined,
  opts: { timeoutMs?: number; cap?: number } = {},
): Promise<string> {
  const timeoutSignal = opts.timeoutMs ? AbortSignal.timeout(opts.timeoutMs) : undefined;
  const cap = opts.cap ?? 1_048_576;
  let text = '';
  const program = Effect.gen(function* () {
    const child = yield* Effect.acquireRelease(
      Effect.sync(() =>
        ctx.spawn(binary, args, {
          ...(env !== undefined ? { env } : {}),
          ...(timeoutSignal !== undefined ? { signal: timeoutSignal } : {}),
        }),
      ),
      (spawned) => stopChild(ctx, spawned),
    );
    const collect = collectLines(
      ctx,
      child.stdout,
      (line) => {
        text += `${line}\n`;
      },
      () => text.length > cap,
      (error) => ctx.log.debug({ msg: 'probe stdout read failed', error: String(error) }),
    );
    if (opts.timeoutMs !== undefined && opts.timeoutMs > 0) {
      yield* collect.pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(opts.timeoutMs),
          orElse: () => Effect.void,
        }),
      );
    } else {
      yield* collect;
    }
  });
  await Effect.runPromise(Effect.scoped(program));
  return text;
}

async function runCommandCapture(
  ctx: AdapterCtx,
  binary: string,
  args: readonly string[],
  env: Record<string, string>,
  timeoutMs = 3_000,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const cap = 65_536;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  let stdout = '';
  let stderr = '';
  const program = Effect.gen(function* () {
    const child = yield* Effect.acquireRelease(
      Effect.sync(() => ctx.spawn(binary, [...args], { env, signal: timeoutSignal })),
      (spawned) => stopChild(ctx, spawned),
    );
    const work = Effect.all(
      [
        collectLines(
          ctx,
          child.stdout,
          (line) => {
            if (stdout.length < cap) stdout += `${line}\n`;
          },
          undefined,
          (error) => ctx.log.debug({ msg: 'probe command stdout read failed', error: String(error) }),
        ),
        collectLines(
          ctx,
          child.stderr,
          (line) => {
            if (stderr.length < cap) stderr += `${line}\n`;
          },
          undefined,
          (error) => ctx.log.debug({ msg: 'probe command stderr read failed', error: String(error) }),
        ),
        Effect.promise(() => child.exited),
      ],
      { concurrency: 'unbounded' },
    );
    const result = yield* work.pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(timeoutMs),
        orElse: () => Effect.succeed(null),
      }),
    );
    return {
      stdout,
      stderr,
      exitCode: result === null ? -1 : result[2],
    };
  });
  return Effect.runPromise(Effect.scoped(program));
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
        const parsed = await readJsonFrom<unknown>(ctx.fs, path);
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
      const program = Effect.gen(function* () {
        const child = yield* Effect.acquireRelease(
          Effect.sync(() =>
            ctx.spawn(command, args, {
              env: merged,
              ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
              stdio: 'inherit',
            }),
          ),
          (spawned) => stopChild(ctx, spawned),
        );
        return yield* Effect.promise(() => child.exited);
      });
      const code = await Effect.runPromise(Effect.scoped(program));
      return {
        ok: code === 0,
        detail: code === 0 ? 'login completed' : `login exited with ${code}`,
      };
    }

    // Headless context (e.g. @dirijen/web HTTP request): pipe stdio with bounded
    // output capture and a bounded timeout (default 60s) so OAuth URLs / device
    // codes surface in `detail` instead of hanging on unread stdin.
    const timeoutMs = login.timeoutMs ?? 60_000;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = opts.signal !== undefined ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let output = '';
    const program = Effect.gen(function* () {
      const child = yield* Effect.acquireRelease(
        Effect.sync(() => ctx.spawn(command, args, { env: merged, signal, stdio: 'pipe' })),
        (spawned) => stopChild(ctx, spawned),
      );
      child.end();
      const work = Effect.all(
        [
          collectLines(
            ctx,
            child.stdout,
            (line) => {
              if (output.length < 4096) output += `${line}\n`;
            },
            undefined,
            (error) => ctx.log.debug({ msg: 'probe login stdout read failed', error: String(error) }),
          ),
          collectLines(
            ctx,
            child.stderr,
            (line) => {
              if (output.length < 4096) output += `${line}\n`;
            },
            undefined,
            (error) => ctx.log.debug({ msg: 'probe login stderr read failed', error: String(error) }),
          ),
          Effect.promise(() => child.exited),
        ],
        { concurrency: 'unbounded' },
      );
      const result = yield* work.pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(timeoutMs),
          orElse: () => Effect.succeed(null),
        }),
      );
      return result === null ? -1 : result[2];
    });
    const code = await Effect.runPromise(Effect.scoped(program));
    const detailText = output.trim();
    return {
      ok: code === 0,
      detail: detailText !== '' ? detailText : code === 0 ? 'login completed' : `login exited with ${code}`,
    };
  };
}
