/**
 * demo — the whole loop, through the PUBLIC API only.
 *
 *   node examples/demo.ts
 *   node examples/demo.ts --attention    # show the attention round-trip
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDirijen } from '@dirijen/runtime';
import { fakeAdapter } from '../test/helpers.ts';

const wantAttention = process.argv.includes('--attention');
const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-demo-'));
const banner = (title: string): void =>
  console.log(`\n── ${title} ${'─'.repeat(Math.max(0, 60 - title.length))}`);

const dirijen = await createDirijen({ adapters: [fakeAdapter({ perm: wantAttention })], stateDir });

try {
  banner('1. Installed adapters (probed on demand)');
  const info = await dirijen.adapters.get('fake');
  console.log(`   id=${info.id}  tier=${info.tier}  probe=${JSON.stringify(info.probe)}`);

  banner('2. Start a session and prompt it');
  const session = await dirijen.sessions.create({
    adapterId: 'fake',
    cwd: process.cwd(),
    onNoAnswer: 'deny',
  });

  if (wantAttention) {
    void (async () => {
      for await (const item of dirijen.events.subscribe({ sessionId: session.id })) {
        if (item.stream === 'agent' && item.event.type === 'permission.request') {
          const req = item.event.request;
          console.log(`   [attention] ${req.kind}: ${req.title} — ${req.detail ?? ''}`);
          const [firstOption] = req.options ?? [];
          if (firstOption) {
            await dirijen.attention.answer(session.id, req.id, req.generation, {
              type: 'selected',
              optionId: firstOption.id,
            });
          }
          break;
        }
      }
    })();
  }

  const turn = await dirijen.sessions.prompt(session.id, 'Hello Dirijen', {
    interactive: wantAttention,
  });

  banner('3. Transcript');
  const messages = await dirijen.sessions.messages(session.id);
  for (const message of messages) {
    const parts = message.blocks
      .map((block) => {
        switch (block.type) {
          case 'text':
            return block.text;
          case 'tool_call':
            return `[tool ${block.name}: ${block.status}]`;
          case 'attention':
            return `[attention ${block.kind}${block.outcome ? ` → ${block.outcome.type}` : ''}]`;
          case 'usage':
            return `[usage in=${block.inputTokens ?? '?'} out=${block.outputTokens ?? '?'}]`;
          default:
            return `[${block.type}]`;
        }
      })
      .join(' ');
    console.log(`   ${message.role.padEnd(9)} ${parts}`);
  }

  banner('4. What a consumer sees');
  console.log(`   turn        ${turn.id}  stopReason=${turn.stopReason}`);
  console.log(`   nativeId    ${(await dirijen.sessions.get(session.id)).nativeId}`);
  console.log(
    `   events      ${(await dirijen.events.agentHistory({ sessionId: session.id })).length} agent events`,
  );
  console.log(`\n   (no server was started — core opens no listeners)`);
} finally {
  await dirijen.close();
  await rm(stateDir, { recursive: true, force: true });
}
