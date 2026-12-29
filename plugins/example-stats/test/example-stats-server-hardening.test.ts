import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import type {
  PluginScopedDb,
  PluginServerContext,
  SqlDatabase,
} from '@dirijen/web-sdk/server';
import { createServerHookPipeline } from '@dirijen/web-sdk/server';
import serverModule, { onLoad, onStart, onStop } from '../src/server.ts';
import { PLUGIN_ID } from '../src/shared.ts';

describe('example-stats server activation', () => {
  test('documented onLoad migration and onStart prompt hook are active', async () => {
    const database = new Database(':memory:');
    const sqlDatabase: SqlDatabase = {
      prepare: (sql) => database.prepare(sql),
      exec: (sql) => {
        database.exec(sql);
      },
      close: () => database.close(),
    };
    const hooks = createServerHookPipeline();
    const versions: number[] = [];
    const scopedDb = {
      migrate(version, run) {
        versions.push(version);
        // Exercise the real migration SQL through the structural SDK port.
        run(sqlDatabase);
        return true;
      },
      appliedMigrations: () => versions,
    } as PluginScopedDb;
    const context = { scopedDb, hooks } as PluginServerContext;

    try {
      expect(serverModule).toEqual({ onLoad, onStart, onStop });
      await serverModule.onLoad?.(context);
      await serverModule.onStart?.(context);

      expect(versions).toEqual([1]);
      const row = database.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'example_stats'").get();
      expect(row).toEqual({ name: 'example_stats' });
      expect(hooks.handlers('session.beforePrompt')).toEqual([`${PLUGIN_ID}:beforePrompt`]);

      const payload = { sessionId: 'fixture-session', text: 'Preserve this prompt' };
      expect(await hooks.run('session.beforePrompt', payload)).toBe(payload);

      // The module documents host-owned teardown; onStop remains a no-op.
      serverModule.onStop?.();
      expect(hooks.handlers('session.beforePrompt')).toEqual([`${PLUGIN_ID}:beforePrompt`]);
    } finally {
      database.close();
    }
  });
});
