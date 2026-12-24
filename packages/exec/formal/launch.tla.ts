/**
 * DIRECT — exercises `packages/exec/src/adapters/common/launch.ts`
 * (`buildLaunch`, `mcpServerConfig`, `attachmentPaths`).
 *
 * State: `preset` selects launch options/mode.
 * Bounds: 4 launch presets; fixed spec flags; fixed attachment and MCP cases.
 * No constraints or symmetry reductions.
 * Exclusions: staged temp files, process I/O, CLI flag validation beyond launch builder.
 */
import { attachmentPaths, buildLaunch, mcpServerConfig } from '../src/adapters/common/launch.ts';

type Preset = 'minimal' | 'fork_and_resume' | 'stdin_turn' | 'stdin_session';

let preset: Preset = 'minimal';

export const choosePreset = (next: Preset) => {
  preset = next;
};

const spec = {
  launch: {
    argv: ['tool'],
    model: { flag: '--model' },
    fork: { flag: '--fork' },
    resume: { flag: '--resume' },
    prompt: { via: 'stdin' as const },
    interactive: ['--interactive'],
  },
  control: {},
};

const launch = () => {
  if (preset === 'fork_and_resume') {
    return buildLaunch(
      spec,
      { sessionId: 's1', cwd: '/workspace', prompt: 'hello', fork: 'f1', resume: 'r1' },
      {},
      'turn',
    );
  }
  if (preset === 'stdin_turn') {
    return buildLaunch(
      spec,
      { sessionId: 's1', cwd: '/workspace', prompt: 'hello', model: 'm1' },
      {},
      'turn',
    );
  }
  if (preset === 'stdin_session') {
    return buildLaunch(spec, { sessionId: 's1', cwd: '/workspace', model: 'm1' }, {}, 'session');
  }
  return buildLaunch(spec, { sessionId: 's1', cwd: '/workspace', prompt: 'hello' }, {}, 'turn');
};

export const forkWinsOverResume = () => {
  if (preset !== 'fork_and_resume') return true;
  const result = launch();
  const argv = result.argv.join(' ');
  return argv.includes('--fork f1') && !argv.includes('--resume');
};

export const stdinPromptAndSessionMode = () => {
  const result = launch();
  if (preset === 'stdin_turn') {
    return result.stdin === 'hello\n' && !result.keepStdinOpen && !result.argv.includes('--interactive');
  }
  if (preset === 'stdin_session') {
    return result.stdin === undefined && result.keepStdinOpen && result.argv.includes('--interactive');
  }
  return true;
};

export const modelFlagIsPresentWhenConfigured = () => {
  if (preset !== 'stdin_turn' && preset !== 'stdin_session') return true;
  const result = launch();
  return result.argv.includes('--model') && result.argv.includes('m1');
};

export const mcpProtoNameIsOwnProperty = () => {
  const config = mcpServerConfig([
    { name: '__proto__', transport: 'stdio', command: 'example', args: [], env: [] },
    { name: 'plain', transport: 'http', url: 'http://example.com' },
  ]);
  return (
    Object.hasOwn(config, '__proto__') &&
    Object.hasOwn(config, 'plain') &&
    Object.getPrototypeOf(config) === Object.prototype
  );
};

export const attachmentPathsAcceptPlainPathsAndRejectData = () => {
  const paths = attachmentPaths([
    { uri: '/workspace/a.png', mediaType: 'image/png' },
    { uri: 'relative/b.png', mediaType: 'image/png' },
  ]);
  if (paths[0] !== '/workspace/a.png' || paths[1] !== 'relative/b.png') return false;
  try {
    attachmentPaths([{ uri: 'data:image/png;base64,AAAA', mediaType: 'image/png' }]);
    return false;
  } catch {
    return true;
  }
};
