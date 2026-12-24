/** Offline command and skill discovery from Command Code's documented locations. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listCommandCodeCommands } from '../src/commandcode-commands.ts';

test('project and user commands/skills are discovered with precedence and skill prefix', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-commandcode-commands-'));
  const home = join(root, 'home');
  const workspace = join(root, 'workspace');
  try {
    await mkdir(join(home, '.commandcode', 'commands'), { recursive: true });
    await mkdir(join(home, '.commandcode', 'skills', 'user-skill'), { recursive: true });
    await mkdir(join(workspace, '.commandcode', 'commands', 'ops'), { recursive: true });
    await mkdir(join(workspace, '.commandcode', 'skills', 'docs', 'code-review'), { recursive: true });
    await mkdir(join(workspace, '.agents', 'skills', 'helper'), { recursive: true });

    await writeFile(
      join(home, '.commandcode', 'commands', 'review.md'),
      '---\ndescription: user review command\n---\nbody\n',
      'utf8',
    );
    await writeFile(join(home, '.commandcode', 'commands', 'global.md'), 'User global command\n', 'utf8');
    await writeFile(
      join(workspace, '.commandcode', 'commands', 'review.md'),
      '---\ndescription: project review command\nargument-hint: "<path>"\n---\nbody\n',
      'utf8',
    );
    await writeFile(
      join(workspace, '.commandcode', 'commands', 'ops', 'deploy.md'),
      '---\ndescription: deploy ops\n---\n',
      'utf8',
    );
    await writeFile(
      join(workspace, '.commandcode', 'skills', 'docs', 'code-review', 'SKILL.md'),
      '---\nname: code-review\ndescription: Review code carefully\n---\ninstructions\n',
      'utf8',
    );
    await writeFile(
      join(workspace, '.agents', 'skills', 'helper', 'SKILL.md'),
      '---\nname: helper\ndescription: Helper skill\n---\n',
      'utf8',
    );
    await writeFile(
      join(home, '.commandcode', 'skills', 'user-skill', 'SKILL.md'),
      '---\nname: user-skill\ndescription: User skill\n---\n',
      'utf8',
    );

    const commands = await listCommandCodeCommands({ cwd: workspace, env: { HOME: home } });
    assert.deepEqual(
      commands.map((command) => command.name),
      ['review', 'ops:deploy', 'skill:code-review', 'skill:helper', 'global', 'skill:user-skill'],
    );
    const review = commands.find((command) => command.name === 'review');
    assert.equal(review?.description, 'project review command');
    assert.equal(review?.input?.hint, '<path>');
    assert.equal(commands.find((command) => command.name === 'global')?.description, 'User global command');
    assert.equal(
      commands.find((command) => command.name === 'skill:code-review')?.description,
      'Review code carefully',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('missing command and skill directories yield an empty catalogue', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-commandcode-empty-'));
  try {
    const commands = await listCommandCodeCommands({
      cwd: join(root, 'empty-workspace'),
      env: { HOME: join(root, 'empty-home') },
    });
    assert.deepEqual(commands, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
