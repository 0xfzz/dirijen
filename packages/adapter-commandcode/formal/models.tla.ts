/**
 * MODELED — mirrors the Command Code model catalog/model helpers:
 *   - `packages/adapter-commandcode/src/commandcode-models.ts`
 *     (`commandCodeModelCatalogRoot`, `parseCommandCodeCatalogNames`,
 *     catalog filtering/newest-first merge from `readCommandCodeCatalogNames`,
 *     `applyCommandCodeCatalogNames`, and the `withCommandCodeCatalogNames`
 *     wrapper branches);
 *   - the model/session surface helpers in
 *     `packages/adapter-commandcode/src/commandcode.ts`
 *     (`commandCodeSessionModelList`, `commandCodeSessionModelId`,
 *     `commandCodeSessionModelName`, `commandCodeSessionCurrentModel`,
 *     `parseCommandCodeModels`).
 * Both modules import `node:path`/`@dirijen/harness-kit`/`@dirijen/platform`,
 * whose transitive Node built-ins TLA-ts cannot load, so the rules are
 * replicated over fixed fixtures; catalog root segments and model list args
 * come from `src/descriptor.ts` and JSON parsing uses canonical protocol
 * `parseJson`.
 *
 * State: `scenario` selects one representative input branch.
 * Bounds: literal scenario enum; fixed literal catalog/model fixtures; no
 * arbitrary collection state.
 * No constraints or symmetry reductions.
 * Properties: catalog label/name/alias precedence and case-insensitive
 * application; newest-first first-seen-wins catalog merge with malformed/empty
 * file filtering; wrapper absent/empty/non-empty branches; model list
 * available/fallback/current/id/name precedence; CLI model table line filtering,
 * default marking and Docs cutoff; injected HOME/USERPROFILE root paths.
 * Exclusions: filesystem directory reads/writes and cache-file JSON errors
 * beyond the modeled fixtures, host `os.homedir()` fallback when HOME and
 * USERPROFILE are unset, equal-`fetchedAt` catalog ties (filesystem readdir
 * order is host-dependent), adapter callback/async plumbing in
 * `withCommandCodeCatalogNames` beyond its absent/empty/non-empty wrapper
 * branches.
 *
 * @covers packages/adapter-commandcode/src/commandcode-models.ts packages/adapter-commandcode/src/commandcode.ts packages/adapter-commandcode/src/descriptor.ts
 */
type Scenario =
  | 'catalog_label_precedence_aliases'
  | 'catalog_bare_data'
  | 'catalog_invalid_shapes'
  | 'catalog_duplicate_id_last_wins'
  | 'apply_case_insensitive'
  | 'apply_empty_inputs'
  | 'read_merge_newest_and_filters'
  | 'read_no_valid_files'
  | 'wrapper_absent_models'
  | 'wrapper_empty_listed'
  | 'wrapper_applies_catalog_names'
  | 'wrapper_empty_catalog_keeps_ids'
  | 'root_home'
  | 'root_userprofile_fallback'
  | 'session_list_prefers_available'
  | 'session_list_empty_available_wins'
  | 'session_list_config_fallback'
  | 'session_list_missing'
  | 'session_id_precedence'
  | 'session_name_parse'
  | 'session_current_prefers_models'
  | 'session_current_config_fallback'
  | 'session_current_missing'
  | 'cli_models_fixture'
  | 'cli_models_default_case_and_join'
  | 'cli_models_rejections'
  | 'cli_models_docs_break';

let scenario: Scenario = 'catalog_label_precedence_aliases';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- mirrored helpers --------------------------------------------------------

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const get = (root: unknown, ...path: Array<string | number>): unknown => {
  let cursor: unknown = root;
  for (const key of path) {
    if (cursor === null || cursor === undefined) return undefined;
    if (typeof key === 'number') {
      if (!Array.isArray(cursor)) return undefined;
      cursor = cursor[key];
    } else {
      if (typeof cursor !== 'object' || Array.isArray(cursor)) return undefined;
      cursor = (cursor as Record<string, unknown>)[key];
    }
  }
  return cursor;
};

const joinPosix = (...parts: Array<string>): string => {
  const raw: string[] = [];
  for (const part of parts) {
    if (part === '') continue;
    for (const piece of part.split('/')) raw.push(piece);
  }
  const out: string[] = [];
  for (const piece of raw) {
    if (piece === '' || piece === '.') continue;
    if (piece === '..') {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(piece);
  }
  const first = parts[0];
  const absolute = first?.startsWith('/');
  const joined = out.join('/');
  if (absolute) return `/${joined}`;
  return joined;
};

// harness-kit resolveHomeDir for the injected-env branch.
const resolveHomeDir = (env?: Record<string, string>): string | undefined => {
  if (!env) return undefined;
  const home = env['HOME'];
  if (home !== undefined && home.trim() !== '') return home;
  const userProfile = env['USERPROFILE'];
  if (userProfile !== undefined && userProfile.trim() !== '') return userProfile;
  return undefined;
};

// harness-kit resolveHomeDir + node:path.join on the modeled POSIX fixtures.
const catalogRoot = (env?: Record<string, string>): string | undefined => {
  const home = resolveHomeDir(env);
  if (home === undefined) return undefined;
  return joinPosix(home, '.commandcode', 'cache', 'model-catalog', 'v1');
};

interface NameEntry {
  key: string;
  name: string;
}

// Map<string,string>.set semantics: replacing a key keeps its insertion slot.
const putName = (entries: NameEntry[], key: string, name: string) => {
  let found = false;
  for (const entry of entries) {
    if (entry.key === key && entry !== undefined) {
      entry.name = name;
      found = true;
    }
  }
  if (!found) entries.push({ key, name });
};

const getName = (entries: NameEntry[], key: string): string | undefined => {
  for (const entry of entries) {
    if (entry.key === key) return entry.name;
  }
  return undefined;
};

// parseCommandCodeCatalogNames.
const parseCatalogNames = (raw: unknown): NameEntry[] => {
  const names: NameEntry[] = [];
  const file = obj(raw);
  if (!file) return names;
  const body = obj(file['body']) ?? file;
  const data = body['data'];
  if (!Array.isArray(data)) return names;
  for (const item of data) {
    const row = obj(item);
    if (!row) continue;
    const id = str(row['id']);
    const display = obj(row['display']);
    const name = str(display?.['label']) ?? str(display?.['name']) ?? str(row['name']);
    if (id === undefined || name === undefined) continue;
    putName(names, id.toLowerCase(), name);
    const aliases = row['aliases'];
    if (!Array.isArray(aliases)) continue;
    for (const alias of aliases) {
      const aliasId = str(alias);
      if (aliasId !== undefined && aliasId !== '') {
        putName(names, aliasId.toLowerCase(), name);
      }
    }
  }
  return names;
};

interface ModelRow {
  id: string;
  isDefault: boolean;
  name: string; // "" models an absent optional name
}

// applyCommandCodeCatalogNames.
const applyCatalogNames = (models: ModelRow[], names: NameEntry[]): ModelRow[] => {
  if (models.length === 0 || names.length === 0) return models;
  const out: ModelRow[] = [];
  for (const model of models) {
    const name = getName(names, model.id.toLowerCase());
    if (name === undefined) {
      out.push(model);
    } else {
      out.push({ id: model.id, isDefault: model.isDefault, name });
    }
  }
  return out;
};

interface WrappedModels {
  wrapped: boolean;
  models: ModelRow[];
}

// withCommandCodeCatalogNames without adapter callback plumbing: absent
// `models` returns the adapter unwrapped; present `models` wraps the listing
// and applies the catalog only when the listing is non-empty.
const wrapModelList = (hasModels: boolean, listed: ModelRow[], catalog: NameEntry[]): WrappedModels => {
  if (!hasModels) return { wrapped: false, models: [] };
  if (listed.length === 0) return { wrapped: true, models: [] };
  return { wrapped: true, models: applyCatalogNames(listed, catalog) };
};

interface CatalogFile {
  fileName: string;
  text: string;
}

interface ParsedCatalog {
  fetchedAt: number;
  names: NameEntry[];
}

const isCatalogFile = (name: string): boolean => name.startsWith('catalog-') && name.endsWith('.json');

// readCommandCodeCatalogNames without filesystem reads: file filtering,
// malformed-file tolerance, newest-first sort, first-seen-wins merge.
const readCatalogNames = (files: CatalogFile[]): NameEntry[] => {
  const catalogs: ParsedCatalog[] = [];
  for (const file of files) {
    if (!isCatalogFile(file.fileName)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(file.text);
    } catch {
      continue;
    }
    const names = parseCatalogNames(parsed);
    if (names.length === 0) continue;
    const fetchedAt = num(obj(parsed)?.['fetchedAt']) ?? 0;
    catalogs.push({ fetchedAt, names });
  }
  // Stable insertion sort by descending fetchedAt.
  for (let index = 1; index < catalogs.length; index += 1) {
    const current = catalogs[index];
    if (!current) continue;
    let slot = index;
    while (slot > 0) {
      const prior = catalogs[slot - 1];
      if (!prior || prior.fetchedAt >= current.fetchedAt) break;
      catalogs[slot] = prior;
      slot -= 1;
    }
    catalogs[slot] = current;
  }
  const merged: NameEntry[] = [];
  for (const catalog of catalogs) {
    for (const entry of catalog.names) {
      if (getName(merged, entry.key) === undefined) {
        putName(merged, entry.key, entry.name);
      }
    }
  }
  return merged;
};

// --- commandcode.ts model/session surface ------------------------------------

const modelConfigOption = (result: unknown): Record<string, unknown> | undefined => {
  const options = get(result, 'configOptions');
  if (!Array.isArray(options)) return undefined;
  for (const option of options) {
    const record = obj(option);
    if (record?.['id'] === 'model') return record;
  }
  return undefined;
};

const sessionModelList = (result: unknown): unknown[] | undefined => {
  const models = get(result, 'models', 'availableModels');
  if (Array.isArray(models)) return models;
  const options = get(modelConfigOption(result), 'options');
  return Array.isArray(options) ? options : undefined;
};

const sessionModelId = (element: unknown): string | undefined =>
  str(get(element, 'modelId')) ?? str(get(element, 'value'));

const sessionModelName = (element: unknown): string | undefined => str(get(element, 'name'));

const sessionCurrentModel = (result: unknown): string | undefined =>
  str(get(result, 'models', 'currentModelId')) ?? str(get(modelConfigOption(result), 'currentValue'));

interface ParsedModelRow {
  id: string;
  isDefault: boolean;
}

// parseCommandCodeModels.
const parseModelsStdout = (stdout: string): ParsedModelRow[] => {
  const models: ParsedModelRow[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    if (/^Docs:/i.test(line)) break;
    const cells = line.split(/\s{2,}/);
    if (cells.length < 2) continue;
    const id = cells[0]?.trim() ?? '';
    if (id === '' || /\s/.test(id) || id.endsWith(':')) continue;
    const description = cells.slice(1).join('  ').trim();
    const isDefault = /\(default\)/i.test(description);
    models.push({ id, isDefault });
  }
  return models;
};

// --- invariants --------------------------------------------------------------

export const catalogRulesHold = () => {
  if (scenario === 'catalog_label_precedence_aliases') {
    const names = parseCatalogNames({
      fetchedAt: 10,
      body: {
        data: [
          {
            id: 'acme/Model-One',
            name: 'Top Name',
            display: { label: 'Label One', name: 'Display One' },
            aliases: ['acme/alias-one', '', 7, 'ACME/Alias-Two'],
          },
          { id: 'acme/model-two', display: { name: 'Display Name' } },
          { id: 'acme/model-three', name: 'Top Three' },
          { id: 'acme/unnamed', display: {} },
          { display: { label: 'No Id' } },
        ],
      },
    });
    return (
      names.length === 5 &&
      getName(names, 'acme/model-one') === 'Label One' &&
      getName(names, 'acme/alias-one') === 'Label One' &&
      getName(names, 'acme/alias-two') === 'Label One' &&
      getName(names, 'acme/model-two') === 'Display Name' &&
      getName(names, 'acme/model-three') === 'Top Three'
    );
  }
  if (scenario === 'catalog_bare_data') {
    const names = parseCatalogNames({
      data: [{ id: 'acme/model-three', name: 'Model Three' }],
    });
    return names.length === 1 && getName(names, 'acme/model-three') === 'Model Three';
  }
  if (scenario === 'catalog_invalid_shapes') {
    const arrayRaw = parseCatalogNames([{ id: 'x', name: 'X' }]);
    const nullRaw = parseCatalogNames(null);
    const badData = parseCatalogNames({ body: { data: 'nope' } });
    return arrayRaw.length === 0 && nullRaw.length === 0 && badData.length === 0;
  }
  if (scenario === 'catalog_duplicate_id_last_wins') {
    const names = parseCatalogNames({
      data: [
        { id: 'acme/model', name: 'First' },
        { id: 'ACME/MODEL', name: 'Second' },
      ],
    });
    return names.length === 1 && getName(names, 'acme/model') === 'Second';
  }
  if (scenario === 'apply_case_insensitive') {
    const names = parseCatalogNames({
      data: [{ id: 'acme/model-one', name: 'Model One (latest)' }],
    });
    const applied = applyCatalogNames(
      [
        { id: 'ACME/Model-One', isDefault: true, name: '' },
        { id: 'acme/other', isDefault: false, name: '' },
      ],
      names,
    );
    return (
      applied.length === 2 &&
      applied[0]?.name === 'Model One (latest)' &&
      applied[0]?.isDefault === true &&
      applied[1]?.name === '' &&
      applied[1]?.isDefault === false
    );
  }
  if (scenario === 'apply_empty_inputs') {
    const names = parseCatalogNames({ data: [{ id: 'acme/model-one', name: 'One' }] });
    const noModels = applyCatalogNames([], names);
    const noNames = applyCatalogNames([{ id: 'acme/other', isDefault: false, name: '' }], []);
    return noModels.length === 0 && noNames.length === 1 && noNames[0]?.name === '';
  }
  if (scenario === 'read_merge_newest_and_filters') {
    const merged = readCatalogNames([
      { fileName: 'notes.json', text: '{"data":[{"id":"acme/model-one","name":"Ignored"}]}' },
      {
        fileName: 'catalog-older.json',
        text: JSON.stringify({
          fetchedAt: 1,
          body: { data: [{ id: 'acme/model-one', display: { label: 'Older Name' } }] },
        }),
      },
      { fileName: 'catalog-broken.json', text: '{not json' },
      {
        fileName: 'catalog-empty.json',
        text: JSON.stringify({ fetchedAt: 99, body: { data: [] } }),
      },
      {
        fileName: 'catalog-newer.json',
        text: JSON.stringify({
          fetchedAt: 2,
          body: {
            data: [
              { id: 'acme/model-one', display: { label: 'Newer Name' } },
              { id: 'acme/model-two', display: { label: 'Second Name' } },
            ],
          },
        }),
      },
    ]);
    return (
      merged.length === 2 &&
      getName(merged, 'acme/model-one') === 'Newer Name' &&
      getName(merged, 'acme/model-two') === 'Second Name'
    );
  }
  if (scenario === 'read_no_valid_files') {
    const merged = readCatalogNames([
      { fileName: 'catalog-broken.json', text: '{not json' },
      { fileName: 'catalog-empty.json', text: '{"data":"nope"}' },
      { fileName: 'other.jsonl', text: '{"data":[{"id":"a","name":"A"}]}' },
    ]);
    return merged.length === 0;
  }
  if (scenario === 'wrapper_absent_models') {
    const listed = wrapModelList(false, [{ id: 'acme/one', isDefault: false, name: '' }], []);
    return listed.wrapped === false && listed.models.length === 0;
  }
  if (scenario === 'wrapper_empty_listed') {
    const names = parseCatalogNames({ data: [{ id: 'acme/one', name: 'One' }] });
    const listed = wrapModelList(true, [], names);
    return listed.wrapped === true && listed.models.length === 0;
  }
  if (scenario === 'wrapper_applies_catalog_names') {
    const names = parseCatalogNames({ data: [{ id: 'acme/one', name: 'One' }] });
    const listed = wrapModelList(
      true,
      [
        { id: 'ACME/ONE', isDefault: true, name: '' },
        { id: 'acme/two', isDefault: false, name: '' },
      ],
      names,
    );
    return (
      listed.wrapped &&
      listed.models.length === 2 &&
      listed.models[0]?.name === 'One' &&
      listed.models[1]?.name === ''
    );
  }
  if (scenario === 'wrapper_empty_catalog_keeps_ids') {
    const listed = wrapModelList(true, [{ id: 'acme/one', isDefault: false, name: '' }], []);
    return (
      listed.wrapped &&
      listed.models.length === 1 &&
      listed.models[0]?.id === 'acme/one' &&
      listed.models[0]?.name === ''
    );
  }
  if (scenario === 'root_home') {
    return catalogRoot({ HOME: '/home/user' }) === '/home/user/.commandcode/cache/model-catalog/v1';
  }
  if (scenario === 'root_userprofile_fallback') {
    return (
      catalogRoot({ HOME: '   ', USERPROFILE: '/home/win' }) ===
      '/home/win/.commandcode/cache/model-catalog/v1'
    );
  }
  return true;
};

export const sessionModelRulesHold = () => {
  if (scenario === 'session_list_prefers_available') {
    const result = {
      models: { availableModels: [{ modelId: 'acme/model-one', name: 'Model One' }] },
      configOptions: [{ id: 'model', options: [{ value: 'acme/fallback', name: 'Fallback' }] }],
    };
    const list = sessionModelList(result);
    return (
      list !== undefined &&
      list.length === 1 &&
      sessionModelId(list[0]) === 'acme/model-one' &&
      sessionModelName(list[0]) === 'Model One'
    );
  }
  if (scenario === 'session_list_empty_available_wins') {
    const result = {
      models: { availableModels: [] },
      configOptions: [{ id: 'model', options: [{ value: 'acme/fallback' }] }],
    };
    const list = sessionModelList(result);
    return list !== undefined && list.length === 0;
  }
  if (scenario === 'session_list_config_fallback') {
    const result = {
      configOptions: [
        null,
        { id: 'effort', options: [{ value: 'high' }] },
        { id: 'model', options: [{ value: 'acme/config', name: 'Config Model' }] },
      ],
    };
    const list = sessionModelList(result);
    return (
      list !== undefined &&
      list.length === 1 &&
      sessionModelId(list[0]) === 'acme/config' &&
      sessionModelName(list[0]) === 'Config Model'
    );
  }
  if (scenario === 'session_list_missing') {
    return (
      sessionModelList({ configOptions: [{ id: 'model', options: 'nope' }] }) === undefined &&
      sessionModelList({ configOptions: 'nope' }) === undefined
    );
  }
  if (scenario === 'session_id_precedence') {
    return (
      sessionModelId({ modelId: 'acme/primary', value: 'acme/fallback' }) === 'acme/primary' &&
      sessionModelId({ modelId: '', value: 'acme/fallback' }) === 'acme/fallback' &&
      sessionModelId({ value: '' }) === undefined &&
      sessionModelId(null) === undefined
    );
  }
  if (scenario === 'session_name_parse') {
    return (
      sessionModelName({ name: 'Model One' }) === 'Model One' &&
      sessionModelName({ name: '' }) === undefined &&
      sessionModelName({ name: 7 }) === undefined
    );
  }
  if (scenario === 'session_current_prefers_models') {
    const result = {
      models: { currentModelId: 'acme/current' },
      configOptions: [{ id: 'model', currentValue: 'acme/config' }],
    };
    return sessionCurrentModel(result) === 'acme/current';
  }
  if (scenario === 'session_current_config_fallback') {
    const result = {
      models: { currentModelId: '' },
      configOptions: [
        { id: 'other', currentValue: 'acme/other' },
        { id: 'model', currentValue: 'acme/config' },
      ],
    };
    return sessionCurrentModel(result) === 'acme/config';
  }
  if (scenario === 'session_current_missing') {
    return (
      sessionCurrentModel({}) === undefined &&
      sessionCurrentModel({ models: { currentModelId: '' }, configOptions: [] }) === undefined
    );
  }
  return true;
};

export const cliModelRulesHold = () => {
  if (scenario === 'cli_models_fixture') {
    const parsed = parseModelsStdout(
      [
        'Available models  ·  115 models',
        '',
        'DeepSeek',
        '',
        'acme/first-model              synthetic description (default)',
        'acme/second-model            another synthetic model',
        '',
        'Sections without two  spaces are skipped',
        'Docs:  https://example.com/models',
        'trailing/headless-model      headless only note',
      ].join('\n'),
    );
    return (
      parsed.length === 2 &&
      parsed[0]?.id === 'acme/first-model' &&
      parsed[0]?.isDefault === true &&
      parsed[1]?.id === 'acme/second-model' &&
      parsed[1]?.isDefault === false
    );
  }
  if (scenario === 'cli_models_default_case_and_join') {
    const parsed = parseModelsStdout(
      'acme/model    first part  second part (DEFAULT)\r\nacme/plain    no flag\r\n',
    );
    return (
      parsed.length === 2 &&
      parsed[0]?.id === 'acme/model' &&
      parsed[0]?.isDefault === true &&
      parsed[1]?.id === 'acme/plain' &&
      parsed[1]?.isDefault === false
    );
  }
  if (scenario === 'cli_models_rejections') {
    const parsed = parseModelsStdout(
      ['onlyone', 'has space  desc', 'Group:  desc', 'tab\tid  desc', ''].join('\n'),
    );
    return parsed.length === 0;
  }
  if (scenario === 'cli_models_docs_break') {
    const parsed = parseModelsStdout(
      ['  docs: https://example.com', 'acme/after-docs    should not appear'].join('\n'),
    );
    return parsed.length === 0;
  }
  return true;
};
