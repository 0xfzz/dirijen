/**
 * Shared Valibot primitives and vocabulary schemas for the client wire decoders.
 *
 * Every wire schema module imports from here instead of re-declaring
 * `v.string()`/`v.number()`/picklists, so accepted wire values stay aligned with
 * the protocol and contract vocabularies.
 */

import type { RecallSource } from '@dirijen/protocol';
import {
  ATTENTION_KINDS,
  ATTENTION_OPTION_KINDS,
  ATTENTION_OUTCOMES,
  HARNESS_STATES,
  TOOL_OPERATIONS,
} from '@dirijen/protocol';
import * as v from 'valibot';
import { FILE_KINDS } from '../../contracts/file-kind.ts';
import type { PluginKvScopeKey } from '../../contracts/plugins.ts';
import {
  AUTO_SETTLE_MODES,
  COORD_WORKSPACE_MODES,
  COST_TIERS,
  WORKSPACE_MODES,
} from '../../contracts/vocabularies.ts';
import {
  PLUGIN_CAPABILITIES,
  PLUGIN_LAYERS,
  PLUGIN_LIFECYCLE_STATES,
  PLUGIN_SETTING_TYPES,
  PLUGIN_SOURCE_TYPES,
} from '../../shared/plugin-vocabularies.ts';

export const str = v.string();
export const num = v.number();
export const boolean = v.boolean();
export const strArray = v.array(str);
export const recordUnknown = v.record(str, v.unknown());
export const unknownArray = v.array(v.unknown());
export const nullableStr = v.nullable(str);

export const attentionKindSchema = v.picklist(ATTENTION_KINDS);
export const attentionOptionKindSchema = v.picklist(ATTENTION_OPTION_KINDS);
export const attentionOutcomeTypeSchema = v.picklist(ATTENTION_OUTCOMES);
export const harnessStateSchema = v.picklist(HARNESS_STATES);
export const sessionStateSchema = v.union([harnessStateSchema, v.literal('done')]);
export const recallScopeSchema = v.picklist(['cwd', 'workspace', 'repo', 'all']);
export const viewKindSchema = v.picklist(['full', 'brief', 'adaptive', 'transposed']);
export const failureClassSchema = v.picklist([
  'usage_limit',
  'rate_limit',
  'auth',
  'provider_error',
  'transport_error',
  'harness_crash',
  'unknown',
]);
export const onNoAnswerSchema = v.picklist(['deny', 'cancel', 'defer', 'allow_once']);
export const recallSourceSchema = v.custom<RecallSource>(
  (value) =>
    typeof value === 'string' &&
    (value === 'dirijen-log' || (value.startsWith('native:') && value.length > 7)),
);
export const toolOperationSchema = v.picklist(TOOL_OPERATIONS);
export const toolStatusSchema = v.picklist(['pending', 'in_progress', 'ok', 'failed', 'declined']);
export const toolKindSchema = v.picklist([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'other',
]);

export const permissionModeSchema = v.object({
  id: str,
  name: v.exactOptional(str),
  detail: v.exactOptional(str),
});
export const effortLevelSchema = v.object({
  id: str,
  name: v.exactOptional(str),
});
export const fileKindSchema = v.picklist(FILE_KINDS);
export const costTierSchema = v.picklist(COST_TIERS);
export const workspaceModeSchema = v.picklist(WORKSPACE_MODES);
export const coordWorkspaceModeSchema = v.picklist(COORD_WORKSPACE_MODES);
export const autoSettleSchema = v.picklist(AUTO_SETTLE_MODES);

export const pluginLayerSchema = v.picklist(PLUGIN_LAYERS);
export const pluginSourceTypeSchema = v.picklist(PLUGIN_SOURCE_TYPES);
export const pluginCapabilitySchema = v.picklist(PLUGIN_CAPABILITIES);
export const pluginLifecycleStateSchema = v.picklist(PLUGIN_LIFECYCLE_STATES);
export const pluginSettingTypeSchema = v.picklist(PLUGIN_SETTING_TYPES);

export const kvScopeSchema = v.custom<PluginKvScopeKey>(
  (value) =>
    typeof value === 'string' &&
    (value === 'global' || value.startsWith('workspace:') || value.startsWith('session:')),
);
