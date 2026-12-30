/**
 * Queues a prompt behind a turn that never ends, then kills itself: a host that
 * dies with queued input. Usage: `bun queue-crash-child.ts <stateDir> <cwd>`.
 */
import { createDirijen } from '../../src/runtime.ts';
import { stallingAdapter } from './stalling-adapter.ts';

const [stateDir = '', cwd = ''] = process.argv.slice(2);
const dirijen = await createDirijen({ stateDir, adapters: [stallingAdapter()] });
const session = await dirijen.sessions.create({ adapterId: 'stalling', cwd, onNoAnswer: 'deny' });
await dirijen.sessions.prompt(session.id, 'running', { await: false });
void dirijen.sessions.prompt(session.id, 'queued before the crash', {
  onBusy: 'queue',
  clientRequestId: 'req-queued',
});
await new Promise((resolve) => setImmediate(resolve));
process.kill(process.pid, 'SIGKILL');
