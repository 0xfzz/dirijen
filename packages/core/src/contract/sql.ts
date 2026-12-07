/**
 * Runtime-neutral structural SQL port.
 *
 * Pure contract types only — no imports, no runtime dependency on `node:sqlite`
 * or `bun:sqlite`. Consumers and drivers adapt concrete SQLite engines behind
 * `SqlDriver` / `SqlDatabase`.
 */

export interface SqlRunResult {
  readonly changes: number | bigint;
  readonly lastInsertRowid: number | bigint;
}

export interface SqlStatement {
  get(...params: unknown[]): unknown | undefined;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): SqlRunResult;
}

export interface SqlDatabase {
  prepare(sql: string): SqlStatement;
  exec(sql: string): void;
  close(): void;
}

export interface SqlOpenOptions {
  readonly readonly?: boolean;
}

export interface SqlDriver {
  open(path: string, opts?: SqlOpenOptions): SqlDatabase;
}
