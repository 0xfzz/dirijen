/**
 * MODELED — mirrors the Pi model catalog formatting/resolution rules in
 * `packages/adapter-pi/src/pi-models.ts` (`formatModelRef`,
 * `resolveModelTarget`, and the `get_available_models` row filtering/projection
 * in `listPiModels`). The module imports `@dirijen/harness-kit` and `rpc.ts`
 * (Node process/stream built-ins), so the pure rules are replicated here.
 *
 * State: `scenario` selects one representative model ref/catalog/row-list input.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Properties: `formatModelRef` rejects non-records/missing or empty ids and
 * composes `provider/rawId` unless rawId already has `/`; optional provider/name/
 * contextWindow fields are included only when present/nonempty/positive-finite;
 * `resolveModelTarget` honors formatted catalog matches first (with provider),
 * splits at the first inner slash before raw-id fallback, resolves providerless
 * entries only via slash split, and returns null for unknown/empty/edge-slash
 * requests; row filtering skips invalid rows, projects id/name/contextWindow,
 * and dedupes by first id.
 * Exclusions: RPC `get_available_models` transport/process lifecycle, settings
 * UI model selection, model probing.
 *
 * @covers packages/adapter-pi/src/pi-models.ts
 */
type Scenario =
  | 'format_non_record_string'
  | 'format_non_record_array'
  | 'format_non_record_null'
  | 'format_missing_id'
  | 'format_empty_id'
  | 'format_nonstring_id'
  | 'format_bare_id'
  | 'format_provider_prefix'
  | 'format_provider_slash_id'
  | 'format_provider_empty'
  | 'format_name_nonempty'
  | 'format_name_empty_omitted'
  | 'format_context_positive'
  | 'format_context_zero'
  | 'format_context_negative'
  | 'format_context_nonnumber'
  | 'format_all_fields'
  | 'format_rawid_slash_provider_missing'
  | 'resolve_formatted_match'
  | 'resolve_formatted_with_slash_rawid'
  | 'resolve_provider_slash_split'
  | 'resolve_slash_first_only'
  | 'resolve_leading_slash_no_split'
  | 'resolve_trailing_slash_no_split'
  | 'resolve_single_slash_no_split'
  | 'resolve_empty_requested'
  | 'resolve_raw_catalog_fallback'
  | 'resolve_raw_catalog_first_match_wins'
  | 'resolve_formatted_first_match_only'
  | 'resolve_providerless_formatted_match_with_slash'
  | 'resolve_providerless_raw_match'
  | 'resolve_unknown_returns_null'
  | 'rows_raw_not_record'
  | 'rows_raw_models_not_array'
  | 'rows_filter_invalid_skipped'
  | 'rows_filter_metadata_projection'
  | 'rows_filter_zero_context_omitted'
  | 'rows_filter_dedupe_first_wins'
  | 'rows_filter_dedupe_across_provider';

let scenario: Scenario = 'format_all_fields';

export const chooseModelsScenario = (next: Scenario) => {
  scenario = next;
};

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasExactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
  const keys = Object.keys(value);
  if (keys.length !== expected.length) return false;
  for (const key of expected) {
    if (!Object.hasOwn(value, key)) return false;
  }
  return true;
};

interface PiModelRef {
  id: string;
  name?: string;
  provider?: string;
  rawId: string;
  contextWindow?: number;
}

const formatModelRefMirror = (raw: unknown): PiModelRef | null => {
  if (!isRecord(raw)) return null;
  const rawId = str(raw['id']);
  if (!rawId) return null;
  const provider = str(raw['provider']);
  const name = str(raw['name']);
  const contextWindow = num(raw['contextWindow']);
  const id = provider && !rawId.includes('/') ? `${provider}/${rawId}` : rawId;
  return {
    id,
    rawId,
    ...(provider ? { provider } : {}),
    ...(name ? { name } : {}),
    ...(contextWindow !== undefined && contextWindow > 0 ? { contextWindow } : {}),
  };
};

const resolveModelTargetMirror = (
  requested: string,
  catalog: readonly PiModelRef[],
): { provider: string; modelId: string } | null => {
  let byFormatted: PiModelRef | undefined;
  for (const candidate of catalog) {
    if (byFormatted === undefined && candidate.id === requested) byFormatted = candidate;
  }
  if (byFormatted?.provider) return { provider: byFormatted.provider, modelId: byFormatted.rawId };

  const slash = requested.indexOf('/');
  if (slash > 0 && slash < requested.length - 1) {
    return { provider: requested.slice(0, slash), modelId: requested.slice(slash + 1) };
  }

  let byRawId: PiModelRef | undefined;
  for (const candidate of catalog) {
    if (byRawId === undefined && candidate.rawId === requested) byRawId = candidate;
  }
  if (byRawId?.provider) return { provider: byRawId.provider, modelId: byRawId.rawId };
  return null;
};

const rowsFromRawMirror = (raw: unknown): unknown[] => {
  const data = isRecord(raw) ? raw : {};
  return Array.isArray(data['models']) ? data['models'] : [];
};

const filterRowsMirror = (rows: readonly unknown[]): Array<Record<string, unknown>> => {
  const models: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const ref = formatModelRefMirror(row);
    if (!ref) continue;
    models.push({
      id: ref.id,
      ...(ref.name ? { name: ref.name } : {}),
      ...(ref.contextWindow ? { contextWindow: ref.contextWindow } : {}),
    });
  }
  const seen: string[] = [];
  const unique: Array<Record<string, unknown>> = [];
  for (const model of models) {
    const id = model['id'] as string;
    if (!seen.includes(id)) {
      seen.push(id);
      unique.push(model);
    }
  }
  return unique;
};

const rawFor = (id: string): unknown => {
  if (id === 'format_non_record_string') return 'nope';
  if (id === 'format_non_record_array') return [{ id: 'model-1' }];
  if (id === 'format_non_record_null') return null;
  if (id === 'format_missing_id') return { provider: 'openai' };
  if (id === 'format_empty_id') return { id: '' };
  if (id === 'format_nonstring_id') return { id: 7 };
  if (id === 'format_bare_id') return { id: 'model-1' };
  if (id === 'format_provider_prefix') return { id: 'model-1', provider: 'openai' };
  if (id === 'format_provider_slash_id') return { id: 'org/model', provider: 'openai' };
  if (id === 'format_provider_empty') return { id: 'model-1', provider: '' };
  if (id === 'format_name_nonempty') return { id: 'model-1', name: 'Nice Model' };
  if (id === 'format_name_empty_omitted') return { id: 'model-1', name: '' };
  if (id === 'format_context_positive') return { id: 'model-1', contextWindow: 128000 };
  if (id === 'format_context_zero') return { id: 'model-1', contextWindow: 0 };
  if (id === 'format_context_negative') return { id: 'model-1', contextWindow: -5 };
  if (id === 'format_context_nonnumber') return { id: 'model-1', contextWindow: '128000' };
  if (id === 'format_rawid_slash_provider_missing') return { id: 'org/model' };
  return { id: 'claude', provider: 'anthropic', name: 'Claude', contextWindow: 200000 };
};

const catalogFor = (id: string): PiModelRef[] => {
  if (id === 'resolve_formatted_match') {
    return [{ id: 'openai/model-1', rawId: 'model-1', provider: 'openai' }];
  }
  if (id === 'resolve_formatted_with_slash_rawid') {
    return [{ id: 'org/model', rawId: 'org/model', provider: 'openai' }];
  }
  if (id === 'resolve_raw_catalog_fallback') {
    return [{ id: 'openai/model-1', rawId: 'model-1', provider: 'openai' }];
  }
  if (id === 'resolve_raw_catalog_first_match_wins') {
    return [
      { id: 'first/model', rawId: 'model', provider: 'first' },
      { id: 'second/model', rawId: 'model', provider: 'second' },
    ];
  }
  if (id === 'resolve_formatted_first_match_only') {
    return [
      { id: 'model', rawId: 'model' },
      { id: 'model', rawId: 'model', provider: 'second' },
    ];
  }
  if (id === 'resolve_providerless_formatted_match_with_slash') {
    return [{ id: 'org/model', rawId: 'org/model' }];
  }
  if (id === 'resolve_providerless_raw_match') {
    return [{ id: 'model-1', rawId: 'model-1' }];
  }
  return [];
};

const requestedFor = (id: string): string => {
  if (id === 'resolve_formatted_match') return 'openai/model-1';
  if (id === 'resolve_formatted_with_slash_rawid') return 'org/model';
  if (id === 'resolve_provider_slash_split') return 'anthropic/claude';
  if (id === 'resolve_slash_first_only') return 'a/b/c';
  if (id === 'resolve_leading_slash_no_split') return '/model';
  if (id === 'resolve_trailing_slash_no_split') return 'provider/';
  if (id === 'resolve_single_slash_no_split') return '/';
  if (id === 'resolve_empty_requested') return '';
  if (id === 'resolve_raw_catalog_fallback') return 'model-1';
  if (id === 'resolve_raw_catalog_first_match_wins') return 'model';
  if (id === 'resolve_formatted_first_match_only') return 'model';
  if (id === 'resolve_providerless_formatted_match_with_slash') return 'org/model';
  if (id === 'resolve_providerless_raw_match') return 'model-1';
  return 'unknown-model';
};

const isTarget = (
  target: { provider: string; modelId: string } | null,
  provider: string,
  modelId: string,
): boolean => target !== null && target.provider === provider && target.modelId === modelId;

const isRef = (
  ref: PiModelRef | null,
  id: string,
  rawId: string,
  expectedKeys: readonly string[],
  provider: string | undefined,
  name: string | undefined,
  contextWindow: number | undefined,
): boolean => {
  if (ref === null) return false;
  const record = ref as unknown as Record<string, unknown>;
  if (!hasExactKeys(record, expectedKeys)) return false;
  if (ref.id !== id || ref.rawId !== rawId) return false;
  if (provider !== undefined && ref.provider !== provider) return false;
  if (name !== undefined && ref.name !== name) return false;
  if (contextWindow !== undefined && ref.contextWindow !== contextWindow) return false;
  return true;
};

export const modelsRulesHold = () => {
  if (scenario.startsWith('format_')) {
    const ref = formatModelRefMirror(rawFor(scenario));
    if (
      scenario === 'format_non_record_string' ||
      scenario === 'format_non_record_array' ||
      scenario === 'format_non_record_null' ||
      scenario === 'format_missing_id' ||
      scenario === 'format_empty_id' ||
      scenario === 'format_nonstring_id'
    ) {
      return ref === null;
    }
    if (scenario === 'format_bare_id') {
      return isRef(ref, 'model-1', 'model-1', ['id', 'rawId'], undefined, undefined, undefined);
    }
    if (scenario === 'format_provider_prefix') {
      return isRef(
        ref,
        'openai/model-1',
        'model-1',
        ['id', 'rawId', 'provider'],
        'openai',
        undefined,
        undefined,
      );
    }
    if (scenario === 'format_provider_slash_id') {
      return isRef(
        ref,
        'org/model',
        'org/model',
        ['id', 'rawId', 'provider'],
        'openai',
        undefined,
        undefined,
      );
    }
    if (scenario === 'format_provider_empty') {
      return isRef(ref, 'model-1', 'model-1', ['id', 'rawId'], undefined, undefined, undefined);
    }
    if (scenario === 'format_name_nonempty') {
      return isRef(ref, 'model-1', 'model-1', ['id', 'rawId', 'name'], undefined, 'Nice Model', undefined);
    }
    if (scenario === 'format_name_empty_omitted') {
      return isRef(ref, 'model-1', 'model-1', ['id', 'rawId'], undefined, undefined, undefined);
    }
    if (scenario === 'format_context_positive') {
      return isRef(ref, 'model-1', 'model-1', ['id', 'rawId', 'contextWindow'], undefined, undefined, 128000);
    }
    if (
      scenario === 'format_context_zero' ||
      scenario === 'format_context_negative' ||
      scenario === 'format_context_nonnumber'
    ) {
      return isRef(ref, 'model-1', 'model-1', ['id', 'rawId'], undefined, undefined, undefined);
    }
    if (scenario === 'format_all_fields') {
      return isRef(
        ref,
        'anthropic/claude',
        'claude',
        ['id', 'rawId', 'provider', 'name', 'contextWindow'],
        'anthropic',
        'Claude',
        200000,
      );
    }
    return isRef(ref, 'org/model', 'org/model', ['id', 'rawId'], undefined, undefined, undefined);
  }

  if (scenario.startsWith('resolve_')) {
    const target = resolveModelTargetMirror(requestedFor(scenario), catalogFor(scenario));
    if (scenario === 'resolve_formatted_match') return isTarget(target, 'openai', 'model-1');
    if (scenario === 'resolve_formatted_with_slash_rawid') {
      return isTarget(target, 'openai', 'org/model');
    }
    if (scenario === 'resolve_provider_slash_split') {
      return isTarget(target, 'anthropic', 'claude');
    }
    if (scenario === 'resolve_slash_first_only') return isTarget(target, 'a', 'b/c');
    if (
      scenario === 'resolve_leading_slash_no_split' ||
      scenario === 'resolve_trailing_slash_no_split' ||
      scenario === 'resolve_single_slash_no_split' ||
      scenario === 'resolve_empty_requested' ||
      scenario === 'resolve_providerless_raw_match' ||
      scenario === 'resolve_unknown_returns_null'
    ) {
      return target === null;
    }
    if (scenario === 'resolve_raw_catalog_fallback') {
      return isTarget(target, 'openai', 'model-1');
    }
    if (scenario === 'resolve_raw_catalog_first_match_wins') {
      return isTarget(target, 'first', 'model');
    }
    if (scenario === 'resolve_formatted_first_match_only') return target === null;
    return isTarget(target, 'org', 'model');
  }

  if (scenario === 'rows_raw_not_record') {
    return rowsFromRawMirror('nope').length === 0;
  }
  if (scenario === 'rows_raw_models_not_array') {
    return rowsFromRawMirror({ models: 'nope' }).length === 0;
  }
  if (scenario === 'rows_filter_invalid_skipped') {
    const rows = filterRowsMirror(['bad', { id: '' }, { id: 'm', provider: 'p' }, { provider: 'x' }]);
    if (rows.length !== 1 || rows[0] === undefined) return false;
    return hasExactKeys(rows[0], ['id']) && rows[0]['id'] === 'p/m';
  }
  if (scenario === 'rows_filter_metadata_projection') {
    const rows = filterRowsMirror([{ id: 'm', provider: 'p', name: 'Model', contextWindow: 128000 }]);
    if (rows.length !== 1 || rows[0] === undefined) return false;
    return (
      hasExactKeys(rows[0], ['id', 'name', 'contextWindow']) &&
      rows[0]['id'] === 'p/m' &&
      rows[0]['name'] === 'Model' &&
      rows[0]['contextWindow'] === 128000
    );
  }
  if (scenario === 'rows_filter_zero_context_omitted') {
    const rows = filterRowsMirror([{ id: 'm', contextWindow: 0 }]);
    if (rows.length !== 1 || rows[0] === undefined) return false;
    return hasExactKeys(rows[0], ['id']) && rows[0]['id'] === 'm';
  }
  if (scenario === 'rows_filter_dedupe_first_wins') {
    const rows = filterRowsMirror([
      { id: 'm', name: 'First' },
      { id: 'm', name: 'Second' },
      { id: 'n', name: 'N' },
    ]);
    return (
      rows.length === 2 &&
      rows[0]?.['id'] === 'm' &&
      rows[0]?.['name'] === 'First' &&
      rows[1]?.['id'] === 'n' &&
      rows[1]?.['name'] === 'N'
    );
  }
  const rows = filterRowsMirror([
    { id: 'm', provider: 'p', name: 'P' },
    { id: 'm', provider: 'q', name: 'Q' },
  ]);
  return (
    rows.length === 2 &&
    rows[0]?.['id'] === 'p/m' &&
    rows[0]?.['name'] === 'P' &&
    rows[1]?.['id'] === 'q/m' &&
    rows[1]?.['name'] === 'Q'
  );
};
