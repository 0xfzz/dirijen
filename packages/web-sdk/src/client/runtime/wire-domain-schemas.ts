import * as v from 'valibot';
import { commandSchema, mcpServerStatusSchema, modelSchema, quotaWindowSchema } from './wire-core-schemas.ts';
import { schemaDecoder } from './wire-decode.ts';

export { loginResultDecoder } from './wire-core-schemas.ts';

import type { PluginKvScopeKey } from '../../contracts/plugins.ts';

const str = v.string();
const kvScope = v.custom<PluginKvScopeKey>(
  (value) =>
    typeof value === 'string' &&
    (value === 'global' || value.startsWith('workspace:') || value.startsWith('session:')),
);
const num = v.number();
const boolean = v.boolean();
const strArray = v.array(str);
const recordUnknown = v.record(str, v.unknown());
const nullableStr = v.nullable(str);

const integrationStatusSchema = v.object({
  id: str,
  kind: v.picklist(['skill', 'mcp']),
  installed: boolean,
  supported: boolean,
  upToDate: v.exactOptional(boolean),
  location: v.exactOptional(str),
  detail: v.exactOptional(str),
});

const attentionCapabilitiesSchema = v.object({
  structured: boolean,
  kinds: v.array(v.picklist(['permission', 'question', 'form', 'plan', 'auth', 'trust', 'limit'])),
  outcomes: v.array(
    v.picklist([
      'selected',
      'answers',
      'submitted',
      'approved',
      'rejected',
      'cancelled',
      'timed_out',
      'deferred',
    ]),
  ),
  persistence: v.picklist(['none', 'session', 'project', 'global']),
  policyBinding: boolean,
  policyIntercept: boolean,
});

const capabilitiesSchema = v.looseObject({
  streaming: boolean,
  resume: boolean,
  mcp: boolean,
  images: boolean,
  selectModel: v.exactOptional(boolean),
  commands: v.exactOptional(boolean),
  fork: v.exactOptional(boolean),
  modes: v.exactOptional(boolean),
  cancel: v.exactOptional(boolean),
  structuredOutput: v.exactOptional(boolean),
  effort: v.exactOptional(boolean),
  login: v.exactOptional(boolean),
  compact: v.exactOptional(boolean),
  rollback: v.exactOptional(boolean),
  config: v.exactOptional(boolean),
  shell: v.exactOptional(boolean),
  tasks: v.exactOptional(boolean),
});

const authProfileSchema = v.object({
  allowed: v.array(v.picklist(['api-key', 'oauth-personal', 'cloud', 'none'])),
  orchestratorConsumerOAuth: v.picklist(['allowed', 'discouraged', 'prohibited']),
  requiresUnmodifiedBinary: boolean,
});

const authStateSchema = v.variant('state', [
  v.object({
    state: v.literal('authenticated'),
    mode: v.picklist(['api-key', 'oauth-personal', 'cloud', 'none']),
    account: v.exactOptional(str),
    provider: v.exactOptional(str),
  }),
  v.object({ state: v.literal('unauthenticated'), reason: str }),
  v.object({ state: v.literal('unknown') }),
]);

const probeResultSchema = v.variant('installed', [
  v.object({ installed: v.literal(false), reason: str }),
  v.object({ installed: v.literal(true), binary: str, version: str, auth: authStateSchema }),
]);

const permissionModeSchema = v.object({
  id: str,
  name: v.exactOptional(str),
  detail: v.exactOptional(str),
});
const effortLevelSchema = v.object({ id: str, name: v.exactOptional(str) });
const iconUrlsSchema = v.object({ light: str, dark: str });

const adapterInfoSchema = v.object({
  id: str,
  name: str,
  description: v.exactOptional(str),
  tier: v.picklist(['T0', 'T1', 'T2']),
  homepage: v.exactOptional(str),
  capabilities: capabilitiesSchema,
  auth: authProfileSchema,
  attention: attentionCapabilitiesSchema,
  onNoAnswer: v.exactOptional(v.picklist(['deny', 'cancel', 'defer', 'allow_once'])),
  probe: v.nullable(probeResultSchema),
  source: v.picklist(['builtin', 'cli', 'workspace', 'user', 'npm', 'plugin']),
  models: v.object({ selectable: boolean, listable: boolean }),
  quota: v.object({ reportable: boolean }),
  session: v.object({ longLived: boolean, importable: boolean, history: boolean }),
  permissions: v.object({ modes: v.array(permissionModeSchema) }),
  effort: v.object({ levels: v.array(effortLevelSchema) }),
});

export const decoratedAdapterInfoSchema = v.looseObject({
  ...adapterInfoSchema.entries,
  iconUrls: v.exactOptional(v.nullable(iconUrlsSchema)),
});

const settingPropertySchema = v.looseObject({
  type: v.picklist(['string', 'number', 'integer', 'boolean', 'array']),
  title: v.exactOptional(str),
  description: v.exactOptional(str),
  default: v.exactOptional(v.unknown()),
  enum: v.exactOptional(v.array(v.union([str, num]))),
  items: v.exactOptional(v.object({ type: str })),
  minLength: v.exactOptional(num),
  maxLength: v.exactOptional(num),
  minimum: v.exactOptional(num),
  maximum: v.exactOptional(num),
  pattern: v.exactOptional(str),
  format: v.exactOptional(str),
});

const settingsSchema = v.object({
  type: v.literal('object'),
  properties: v.exactOptional(v.record(str, settingPropertySchema)),
  required: v.exactOptional(strArray),
  additionalProperties: v.exactOptional(boolean),
});

const managedAdapterSnapshotSchema = v.object({
  id: str,
  displayName: str,
  description: v.exactOptional(str),
  version: str,
  contractVersion: num,
  source: v.picklist(['builtin', 'cli', 'workspace', 'user', 'npm', 'plugin']),
  sourcePath: str,
  enabled: boolean,
  status: v.picklist(['active', 'disabled', 'error']),
  error: v.exactOptional(v.nullable(str)),
  iconUrls: v.nullable(iconUrlsSchema),
  settings: recordUnknown,
  settingsSchema: v.nullable(settingsSchema),
  adapterInfo: v.nullable(decoratedAdapterInfoSchema),
  probe: v.nullable(probeResultSchema),
});

const adapterInstallPreviewSchema = v.object({
  id: str,
  displayName: str,
  description: v.exactOptional(str),
  version: str,
  contractVersion: num,
  tier: v.exactOptional(v.picklist(['T0', 'T1', 'T2'])),
  capabilities: v.exactOptional(capabilitiesSchema),
  probe: v.exactOptional(v.nullable(probeResultSchema)),
  settingsSchema: v.nullable(settingsSchema),
  source: str,
});

const adapterIntegrationsResponseSchema = v.object({
  integrations: v.array(
    v.object({
      id: str,
      kind: v.picklist(['skill', 'mcp']),
      name: str,
      title: str,
      description: v.exactOptional(str),
    }),
  ),
  adapters: v.array(
    v.object({
      adapterId: str,
      displayName: str,
      statuses: v.array(integrationStatusSchema),
    }),
  ),
});

const pluginCapability = v.picklist([
  'display:translate',
  'ui:slots',
  'ui:override',
  'ui:pages',
  'ui:contribute',
  'composer:providers',
  'theme:register',
  'commands:register',
  'storage:kv',
  'wire:routes',
  'wire:override',
  'hooks:core',
  'harness:provider',
  'db:own-tables',
  'events:publish',
]);
const pluginLifecycleState = v.picklist([
  'discovered',
  'validated',
  'resolved',
  'initialized',
  'starting',
  'active',
  'degraded',
  'stopping',
  'disabled',
  'unloaded',
  'error',
]);

const pluginSnapshotBaseSchema = v.object({
  id: str,
  displayName: str,
  version: str,
  sourceType: str,
  sourcePath: str,
  layer: str,
  priority: num,
  loadOrder: num,
  enabled: boolean,
  status: pluginLifecycleState,
  lastError: nullableStr,
  capabilities: v.array(pluginCapability),
  requires: strArray,
  after: strArray,
  before: strArray,
  settingsSchema: v.optional(settingsSchema),
  settings: v.unknown(),
  clientUrl: v.exactOptional(str),
  stylesUrl: v.exactOptional(str),
  grantedCaps: v.array(pluginCapability),
});
const pluginSnapshotSchema = v.pipe(
  pluginSnapshotBaseSchema,
  v.transform((value) => ({ ...value, settingsSchema: value.settingsSchema })),
);

const pluginBootstrapEntrySchema = v.object({
  id: str,
  layer: str,
  priority: num,
  loadOrder: num,
  rev: v.exactOptional(str),
  clientUrl: v.exactOptional(str),
  stylesUrl: v.exactOptional(str),
  settings: v.exactOptional(v.unknown()),
  capabilities: v.exactOptional(v.array(pluginCapability)),
  grantedCaps: v.exactOptional(v.array(pluginCapability)),
});

const pluginInstallPreviewSchema = v.object({
  id: str,
  displayName: str,
  version: str,
  capabilities: v.array(pluginCapability),
  requires: strArray,
  settingsSchema: v.nullable(settingsSchema),
  sourcePath: str,
});

export const adaptersListDecoder = schemaDecoder(v.array(decoratedAdapterInfoSchema));
export const adapterDecoder = schemaDecoder(decoratedAdapterInfoSchema);
export const adapterModelsDecoder = schemaDecoder(v.array(modelSchema));
export const adapterQuotaDecoder = schemaDecoder(v.array(quotaWindowSchema));
export const adapterNativeDecoder = schemaDecoder(
  v.array(
    v.object({
      nativeId: str,
      title: v.exactOptional(str),
      cwd: v.exactOptional(str),
      updatedAt: v.exactOptional(num),
    }),
  ),
);
export const adapterCommandsDecoder = schemaDecoder(v.array(commandSchema));
export const adapterMcpServersDecoder = schemaDecoder(v.array(mcpServerStatusSchema));
export const adapterCatalogDecoder = schemaDecoder(
  v.object({ adapters: v.array(managedAdapterSnapshotSchema) }),
);
export const adapterInstallPreviewDecoder = schemaDecoder(adapterInstallPreviewSchema);
export const adapterInstallResponseDecoder = schemaDecoder(
  v.object({
    adapter: managedAdapterSnapshotSchema,
    preview: v.nullable(adapterInstallPreviewSchema),
    restartRequired: boolean,
  }),
);
export const adapterToggleDecoder = schemaDecoder(
  v.object({ adapter: managedAdapterSnapshotSchema, restartRequired: boolean }),
);
export const removedDecoder = schemaDecoder(v.object({ removed: boolean }));
export const adapterIntegrationsDecoder = schemaDecoder(adapterIntegrationsResponseSchema);
export const adapterIntegrationInstallDecoder = schemaDecoder(
  v.object({
    results: v.array(
      v.object({
        adapterId: str,
        integrationId: str,
        ok: boolean,
        status: v.exactOptional(integrationStatusSchema),
        error: v.exactOptional(str),
      }),
    ),
  }),
);

export const pluginListDecoder = schemaDecoder(
  v.object({ plugins: v.array(pluginSnapshotSchema), safeMode: boolean }),
);
export const pluginBootstrapDecoder = schemaDecoder(
  v.object({ plugins: v.array(pluginBootstrapEntrySchema), safeMode: boolean }),
);
export const pluginToggleDecoder = schemaDecoder(
  v.object({ plugin: pluginSnapshotSchema, restartRequired: boolean }),
);
export const pluginReorderDecoder = schemaDecoder(v.object({ plugins: v.array(pluginSnapshotSchema) }));
export const pluginSettingsDecoder = schemaDecoder(v.object({ plugin: pluginSnapshotSchema }));
export const pluginInstallPreviewDecoder = schemaDecoder(
  v.object({
    plugin: pluginInstallPreviewSchema,
    preview: v.literal(true),
    restartRequired: v.literal(false),
  }),
);
export const pluginInstallDecoder = schemaDecoder(
  v.object({ plugin: v.union([pluginSnapshotSchema, pluginInstallPreviewSchema]), restartRequired: boolean }),
);

/** KV responses stay opaque unless the caller supplies a value decoder. */
export const pluginKvGetDecoder = schemaDecoder(
  v.object({
    scope: kvScope,
    key: v.exactOptional(str),
    value: v.exactOptional(v.unknown()),
    entries: v.exactOptional(v.record(str, v.unknown())),
  }),
);
export const pluginKvPutDecoder = schemaDecoder(v.object({ scope: kvScope, key: str, value: v.unknown() }));
export const pluginKvDeleteDecoder = schemaDecoder(v.object({ deleted: boolean }));
