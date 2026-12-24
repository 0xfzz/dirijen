/**
 * MODELED — mirrors `packages/acp/src/models.ts`
 * (`modelsFromHandshakeSpec`), which `define.ts` wires into
 * `models.fromHandshake`. The module imports `uniqueModels` through
 * `@dirijen/harness-kit`'s package root, whose barrel loads Node/platform
 * modules TLA-ts cannot load, so the pure rules are reproduced here.
 *
 * State: `scenario` selects one representative handshake/spec branch.
 * Bounds: literal scenario enum; fixed literal handshake fixtures.
 * No constraints or symmetry reductions.
 * Properties: an absent session spec returns `{ available: [] }` with no
 * current; a non-blank string current (tested with trim, returned untrimmed) is
 * preserved, while blank/non-string current is omitted; a non-array list yields
 * no models but keeps current; entries without a non-blank string id are
 * skipped; empty/non-string names are omitted while non-empty names are kept
 * verbatim; the entry whose id equals current is marked `default: true`;
 * duplicate ids keep the first occurrence (name and default flag).
 * Exclusions: host `uniqueModels` runtime import mechanics, live ACP handshake,
 * model switching (`handshake.tla.ts`), protocol Model type checks.
 *
 * @covers packages/acp/src/models.ts
 */
type Scenario =
  | 'no_spec'
  | 'current_trimmed_kept'
  | 'current_blank_omitted'
  | 'current_nonstring_omitted'
  | 'list_not_array_keeps_current'
  | 'list_absent_keeps_current'
  | 'invalid_ids_skipped'
  | 'names_trimmed_preserved'
  | 'names_missing_or_bad_omitted'
  | 'default_matches_current'
  | 'duplicate_ids_keep_first'
  | 'empty_list';

let scenario: Scenario = 'no_spec';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface ModelOut {
  id: string;
  name?: string;
  default?: boolean;
}
interface HandshakeOut {
  available: ModelOut[];
  current?: string;
}

interface SessionSpecLike {
  list?: (result: unknown) => unknown[] | undefined;
  id: (element: unknown) => string | undefined;
  name?: (element: unknown) => string | undefined;
  current?: (result: unknown) => string | undefined;
}

const uniqueModelsMirror = (models: ModelOut[]): ModelOut[] => {
  const seen = new Map<string, ModelOut>();
  for (const model of models) if (!seen.has(model.id)) seen.set(model.id, model);
  return [...seen.values()];
};

const fromHandshakeMirror = (spec: SessionSpecLike | undefined, result: unknown): HandshakeOut => {
  if (!spec) return { available: [] };
  const rawCurrent = spec.current?.(result);
  const current = typeof rawCurrent === 'string' && rawCurrent.trim() !== '' ? rawCurrent : undefined;
  const raw = spec.list?.(result);
  if (!Array.isArray(raw)) {
    return { available: [], ...(current !== undefined ? { current } : {}) };
  }
  const available: ModelOut[] = [];
  for (const element of raw) {
    const id = spec.id(element);
    if (typeof id !== 'string' || id.trim() === '') continue;
    const name = spec.name?.(element);
    available.push({
      id,
      ...(typeof name === 'string' && name !== '' ? { name } : {}),
      ...(id === current ? { default: true } : {}),
    });
  }
  return { available: uniqueModelsMirror(available), ...(current !== undefined ? { current } : {}) };
};

const entrySpec = (elements: unknown[], current?: string): SessionSpecLike => ({
  list: () => elements,
  id: (element) => (element as { id?: unknown })?.id as string | undefined,
  name: (element) => (element as { name?: unknown })?.name as string | undefined,
  ...(current === undefined ? {} : { current: () => current }),
});

export const modelsHandshakeRulesHold = () => {
  if (scenario === 'no_spec') {
    const out = fromHandshakeMirror(undefined, {});
    return out.available.length === 0 && out.current === undefined;
  }
  if (scenario === 'current_trimmed_kept') {
    const out = fromHandshakeMirror(
      {
        current: () => '  m1  ',
        id: () => undefined,
      },
      {},
    );
    return out.available.length === 0 && out.current === '  m1  ';
  }
  if (scenario === 'current_blank_omitted') {
    const out = fromHandshakeMirror(
      {
        current: () => '   ',
        id: () => undefined,
      },
      {},
    );
    return out.available.length === 0 && out.current === undefined && !('current' in out);
  }
  if (scenario === 'current_nonstring_omitted') {
    const out = fromHandshakeMirror(
      {
        current: () => 7 as unknown as string,
        id: () => undefined,
      },
      {},
    );
    return out.current === undefined;
  }
  if (scenario === 'list_not_array_keeps_current') {
    const out = fromHandshakeMirror(
      {
        list: () => ({ nope: true }) as unknown as unknown[],
        current: () => 'm1',
        id: () => undefined,
      },
      {},
    );
    return out.available.length === 0 && out.current === 'm1';
  }
  if (scenario === 'list_absent_keeps_current') {
    const out = fromHandshakeMirror({ current: () => 'm1', id: () => undefined }, {});
    return out.available.length === 0 && out.current === 'm1';
  }
  if (scenario === 'invalid_ids_skipped') {
    const out = fromHandshakeMirror(
      entrySpec([{ id: '' }, { id: '   ' }, { id: 4 }, { name: 'no id' }, { id: 'good' }]),
      {},
    );
    return out.available.length === 1 && out.available[0]?.id === 'good';
  }
  if (scenario === 'names_trimmed_preserved') {
    const out = fromHandshakeMirror(entrySpec([{ id: 'm1', name: '  Model One  ' }]), {});
    return out.available.length === 1 && out.available[0]?.name === '  Model One  ';
  }
  if (scenario === 'names_missing_or_bad_omitted') {
    const out = fromHandshakeMirror(
      entrySpec([{ id: 'm1', name: '' }, { id: 'm2', name: 5 }, { id: 'm3' }]),
      {},
    );
    return (
      out.available.length === 3 &&
      !('name' in (out.available[0] ?? {})) &&
      !('name' in (out.available[1] ?? {})) &&
      !('name' in (out.available[2] ?? {}))
    );
  }
  if (scenario === 'default_matches_current') {
    const out = fromHandshakeMirror(entrySpec([{ id: 'm1' }, { id: 'm2' }], 'm2'), {});
    return (
      out.current === 'm2' && out.available[0]?.default === undefined && out.available[1]?.default === true
    );
  }
  if (scenario === 'duplicate_ids_keep_first') {
    const out = fromHandshakeMirror(
      entrySpec(
        [
          { id: 'm1', name: 'First' },
          { id: 'm1', name: 'Second' },
        ],
        'm1',
      ),
      {},
    );
    return (
      out.available.length === 1 && out.available[0]?.name === 'First' && out.available[0]?.default === true
    );
  }
  const out = fromHandshakeMirror(entrySpec([]), {});
  return out.available.length === 0 && !('current' in out);
};
