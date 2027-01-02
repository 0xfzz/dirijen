import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  type AgentToolJsonSchema,
  createAgentToolRegistry,
  validateAgentToolArgs,
  validateAgentToolSchema,
} from '../src/server/agent-tools.ts';
import { fcParams } from './setup-fc.ts';

test('property: schema/arg validation never throws and unsupported keywords always fail closed', async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), fc.jsonValue(), (schema, args) => {
      const schemaCheck = validateAgentToolSchema(schema);
      assert.equal(typeof schemaCheck.ok, 'boolean');
      assert.ok(Array.isArray(schemaCheck.issues));
      const first = validateAgentToolArgs(schema, args);
      assert.equal(typeof first.ok, 'boolean');
      assert.ok(Array.isArray(first.errors));
      const second = validateAgentToolArgs(schema, args);
      assert.deepEqual(second, first, 'validation is deterministic');
      if (!schemaCheck.ok) assert.equal(first.ok, false);
    }),
    fcParams,
  );

  const unsupported = ['$ref', 'oneOf', 'anyOf', 'allOf', 'not', 'pattern', 'format', 'if', 'then', 'else'];
  await fc.assert(
    fc.property(fc.constantFrom(...unsupported), fc.jsonValue(), (keyword, value) => {
      const schema = { type: 'object', [keyword]: value };
      const check = validateAgentToolSchema(schema);
      assert.equal(check.ok, false);
      assert.ok(check.issues.some((issue) => issue.includes(keyword)));
      assert.equal(validateAgentToolArgs(schema, {}).ok, false);
    }),
    fcParams,
  );
});

type StringSpec = {
  readonly kind: 'string';
  readonly minLength: number;
  readonly maxLength: number;
  readonly value: string;
  readonly invalid: unknown;
};
type IntegerSpec = {
  readonly kind: 'integer';
  readonly minimum: number;
  readonly maximum: number;
  readonly value: number;
  readonly invalid: unknown;
};
type NumberSpec = {
  readonly kind: 'number';
  readonly minimum: number;
  readonly maximum: number;
  readonly value: number;
  readonly invalid: unknown;
};
type BooleanSpec = {
  readonly kind: 'boolean';
  readonly value: boolean;
  readonly invalid: unknown;
};
type EnumSpec = {
  readonly kind: 'enum';
  readonly allowed: readonly string[];
  readonly value: string;
  readonly invalid: unknown;
};
type ArraySpec = {
  readonly kind: 'array';
  readonly minItems: number;
  readonly maxItems: number;
  readonly value: readonly string[];
  readonly invalid: unknown;
};

type PropSpec = StringSpec | IntegerSpec | NumberSpec | BooleanSpec | EnumSpec | ArraySpec;

const stringSpecArb: fc.Arbitrary<StringSpec> = fc
  .record({ minLength: fc.integer({ min: 0, max: 2 }), extra: fc.integer({ min: 1, max: 3 }) })
  .map(({ minLength, extra }) => {
    const maxLength = minLength + extra;
    return {
      kind: 'string',
      minLength,
      maxLength,
      value: 'x'.repeat(minLength + 1),
      invalid: 42,
    };
  });

const integerSpecArb: fc.Arbitrary<IntegerSpec> = fc
  .record({ minimum: fc.integer({ min: -2, max: 2 }), extra: fc.integer({ min: 1, max: 4 }) })
  .map(({ minimum, extra }) => ({
    kind: 'integer',
    minimum,
    maximum: minimum + extra,
    value: minimum + 1,
    invalid: 'not-a-number',
  }));

const numberSpecArb: fc.Arbitrary<NumberSpec> = fc
  .record({ minimum: fc.integer({ min: -2, max: 1 }), extra: fc.integer({ min: 1, max: 3 }) })
  .map(({ minimum, extra }) => ({
    kind: 'number',
    minimum,
    maximum: minimum + extra + 0.5,
    value: minimum + 0.25,
    invalid: true,
  }));

const booleanSpecArb: fc.Arbitrary<BooleanSpec> = fc.boolean().map((value) => ({
  kind: 'boolean',
  value,
  invalid: 'not-a-boolean',
}));

const enumSpecArb: fc.Arbitrary<EnumSpec> = fc
  .uniqueArray(fc.constantFrom('a', 'b', 'c'), { minLength: 1, maxLength: 3 })
  .map((allowed) => ({
    kind: 'enum',
    allowed,
    value: allowed[0] ?? 'a',
    invalid: 'z',
  }));

const arraySpecArb: fc.Arbitrary<ArraySpec> = fc
  .record({ minItems: fc.integer({ min: 0, max: 1 }), extra: fc.integer({ min: 1, max: 2 }) })
  .map(({ minItems, extra }) => ({
    kind: 'array',
    minItems,
    maxItems: minItems + extra,
    value: Array.from({ length: minItems + 1 }, () => 'a'),
    invalid: 'not-an-array',
  }));

const propSpecArb: fc.Arbitrary<PropSpec> = fc.oneof(
  stringSpecArb,
  integerSpecArb,
  numberSpecArb,
  booleanSpecArb,
  enumSpecArb,
  arraySpecArb,
);

const schemaForSpec = (spec: PropSpec): AgentToolJsonSchema => {
  if (spec.kind === 'string') {
    return { type: 'string', minLength: spec.minLength, maxLength: spec.maxLength };
  }
  if (spec.kind === 'integer') {
    return { type: 'integer', minimum: spec.minimum, maximum: spec.maximum };
  }
  if (spec.kind === 'number') {
    return { type: 'number', minimum: spec.minimum, maximum: spec.maximum };
  }
  if (spec.kind === 'boolean') return { type: 'boolean' };
  if (spec.kind === 'enum') return { type: 'string', enum: [...spec.allowed] };
  return {
    type: 'array',
    items: { type: 'string', enum: ['a', 'b'] },
    minItems: spec.minItems,
    maxItems: spec.maxItems,
  };
};

test('property: generated valid schemas accept generated valid objects and reject mutations', async () => {
  await fc.assert(
    fc.property(fc.array(propSpecArb, { minLength: 1, maxLength: 4 }), (specs) => {
      const names = specs.map((_, index) => `p${index}`);
      const schema = {
        type: 'object' as const,
        properties: Object.fromEntries(specs.map((spec, index) => [names[index], schemaForSpec(spec)])),
        required: names,
        additionalProperties: false,
      };
      assert.equal(validateAgentToolSchema(schema).ok, true);
      const valid = Object.fromEntries(specs.map((spec, index) => [names[index], spec.value]));
      assert.equal(validateAgentToolArgs(schema, valid).ok, true);

      // Every required property is actually required.
      for (const name of names) {
        const missing: Record<string, unknown> = { ...valid };
        delete missing[name];
        const result = validateAgentToolArgs(schema, missing);
        assert.equal(result.ok, false, `missing ${name} must fail`);
        assert.ok(result.errors.some((error) => error.includes(name)));
      }

      // Every property rejects a wrong-typed / out-of-enum value.
      for (let index = 0; index < specs.length; index += 1) {
        const spec = specs[index];
        const name = names[index];
        if (spec === undefined || name === undefined) continue;
        const wrong = { ...valid, [name]: spec.invalid };
        assert.equal(
          validateAgentToolArgs(schema, wrong).ok,
          false,
          `wrong value for ${name} (${spec.kind}) must fail`,
        );
      }

      // additionalProperties: false rejects unknown keys.
      assert.equal(validateAgentToolArgs(schema, { ...valid, extra: true }).ok, false);
    }),
    fcParams,
  );
});

type PluginId = 'alpha' | 'beta';
type ToolName = 'a' | 'b' | 'c';

type RegistryOp =
  | { readonly kind: 'begin'; readonly plugin: PluginId }
  | { readonly kind: 'end'; readonly plugin: PluginId }
  | {
      readonly kind: 'register';
      readonly plugin: PluginId;
      readonly tool: ToolName;
      readonly timeoutMs: number;
    }
  | { readonly kind: 'guide'; readonly plugin: PluginId }
  | { readonly kind: 'dispose'; readonly pick: number }
  | { readonly kind: 'snapshot' };

const registryOpArb: fc.Arbitrary<RegistryOp> = fc.oneof(
  fc.record({ kind: fc.constant('begin' as const), plugin: fc.constantFrom<PluginId>('alpha', 'beta') }),
  fc.record({ kind: fc.constant('end' as const), plugin: fc.constantFrom<PluginId>('alpha', 'beta') }),
  fc.record({
    kind: fc.constant('register' as const),
    plugin: fc.constantFrom<PluginId>('alpha', 'beta'),
    tool: fc.constantFrom<ToolName>('a', 'b', 'c'),
    timeoutMs: fc.integer({ min: 1, max: 1000 }),
  }),
  fc.record({ kind: fc.constant('guide' as const), plugin: fc.constantFrom<PluginId>('alpha', 'beta') }),
  fc.record({ kind: fc.constant('dispose' as const), pick: fc.integer({ min: 0, max: 1000 }) }),
  fc.record({ kind: fc.constant('snapshot' as const) }),
);

interface OracleGeneration {
  generation: number;
  active: boolean;
  /** tool name -> binding id */
  tools: Map<string, number>;
  guideBinding: number | null;
}

interface Binding {
  readonly id: number;
  readonly plugin: PluginId;
  readonly kind: 'tool' | 'guide';
  readonly name: string | undefined;
  readonly generation: number;
  disposed: boolean;
  readonly dispose: () => void;
}

const sortedOracleSnapshot = (oracle: Map<PluginId, OracleGeneration>) =>
  [...oracle.entries()]
    .filter(([, state]) => state.active)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([pluginId, state]) => ({
      pluginId,
      generation: state.generation,
      tools: [...state.tools.keys()].sort(),
      hasGuide: state.guideBinding !== null,
    }));

test('property: registry matches an independent generation/disposal oracle and snapshots stay immutable', async () => {
  await fc.assert(
    fc.property(fc.array(registryOpArb, { maxLength: 35 }), (ops) => {
      const registry = createAgentToolRegistry();
      const oracle = new Map<PluginId, OracleGeneration>();
      const bindings: Binding[] = [];
      let bindingSeq = 0;

      const getOracle = (plugin: PluginId): OracleGeneration | undefined => oracle.get(plugin);

      const assertRegistryMatchesOracle = (): void => {
        for (const plugin of ['alpha', 'beta'] as const) {
          const state = getOracle(plugin);
          const expectedGen = state?.active ? state.generation : undefined;
          assert.equal(registry.currentGeneration(plugin), expectedGen);
          if (state !== undefined) {
            assert.equal(registry.isGenerationActive(plugin, state.generation), state.active);
            if (state.generation > 1) {
              assert.equal(registry.isGenerationActive(plugin, state.generation - 1), false);
            }
          }
          const snapshot = registry.snapshotPlugin(plugin);
          if (state === undefined || !state.active) {
            assert.equal(snapshot, undefined);
          } else {
            assert.ok(snapshot);
            assert.equal(snapshot.generation, state.generation);
            assert.deepEqual(
              snapshot.tools.map((tool) => tool.name),
              [...state.tools.keys()].sort(),
            );
            assert.equal(snapshot.guide !== null, state.guideBinding !== null);
            for (const tool of snapshot.tools) {
              assert.equal(tool.id, `${plugin}.${tool.name}`);
              assert.equal(registry.getTool(plugin, tool.name)?.id, tool.id);
              assert.equal(registry.getToolByCanonicalId(tool.id)?.name, tool.name);
            }
          }
          for (const name of ['a', 'b', 'c']) {
            const expected = state?.active === true && state.tools.has(name);
            assert.equal(registry.getTool(plugin, name) !== undefined, expected);
          }
          assert.equal(
            registry.getGuide(plugin) !== undefined,
            state?.active === true && state.guideBinding !== null,
          );
        }

        const registrySnapshot = registry.snapshot();
        assert.deepEqual(
          registrySnapshot.map((entry) => ({
            pluginId: entry.pluginId,
            generation: entry.generation,
            tools: entry.tools.map((tool) => tool.name),
            hasGuide: entry.guide !== null,
          })),
          sortedOracleSnapshot(oracle),
        );
        const ids = registrySnapshot.flatMap((entry) => entry.tools.map((tool) => tool.id));
        assert.equal(new Set(ids).size, ids.length, 'canonical tool ids are unique');
        for (const id of ids) {
          assert.match(id, /^[a-z0-9][a-z0-9-]*\.[a-z][a-z0-9_-]*$/);
        }
      };

      for (const op of ops) {
        const frozenBefore = registry.snapshot();
        const beforeText = JSON.stringify(frozenBefore);

        if (op.kind === 'begin') {
          const nextGen = (getOracle(op.plugin)?.generation ?? 0) + 1;
          assert.equal(registry.beginGeneration(op.plugin), nextGen);
          oracle.set(op.plugin, {
            generation: nextGen,
            active: true,
            tools: new Map<string, number>(),
            guideBinding: null,
          });
        } else if (op.kind === 'end') {
          registry.endGeneration(op.plugin);
          const state = getOracle(op.plugin);
          if (state !== undefined) {
            state.active = false;
            state.tools.clear();
            state.guideBinding = null;
          }
        } else if (op.kind === 'register') {
          const state = getOracle(op.plugin);
          const shouldSucceed = state?.active === true && !state.tools.has(op.tool);
          let dispose: (() => void) | undefined;
          try {
            dispose = registry.registerTool(
              op.plugin,
              state?.generation ?? 1,
              {
                name: op.tool,
                description: `${op.plugin} ${op.tool}`,
                inputSchema: { type: 'object', additionalProperties: false },
                timeoutMs: op.timeoutMs,
              },
              () => op.tool,
            );
            assert.equal(shouldSucceed, true, 'unexpected registration success');
          } catch {
            assert.equal(shouldSucceed, false, 'unexpected registration failure');
          }
          if (shouldSucceed && dispose !== undefined && state !== undefined) {
            bindingSeq += 1;
            const binding: Binding = {
              id: bindingSeq,
              plugin: op.plugin,
              kind: 'tool',
              name: op.tool,
              generation: state.generation,
              disposed: false,
              dispose,
            };
            bindings.push(binding);
            state.tools.set(op.tool, binding.id);
          }
        } else if (op.kind === 'guide') {
          const state = getOracle(op.plugin);
          const shouldSucceed = state?.active === true && state.guideBinding === null;
          let dispose: (() => void) | undefined;
          try {
            dispose = registry.registerGuide(op.plugin, state?.generation ?? 1, `# ${op.plugin} guide`, {
              summary: 'test guide',
            });
            assert.equal(shouldSucceed, true, 'unexpected guide success');
          } catch {
            assert.equal(shouldSucceed, false, 'unexpected guide failure');
          }
          if (shouldSucceed && dispose !== undefined && state !== undefined) {
            bindingSeq += 1;
            const binding: Binding = {
              id: bindingSeq,
              plugin: op.plugin,
              kind: 'guide',
              name: undefined,
              generation: state.generation,
              disposed: false,
              dispose,
            };
            bindings.push(binding);
            state.guideBinding = binding.id;
          }
        } else if (op.kind === 'dispose' && bindings.length > 0) {
          const binding = bindings[op.pick % bindings.length];
          if (binding !== undefined) {
            binding.dispose();
            binding.dispose();
            if (!binding.disposed) {
              binding.disposed = true;
              const state = getOracle(binding.plugin);
              if (state?.active === true && state.generation === binding.generation) {
                if (binding.kind === 'tool' && binding.name !== undefined) {
                  if (state.tools.get(binding.name) === binding.id) state.tools.delete(binding.name);
                } else if (binding.kind === 'guide' && state.guideBinding === binding.id) {
                  state.guideBinding = null;
                }
              }
            }
          }
        }

        // Existing snapshots must never be mutated by later registry operations.
        assert.equal(JSON.stringify(frozenBefore), beforeText);
        assertRegistryMatchesOracle();
      }
    }),
    fcParams,
  );
});
