import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCommandCodeProcessAlive } from '../src/commandcode.ts';
import { listCommandCodeCommands } from '../src/commandcode-commands.ts';
import { readCommandCodeHistory } from '../src/commandcode-history.ts';
import { readCommandCodeCatalogNames } from '../src/commandcode-models.ts';
import { findCommandCodeSessionFile, listCommandCodeSessions } from '../src/commandcode-sessions.ts';
import { createFakeCtx } from './fake-ctx.ts';

const HOME = '/fake/home';
const CWD = '/fake/workspace';

test('commandcode sessions/history/commands/catalog use the injected AdapterCtx filesystem', async () => {
  const transcript = [
    JSON.stringify({
      type: 'session',
      version: 3,
      id: 's-one',
      timestamp: '2026-01-01T00:00:00.000Z',
      cwd: CWD,
    }),
    JSON.stringify({
      type: 'message',
      id: 'u1',
      parentId: null,
      timestamp: '2026-01-01T00:00:01.000Z',
      message: { role: 'user', content: 'hello' },
    }),
  ].join('\n');
  const ctx = createFakeCtx({
    homeDir: HOME,
    env: { HOME },
    files: {
      [`${HOME}/.commandcode/projects/p1/s-one.jsonl`]: transcript,
      [`${HOME}/.commandcode/projects/p1/s-one.meta.json`]: JSON.stringify({ title: 'Fake Chat' }),
      [`${CWD}/.commandcode/commands/review.md`]: '---\ndescription: review command\n---\n',
      [`${CWD}/.commandcode/skills/doc/SKILL.md`]: '---\nname: doc\ndescription: Docs\n---\n',
      [`${HOME}/.commandcode/cache/model-catalog/v1/catalog-1.json`]: JSON.stringify({
        fetchedAt: 5,
        body: { data: [{ id: 'acme/model', display: { label: 'Acme Model' } }] },
      }),
    },
  });

  const sessions = await listCommandCodeSessions({ cwd: CWD, ctx });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.nativeId, 's-one');
  assert.equal(sessions[0]?.title, 'Fake Chat');
  assert.equal(
    await findCommandCodeSessionFile('s-one', { cwd: CWD, ctx }),
    `${HOME}/.commandcode/projects/p1/s-one.jsonl`,
  );

  const history = await readCommandCodeHistory({ nativeId: 's-one', cwd: CWD, ctx });
  assert.equal(history.messages.length, 1);
  assert.equal(history.messages[0]?.role, 'user');

  const commands = await listCommandCodeCommands({ cwd: CWD, ctx });
  assert.deepEqual(
    commands.map((command) => command.name),
    ['review', 'skill:doc'],
  );

  const names = await readCommandCodeCatalogNames({ HOME }, ctx);
  assert.equal(names.get('acme/model'), 'Acme Model');
});

test('isCommandCodeProcessAlive delegates to injected ctx.process.isAlive', () => {
  const seen: number[] = [];
  const base = createFakeCtx({ homeDir: HOME, env: { HOME } });
  const ctx = {
    ...base,
    process: {
      ...base.process,
      isAlive: (pid: number) => {
        seen.push(pid);
        return pid === 4242;
      },
    },
  };
  assert.equal(isCommandCodeProcessAlive(4242, ctx), true);
  assert.equal(isCommandCodeProcessAlive(9999, ctx), false);
  assert.deepEqual(seen, [4242, 9999]);
});
