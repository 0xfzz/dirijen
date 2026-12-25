/**
 * SQLite persistence for JWT signing keys and rotating refresh-token families,
 * including one-time migration from legacy `auth-state.json`.
 */

import { join } from 'node:path';
import { nodeFileSystem } from '@dirijen/platform/fs';
import * as v from 'valibot';
import { decodeRow, parseJsonValue } from '../state/row-decode.ts';
import { openWebDatabase, type WebDatabase } from '../state/sqlite-db.ts';
import { randomBase64Url } from './crypto.ts';

export type TokenDelivery = 'cookie' | 'json';

export interface RefreshFamilyRecord {
  readonly id: string;
  readonly transport: TokenDelivery;
  currentTokenHash: string;
  previousTokenHashes: string[];
  readonly createdAt: number;
  readonly absoluteExpiresAt: number;
  expiresAt: number;
  lastUsedAt: number;
}

export interface PersistedAuthState {
  version: 1;
  jwtSecret: string;
  families: RefreshFamilyRecord[];
}

const AuthConfigRowSchema = v.object({
  jwt_secret: v.string(),
});

const AuthFamilyRowSchema = v.object({
  id: v.string(),
  transport: v.picklist(['cookie', 'json']),
  current_token_hash: v.string(),
  previous_token_hashes_json: v.string(),
  created_at: v.number(),
  absolute_expires_at: v.number(),
  expires_at: v.number(),
  last_used_at: v.number(),
});

export function isValidFamilyRecord(item: unknown): item is RefreshFamilyRecord {
  if (typeof item !== 'object' || item === null) return false;
  const r = item as Record<string, unknown>;
  return (
    typeof r['id'] === 'string' &&
    (r['transport'] === 'cookie' || r['transport'] === 'json') &&
    typeof r['currentTokenHash'] === 'string' &&
    Array.isArray(r['previousTokenHashes']) &&
    r['previousTokenHashes'].every((entry) => typeof entry === 'string') &&
    typeof r['createdAt'] === 'number' &&
    typeof r['absoluteExpiresAt'] === 'number' &&
    typeof r['expiresAt'] === 'number' &&
    typeof r['lastUsedAt'] === 'number'
  );
}

export class AuthStatePersistence {
  private readonly stateDir: string | undefined;
  private readonly injectedDb: WebDatabase | undefined;
  private webDb: WebDatabase | null = null;

  constructor(stateDir?: string, injectedDb?: WebDatabase) {
    this.stateDir = stateDir;
    this.injectedDb = injectedDb;
  }

  private async ensureDb(): Promise<WebDatabase> {
    if (!this.webDb) {
      this.webDb = this.injectedDb ?? (await openWebDatabase(this.stateDir, true));
    }
    return this.webDb;
  }

  async loadOrInit(): Promise<PersistedAuthState> {
    if (!this.stateDir && !this.injectedDb) {
      return {
        version: 1,
        jwtSecret: randomBase64Url(32),
        families: [],
      };
    }

    const { db } = await this.ensureDb();
    const rawCfg = db.prepare('SELECT jwt_secret FROM auth_config WHERE id = 1').get();
    const cfg = rawCfg === undefined ? null : decodeRow(AuthConfigRowSchema, rawCfg);

    if (cfg?.ok === true && cfg.value.jwt_secret.length >= 32) {
      const rows = db.prepare('SELECT * FROM auth_families').all();
      const families: RefreshFamilyRecord[] = [];
      for (const rawRow of rows) {
        const decodedRow = decodeRow(AuthFamilyRowSchema, rawRow);
        if (!decodedRow.ok) {
          console.warn(`[auth-store] skipping malformed auth_families row: ${decodedRow.error}`);
          continue;
        }
        const row = decodedRow.value;
        let prevHashes: string[] = [];
        const parsed = parseJsonValue(row.previous_token_hashes_json);
        if (parsed.ok && Array.isArray(parsed.value)) {
          prevHashes = parsed.value.filter((x): x is string => typeof x === 'string');
        }
        const record: RefreshFamilyRecord = {
          id: row.id,
          transport: row.transport,
          currentTokenHash: row.current_token_hash,
          previousTokenHashes: prevHashes,
          createdAt: row.created_at,
          absoluteExpiresAt: row.absolute_expires_at,
          expiresAt: row.expires_at,
          lastUsedAt: row.last_used_at,
        };
        if (isValidFamilyRecord(record)) families.push(record);
      }
      return {
        version: 1,
        jwtSecret: cfg.value.jwt_secret,
        families,
      };
    }

    // One-time import from legacy `auth-state.json` when SQLite auth tables are fresh.
    if (this.stateDir) {
      try {
        const raw = await nodeFileSystem.readFile(join(this.stateDir, 'auth-state.json'), 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedAuthState>;
        if (
          parsed.version === 1 &&
          typeof parsed.jwtSecret === 'string' &&
          parsed.jwtSecret.length >= 32 &&
          Array.isArray(parsed.families)
        ) {
          const imported: PersistedAuthState = {
            version: 1,
            jwtSecret: parsed.jwtSecret,
            families: parsed.families.filter(isValidFamilyRecord),
          };
          await this.save(imported);
          return imported;
        }
      } catch {
        // No legacy auth state; initialize fresh keys.
      }
    }

    const initial: PersistedAuthState = {
      version: 1,
      jwtSecret: randomBase64Url(32),
      families: [],
    };
    await this.save(initial);
    return initial;
  }

  async save(state: PersistedAuthState): Promise<void> {
    if (!this.stateDir && !this.injectedDb) return;
    const { db } = await this.ensureDb();
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare('INSERT OR REPLACE INTO auth_config (id, jwt_secret, updated_at) VALUES (1, ?, ?)').run(
        state.jwtSecret,
        Date.now(),
      );
      db.prepare('DELETE FROM auth_families').run();
      const insertFamily = db.prepare(
        `INSERT INTO auth_families (
          id, transport, current_token_hash, previous_token_hashes_json,
          created_at, absolute_expires_at, expires_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const family of state.families) {
        insertFamily.run(
          family.id,
          family.transport,
          family.currentTokenHash,
          JSON.stringify(family.previousTokenHashes),
          family.createdAt,
          family.absoluteExpiresAt,
          family.expiresAt,
          family.lastUsedAt,
        );
      }
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.webDb && !this.injectedDb) {
      await this.webDb.close();
      this.webDb = null;
    }
  }
}
