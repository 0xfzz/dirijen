import * as v from 'valibot';
import { commandSchema, mcpServerStatusSchema, modelSchema, quotaWindowSchema } from './wire-core-schemas.ts';
import { schemaDecoder } from './wire-decode.ts';
import {
  attentionKindSchema,
  attentionOutcomeTypeSchema,
  boolean,
  effortLevelSchema,
  kvScopeSchema,
  nullableStr,
  num,
  onNoAnswerSchema,
  permissionModeSchema,
  pluginCapabilitySchema,
  pluginLayerSchema,
  pluginLifecycleStateSchema,
  pluginSettingTypeSchema,
  pluginSourceTypeSchema,
  recordUnknown,
  str,
  strArray,
} from './wire-primitives.ts';

export {
  loginResultDecoder,
  pointerResolutionDecoder,
  recallPreviewDecoder,
  sessionViewChunkSchema,
  sessionViewSchema,
  viewDecoder,
} from './wire-core-schemas.ts';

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
  kinds: v.array(attentionKindSchema),
  outcomes: v.array(attentionOutcomeTypeSchema),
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

const authModeSchema = v.picklist(['api-key', 'oauth-personal', 'cloud', 'none']);
const adapterSourceSchema = v.picklist(['builtin', 'cli', 'workspace', 'user', 'npm', 'plugin']);

const authProfileSchema = v.object({
  allowed: v.array(authModeSchema),
  orchestratorConsumerOAuth: v.picklist(['allowed', 'discouraged', 'prohibited']),
  requiresUnmodifiedBinary: boolean,
});

const authStateSchema = v.variant('state', [
  v.object({
    state: v.literal('authenticated'),
    mode: authModeSchema,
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
  onNoAnswer: v.exactOptional(onNoAnswerSchema),
  probe: v.nullable(probeResultSchema),
  source: adapterSourceSchema,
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
  type: pluginSettingTypeSchema,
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
  source: adapterSourceSchema,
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

const pluginSnapshotBaseSchema = v.object({
  id: str,
  displayName: str,
  version: str,
  sourceType: pluginSourceTypeSchema,
  sourcePath: str,
  layer: pluginLayerSchema,
  priority: num,
  loadOrder: num,
  enabled: boolean,
  status: pluginLifecycleStateSchema,
  lastError: nullableStr,
  capabilities: v.array(pluginCapabilitySchema),
  requires: strArray,
  after: strArray,
  before: strArray,
  settingsSchema: v.optional(settingsSchema),
  settings: v.unknown(),
  clientUrl: v.exactOptional(str),
  stylesUrl: v.exactOptional(str),
  grantedCaps: v.array(pluginCapabilitySchema),
});
const pluginSnapshotSchema = v.pipe(
  pluginSnapshotBaseSchema,
  v.transform((value) => ({ ...value, settingsSchema: value.settingsSchema })),
);

const pluginBootstrapEntrySchema = v.object({
  id: str,
  layer: pluginLayerSchema,
  priority: num,
  loadOrder: num,
  rev: v.exactOptional(str),
  clientUrl: v.exactOptional(str),
  stylesUrl: v.exactOptional(str),
  settings: v.exactOptional(v.unknown()),
  capabilities: v.exactOptional(v.array(pluginCapabilitySchema)),
  grantedCaps: v.exactOptional(v.array(pluginCapabilitySchema)),
});

const pluginInstallPreviewSchema = v.object({
  id: str,
  displayName: str,
  version: str,
  capabilities: v.array(pluginCapabilitySchema),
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
    scope: kvScopeSchema,
    key: v.exactOptional(str),
    value: v.exactOptional(v.unknown()),
    entries: v.exactOptional(v.record(str, v.unknown())),
  }),
);
export const pluginKvPutDecoder = schemaDecoder(
  v.object({ scope: kvScopeSchema, key: str, value: v.unknown() }),
);
export const pluginKvDeleteDecoder = schemaDecoder(v.object({ deleted: boolean }));
