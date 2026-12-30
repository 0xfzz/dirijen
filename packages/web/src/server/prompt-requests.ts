import { randomId, sha256Hex } from '@dirijen/platform';
import type { SqlDatabase } from '@dirijen/web-sdk/server';

export const ACCEPTED_PROMPT_REQUEST_RETENTION = 1000;

export interface PromptAcceptedResponse {
  readonly sessionId: string;
  readonly turnId?: string;
  readonly queued?: boolean;
  readonly accepted: true;
  readonly state: string;
}

export type PromptRequestState = 'prepared' | 'in-flight' | 'accepted';

interface PromptRequestIdentity {
  readonly sessionId: string;
  readonly clientRequestId: string;
}

interface PromptRequestClaim extends PromptRequestIdentity {
  readonly fingerprint: string;
  readonly ownerToken: string;
}

export interface PromptRequestRecord extends PromptRequestClaim {
  readonly id: number;
  readonly state: PromptRequestState;
  readonly createdAt: number;
  readonly inFlightAt?: number;
  readonly acceptedAt?: number;
  readonly response?: PromptAcceptedResponse;
}

/** Narrow persistence port; both implementations are synchronous at their SQLite boundary. */
export interface PromptRequestStore {
  get(sessionId: string, clientRequestId: string): PromptRequestRecord | undefined;
  insertPrepared(record: PromptRequestRecord): boolean;
  markInFlight(claim: PromptRequestClaim, at: number): boolean;
  markAccepted(claim: PromptRequestClaim, response: PromptAcceptedResponse, at: number): boolean;
  pruneAccepted(limit: number): void;
}

export class PromptRequestConflictError extends Error {
  override readonly name = 'PromptRequestConflictError';
}

export class PromptRequestOwnershipError extends Error {
  override readonly name = 'PromptRequestOwnershipError';
}

function evidenceError(): PromptRequestConflictError {
  return new PromptRequestConflictError('stored prompt-request evidence is invalid or incomplete');
}

function assertFingerprint(record: PromptRequestRecord, fingerprint: string): void {
  if (record.fingerprint !== fingerprint) {
    throw new PromptRequestConflictError('clientRequestId was already used for a different prompt');
  }
}

function validResponse(sessionId: string, value: unknown): PromptAcceptedResponse {
  if (typeof value !== 'object' || value === null) throw evidenceError();
  const response = value as Partial<PromptAcceptedResponse>;
  if (
    response.sessionId !== sessionId ||
    response.accepted !== true ||
    typeof response.state !== 'string' ||
    response.state === ''
  ) {
    throw evidenceError();
  }
  if (response.queued === true) {
    return { sessionId, queued: true, accepted: true, state: response.state };
  }
  if (typeof response.turnId !== 'string' || response.turnId === '') throw evidenceError();
  return { sessionId, turnId: response.turnId, accepted: true, state: response.state };
}

function checkedRecord(value: PromptRequestRecord): PromptRequestRecord {
  if (
    !Number.isSafeInteger(value.id) ||
    value.sessionId === '' ||
    value.clientRequestId === '' ||
    value.fingerprint.length !== 64 ||
    value.ownerToken === '' ||
    !Number.isFinite(value.createdAt)
  ) {
    throw evidenceError();
  }
  if (value.state === 'accepted') {
    if (!Number.isFinite(value.acceptedAt) || value.response === undefined) throw evidenceError();
    return { ...value, response: validResponse(value.sessionId, value.response) };
  }
  if (value.state !== 'prepared' && value.state !== 'in-flight') throw evidenceError();
  if (value.state === 'in-flight' && !Number.isFinite(value.inFlightAt)) throw evidenceError();
  return value;
}

function requestKey(identity: PromptRequestIdentity): string {
  return JSON.stringify([identity.sessionId, identity.clientRequestId]);
}

export function createMemoryPromptRequestStore(): PromptRequestStore {
  const records = new Map<string, PromptRequestRecord>();
  let nextId = 1;
  return {
    get(sessionId, clientRequestId) {
      const record = records.get(requestKey({ sessionId, clientRequestId }));
      return record === undefined ? undefined : checkedRecord(record);
    },
    insertPrepared(record) {
      const key = requestKey(record);
      if (records.has(key)) return false;
      records.set(key, { ...record, id: nextId++ });
      return true;
    },
    markInFlight(claim, at) {
      const current = records.get(requestKey(claim));
      if (
        current === undefined ||
        current.state !== 'prepared' ||
        current.ownerToken !== claim.ownerToken ||
        current.fingerprint !== claim.fingerprint
      ) {
        return false;
      }
      records.set(requestKey(claim), { ...current, state: 'in-flight', inFlightAt: at });
      return true;
    },
    markAccepted(claim, response, at) {
      const current = records.get(requestKey(claim));
      if (
        current === undefined ||
        current.state !== 'in-flight' ||
        current.ownerToken !== claim.ownerToken ||
        current.fingerprint !== claim.fingerprint
      ) {
        return false;
      }
      records.set(requestKey(claim), { ...current, state: 'accepted', acceptedAt: at, response });
      return true;
    },
    pruneAccepted(limit) {
      const accepted = [...records.values()]
        .filter((record) => record.state === 'accepted')
        .sort((a, b) => (b.acceptedAt ?? 0) - (a.acceptedAt ?? 0) || b.id - a.id);
      for (const stale of accepted.slice(limit)) {
        records.delete(requestKey(stale));
      }
    },
  };
}

interface PromptRequestRow {
  readonly id: number;
  readonly session_id: string;
  readonly client_request_id: string;
  readonly fingerprint: string;
  readonly owner_token: string;
  readonly state: PromptRequestState;
  readonly created_at: number;
  readonly in_flight_at: number | null;
  readonly accepted_at: number | null;
  readonly queued: number | null;
  readonly turn_id: string | null;
  readonly response_state: string | null;
}

function rowToRecord(row: PromptRequestRow): PromptRequestRecord {
  if (
    typeof row.id !== 'number' ||
    typeof row.session_id !== 'string' ||
    typeof row.client_request_id !== 'string' ||
    typeof row.fingerprint !== 'string' ||
    typeof row.owner_token !== 'string' ||
    typeof row.created_at !== 'number'
  ) {
    throw evidenceError();
  }
  const accepted = row.state === 'accepted';
  if (accepted && (row.response_state === null || row.queued === null)) throw evidenceError();
  const response = accepted
    ? validResponse(row.session_id, {
        sessionId: row.session_id,
        accepted: true,
        ...(row.queued === 1 ? { queued: true } : { turnId: row.turn_id }),
        state: row.response_state,
      })
    : undefined;
  return checkedRecord({
    id: row.id,
    sessionId: row.session_id,
    clientRequestId: row.client_request_id,
    fingerprint: row.fingerprint,
    ownerToken: row.owner_token,
    state: row.state,
    createdAt: row.created_at,
    ...(row.in_flight_at === null ? {} : { inFlightAt: row.in_flight_at }),
    ...(row.accepted_at === null ? {} : { acceptedAt: row.accepted_at }),
    ...(response === undefined ? {} : { response }),
  });
}

const RECORD_COLUMNS = `id, session_id, client_request_id, fingerprint, owner_token, state,
  created_at, in_flight_at, accepted_at, queued, turn_id, response_state`;

export function createSqlitePromptRequestStore(db: SqlDatabase): PromptRequestStore {
  return {
    get(sessionId, clientRequestId) {
      const row = db
        .prepare(
          `SELECT ${RECORD_COLUMNS} FROM prompt_requests WHERE session_id = ? AND client_request_id = ?`,
        )
        .get(sessionId, clientRequestId) as PromptRequestRow | undefined;
      return row === undefined ? undefined : rowToRecord(row);
    },
    insertPrepared(record) {
      const result = db
        .prepare(
          `INSERT INTO prompt_requests (
          session_id, client_request_id, fingerprint, owner_token, state, created_at
        ) VALUES (?, ?, ?, ?, 'prepared', ?)
        ON CONFLICT(session_id, client_request_id) DO NOTHING`,
        )
        .run(
          record.sessionId,
          record.clientRequestId,
          record.fingerprint,
          record.ownerToken,
          record.createdAt,
        );
      return Number(result.changes) === 1;
    },
    markInFlight(claim, at) {
      const result = db
        .prepare(
          `UPDATE prompt_requests SET state = 'in-flight', in_flight_at = ?
         WHERE session_id = ? AND client_request_id = ? AND owner_token = ?
           AND fingerprint = ? AND state = 'prepared'`,
        )
        .run(at, claim.sessionId, claim.clientRequestId, claim.ownerToken, claim.fingerprint);
      return Number(result.changes) === 1;
    },
    markAccepted(claim, response, at) {
      const checked = validResponse(claim.sessionId, response);
      const result = db
        .prepare(
          `UPDATE prompt_requests
         SET state = 'accepted', accepted_at = ?, queued = ?, turn_id = ?, response_state = ?
         WHERE session_id = ? AND client_request_id = ? AND owner_token = ?
           AND fingerprint = ? AND state = 'in-flight'`,
        )
        .run(
          at,
          checked.queued === true ? 1 : 0,
          checked.turnId ?? null,
          checked.state,
          claim.sessionId,
          claim.clientRequestId,
          claim.ownerToken,
          claim.fingerprint,
        );
      return Number(result.changes) === 1;
    },
    pruneAccepted(limit) {
      // This predicate can never remove prepared/in-flight uncertainty evidence.
      db.prepare(
        `DELETE FROM prompt_requests
         WHERE state = 'accepted' AND id NOT IN (
           SELECT id FROM prompt_requests
           WHERE state = 'accepted'
           ORDER BY accepted_at DESC, id DESC LIMIT ?
         )`,
      ).run(limit);
    },
  };
}

function canonical(value: unknown, seen: Set<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw new PromptRequestConflictError('prompt fingerprint requires finite numbers');
    return value;
  }
  if (typeof value !== 'object')
    throw new PromptRequestConflictError('prompt fingerprint contains unsupported data');
  if (seen.has(value)) throw new PromptRequestConflictError('prompt fingerprint cannot contain cycles');
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => canonical(item, seen));
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const member = (value as Record<string, unknown>)[key];
      if (member !== undefined) out[key] = canonical(member, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/** Hash only stable prompt intent; auth snapshots and other secrets are never inputs. */
export function fingerprintPromptRequest(input: {
  readonly sessionId: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly defaultAttentionTimeoutMs: number;
}): string {
  const { clientRequestId: _clientRequestId, ...request } = input.body;
  const normalized = {
    format: 'dirijen.prompt-request.v1',
    sessionId: input.sessionId,
    request: {
      ...request,
      timeoutMs: input.body['timeoutMs'] ?? input.defaultAttentionTimeoutMs,
    },
  };
  return sha256Hex(JSON.stringify(canonical(normalized, new Set())));
}

export interface PromptRequestExecution {
  readonly response: PromptAcceptedResponse;
  /** A post-runtime commit failure is reported separately; it never changes the accepted wire response. */
  readonly commitError?: unknown;
}

export interface PromptRequestCoordinatorOptions {
  readonly now?: () => number;
  readonly ownerToken?: () => string;
  readonly acceptedRetention?: number;
}

interface PendingExecution {
  readonly fingerprint: string;
  readonly promise: Promise<PromptRequestExecution>;
}

interface PromptExecutionInput extends PromptRequestIdentity {
  readonly fingerprint: string;
  run: () => Promise<PromptAcceptedResponse>;
}

export interface PromptRequestCoordinator {
  execute(input: PromptExecutionInput): Promise<PromptRequestExecution>;
}

function joinPendingExecution(
  running: PendingExecution,
  fingerprint: string,
): Promise<PromptRequestExecution> {
  if (running.fingerprint !== fingerprint) {
    throw new PromptRequestConflictError('clientRequestId was already used for a different prompt');
  }
  return running.promise;
}

function readStoredExecution(
  store: PromptRequestStore,
  input: PromptExecutionInput,
): PromptRequestExecution | undefined {
  const existing = store.get(input.sessionId, input.clientRequestId);
  if (existing === undefined) return undefined;
  assertFingerprint(existing, input.fingerprint);
  if (existing.state === 'accepted' && existing.response !== undefined) {
    return { response: existing.response };
  }
  throw new PromptRequestOwnershipError('prompt acceptance is unknown; automatic retry is unsafe');
}

interface ActivePromptExecution {
  readonly store: PromptRequestStore;
  readonly claim: PromptRequestClaim;
  readonly now: () => number;
  readonly acceptedRetention: number;
}

function recordPromptAcceptance(
  execution: ActivePromptExecution,
  result: PromptAcceptedResponse,
): PromptRequestExecution {
  const { store, claim, now, acceptedRetention } = execution;
  const response = validResponse(claim.sessionId, result);
  try {
    if (!store.markAccepted(claim, response, now())) {
      throw new PromptRequestOwnershipError('prompt ownership was lost while recording acceptance');
    }
    store.pruneAccepted(acceptedRetention);
  } catch (error) {
    if (error instanceof PromptRequestOwnershipError) throw error;
    return { response, commitError: error };
  }
  return { response };
}

function startPromptExecution(
  execution: ActivePromptExecution,
  run: () => Promise<PromptAcceptedResponse>,
): Promise<PromptRequestExecution> {
  return Promise.resolve()
    .then(run)
    .then((result) => recordPromptAcceptance(execution, result));
}

export function createPromptRequestCoordinator(
  store: PromptRequestStore,
  options: PromptRequestCoordinatorOptions = {},
): PromptRequestCoordinator {
  const now = options.now ?? Date.now;
  const newOwnerToken = options.ownerToken ?? randomId;
  const acceptedRetention = Math.max(
    1,
    Math.floor(options.acceptedRetention ?? ACCEPTED_PROMPT_REQUEST_RETENTION),
  );
  const pending = new Map<string, PendingExecution>();

  return {
    async execute(input) {
      const key = requestKey(input);
      const running = pending.get(key);
      if (running !== undefined) return joinPendingExecution(running, input.fingerprint);

      const existing = readStoredExecution(store, input);
      if (existing !== undefined) return existing;

      const claim: PromptRequestClaim = {
        sessionId: input.sessionId,
        clientRequestId: input.clientRequestId,
        fingerprint: input.fingerprint,
        ownerToken: newOwnerToken(),
      };
      const prepared: PromptRequestRecord = {
        id: 0,
        ...claim,
        state: 'prepared',
        createdAt: now(),
      };
      if (!store.insertPrepared(prepared)) {
        const raced = readStoredExecution(store, input);
        if (raced !== undefined) return raced;
        throw new PromptRequestOwnershipError('prompt acceptance is unknown; automatic retry is unsafe');
      }
      if (!store.markInFlight(claim, now())) {
        throw new PromptRequestOwnershipError('prompt ownership was lost before dispatch');
      }

      // Register before application code runs so same-process callers join one execution.
      const promise = startPromptExecution({ store, claim, now, acceptedRetention }, input.run);
      pending.set(key, { fingerprint: claim.fingerprint, promise });
      void promise.then(
        () => pending.delete(key),
        () => pending.delete(key),
      );
      return promise;
    },
  };
}
