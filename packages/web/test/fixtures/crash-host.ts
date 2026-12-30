/**
 * A real web host in its own process, so a test can kill it. Reports one JSON
 * line, `{ session, messages }`.
 *
 *   bun crash-host.ts run <root>                 start a turn, report once its tool call is logged, stay up
 *   bun crash-host.ts hang-on-close <root>       the same, with a shutdown that never finishes
 *   bun crash-host.ts recover <root> <session>   boot on the same state, report, close
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sleep } from '@dirijen/platform';
import { startServer } from '../../server.ts';
import { installShutdownHandlers, processShutdownPort } from '../../src/server/shutdown.ts';
import { demoSpec } from './spec.ts';

const [mode, root, existing] = process.argv.slice(2);
if (mode === undefined || root === undefined) throw new Error('usage: crash-host.ts <mode> <root>');

// Backstop for a test that dies without cleaning up; exiting also kills the harness tree.
setTimeout(() => process.exit(1), 120_000);

const spec = demoSpec({ id: 'crash' });
const agent = fileURLToPath(new URL('./crash-agent.mjs', import.meta.url));
const running = await startServer({
  port: 0,
  quiet: true,
  noAuth: true,
  cwd: root,
  homeDir: join(root, 'home'),
  stateDir: join(root, 'state'),
  pluginSources: [],
  wrappers: { adapters: [], adapterSpecs: [] },
  adapterSpecs: [
    { ...spec, launch: { ...spec.launch, argv: ['node', agent, '--pid-file', join(root, 'pids.json')] } },
  ],
});
const { sessions } = running.dirijen;

async function report(sessionId: string): Promise<void> {
  const snapshot = { session: await sessions.get(sessionId), messages: await sessions.messages(sessionId) };
  process.stdout.write(`${JSON.stringify(snapshot)}\n`);
}

if (mode === 'recover') {
  if (existing === undefined) throw new Error('recover needs a session id');
  await report(existing);
  await running.close();
  process.exit(0);
}

if (mode === 'hang-on-close') {
  installShutdownHandlers(
    ['SIGINT', 'SIGTERM'],
    processShutdownPort(() => new Promise<void>(() => {})),
  );
}

const session = await sessions.create({ adapterId: 'crash', cwd: root });
void sessions.prompt(session.id, 'go').catch(() => undefined);
const toolCallLogged = async (): Promise<boolean> =>
  (await sessions.messages(session.id)).some((message) =>
    message.blocks.some((block) => block.type === 'tool_call'),
  );
while (!(await toolCallLogged())) await sleep(10);
await report(session.id);
