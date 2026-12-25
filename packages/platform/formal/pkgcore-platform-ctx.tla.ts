/**
 * DIRECT — exercises `packages/platform/src/ctx/build.ts` (pure `createCtx`
 * wiring, sourced from `ctx.ts`, including injected-env propagation to spawn
 * and which plus injectable fetch wiring), `ctx/env.ts` logger routing via
 * `createLogger`, `ctx/line-splitter.ts` line framing (used by `lines`),
 * `sleep.ts` cancellation, and the pure process helpers in `process.ts`.
 *
 * @covers packages/platform/src/index.ts
 * @covers packages/platform/src/ctx.ts
 * @covers packages/platform/src/ctx/build.ts
 * @covers packages/platform/src/ctx/env.ts
 * @covers packages/platform/src/ctx/line-splitter.ts
 * @covers packages/platform/src/sleep.ts
 * @covers packages/platform/src/process.ts
 *
 * State: `lastCase` selects a scenario; `caseHolds` records its evaluation.
 * Bounds: fixed fake host deps and literal line/stat inputs; timers use 0ms
 * or a pre-aborted signal so the model stays deterministic and fast.
 * No constraints or symmetry reductions.
 * Exclusions: `lines()`'s byte decoding (`TextDecoder` is unavailable in the
 * TLA-ts JS realm; the string framing rules it delegates to are exercised
 * through `LineSplitter`), `which()` command lookup (host filesystem/Bun.which),
 * `createLogger` default `process.stderr` sink, real OS process signals and
 * `/proc` reads behind `isProcessAlive` (only invalid-pid guard and pure stat
 * classification are modeled), `ctx.ts` Node built-in bindings (`node:crypto`,
 * `node:os`).
 */
import type { AdapterCtx, Child, CtxOptions, SpawnOpts } from '@dirijen/protocol';
import { buildCtx, type CtxHostDeps } from '../src/ctx/build.ts';
import { createLogger } from '../src/ctx/env.ts';
import { LineSplitter } from '../src/ctx/line-splitter.ts';
import { isAliveOnKillError, isProcessAlive, parseProcStatState, procStateIsDead } from '../src/process.ts';
import { sleep } from '../src/sleep.ts';

type CaseId =
  | 'build_wiring_injected_env'
  | 'build_wiring_host_env'
  | 'logger_routing'
  | 'logger_quiet'
  | 'splitter_lf'
  | 'splitter_crlf_across_chunks'
  | 'splitter_cr_across_chunks'
  | 'splitter_edges'
  | 'sleep_resolves'
  | 'sleep_preaborted'
  | 'proc_helpers'
  | 'proc_invalid_pids';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const fakeChild = (): Child => ({}) as unknown as Child;

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'build_wiring_injected_env' || id === 'build_wiring_host_env') {
    const injected = id === 'build_wiring_injected_env';
    const calls = {
      fs: 0,
      process: 0,
      home: 0,
      tmp: 0,
      random: 0,
      now: 0,
      cwd: 0,
      hostEnv: 0,
      spawn: 0,
      fetch: 0,
      which: 0,
      lastWhichEnv: undefined as Record<string, string | undefined> | undefined,
      lastFetchUrl: '',
      lastSpawnCmd: '',
      lastSpawnArgs: [] as string[],
      lastSpawnOpts: undefined as SpawnOpts | undefined,
      lastSpawnLog: undefined as AdapterCtx['log'] | undefined,
      lastSpawnBaseEnv: undefined as Record<string, string | undefined> | undefined,
      logOpts: undefined as CtxOptions | undefined,
    };
    const lineFn = async function* () {} as AdapterCtx['lines'];
    const sleepFn = (async () => {}) as AdapterCtx['sleep'];
    const logSink = {} as AdapterCtx['log'];
    const fsInstance = {} as AdapterCtx['fs'];
    const procInstance = {} as AdapterCtx['process'];
    const hostEnv = { HOST: 'h' };
    const deps: CtxHostDeps = {
      spawnChild: (cmd, args, opts, log, baseEnv) => {
        calls.spawn += 1;
        calls.lastSpawnCmd = cmd;
        calls.lastSpawnArgs = [...args];
        calls.lastSpawnOpts = opts;
        calls.lastSpawnLog = log;
        calls.lastSpawnBaseEnv = baseEnv;
        return fakeChild();
      },
      lines: lineFn,
      createFs: () => {
        calls.fs += 1;
        return fsInstance;
      },
      createProcessInfo: () => {
        calls.process += 1;
        return procInstance;
      },
      homedir: () => {
        calls.home += 1;
        return '/home/fake';
      },
      tmpdir: () => {
        calls.tmp += 1;
        return '/tmp/fake';
      },
      randomUUID: () => {
        calls.random += 1;
        return `id-${calls.random}`;
      },
      hostEnv: () => {
        calls.hostEnv += 1;
        return hostEnv;
      },
      now: () => {
        calls.now += 1;
        return 100 + calls.now;
      },
      cwd: () => {
        calls.cwd += 1;
        return '/work';
      },
      which: async (_cmd, env) => {
        calls.which += 1;
        calls.lastWhichEnv = env;
        return null;
      },
      sleep: sleepFn,
      fetch: async (url) => {
        calls.fetch += 1;
        calls.lastFetchUrl = String(url);
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          text: async () => '',
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      },
    };
    const opts: CtxOptions = injected ? { env: { INJECTED: '1' }, quiet: true } : { quiet: true };
    const createLog = (o: CtxOptions): AdapterCtx['log'] => {
      calls.logOpts = o;
      return logSink;
    };
    const ctx = buildCtx(opts, deps, createLog);
    if (calls.fs !== 1 || calls.process !== 1) return false;
    if (calls.logOpts !== opts) return false;
    if (ctx.log !== logSink) return false;
    if (ctx.lines !== lineFn || ctx.sleep !== sleepFn) return false;
    if (ctx.fs !== fsInstance || ctx.process !== procInstance) return false;
    if (ctx.homeDir() !== '/home/fake' || ctx.tmpDir() !== '/tmp/fake') return false;
    if (ctx.randomId() !== 'id-1' || ctx.randomId() !== 'id-2') return false;
    if (ctx.clock.now() !== 101 || ctx.clock.now() !== 102) return false;
    if (ctx.cwd() !== '/work') return false;
    if (calls.home !== 1 || calls.tmp !== 1 || calls.random !== 2 || calls.now !== 2 || calls.cwd !== 1) {
      return false;
    }
    const expectedEnv = injected ? opts.env : hostEnv;
    if (injected) {
      const env = ctx.env();
      if (env !== opts.env) return false;
      if (env['INJECTED'] !== '1') return false;
      if (calls.hostEnv !== 0) return false;
    } else {
      const hostResult = ctx.env();
      if (calls.hostEnv !== 1) return false;
      if (hostResult !== hostEnv) return false;
    }
    const spawnOpts: SpawnOpts = { cwd: '/work', env: { A: '1' } };
    ctx.spawn('tool', ['--flag', 'v'], spawnOpts);
    if (calls.spawn !== 1 || calls.lastSpawnCmd !== 'tool') return false;
    if (calls.lastSpawnArgs.join(',') !== '--flag,v') return false;
    if (calls.lastSpawnOpts !== spawnOpts) return false;
    if (calls.lastSpawnLog !== logSink) return false;
    if (calls.lastSpawnBaseEnv !== expectedEnv) return false;
    if (ctx.which === undefined || ctx.fetch === undefined) return false;
    await ctx.which('tool');
    if (calls.which !== 1 || calls.lastWhichEnv !== expectedEnv) return false;
    const response = await ctx.fetch('https://example.com/usage');
    if (calls.fetch !== 1 || calls.lastFetchUrl !== 'https://example.com/usage') return false;
    if (!response.ok || response.status !== 200) return false;
    return true;
  }
  if (id === 'logger_routing') {
    const seen: string[] = [];
    const log = createLogger({
      onLog: (level, event) => seen.push(`${level}:${String(event)}`),
      quiet: true,
    });
    log.debug('d');
    log.info({ msg: 'i' });
    log.warn('w');
    log.error('e');
    if (seen.length !== 4) return false;
    if (seen[0] !== 'debug:d' || seen[1] !== 'info:[object Object]') return false;
    if (seen[2] !== 'warn:w' || seen[3] !== 'error:e') return false;
    return true;
  }
  if (id === 'logger_quiet') {
    const log = createLogger({ quiet: true });
    log.info({ anything: true });
    log.error('x');
    return true;
  }
  if (id === 'splitter_lf') {
    const s = new LineSplitter();
    const out = [...s.push('a\nb\n'), ...s.push('c'), ...s.flush()];
    return out.join('|') === 'a|b|c' && s.flush().length === 0;
  }
  if (id === 'splitter_crlf_across_chunks') {
    const s = new LineSplitter();
    const out = [...s.push('a\r'), ...s.push('\nb'), ...s.push('\r\n'), ...s.flush()];
    return out.join('|') === 'a|b';
  }
  if (id === 'splitter_cr_across_chunks') {
    const s = new LineSplitter();
    const out = [...s.push('a\r'), ...s.push('b\rc'), ...s.flush()];
    return out.join('|') === 'a|b|c';
  }
  if (id === 'splitter_edges') {
    const empty = new LineSplitter();
    if (empty.push('').length !== 0 || empty.flush().length !== 0) return false;
    const blanks = new LineSplitter();
    if (blanks.push('\n\n\r\n').join('|') !== '||') return false;
    if (blanks.flush().length !== 0) return false;
    const leadingLf = new LineSplitter();
    if (leadingLf.push('\n').join('|') !== '') return false;
    const trailing = new LineSplitter();
    if (trailing.push('x\r').join('|') !== 'x') return false;
    if (trailing.flush().join('|') !== '') return false;
    const multi = new LineSplitter();
    return multi.push('x\ny\nz').join('|') === 'x|y' && multi.flush().join('|') === 'z';
  }
  if (id === 'sleep_resolves') {
    let done = false;
    await sleep(0);
    done = true;
    const ac = new AbortController();
    await sleep(0, ac.signal);
    return done;
  }
  if (id === 'sleep_preaborted') {
    const ac = new AbortController();
    ac.abort(new Error('stop-now'));
    let caught = '';
    try {
      await sleep(100, ac.signal);
    } catch (error) {
      caught = (error as Error).message;
    }
    return caught === 'stop-now';
  }
  if (id === 'proc_helpers') {
    if (parseProcStatState('123 (bash) S 1 2 3') !== 'S') return false;
    if (parseProcStatState('123 (a)b) R 0') !== 'R') return false;
    if (parseProcStatState('no close paren') !== undefined) return false;
    if (!procStateIsDead('Z') || !procStateIsDead('X')) return false;
    if (procStateIsDead('S') || procStateIsDead(undefined)) return false;
    if (!isAliveOnKillError({ code: 'EPERM' })) return false;
    if (isAliveOnKillError({ code: 'ESRCH' }) || isAliveOnKillError(undefined)) return false;
    if (isAliveOnKillError(null)) return false;
    return true;
  }
  if (id === 'proc_invalid_pids') {
    if (isProcessAlive(0) || isProcessAlive(-1) || isProcessAlive(1.5)) return false;
    if (isProcessAlive(Number.NaN) || isProcessAlive(Number.POSITIVE_INFINITY)) return false;
    return !isProcessAlive('1' as never) && !isProcessAlive(Number.MAX_SAFE_INTEGER + 1);
  }
  return false;
};

export const checkPlatformCtxCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const platformCtxCasesHold = () => lastCase === 'none' || caseHolds;
