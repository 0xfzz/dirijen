/**
 * MODELED — mirrors `packages/runtime/src/store-migrate.ts`
 * (`migrateLegacyState`): import legacy `sessions.json` / `attention.json` /
 * `events.ndjson` into SQLite only when all three core tables are empty, filter
 * malformed entries, retain only the newest `retain` legacy log lines, and log
 * one info line when anything was imported. SQL/SQLite and file reading are
 * abstracted (see `store.test.ts` S5/S-ctx for the real IO path). Direct
 * import is blocked: `store-migrate.ts` imports `@dirijen/platform`, whose fs
 * module loads `node:readline` (unsupported by TLA-ts).
 *
 * State: `tableSessions`/`tableAttention`/`tableEvents` (0|1 rows present),
 * legacy inputs (`legacySessions`, `legacyAttention` valid 0|1,
 * `legacyLogValid` 0..2, `legacyLogMalformed` boolean), `importedSessions`/
 * `importedAttention`/`importedEvents` (0|1), `migrationInfoLogged`,
 * `lastOp` (`none|migrate`).
 * Bounds: table counts 0|1; legacy valid sessions/attention 0|1; legacy log
 * valid lines 0..2; `retain = 1` for the legacy ring; 9 scenario presets.
 * Properties: migration is a no-op when any core table is populated; on fresh
 * tables imports exactly the valid legacy sessions/attention and the newest
 * `min(validLog, retain)` events; malformed log lines never import; info is
 * logged iff something was imported; fresh completely empty legacy state stays
 * empty.
 * Exclusions: actual JSON decoding/validators, fs read/line streaming, SQL
 * transaction rollback/throw, search backfill, session recovery after load.
 */
import { TLA } from 'tla-ts';

type Bit = 0 | 1;
type Scenario =
  | 'fresh_empty'
  | 'fresh_sessions'
  | 'fresh_attention'
  | 'fresh_log_valid'
  | 'fresh_malformed_only'
  | 'fresh_all'
  | 'populated_sessions'
  | 'populated_attention'
  | 'populated_events';

let tableSessions: Bit = 0;
let tableAttention: Bit = 0;
let tableEvents: Bit = 0;
let legacySessions: Bit = 0;
let legacyAttention: Bit = 0;
let legacyLogValid: 0 | 1 | 2 = 0;
let legacyLogMalformed = false;
let importedSessions: Bit = 0;
let importedAttention: Bit = 0;
let importedEvents: Bit = 0;
let migrationInfoLogged = false;
let lastOp: 'none' | 'migrate' = 'none';

export const setScenario = (scenario: Scenario) => {
  lastOp = 'none';
  importedSessions = 0;
  importedAttention = 0;
  importedEvents = 0;
  migrationInfoLogged = false;
  tableSessions = 0;
  tableAttention = 0;
  tableEvents = 0;
  legacySessions = 0;
  legacyAttention = 0;
  legacyLogValid = 0;
  legacyLogMalformed = false;
  if (scenario === 'fresh_sessions') {
    legacySessions = 1;
  } else if (scenario === 'fresh_attention') {
    legacyAttention = 1;
  } else if (scenario === 'fresh_log_valid') {
    legacyLogValid = 2;
    legacyLogMalformed = true;
  } else if (scenario === 'fresh_malformed_only') {
    legacyLogMalformed = true;
  } else if (scenario === 'fresh_all') {
    legacySessions = 1;
    legacyAttention = 1;
    legacyLogValid = 1;
  } else if (scenario === 'populated_sessions') {
    tableSessions = 1;
    legacySessions = 1;
    legacyAttention = 1;
    legacyLogValid = 2;
  } else if (scenario === 'populated_attention') {
    tableAttention = 1;
    legacySessions = 1;
    legacyAttention = 1;
    legacyLogValid = 2;
  } else if (scenario === 'populated_events') {
    tableEvents = 1;
    legacySessions = 1;
    legacyAttention = 1;
    legacyLogValid = 2;
  }
};

export const migrate = () => {
  lastOp = 'migrate';
  importedSessions = 0;
  importedAttention = 0;
  importedEvents = 0;
  migrationInfoLogged = false;
  if (tableSessions !== 0 || tableAttention !== 0 || tableEvents !== 0) return;
  importedSessions = legacySessions;
  importedAttention = legacyAttention;
  importedEvents = legacyLogValid >= 1 ? 1 : 0;
  if (importedSessions === 0 && importedAttention === 0 && importedEvents === 0) return;
  tableSessions = importedSessions;
  tableAttention = importedAttention;
  tableEvents = importedEvents;
  migrationInfoLogged = true;
};

export const migrationOnlyIntoEmptyTables = TLA.always(
  (before: { tableSessions: Bit; tableAttention: Bit; tableEvents: Bit }) => {
    if (lastOp !== 'migrate') return true;
    const populated = before.tableSessions !== 0 || before.tableAttention !== 0 || before.tableEvents !== 0;
    if (!populated) return true;
    return (
      tableSessions === before.tableSessions &&
      tableAttention === before.tableAttention &&
      tableEvents === before.tableEvents &&
      importedSessions === 0 &&
      importedAttention === 0 &&
      importedEvents === 0 &&
      !migrationInfoLogged
    );
  },
);

export const migrationImportsExactlyValidLegacyWhenFresh = TLA.always(
  (before: {
    tableSessions: Bit;
    tableAttention: Bit;
    tableEvents: Bit;
    legacySessions: Bit;
    legacyAttention: Bit;
    legacyLogValid: 0 | 1 | 2;
    legacyLogMalformed: boolean;
  }) => {
    if (lastOp !== 'migrate') return true;
    const populated = before.tableSessions !== 0 || before.tableAttention !== 0 || before.tableEvents !== 0;
    if (populated) return true;
    const expectedEvents = before.legacyLogValid >= 1 ? 1 : 0;
    const anyImported = before.legacySessions === 1 || before.legacyAttention === 1 || expectedEvents === 1;
    if (importedSessions !== before.legacySessions) return false;
    if (importedAttention !== before.legacyAttention) return false;
    if (importedEvents !== expectedEvents) return false;
    if (migrationInfoLogged !== anyImported) return false;
    if (!anyImported) {
      return tableSessions === 0 && tableAttention === 0 && tableEvents === 0;
    }
    return (
      tableSessions === importedSessions &&
      tableAttention === importedAttention &&
      tableEvents === importedEvents
    );
  },
);

export const malformedLegacyLinesNeverImport = () =>
  !(legacyLogMalformed && legacyLogValid === 0 && importedEvents === 1);

export const migrationNeverZeroesPopulatedTables = () =>
  tableSessions >= importedSessions && tableAttention >= importedAttention && tableEvents >= importedEvents;
