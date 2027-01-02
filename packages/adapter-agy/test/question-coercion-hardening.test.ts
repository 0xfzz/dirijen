import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { questionFromUpdate } from '../src/agy-events-pure.ts';

function update(options: readonly unknown[]) {
  return {
    sessionUpdate: 'tool_call',
    name: 'ask_question',
    args: { questions: [{ id: 'chosen', question: 'Select an option', options }] },
  };
}

test('primitive options preserve labels and stable index-qualified selected ids', () => {
  const options = ['SQLite', 42, false, 7n];
  const first = questionFromUpdate(update(options));
  const second = questionFromUpdate(update(options));
  assert.deepEqual(first, second);
  assert.deepEqual(
    first?.questions?.[0]?.options?.map(({ id, label }) => ({ id, label })),
    [
      { id: '1:SQLite', label: 'SQLite' },
      { id: '2:42', label: '42' },
      { id: '3:false', label: 'false' },
      { id: '4:7', label: '7' },
    ],
  );
});

test('canonical object options preserve primitive ids and deterministic fallbacks', () => {
  const draft = questionFromUpdate(
    update([
      { label: 'Alpha', value: 'a' },
      { label: 'Beta' },
      { label: { invalid: true }, value: { invalid: true } },
      { value: 0 },
      { label: 'Boolean', value: false },
    ]),
  );
  assert.deepEqual(
    draft?.questions?.[0]?.options?.map(({ id, label }) => ({ id, label })),
    [
      { id: 'a', label: 'Alpha' },
      { id: '2:Beta', label: 'Beta' },
      { id: '3:Option 3', label: 'Option 3' },
      { id: '0', label: '0' },
      { id: 'false', label: 'Boolean' },
    ],
  );
});

test('object-valued fields are not defensively coerced into labels or selected ids', () => {
  let coercions = 0;
  const hostile = {
    id: { invalid: true },
    label: { invalid: true },
    value: { invalid: true },
    toString() {
      coercions += 1;
      return 'injected';
    },
    valueOf() {
      coercions += 1;
      return 'injected';
    },
  };
  const withValid = questionFromUpdate(update(['Choose this', hostile]));
  assert.deepEqual(
    withValid?.questions?.[0]?.options?.map(({ id }) => id),
    ['1:Choose this', '2:Option 2'],
  );
  assert.equal(coercions, 0);

  const first = questionFromUpdate(update([hostile, null, undefined, () => 'not a primitive']));
  const second = questionFromUpdate(update([hostile, null, undefined, () => 'not a primitive']));
  assert.deepEqual(first, second);
  assert.deepEqual(
    first?.questions?.[0]?.options?.map(({ id, label }) => ({ id, label })),
    [{ id: '1:Option 1', label: 'Option 1' }],
  );
  assert.equal(coercions, 0);
});

test('property: generated primitive options retain their own stable ids and labels', async () => {
  const primitives = fc.constantFrom('SQLite', 'Postgres', '', 0, -7, 4.5, true, false, null, undefined);
  await fc.assert(
    fc.property(fc.array(primitives, { maxLength: 12 }), (rawOptions) => {
      const draft = questionFromUpdate(update(rawOptions));
      const expected = rawOptions.flatMap((option, index) => {
        if (option === null || !['string', 'number', 'boolean'].includes(typeof option)) return [];
        return [{ id: `${index + 1}:${String(option)}`, label: String(option) }];
      });
      const options = draft?.questions?.[0]?.options ?? [];
      assert.equal(options.length, expected.length);
      expected.forEach((choice, index) => {
        assert.equal(options[index]?.id, choice.id);
        assert.equal(options[index]?.label, choice.label);
      });
    }),
  );
});
