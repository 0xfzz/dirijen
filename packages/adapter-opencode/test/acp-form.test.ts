/**
 * opencode's form ask — its `question` tool over ACP.
 *
 * Replayed from a real capture (`fixtures/acp-opencode-form.ndjson`, `opencode
 * 2.4.3`): the harness sends `elicitation/create` with a JSON-Schema form and
 * BLOCKS on the reply. Without the capability announced it cancels the tool and
 * tells the model to guess, which is the failed "question" block that started this.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { opencodeAcpSpec } from '../src/opencode-acp.ts';

const FIXTURE = new URL('./fixtures/acp-opencode-form.ndjson', import.meta.url).pathname;

interface Captured {
  dir: 'c2a' | 'a2c';
  frame: { method?: string; params?: Record<string, unknown> };
}

const captured: Captured[] = readFileSync(FIXTURE, 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line) as Captured);

const ask = captured.find((entry) => entry.frame.method === 'elicitation/create')?.frame.params;
assert.ok(ask, 'the fixture carries the form request');

const elicitations = opencodeAcpSpec.elicitations;
assert.ok(elicitations, 'the spec serves a form channel');

interface FormSchema {
  properties?: Record<
    string,
    { type?: string; title?: string; description?: string; enum?: string[]; oneOf?: unknown[] }
  >;
  required?: string[];
}

const draft = elicitations.ask(ask);
assert.ok(draft, 'the captured request maps onto a draft');

function schemaOf(value: unknown): FormSchema {
  const schema = value as { properties?: FormSchema['properties']; required?: string[] };
  return {
    ...(schema.properties === undefined ? {} : { properties: schema.properties }),
    ...(schema.required === undefined ? {} : { required: schema.required }),
  };
}

test('the form capability is announced, or opencode would never ask', () => {
  assert.deepEqual(elicitations.capabilities, { form: {} });
  // The kind the client renders must be one the adapter claims, or its submit is gated off.
  assert.ok(opencodeAcpSpec.attention?.kinds?.includes('form'));
});

test('the captured ask becomes a blocking form with the agent’s fields', () => {
  assert.equal(draft.kind, 'form');
  assert.equal(draft.title, 'Questions');
  assert.equal(draft.behaviour, 'blocking', 'the harness waits for the values');
  assert.equal(draft.canDefer, false);

  const schema = schemaOf(draft.schema);
  assert.deepEqual(schema.required, []);
  assert.deepEqual(Object.keys(schema.properties ?? {}).sort(), ['q0', 'q0_custom']);
});

test('a oneOf choice field is readable by the client, and keeps its wording', () => {
  const choice = schemaOf(draft.schema).properties?.['q0'];
  // The harness writes choices as `[{ const, title }]`; the client selects from `enum`.
  assert.deepEqual(choice?.enum, ['red', 'green', 'blue']);
  assert.equal(choice?.title, 'Preferred color');
  assert.equal(choice?.description, 'Which color do you prefer?');
});

test('the free-text field survives untouched, so "other" is still answerable', () => {
  const custom = schemaOf(draft.schema).properties?.['q0_custom'];
  assert.equal(custom?.type, 'string');
  assert.equal(custom?.enum, undefined, 'free text must not become a choice');
});

test('a partial choice conversion leaves the field as the agent wrote it', () => {
  // A form whose arms are not all `{ const }` would lose choices if converted, so
  // the mapper declines: a field with no options is better than one missing some.
  const messy = elicitations.ask({
    mode: 'form',
    message: 'Pick',
    requestedSchema: {
      type: 'object',
      properties: {
        size: { type: 'string', oneOf: [{ const: 's' }, { type: 'string', minLength: 3 }] },
      },
    },
  });
  const field = schemaOf(messy?.schema).properties?.['size'];
  assert.equal(field?.enum, undefined);
  assert.equal(field?.oneOf?.length, 2);
});

test('a payload that is not a form is declined, so the agent is answered cancel', () => {
  assert.equal(elicitations.ask({ mode: 'url', url: 'https://example.com' }), null);
  assert.equal(elicitations.ask(null), null);
});
