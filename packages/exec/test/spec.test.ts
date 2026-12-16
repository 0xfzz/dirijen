import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AdapterInvalidError } from '@dirijen/protocol/adapter';
import { capabilitiesFor, validateSpec } from '../src/index.ts';

test('capabilities — a spec cannot declare what it cannot deliver', () => {
  const launchOnly = { argv: ['x'], prompt: { flag: '--prompt' } };

  const lying = capabilitiesFor(
    {
      capabilities: { mcp: true, images: true, fork: true, commands: true },
      launch: launchOnly,
    },
    { selectModel: false },
  );

  assert.equal(lying.mcp, false, 'no mcpConfig means no MCP, whatever the declaration says');
  assert.equal(lying.images, false, 'no attach flag means no attachments');
  assert.equal(lying.fork, false, 'no fork flag means no fork');
  assert.equal(lying.commands, false, 'no commands hook means no catalogue');
  assert.equal(lying.streaming, true);

  const honest = capabilitiesFor(
    {
      launch: {
        ...launchOnly,
        mcpConfig: { flag: '--mcp-config' },
        attach: { flag: '--image' },
        fork: { flag: '--fork-session' },
      },
    },
    { selectModel: true },
  );
  assert.equal(honest.mcp, true);
  assert.equal(honest.images, true);
  assert.equal(honest.fork, true);
  assert.equal(honest.selectModel, true);
});

test('C11 — an adapter that cannot ask must declare what happens with no answer', () => {
  assert.throws(
    () => validateSpec({ id: 'bad', attention: { structured: false } }),
    (error: unknown) => error instanceof AdapterInvalidError && /onNoAnswer/.test(String(error)),
  );
  assert.doesNotThrow(() => validateSpec({ id: 'ok', attention: { structured: false, onNoAnswer: 'deny' } }));
});
