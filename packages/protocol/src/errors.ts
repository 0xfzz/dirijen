/**
 * Errors (ch. 7 §8.6).
 *
 * The rule: **values for expected, `throw` for bugs.**
 *
 * "The human denied it", "the request expired", "the harness has no such
 * session" are all normal operation and travel as *values* — a caller in a
 * `for await` loop must be able to branch on "denied" without a `try/catch`
 * around every `await`, and a denial must not abort the stream.
 *
 * What is left for `throw` here is genuine programmer error or a contract
 * violation: an unknown adapter id, a bad manifest, a boundary breach.
 */

export type DirijenErrorCode =
  | 'CONTRACT_MISMATCH'
  | 'ADAPTER_NOT_FOUND'
  | 'ADAPTER_INVALID'
  | 'SESSION_NOT_FOUND'
  | 'INVALID_STATE'
  | 'POLICY_REQUIRED'
  | 'ATTENTION_INVALID'
  | 'ADAPTER_FAILED'
  | 'STATE_LOCKED'
  | 'MODEL_UNSUPPORTED'
  | 'MODEL_UNKNOWN'
  | 'MODEL_REJECTED';

export class DirijenError extends Error {
  readonly code: DirijenErrorCode;
  /** How the caller should fix it, when we know. */
  readonly hint?: string;

  constructor(code: DirijenErrorCode, message: string, hint?: string) {
    super(message);
    this.name = 'DirijenError';
    this.code = code;
    if (hint !== undefined) this.hint = hint;
  }
}

export class ContractMismatchError extends DirijenError {
  constructor(got: unknown, want: number) {
    super(
      'CONTRACT_MISMATCH',
      `adapter declares contract=${String(got)}, this runtime speaks contract=${want}`,
      'Unknown contract majors are refused rather than guessed (ch. 8 §8.11).',
    );
    this.name = 'ContractMismatchError';
  }
}

export class AdapterNotFoundError extends DirijenError {
  constructor(id: string, known: string[]) {
    super(
      'ADAPTER_NOT_FOUND',
      `no adapter '${id}'`,
      known.length ? `known adapters: ${known.join(', ')}` : 'no adapters are installed',
    );
    this.name = 'AdapterNotFoundError';
  }
}

export class AdapterInvalidError extends DirijenError {
  constructor(where: string, problem: string) {
    super(
      'ADAPTER_INVALID',
      `${where}: ${problem}`,
      'An adapter spec is plain TypeScript — see docs/04-adapters.md.',
    );
    this.name = 'AdapterInvalidError';
  }
}

export class SessionNotFoundError extends DirijenError {
  constructor(id: string) {
    super('SESSION_NOT_FOUND', `no session '${id}'`, 'List them with sessions.list().');
    this.name = 'SessionNotFoundError';
  }
}

export class InvalidStateError extends DirijenError {
  constructor(from: string, to: string) {
    super('INVALID_STATE', `illegal lifecycle transition ${from} -> ${to}`);
    this.name = 'InvalidStateError';
  }
}

/** A refusal we make on the user's behalf, with the reason spelled out. */
export class StateLockedError extends DirijenError {
  constructor(dir: string, pid: number) {
    super(
      'STATE_LOCKED',
      `state directory '${dir}' is in use by process ${pid}`,
      'Two runtimes on one stateDir would interleave writes and reuse session ids. ' +
        'Close the other process, or pass a different stateDir.',
    );
    this.name = 'StateLockedError';
  }
}

export class ModelError extends DirijenError {
  constructor(
    code: 'MODEL_UNSUPPORTED' | 'MODEL_UNKNOWN' | 'MODEL_REJECTED',
    message: string,
    hint?: string,
  ) {
    super(code, message, hint);
    this.name = 'ModelError';
  }
}

export class PolicyRequiredError extends DirijenError {
  constructor(adapterId: string) {
    super(
      'POLICY_REQUIRED',
      `adapter '${adapterId}' cannot ask a human, and no policy was supplied`,
      'Silence is not an answer: pass onNoAnswer, or a policy file (ch. 9 §9.3).',
    );
    this.name = 'PolicyRequiredError';
  }
}

export class AttentionInvalidError extends DirijenError {
  constructor(message: string) {
    super('ATTENTION_INVALID', message);
    this.name = 'AttentionInvalidError';
  }
}

/** A contract violation on our own side. Always a bug. */
export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new DirijenError('INVALID_STATE', `assertion failed: ${message}`);
}

/**
 * Exhaustiveness helper (ch. 7 §8.2).
 *
 * Put `default: return never(x)` in every switch over a tagged union, so adding
 * a variant fails the *build* at every unhandled site instead of silently
 * falling through at runtime.
 */
export function never(value: never, context = 'unhandled variant'): never {
  throw new DirijenError(
    'INVALID_STATE',
    `${context}: ${JSON.stringify(value)}`,
    'An event or outcome variant is unhandled. Bump the contract, or handle it.',
  );
}

/** Alias matching the conventional exhaustive-switch helper name. */
export const assertNever = never;

/** Human-readable message for an unknown thrown value. */
export function errorMessage(error: unknown, fallback?: string): string {
  return error instanceof Error ? error.message : (fallback ?? String(error));
}

/** Narrow an unknown thrown value to an `Error`, preserving real errors. */
export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
