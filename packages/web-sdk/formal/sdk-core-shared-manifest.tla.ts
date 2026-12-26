/**
 * DIRECT — exercises `packages/web-sdk/src/shared/primitives.ts`
 * (`clamp`, `formatIdentifierLabel`, `isRecord`, `fnv1a32`, `fnv1a32Hex`),
 * `packages/web-sdk/src/shared/http-error.ts`
 * (`HttpError` fields/name/inheritance), and `packages/web-sdk/src/adapters/manifest.ts`
 * (`validateAdapterManifest`, `isAdapterManifest`, `defineDirijenAdapterManifest`,
 * `ADAPTER_SOURCE_RANK`).
 *
 * State: `lastCase` selects one of 25 fixture scenarios; `caseHolds` records
 * the evaluated result.
 * Bounds: fixed literal fixtures and manifest objects.
 * Properties: clamp bounds/non-finite fallback, identifier label title-casing,
 * record guard, HttpError field/name preservation, manifest identity helper,
 * discovery rank ordering (cli < workspace < user === npm < plugin < builtin),
 * valid adapter manifest acceptance, non-object/field/path/icon/settingsSchema
 * rejection with every problem reported, and the shared plugin manifest
 * vocabulary accepts non-privileged `agent:tools` while rejecting unknown
 * capabilities.
 * Exclusions: `sleep` timer behavior (TLA-ts models cannot keep pending timers;
 * the export is a thin re-export of `@dirijen/platform/sleep`), manifest file
 * discovery/I/O, adapter hot-loading.
 */
import type { AdapterSource } from '@dirijen/protocol';
import { CONTRACT_VERSION } from '@dirijen/protocol';
import {
  ADAPTER_SOURCE_RANK,
  defineDirijenAdapterManifest,
  isAdapterManifest,
  validateAdapterManifest,
} from '../src/adapters/manifest.ts';
import { PLUGIN_CAPABILITIES, validatePluginManifest } from '../src/plugins/manifest.ts';
import { grantedCapabilities } from '../src/plugins/trust.ts';
import { HttpError } from '../src/shared/http-error.ts';
import { clamp, fnv1a32, fnv1a32Hex, formatIdentifierLabel, isRecord } from '../src/shared/primitives.ts';

type CaseId =
  | 'clamp_bounds'
  | 'clamp_nonfinite'
  | 'label_titlecase'
  | 'label_empty'
  | 'is_record'
  | 'fnv1a32_vectors'
  | 'fnv1a32_hex'
  | 'http_error_fields'
  | 'http_error_optional'
  | 'manifest_identity'
  | 'rank_order'
  | 'valid_manifest'
  | 'non_object_rejected'
  | 'array_rejected'
  | 'bad_id'
  | 'bad_display_name'
  | 'bad_description'
  | 'bad_version'
  | 'bad_contract_version'
  | 'bad_entry_paths'
  | 'bad_homepage'
  | 'bad_icons'
  | 'settings_schema_invalid'
  | 'settings_schema_valid'
  | 'plugin_agent_tools_vocabulary';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const validManifest = () => ({
  id: 'my-agent',
  displayName: 'My Agent',
  description: 'Drives my-agent over NDJSON.',
  contractVersion: CONTRACT_VERSION,
  entry: './src/index.ts',
  icons: { light: './assets/light.svg', dark: './assets/dark.svg' },
  settingsSchema: {
    type: 'object',
    properties: {
      binary: { type: 'string' },
      extraArgs: { type: 'array', items: { type: 'string' } },
    },
  },
});

const hasProblem = (problems: readonly string[], fragment: string): boolean =>
  problems.some((problem) => problem.includes(fragment));

const evaluate = (id: CaseId): boolean => {
  if (id === 'clamp_bounds') {
    return clamp(5, 0, 10) === 5 && clamp(-5, 0, 10) === 0 && clamp(15, 0, 10) === 10;
  }
  if (id === 'clamp_nonfinite') {
    return (
      clamp(Number.NaN, 2, 8) === 2 &&
      clamp(Number.POSITIVE_INFINITY, 2, 8) === 2 &&
      clamp(Number.NEGATIVE_INFINITY, 2, 8) === 2
    );
  }
  if (id === 'label_titlecase') {
    return (
      formatIdentifierLabel('foo_bar-baz') === 'Foo Bar Baz' &&
      formatIdentifierLabel('  demo-cli  ') === 'Demo Cli'
    );
  }
  if (id === 'label_empty') {
    return formatIdentifierLabel('   ') === '' && formatIdentifierLabel('___') === '';
  }
  if (id === 'is_record') {
    return (
      isRecord({}) &&
      isRecord(Object.create(null)) &&
      !isRecord([]) &&
      !isRecord(null) &&
      !isRecord(undefined) &&
      !isRecord('value') &&
      !isRecord(3)
    );
  }
  if (id === 'fnv1a32_vectors') {
    return fnv1a32('') === 0x811c9dc5 && fnv1a32('a') === 0xe40c292c && fnv1a32('foobar') === 0xbf9cf968;
  }
  if (id === 'fnv1a32_hex') {
    return fnv1a32Hex('') === '811c9dc5' && fnv1a32Hex('foobar') === 'bf9cf968';
  }
  if (id === 'http_error_fields') {
    const error = new HttpError(409, 'INVALID_STATE', 'cannot enable', 'fix it', { 'retry-after': '1' });
    return (
      error instanceof Error &&
      error.name === 'HttpError' &&
      error.status === 409 &&
      error.code === 'INVALID_STATE' &&
      error.message === 'cannot enable' &&
      error.hint === 'fix it' &&
      error.headers?.['retry-after'] === '1'
    );
  }
  if (id === 'http_error_optional') {
    const error = new HttpError(404, 'NOT_FOUND', 'missing');
    return error.hint === undefined && error.headers === undefined && error.status === 404;
  }
  if (id === 'manifest_identity') {
    const manifest = {
      id: 'demo',
      displayName: 'Demo',
      contractVersion: CONTRACT_VERSION,
      entry: './index.ts',
    };
    return defineDirijenAdapterManifest(manifest) === manifest;
  }
  if (id === 'rank_order') {
    const order: readonly AdapterSource[] = ['cli', 'workspace', 'user', 'npm', 'plugin', 'builtin'];
    for (let i = 1; i < order.length; i += 1) {
      const prev = order[i - 1];
      const cur = order[i];
      if (prev === undefined || cur === undefined) return false;
      if (ADAPTER_SOURCE_RANK[prev] > ADAPTER_SOURCE_RANK[cur]) return false;
    }
    return (
      ADAPTER_SOURCE_RANK.cli < ADAPTER_SOURCE_RANK.workspace &&
      ADAPTER_SOURCE_RANK.workspace < ADAPTER_SOURCE_RANK.user &&
      ADAPTER_SOURCE_RANK.user === ADAPTER_SOURCE_RANK.npm &&
      ADAPTER_SOURCE_RANK.npm < ADAPTER_SOURCE_RANK.plugin &&
      ADAPTER_SOURCE_RANK.plugin < ADAPTER_SOURCE_RANK.builtin
    );
  }
  if (id === 'valid_manifest') {
    return validateAdapterManifest(validManifest()).length === 0 && isAdapterManifest(validManifest());
  }
  if (id === 'non_object_rejected') {
    return (
      !isAdapterManifest(null) &&
      validateAdapterManifest(null).join('|') === 'manifest must be an object' &&
      validateAdapterManifest('x').join('|') === 'manifest must be an object'
    );
  }
  if (id === 'array_rejected') {
    return validateAdapterManifest([]).join('|') === 'manifest must be an object';
  }
  if (id === 'bad_id') {
    const problems = validateAdapterManifest({ ...validManifest(), id: 'My Agent' });
    return hasProblem(problems, 'lowercase slug');
  }
  if (id === 'bad_display_name') {
    const problems = validateAdapterManifest({ ...validManifest(), displayName: '   ' });
    return hasProblem(problems, 'displayName must be a non-empty string');
  }
  if (id === 'bad_description') {
    const problems = validateAdapterManifest({ ...validManifest(), description: 7 });
    return hasProblem(problems, 'description must be a string');
  }
  if (id === 'bad_version') {
    const problems = validateAdapterManifest({ ...validManifest(), version: 7 });
    return hasProblem(problems, 'version must be a string');
  }
  if (id === 'bad_contract_version') {
    const problems = validateAdapterManifest({ ...validManifest(), contractVersion: CONTRACT_VERSION + 1 });
    return hasProblem(problems, `contractVersion must be ${CONTRACT_VERSION}`);
  }
  if (id === 'bad_entry_paths') {
    const absolute = validateAdapterManifest({ ...validManifest(), entry: '/abs/index.ts' });
    const escaped = validateAdapterManifest({ ...validManifest(), entry: '../escape.ts' });
    const empty = validateAdapterManifest({ ...validManifest(), entry: '  ' });
    const win = validateAdapterManifest({ ...validManifest(), entry: 'C:\\abs.ts' });
    return (
      hasProblem(absolute, 'entry must be relative') &&
      hasProblem(escaped, 'entry must not escape') &&
      hasProblem(empty, 'entry must be a non-empty path') &&
      hasProblem(win, 'entry must be relative')
    );
  }
  if (id === 'bad_homepage') {
    return hasProblem(
      validateAdapterManifest({ ...validManifest(), homepage: [] }),
      'homepage must be a string',
    );
  }
  if (id === 'bad_icons') {
    const nonObject = validateAdapterManifest({ ...validManifest(), icons: 'x' });
    const escaping = validateAdapterManifest({
      ...validManifest(),
      icons: { light: '../escape.svg' },
    });
    const absolute = validateAdapterManifest({
      ...validManifest(),
      icons: { dark: '/abs.svg' },
    });
    return (
      hasProblem(nonObject, 'icons must be an object') &&
      hasProblem(escaping, 'icons.light must not escape') &&
      hasProblem(absolute, 'icons.dark must be relative')
    );
  }
  if (id === 'plugin_agent_tools_vocabulary') {
    const manifest = {
      id: 'agent-tools-plugin',
      displayName: 'Agent Tools Plugin',
      apiVersion: '*',
      capabilities: ['agent:tools'] as const,
    };
    const grants = grantedCapabilities({ layer: 'user', source: 'user', manifest }, undefined);
    const problems = validatePluginManifest(manifest);
    const bad = validatePluginManifest({ ...manifest, capabilities: ['unknown:cap'] });
    return (
      PLUGIN_CAPABILITIES.includes('agent:tools') &&
      grants.length === 1 &&
      grants[0] === 'agent:tools' &&
      problems.length === 0 &&
      bad.some((problem) => problem.includes('unknown capabilities: unknown:cap'))
    );
  }
  if (id === 'settings_schema_invalid') {
    const problems = validateAdapterManifest({
      ...validManifest(),
      settingsSchema: { type: 'object', properties: { bad: { type: 'date' } } },
    });
    const wrongRoot = validateAdapterManifest({
      ...validManifest(),
      settingsSchema: { type: 'array' },
    });
    return (
      hasProblem(problems, 'not a supported setting type') &&
      hasProblem(wrongRoot, "settingsSchema.type must be 'object'")
    );
  }
  const problems = validateAdapterManifest({
    ...validManifest(),
    settingsSchema: { type: 'object', properties: { binary: { type: 'string' } } },
  });
  return problems.length === 0 && isAdapterManifest(validManifest());
};

export const checkSharedCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const sharedManifestCasesHold = () => lastCase === 'none' || caseHolds;
