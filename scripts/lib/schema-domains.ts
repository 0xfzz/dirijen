/**
 * Known schema parity domains across protocol contracts, runtime persisted
 * validators, web-sdk wire decoders, and web server state schemas.
 */

export interface SchemaRef {
  readonly file: string;
  readonly name: string;
  readonly kind: 'schema' | 'interface';
}

export interface DomainParityRule {
  readonly domain: string;
  readonly left: SchemaRef;
  readonly right: SchemaRef;
  /** Fields expected only on the left side (deliberate layer extensions). */
  readonly leftOnly?: readonly string[];
  /** Fields expected only on the right side (deliberate layer extensions). */
  readonly rightOnly?: readonly string[];
}

export const DOMAIN_PARITY_RULES: readonly DomainParityRule[] = [
  {
    domain: 'recall-config/protocol-wire',
    left: {
      file: 'packages/protocol/src/contract/recall.ts',
      name: 'RecallConfig',
      kind: 'interface',
    },
    right: {
      file: 'packages/web-sdk/src/client/runtime/wire-core-schemas.ts',
      name: 'recallConfigSchema',
      kind: 'schema',
    },
  },
  {
    domain: 'recall-config/protocol-server',
    left: {
      file: 'packages/protocol/src/contract/recall.ts',
      name: 'RecallConfig',
      kind: 'interface',
    },
    right: {
      file: 'packages/web/src/server/state/recall-config.ts',
      name: 'recallConfigSchema',
      kind: 'schema',
    },
  },
  {
    domain: 'session/protocol-runtime',
    left: {
      file: 'packages/protocol/src/contract/api.ts',
      name: 'Session',
      kind: 'interface',
    },
    right: {
      file: 'packages/runtime/src/store-validators-schemas.ts',
      name: 'sessionRecordSchema',
      kind: 'schema',
    },
  },
  {
    domain: 'session/protocol-wire',
    left: {
      file: 'packages/protocol/src/contract/api.ts',
      name: 'Session',
      kind: 'interface',
    },
    right: {
      file: 'packages/web-sdk/src/client/runtime/wire-core-schemas.ts',
      name: 'sessionSchema',
      kind: 'schema',
    },
    rightOnly: ['workspaceId', 'seen', 'archived', 'titleSource', 'authSnapshot'],
  },
  {
    domain: 'messages/protocol-wire',
    left: {
      file: 'packages/protocol/src/contract/message.ts',
      name: 'Message',
      kind: 'interface',
    },
    right: {
      file: 'packages/web-sdk/src/client/runtime/wire-core-schemas.ts',
      name: 'messageSchema',
      kind: 'schema',
    },
    rightOnly: [
      'attachments',
      'sessionMentions',
      'promptReferences',
      'coordinationTargets',
      'syntheticText',
      'clientRequestId',
    ],
  },
  {
    domain: 'prompt-reference/contract-wire',
    left: {
      file: 'packages/web-sdk/src/contracts/prompt-reference.ts',
      name: 'PromptReference',
      kind: 'interface',
    },
    right: {
      file: 'packages/web-sdk/src/client/runtime/wire-core-schemas.ts',
      name: 'promptReferenceSchema',
      kind: 'schema',
    },
  },
  {
    domain: 'prompt-reference/contract-server',
    left: {
      file: 'packages/web-sdk/src/contracts/prompt-reference.ts',
      name: 'PromptReference',
      kind: 'interface',
    },
    right: {
      file: 'packages/web/src/server/state/schemas.ts',
      name: 'promptReferenceSchema',
      kind: 'schema',
    },
  },
  {
    domain: 'message-prompt-reference/wire-server',
    left: {
      file: 'packages/web-sdk/src/client/runtime/wire-core-schemas.ts',
      name: 'messagePromptReferenceSchema',
      kind: 'schema',
    },
    right: {
      file: 'packages/web/src/server/state/schemas.ts',
      name: 'messagePromptReferenceSchema',
      kind: 'schema',
    },
  },
  {
    domain: 'session-metadata/server-wire',
    left: {
      file: 'packages/web/src/server/state/schemas.ts',
      name: 'sessionMetaSchema',
      kind: 'schema',
    },
    right: {
      file: 'packages/web-sdk/src/client/runtime/wire-core-schemas.ts',
      name: 'sessionSchema',
      kind: 'schema',
    },
    leftOnly: ['unreadTurn', 'customTitle', 'promptAttachments', 'turnAttachments'],
    rightOnly: [
      'id',
      'adapterId',
      'parentSessionId',
      'cwd',
      'title',
      'state',
      'nativeId',
      'adopted',
      'forkFrom',
      'mcpServers',
      'mcpStatus',
      'commands',
      'model',
      'activeModel',
      'permissionMode',
      'availableModes',
      'modeCurrent',
      'effort',
      'activeEffort',
      'availableEfforts',
      'usage',
      'quota',
      'createdAt',
      'updatedAt',
      'lastSeq',
      'pendingAttention',
      'generation',
      'error',
      'preAuthorized',
      'onNoAnswer',
      'preAuthorize',
      'configOptions',
      'suggestions',
    ],
  },
  {
    domain: 'plugin-manifest/contract-validator',
    left: {
      file: 'packages/web-sdk/src/plugins/manifest.ts',
      name: 'DirijenPluginManifest',
      kind: 'interface',
    },
    right: {
      file: 'packages/web-sdk/src/plugins/manifest.ts',
      name: 'pluginManifestSchema',
      kind: 'schema',
    },
  },
  {
    domain: 'plugin-settings/contract-wire',
    left: {
      file: 'packages/web-sdk/src/plugins/manifest.ts',
      name: 'PluginSettingsSchema',
      kind: 'interface',
    },
    right: {
      file: 'packages/web-sdk/src/client/runtime/wire-domain-schemas.ts',
      name: 'settingsSchema',
      kind: 'schema',
    },
  },
  {
    domain: 'plugin-setting-property/contract-wire',
    left: {
      file: 'packages/web-sdk/src/plugins/manifest.ts',
      name: 'PluginSettingProperty',
      kind: 'interface',
    },
    right: {
      file: 'packages/web-sdk/src/client/runtime/wire-domain-schemas.ts',
      name: 'settingPropertySchema',
      kind: 'schema',
    },
  },
  {
    domain: 'adapter-manifest/contract-validator',
    left: {
      file: 'packages/web-sdk/src/adapters/manifest.ts',
      name: 'DirijenAdapterManifest',
      kind: 'interface',
    },
    right: {
      file: 'packages/web-sdk/src/adapters/manifest.ts',
      name: 'adapterManifestSchema',
      kind: 'schema',
    },
  },
];
