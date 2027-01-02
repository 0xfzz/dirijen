/**
 * DIRECT — exercises the pure git runner helpers in
 * `packages/platform/src/git.ts` (`buildGitArgs`, `buildGitEnv`,
 * `stepStdoutCap`, `stderrAppendBytes`) and the SQLite adapter seam in
 * `sqlite-driver-core.ts` (used by `sqlite-driver.ts`): null->undefined row
 * normalization, lazy constructor loading, readonly open options, default-driver
 * caching and injected driver delegation.
 *
 * @covers packages/platform/src/git.ts
 * @covers packages/platform/src/sqlite-driver.ts
 * @covers packages/platform/src/sqlite-driver-core.ts
 *
 * State: `lastCase` selects a scenario; `caseHolds` records its evaluation.
 * Bounds: literal argv/env samples, byte caps at most 11 / 65536 with single
 * chunks, fake database and constructor objects.
 * No constraints or symmetry reductions.
 * Exclusions: real `spawn('git', ...)` processes, timeout/AbortSignal wiring,
 * buffer concatenation/UTF-8 decoding of collected chunks, `node:module`
 * `createRequire` loading `bun:sqlite` and real SQLite statement execution
 * (all I/O shells around these pure helpers).
 */
import { buildGitArgs, buildGitEnv, stderrAppendBytes, stepStdoutCap } from '../src/git.ts';
import type { SqlDatabase, SqlDriver, SqlRunResult } from '../src/sql.ts';
import {
  createDefaultSqlDriverFactory,
  createSqliteDriverWith,
  openSqlDatabaseWith,
  type RawDatabase,
  type RawStatement,
  type SqliteDatabaseCtor,
  wrapRawDatabase,
} from '../src/sqlite-driver-core.ts';

type CaseId =
  | 'git_args'
  | 'git_env'
  | 'git_stdout_cap_error'
  | 'git_stdout_cap_truncate'
  | 'git_stderr_cap'
  | 'sqlite_wrap_rows'
  | 'sqlite_lazy_readonly'
  | 'sqlite_default_factory'
  | 'sqlite_open_injected';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

type CapOutcome = 'continue' | 'cap' | 'truncate';
interface CapExpect {
  current: number;
  chunk: number;
  max: number;
  overflow: 'error' | 'truncate';
  append: number;
  next: number;
  outcome: CapOutcome;
}

const checkCaps = (cases: readonly CapExpect[]): boolean => {
  for (const c of cases) {
    const got = stepStdoutCap(c.current, c.chunk, c.max, c.overflow);
    if (got.appendBytes !== c.append || got.nextBytes !== c.next || got.outcome !== c.outcome) return false;
  }
  return true;
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'git_args') {
    if (buildGitArgs(undefined, ['status']).join(' ') !== 'status') return false;
    if (buildGitArgs('', ['status']).join(' ') !== 'status') return false;
    if (buildGitArgs('/repo', ['status']).join(' ') !== '-C /repo status') return false;
    if (
      buildGitArgs('/repo', ['log', '-1'], ['-c', 'core.fsmonitor=false']).join(' ') !==
      '-c core.fsmonitor=false -C /repo log -1'
    )
      return false;
    const input = ['status'];
    const built = buildGitArgs('/repo', input);
    built.push('extra');
    return input.length === 1 && built.length === 4;
  }
  if (id === 'git_env') {
    const base: Record<string, string | undefined> = {
      PATH: '/bin',
      GIT_TERMINAL_PROMPT: '1',
      CUSTOM: 'x',
      EMPTY: undefined,
    };
    const env = buildGitEnv(base);
    if (env['PATH'] !== '/bin' || env['CUSTOM'] !== 'x' || env['EMPTY'] !== undefined) return false;
    if (env['GIT_OPTIONAL_LOCKS'] !== '0' || env['GIT_TERMINAL_PROMPT'] !== '0') return false;
    if (env['LC_ALL'] !== 'C') return false;
    if (base['GIT_TERMINAL_PROMPT'] !== '1' || base['LC_ALL'] !== undefined) return false;
    return true;
  }
  if (id === 'git_stdout_cap_error') {
    return checkCaps([
      { current: 0, chunk: 5, max: 10, overflow: 'error', append: 5, next: 5, outcome: 'continue' },
      { current: 5, chunk: 5, max: 10, overflow: 'error', append: 5, next: 10, outcome: 'continue' },
      { current: 10, chunk: 1, max: 10, overflow: 'error', append: 0, next: 10, outcome: 'cap' },
      { current: 0, chunk: 11, max: 10, overflow: 'error', append: 0, next: 0, outcome: 'cap' },
    ]);
  }
  if (id === 'git_stdout_cap_truncate') {
    return checkCaps([
      { current: 0, chunk: 5, max: 10, overflow: 'truncate', append: 5, next: 5, outcome: 'continue' },
      { current: 5, chunk: 5, max: 10, overflow: 'truncate', append: 5, next: 10, outcome: 'continue' },
      { current: 5, chunk: 10, max: 10, overflow: 'truncate', append: 6, next: 11, outcome: 'truncate' },
      { current: 11, chunk: 3, max: 10, overflow: 'truncate', append: 0, next: 11, outcome: 'truncate' },
      { current: 0, chunk: 12, max: 10, overflow: 'truncate', append: 11, next: 11, outcome: 'truncate' },
    ]);
  }
  if (id === 'git_stderr_cap') {
    if (stderrAppendBytes(0, 70000) !== 65536) return false;
    if (stderrAppendBytes(65536, 1) !== 0) return false;
    if (stderrAppendBytes(65537, 5) !== 0) return false;
    if (stderrAppendBytes(100, 100) !== 100) return false;
    if (stderrAppendBytes(65535, 10) !== 1) return false;
    if (stderrAppendBytes(0, 65536) !== 65536) return false;
    return true;
  }
  if (id === 'sqlite_wrap_rows') {
    const events: string[] = [];
    const stmt: RawStatement = {
      get: (...params: unknown[]) => {
        events.push(`get:${params.join(',')}`);
        return params[0] === 'miss' ? null : { value: params[0] };
      },
      all: (...params: unknown[]) => {
        events.push(`all:${params.join(',')}`);
        return [{ value: params[0] }];
      },
      run: (...params: unknown[]): SqlRunResult => {
        events.push(`run:${params.join(',')}`);
        return { changes: 1, lastInsertRowid: 2 };
      },
    };
    const raw: RawDatabase = {
      prepare: (sql: string) => {
        events.push(`prepare:${sql}`);
        return stmt;
      },
      exec: (sql: string) => {
        events.push(`exec:${sql}`);
      },
      close: (throwOnError?: boolean) => {
        events.push(`close:${throwOnError}`);
      },
    };
    const db = wrapRawDatabase(raw);
    const st = db.prepare('SELECT ?');
    if (st.get('miss') !== undefined) return false;
    const hit = st.get('hit') as { value?: string } | undefined;
    if (hit === undefined || hit.value !== 'hit') return false;
    const rows = st.all('many') as Array<{ value?: string }>;
    if (rows.length !== 1 || rows[0]?.value !== 'many') return false;
    const runResult = st.run('r') as SqlRunResult;
    if (runResult.changes !== 1 || runResult.lastInsertRowid !== 2) return false;
    db.exec('PRAGMA x');
    db.close();
    return events.join('|') === 'prepare:SELECT ?|get:miss|get:hit|all:many|run:r|exec:PRAGMA x|close:true';
  }
  if (id === 'sqlite_lazy_readonly' || id === 'sqlite_default_factory' || id === 'sqlite_open_injected') {
    const opens: string[] = [];
    let loaderCalls = 0;
    const loadCount = (): number => loaderCalls;
    const makeRaw = (): RawDatabase => ({
      prepare: () => ({
        get: () => null,
        all: () => [],
        run: () => ({ changes: 0, lastInsertRowid: 0 }),
      }),
      exec: () => {},
      close: () => {},
    });
    const ctor = function (this: unknown, path: string, opts?: { readonly?: boolean }) {
      opens.push(`${path}:${opts?.readonly === true ? 'ro' : 'rw'}`);
      return makeRaw();
    } as unknown as SqliteDatabaseCtor;
    if (id === 'sqlite_lazy_readonly') {
      const driver = createSqliteDriverWith(() => {
        loaderCalls += 1;
        return ctor;
      });
      if (loadCount() !== 0) return false;
      driver.open('/db1');
      if (loadCount() !== 1) return false;
      driver.open('/db2', { readonly: true });
      driver.open('/db3', { readonly: false });
      if (loadCount() !== 1) return false;
      return opens.join('|') === '/db1:rw|/db2:ro|/db3:rw';
    }
    if (id === 'sqlite_default_factory') {
      const factory = createDefaultSqlDriverFactory(() => {
        loaderCalls += 1;
        return ctor;
      });
      const first = factory();
      const second = factory();
      if (first !== second) return false;
      if (loadCount() !== 0) return false;
      first.open('/shared');
      second.open('/shared2');
      if (loadCount() !== 1) return false;
      if (factory() !== first) return false;
      return opens.join('|') === '/shared:rw|/shared2:rw';
    }
    const calls: string[] = [];
    const fakeDb = {} as SqlDatabase;
    const fakeDriver: SqlDriver = {
      open: (path: string, opts?: { readonly?: boolean }) => {
        calls.push(`${path}:${opts?.readonly === true ? 'ro' : 'rw'}`);
        return fakeDb;
      },
    };
    const opened = openSqlDatabaseWith('/x', { readonly: true }, fakeDriver);
    if (opened !== fakeDb) return false;
    if (openSqlDatabaseWith('/y', undefined, fakeDriver) !== fakeDb) return false;
    return calls.join('|') === '/x:ro|/y:rw';
  }
  return false;
};

export const checkPlatformGitSqlCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const platformGitSqlCasesHold = () => lastCase === 'none' || caseHolds;
