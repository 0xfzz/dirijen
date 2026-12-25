import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatMcpToolName, isMcpToolName, parseMcpToolName } from '@dirijen/protocol';

test('MCP tool identifiers parse into dynamic server/tool labels', () => {
  assert.deepEqual(parseMcpToolName('mcp__acme_inventory__reserve_item'), {
    server: 'acme_inventory',
    tool: 'reserve_item',
  });
  assert.equal(formatMcpToolName('mcp__acme_inventory__reserve_item'), 'acme_inventory / reserve_item');
  assert.equal(formatMcpToolName('mcp__server__read__file'), 'server / read_file');
  assert.equal(formatMcpToolName('mcp:tracker:list_issues'), 'tracker / list_issues');
  assert.equal(isMcpToolName('MCP__Docs__search'), true);
  assert.equal(isMcpToolName('mcp__malformed'), true);
  assert.equal(formatMcpToolName('mcp__malformed'), undefined);
  assert.equal(isMcpToolName('bash'), false);
  assert.equal(formatMcpToolName('bash'), undefined);
});
