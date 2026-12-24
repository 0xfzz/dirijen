/**
 * MODELED — mirrors `packages/web/src/server/auth/store.ts`
 * (`isValidFamilyRecord`, `AuthStatePersistence.loadOrInit`, `save`):
 *   - no storage (`stateDir` absent and no injected DB) returns a fresh
 *     secret/families without saving
 *   - a valid `auth_config` (`jwt_secret.length >= 32`) loads DB rows,
 *     filters `previous_token_hashes_json` (malformed/non-array -> `[]`,
 *     non-string entries dropped), and keeps only `isValidFamilyRecord` rows
 *   - legacy `auth-state.json` is imported only when the config row is absent or
 *     short, and only with `version === 1`, a 32+ char secret, and a families
 *     array; entries failing `isValidFamilyRecord` are filtered out
 *   - `save` wraps `auth_config` upsert + `auth_families` delete/insert in
 *     BEGIN IMMEDIATE / COMMIT with ROLLBACK on error
 * plus its callers in `packages/web/src/server/auth.ts` (startup expiry filter
 * is in `auth-prune.tla.ts`; rotation/reuse is in `auth-rotation.tla.ts`).
 * The module transitively imports `node:crypto`/SQLite/platform, which TLA-ts
 * cannot load, so the persistence decisions are replicated here.
 *
 * State: `scenario`, `lastOutcome`, `resultStatus`, `resultSecret`,
 * `resultFamilies`, `preexistingSecret`, `preexistingFamilies`,
 * `persistedSecret`, `persistedFamilies`.
 * Bounds: 15 scenarios; secrets `short|long32|fresh43`; `previous_token_hashes`
 * modes array_strings/array_mixed/malformed/object; at most 2 records per
 * family list. `save` outcome `commit|rollback`.
 * No constraints or symmetry reductions.
 * Exclusions: actual JSON.parse exceptions, SQL types/columns beyond the
 * family/config rows, `Date.now()` for `updated_at`, injected DB open/close,
 * raw invalid DB rows remaining untouched in the table after a read until the
 * next save (state tracks the decoded valid view), duplicate legacy family ids.
 */
type SecretId = 'short' | 'long32' | 'fresh43';
type StorageKind = 'none' | 'injected_db' | 'state_dir';
type PrevMode = 'array_strings' | 'array_mixed' | 'malformed' | 'object';
type StoreOutcome =
  | 'none'
  | 'fresh_no_save'
  | 'loaded_db'
  | 'legacy_imported'
  | 'fresh_initialized'
  | 'save_failed';
type Status = 'ok' | 'error';
type SaveOutcome = 'commit' | 'rollback';

interface RawFamily {
  id: string;
  transport: string;
  currentTokenHash: string;
  previousTokenHashes: string[];
  previousValid: boolean;
  numbersValid: boolean;
  createdAt: number;
  absoluteExpiresAt: number;
  expiresAt: number;
  lastUsedAt: number;
}

interface DbRow {
  id: string;
  transport: string;
  currentTokenHash: string;
  previousMode: PrevMode;
  previousStrings: string[];
  numbersValid: boolean;
  createdAt: number;
  absoluteExpiresAt: number;
  expiresAt: number;
  lastUsedAt: number;
}

interface ScenarioData {
  storage: StorageKind;
  dbConfig: SecretId | null;
  dbRows: DbRow[];
  legacyAttempted: boolean;
  legacyParseOk: boolean;
  legacyVersion: number;
  legacySecret: SecretId;
  legacyFamilies: RawFamily[];
}

interface FamilyRecord {
  id: string;
  transport: 'cookie' | 'json';
  currentTokenHash: string;
  previousTokenHashes: string[];
  createdAt: number;
  absoluteExpiresAt: number;
  expiresAt: number;
  lastUsedAt: number;
}

type StoreScenario =
  | 'no_storage'
  | 'db_valid_one_family'
  | 'db_valid_ignores_legacy'
  | 'db_prev_malformed'
  | 'db_prev_nonarray'
  | 'db_prev_mixed'
  | 'db_invalid_transport_row'
  | 'db_invalid_numbers_row'
  | 'db_short_secret_legacy_valid'
  | 'fresh_legacy_valid_filters_invalid'
  | 'fresh_legacy_bad_version'
  | 'fresh_legacy_short_secret'
  | 'fresh_legacy_parse_error'
  | 'fresh_no_legacy'
  | 'injected_db_fresh';

const FRESH_SECRET: SecretId = 'fresh43';

const secretLength = (secret: SecretId): number => {
  if (secret === 'short') return 5;
  if (secret === 'long32') return 32;
  return 43;
};

const rawFamily = (
  id: string,
  transport: string,
  previousTokenHashes: string[],
  previousValid: boolean,
  numbersValid: boolean,
): RawFamily => ({
  id,
  transport,
  currentTokenHash: `h-${id}`,
  previousTokenHashes,
  previousValid,
  numbersValid,
  createdAt: 1,
  absoluteExpiresAt: 3,
  expiresAt: 2,
  lastUsedAt: 1,
});

const dbRow = (
  id: string,
  transport: string,
  previousMode: PrevMode,
  previousStrings: string[],
  numbersValid: boolean,
): DbRow => ({
  id,
  transport,
  currentTokenHash: `h-${id}`,
  previousMode,
  previousStrings,
  numbersValid,
  createdAt: 1,
  absoluteExpiresAt: 3,
  expiresAt: 2,
  lastUsedAt: 1,
});

const VALID_FAMILY = rawFamily('f-ok', 'cookie', ['h1', 'h2'], true, true);
const INVALID_TRANSPORT_FAMILY = rawFamily('f-bad', 'bearer', [], true, true);
const INVALID_NUMBERS_FAMILY = rawFamily('f-badnum', 'json', [], true, false);
const EXISTING_FAMILY = dbRow('f-existing', 'json', 'array_strings', [], true);
const LEGACY_FAMILY = rawFamily('f-legacy', 'cookie', [], true, true);

const scenarioData = (scenario: StoreScenario): ScenarioData => {
  if (scenario === 'no_storage') {
    return {
      storage: 'none',
      dbConfig: null,
      dbRows: [],
      legacyAttempted: false,
      legacyParseOk: false,
      legacyVersion: 0,
      legacySecret: 'short',
      legacyFamilies: [],
    };
  }
  if (scenario === 'db_valid_one_family') {
    return {
      storage: 'state_dir',
      dbConfig: 'long32',
      dbRows: [dbRow('f-db', 'cookie', 'array_strings', ['h1', 'h2'], true)],
      legacyAttempted: false,
      legacyParseOk: false,
      legacyVersion: 0,
      legacySecret: 'short',
      legacyFamilies: [],
    };
  }
  if (scenario === 'db_valid_ignores_legacy') {
    return {
      storage: 'state_dir',
      dbConfig: 'long32',
      dbRows: [dbRow('f-db', 'cookie', 'array_strings', ['h1'], true)],
      legacyAttempted: true,
      legacyParseOk: true,
      legacyVersion: 1,
      legacySecret: 'long32',
      legacyFamilies: [LEGACY_FAMILY],
    };
  }
  if (scenario === 'db_prev_malformed') {
    return {
      storage: 'state_dir',
      dbConfig: 'long32',
      dbRows: [dbRow('f-db', 'cookie', 'malformed', [], true)],
      legacyAttempted: false,
      legacyParseOk: false,
      legacyVersion: 0,
      legacySecret: 'short',
      legacyFamilies: [],
    };
  }
  if (scenario === 'db_prev_nonarray') {
    return {
      storage: 'state_dir',
      dbConfig: 'long32',
      dbRows: [dbRow('f-db', 'cookie', 'object', [], true)],
      legacyAttempted: false,
      legacyParseOk: false,
      legacyVersion: 0,
      legacySecret: 'short',
      legacyFamilies: [],
    };
  }
  if (scenario === 'db_prev_mixed') {
    return {
      storage: 'state_dir',
      dbConfig: 'long32',
      dbRows: [dbRow('f-db', 'cookie', 'array_mixed', ['ok'], true)],
      legacyAttempted: false,
      legacyParseOk: false,
      legacyVersion: 0,
      legacySecret: 'short',
      legacyFamilies: [],
    };
  }
  if (scenario === 'db_invalid_transport_row') {
    return {
      storage: 'state_dir',
      dbConfig: 'long32',
      dbRows: [dbRow('f-bad', 'bearer', 'array_strings', [], true)],
      legacyAttempted: false,
      legacyParseOk: false,
      legacyVersion: 0,
      legacySecret: 'short',
      legacyFamilies: [],
    };
  }
  if (scenario === 'db_invalid_numbers_row') {
    return {
      storage: 'state_dir',
      dbConfig: 'long32',
      dbRows: [dbRow('f-badnum', 'json', 'array_strings', [], false)],
      legacyAttempted: false,
      legacyParseOk: false,
      legacyVersion: 0,
      legacySecret: 'short',
      legacyFamilies: [],
    };
  }
  if (scenario === 'db_short_secret_legacy_valid') {
    return {
      storage: 'state_dir',
      dbConfig: 'short',
      dbRows: [EXISTING_FAMILY],
      legacyAttempted: true,
      legacyParseOk: true,
      legacyVersion: 1,
      legacySecret: 'long32',
      legacyFamilies: [LEGACY_FAMILY],
    };
  }
  if (scenario === 'fresh_legacy_valid_filters_invalid') {
    return {
      storage: 'state_dir',
      dbConfig: null,
      dbRows: [],
      legacyAttempted: true,
      legacyParseOk: true,
      legacyVersion: 1,
      legacySecret: 'long32',
      legacyFamilies: [VALID_FAMILY, INVALID_TRANSPORT_FAMILY, INVALID_NUMBERS_FAMILY],
    };
  }
  if (scenario === 'fresh_legacy_bad_version') {
    return {
      storage: 'state_dir',
      dbConfig: null,
      dbRows: [],
      legacyAttempted: true,
      legacyParseOk: true,
      legacyVersion: 2,
      legacySecret: 'long32',
      legacyFamilies: [VALID_FAMILY],
    };
  }
  if (scenario === 'fresh_legacy_short_secret') {
    return {
      storage: 'state_dir',
      dbConfig: null,
      dbRows: [],
      legacyAttempted: true,
      legacyParseOk: true,
      legacyVersion: 1,
      legacySecret: 'short',
      legacyFamilies: [VALID_FAMILY],
    };
  }
  if (scenario === 'fresh_legacy_parse_error') {
    return {
      storage: 'state_dir',
      dbConfig: null,
      dbRows: [],
      legacyAttempted: true,
      legacyParseOk: false,
      legacyVersion: 1,
      legacySecret: 'long32',
      legacyFamilies: [],
    };
  }
  return {
    storage: scenario === 'injected_db_fresh' ? 'injected_db' : 'state_dir',
    dbConfig: null,
    dbRows: [],
    legacyAttempted: false,
    legacyParseOk: false,
    legacyVersion: 0,
    legacySecret: 'short',
    legacyFamilies: [],
  };
};

const allStrings = (values: string[]): boolean => {
  if (!Array.isArray(values)) return false;
  for (let i = 0; i < values.length; i += 1) {
    if (typeof values[i] !== 'string') return false;
  }
  return true;
};

const validRawFamily = (raw: RawFamily): boolean =>
  typeof raw.id === 'string' &&
  (raw.transport === 'cookie' || raw.transport === 'json') &&
  typeof raw.currentTokenHash === 'string' &&
  raw.previousValid &&
  allStrings(raw.previousTokenHashes) &&
  raw.numbersValid;

const toRecord = (raw: RawFamily): FamilyRecord => ({
  id: raw.id,
  transport: raw.transport === 'json' ? 'json' : 'cookie',
  currentTokenHash: raw.currentTokenHash,
  previousTokenHashes: raw.previousTokenHashes,
  createdAt: raw.createdAt,
  absoluteExpiresAt: raw.absoluteExpiresAt,
  expiresAt: raw.expiresAt,
  lastUsedAt: raw.lastUsedAt,
});

const previousHashesForRow = (row: DbRow): string[] => {
  if (row.previousMode === 'malformed') return [];
  if (row.previousMode === 'object') return [];
  return row.previousStrings;
};

const rawFromRow = (row: DbRow): RawFamily => ({
  id: row.id,
  transport: row.transport,
  currentTokenHash: row.currentTokenHash,
  previousTokenHashes: previousHashesForRow(row),
  previousValid: true,
  numbersValid: row.numbersValid,
  createdAt: row.createdAt,
  absoluteExpiresAt: row.absoluteExpiresAt,
  expiresAt: row.expiresAt,
  lastUsedAt: row.lastUsedAt,
});

const decodeRows = (rows: DbRow[]): FamilyRecord[] => {
  const out: FamilyRecord[] = [];
  for (const row of rows) {
    const raw = rawFromRow(row);
    if (validRawFamily(raw)) out.push(toRecord(raw));
  }
  return out;
};

const filterLegacy = (rows: RawFamily[]): FamilyRecord[] => {
  const out: FamilyRecord[] = [];
  for (const raw of rows) {
    if (validRawFamily(raw)) out.push(toRecord(raw));
  }
  return out;
};

let scenario: StoreScenario | 'none' = 'none';
let lastOutcome: StoreOutcome = 'none';
let resultStatus: Status = 'ok';
let resultSecret: SecretId = FRESH_SECRET;
let resultFamilies: FamilyRecord[] = [];
let preexistingSecret: SecretId | null = null;
let preexistingFamilies: FamilyRecord[] = [];
let persistedSecret: SecretId | null = null;
let persistedFamilies: FamilyRecord[] = [];

const sameRecords = (a: FamilyRecord[], b: FamilyRecord[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left === undefined ||
      right === undefined ||
      left.id !== right.id ||
      left.transport !== right.transport ||
      left.currentTokenHash !== right.currentTokenHash ||
      left.previousTokenHashes.length !== right.previousTokenHashes.length ||
      left.createdAt !== right.createdAt ||
      left.absoluteExpiresAt !== right.absoluteExpiresAt ||
      left.expiresAt !== right.expiresAt ||
      left.lastUsedAt !== right.lastUsedAt
    ) {
      return false;
    }
    for (let j = 0; j < left.previousTokenHashes.length; j += 1) {
      if (left.previousTokenHashes[j] !== right.previousTokenHashes[j]) return false;
    }
  }
  return true;
};

const validRecordShape = (record: FamilyRecord): boolean =>
  typeof record.id === 'string' &&
  (record.transport === 'cookie' || record.transport === 'json') &&
  typeof record.currentTokenHash === 'string' &&
  allStrings(record.previousTokenHashes) &&
  typeof record.createdAt === 'number' &&
  typeof record.absoluteExpiresAt === 'number' &&
  typeof record.expiresAt === 'number' &&
  typeof record.lastUsedAt === 'number';

const allRecordsValid = (records: FamilyRecord[]): boolean => {
  if (!Array.isArray(records)) return false;
  for (const record of records) {
    if (!validRecordShape(record)) return false;
  }
  return true;
};

export const loadOrInit = (which: StoreScenario, saveOutcome: SaveOutcome) => {
  const data = scenarioData(which);
  scenario = which;
  const preFamilies = decodeRows(data.dbRows);
  preexistingSecret = data.dbConfig;
  preexistingFamilies = preFamilies;

  if (data.storage === 'none') {
    resultStatus = 'ok';
    resultSecret = FRESH_SECRET;
    resultFamilies = [];
    persistedSecret = null;
    persistedFamilies = [];
    lastOutcome = 'fresh_no_save';
    return;
  }

  if (data.dbConfig !== null && secretLength(data.dbConfig) >= 32) {
    resultStatus = 'ok';
    resultSecret = data.dbConfig;
    resultFamilies = preFamilies;
    persistedSecret = preexistingSecret;
    persistedFamilies = preexistingFamilies;
    lastOutcome = 'loaded_db';
    return;
  }

  const legacyEligible =
    data.storage === 'state_dir' &&
    data.legacyAttempted &&
    data.legacyParseOk &&
    data.legacyVersion === 1 &&
    secretLength(data.legacySecret) >= 32;
  if (legacyEligible) {
    const imported = filterLegacy(data.legacyFamilies);
    resultSecret = data.legacySecret;
    resultFamilies = imported;
    if (saveOutcome === 'rollback') {
      resultStatus = 'error';
      persistedSecret = preexistingSecret;
      persistedFamilies = preexistingFamilies;
      lastOutcome = 'save_failed';
      return;
    }
    resultStatus = 'ok';
    persistedSecret = resultSecret;
    persistedFamilies = imported;
    lastOutcome = 'legacy_imported';
    return;
  }

  resultSecret = FRESH_SECRET;
  resultFamilies = [];
  if (saveOutcome === 'rollback') {
    resultStatus = 'error';
    persistedSecret = preexistingSecret;
    persistedFamilies = preexistingFamilies;
    lastOutcome = 'save_failed';
    return;
  }
  resultStatus = 'ok';
  persistedSecret = FRESH_SECRET;
  persistedFamilies = [];
  lastOutcome = 'fresh_initialized';
};

const allTransportsValid = (records: FamilyRecord[]): boolean => {
  if (!Array.isArray(records)) return false;
  for (const record of records) {
    if (record.transport !== 'cookie' && record.transport !== 'json') return false;
  }
  return true;
};

export const successfulResultIsValid = () =>
  resultStatus !== 'ok' ||
  (secretLength(resultSecret) >= 32 && allRecordsValid(resultFamilies) && allTransportsValid(resultFamilies));

export const saveFailureLeavesStorageUnchanged = () =>
  lastOutcome !== 'save_failed' ||
  (resultStatus === 'error' &&
    persistedSecret === preexistingSecret &&
    sameRecords(persistedFamilies, preexistingFamilies));

export const successfulSavePersistsReturnedState = () =>
  (lastOutcome !== 'legacy_imported' && lastOutcome !== 'fresh_initialized') ||
  (resultStatus === 'ok' &&
    persistedSecret === resultSecret &&
    sameRecords(persistedFamilies, resultFamilies));

export const loadedDbDoesNotMutateStorage = () =>
  lastOutcome !== 'loaded_db' ||
  (resultStatus === 'ok' &&
    persistedSecret === preexistingSecret &&
    sameRecords(persistedFamilies, preexistingFamilies) &&
    resultSecret === preexistingSecret &&
    sameRecords(resultFamilies, preexistingFamilies));

export const noStorageNeverPersists = () =>
  lastOutcome !== 'fresh_no_save' ||
  (resultStatus === 'ok' &&
    resultSecret === FRESH_SECRET &&
    resultFamilies.length === 0 &&
    persistedSecret === null &&
    persistedFamilies.length === 0);

export const scenarioExpectations = () => {
  if (scenario === 'none') return lastOutcome === 'none';
  if (scenario === 'no_storage') {
    return lastOutcome === 'fresh_no_save' && resultSecret === FRESH_SECRET && resultFamilies.length === 0;
  }
  if (lastOutcome === 'save_failed') {
    return resultStatus === 'error';
  }
  if (scenario === 'db_valid_one_family') {
    if (lastOutcome !== 'loaded_db' || resultFamilies.length !== 1) return false;
    const row = resultFamilies[0];
    return (
      row !== undefined &&
      row.id === 'f-db' &&
      row.previousTokenHashes.length === 2 &&
      row.previousTokenHashes[0] === 'h1' &&
      row.previousTokenHashes[1] === 'h2'
    );
  }
  if (scenario === 'db_valid_ignores_legacy') {
    if (lastOutcome !== 'loaded_db' || resultFamilies.length !== 1) return false;
    const row = resultFamilies[0];
    return row !== undefined && row.id === 'f-db';
  }
  if (scenario === 'db_prev_malformed' || scenario === 'db_prev_nonarray') {
    if (lastOutcome !== 'loaded_db' || resultFamilies.length !== 1) return false;
    const row = resultFamilies[0];
    return row !== undefined && row.previousTokenHashes.length === 0;
  }
  if (scenario === 'db_prev_mixed') {
    if (lastOutcome !== 'loaded_db' || resultFamilies.length !== 1) return false;
    const row = resultFamilies[0];
    return row !== undefined && row.previousTokenHashes.length === 1 && row.previousTokenHashes[0] === 'ok';
  }
  if (scenario === 'db_invalid_transport_row' || scenario === 'db_invalid_numbers_row') {
    return lastOutcome === 'loaded_db' && resultFamilies.length === 0;
  }
  if (scenario === 'db_short_secret_legacy_valid') {
    if (resultFamilies.length !== 1) return false;
    const row = resultFamilies[0];
    return row !== undefined && row.id === 'f-legacy' && row.transport === 'cookie';
  }
  if (scenario === 'fresh_legacy_valid_filters_invalid') {
    if (resultFamilies.length !== 1) return false;
    const row = resultFamilies[0];
    return row !== undefined && row.id === 'f-ok' && row.previousTokenHashes.length === 2;
  }
  if (
    scenario === 'fresh_legacy_bad_version' ||
    scenario === 'fresh_legacy_short_secret' ||
    scenario === 'fresh_legacy_parse_error' ||
    scenario === 'fresh_no_legacy' ||
    scenario === 'injected_db_fresh'
  ) {
    return resultSecret === FRESH_SECRET && resultFamilies.length === 0;
  }
  return true;
};

export const legacyImportOnlyWhenConfigInvalid = () => {
  if (lastOutcome === 'legacy_imported') {
    return preexistingSecret === null || secretLength(preexistingSecret) < 32;
  }
  if (lastOutcome === 'loaded_db') {
    return preexistingSecret !== null && secretLength(preexistingSecret) >= 32;
  }
  return true;
};
