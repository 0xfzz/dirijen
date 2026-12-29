/**
 * `plugin_guide` discovery/list/detail helpers for the host dispatcher.
 */
import { isRecord } from '@dirijen/protocol';
import type { DirijenPluginManifest } from '@dirijen/web-sdk';
import { hasGrantedCapability, pluginNotMentionedError } from '@dirijen/web-sdk';
import type { AgentToolDescriptor, PluginSnapshot } from '@dirijen/web-sdk/server';
import { AGENT_TOOL_STATE_SCOPES } from '@dirijen/web-sdk/server';
import type {
  PluginAgentToolDispatcherDeps,
  PluginAgentToolError,
  PluginGuideDetail,
  PluginGuideRequest,
  PluginGuideResponse,
  PluginGuideSettingSummary,
  PluginGuideSummary,
  PluginGuideToolDescriptor,
  PluginGuideToolSummary,
} from './plugin-dispatch-types.ts';
import type { EffectivePluginGrant, PluginExecutionGrantStore } from './plugin-execution-grants.ts';

type GuideDeps = Pick<PluginAgentToolDispatcherDeps, 'registry' | 'listPlugins' | 'getPluginManifest'>;

const guideError = (code: string, message: string): PluginGuideResponse => ({
  ok: false,
  error: { code, message },
});

const safeManifest = (deps: GuideDeps, pluginId: string): DirijenPluginManifest | undefined => {
  try {
    return deps.getPluginManifest(pluginId);
  } catch {
    return undefined;
  }
};

const toolSummariesOf = (tools: readonly AgentToolDescriptor[]): readonly PluginGuideToolSummary[] =>
  tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    readOnly: tool.readOnly,
    destructive: tool.destructive,
  }));

const guideFlags = (
  tools: readonly PluginGuideToolSummary[],
): {
  readonly readOnly: boolean;
  readonly destructive: boolean;
} => ({
  readOnly: tools.length > 0 && tools.every((tool) => tool.readOnly),
  destructive: tools.some((tool) => !tool.readOnly),
});

const guideIdentity = (
  snapshot: PluginSnapshot,
  manifest: DirijenPluginManifest | undefined,
  summary: string | undefined,
): Pick<PluginGuideSummary, 'id' | 'displayName' | 'description' | 'summary'> => ({
  id: snapshot.id,
  displayName: snapshot.displayName,
  ...(manifest?.description !== undefined ? { description: manifest.description } : {}),
  ...(summary !== undefined ? { summary } : {}),
});

const buildGuideSummary = (
  deps: GuideDeps,
  snapshot: PluginSnapshot,
  registrySnapshot: ReturnType<GuideDeps['registry']['snapshotPlugin']>,
): PluginGuideSummary | undefined => {
  if (!hasGrantedCapability(snapshot.grantedCaps, 'agent:tools')) return undefined;
  if (registrySnapshot === undefined) return undefined;
  if (registrySnapshot.tools.length === 0 && registrySnapshot.guide === null) return undefined;
  const manifest = safeManifest(deps, snapshot.id);
  const tools = toolSummariesOf(registrySnapshot.tools);
  const flags = guideFlags(tools);
  const guide = registrySnapshot.guide;
  const summary = guide?.metadata?.summary ?? guide?.metadata?.description;
  return Object.freeze({
    ...guideIdentity(snapshot, manifest, summary),
    toolNames: Object.freeze(tools.map((tool) => tool.name)),
    tools: Object.freeze(tools),
    stateScopes: Object.freeze([...AGENT_TOOL_STATE_SCOPES]),
    readOnly: flags.readOnly,
    destructive: flags.destructive,
    hasGuide: guide !== null,
    ...(manifest?.agent !== undefined ? { agent: manifest.agent } : {}),
  });
};

const settingsSummaryOf = (
  manifest: DirijenPluginManifest | undefined,
): readonly PluginGuideSettingSummary[] => {
  const settings: PluginGuideSettingSummary[] = [];
  const schemaProperties = manifest?.settingsSchema?.properties;
  if (schemaProperties === undefined) return Object.freeze(settings);
  for (const [name, property] of Object.entries(schemaProperties)) {
    settings.push(
      Object.freeze({
        name,
        type: property.type,
        ...(property.title !== undefined ? { title: property.title } : {}),
        ...(property.description !== undefined ? { description: property.description } : {}),
      }),
    );
  }
  return Object.freeze(settings);
};

const toolDescriptorsOf = (tools: readonly AgentToolDescriptor[]): readonly PluginGuideToolDescriptor[] =>
  tools.map((tool: AgentToolDescriptor) =>
    Object.freeze({
      id: tool.id,
      name: tool.name,
      description: tool.description,
      readOnly: tool.readOnly,
      destructive: tool.destructive,
      inputSchema: tool.inputSchema,
      timeoutMs: tool.timeoutMs,
    }),
  );

const buildGuideDetail = (deps: GuideDeps, snapshot: PluginSnapshot): PluginGuideDetail | undefined => {
  if (!hasGrantedCapability(snapshot.grantedCaps, 'agent:tools')) return undefined;
  const registrySnapshot = deps.registry.snapshotPlugin(snapshot.id);
  if (registrySnapshot === undefined) return undefined;
  const manifest = safeManifest(deps, snapshot.id);
  const tools = toolDescriptorsOf(registrySnapshot.tools);
  const flags = guideFlags(tools);
  const guide = registrySnapshot.guide;
  const summary = guide?.metadata?.summary ?? guide?.metadata?.description;
  return Object.freeze({
    ...guideIdentity(snapshot, manifest, summary),
    toolNames: Object.freeze(tools.map((tool) => tool.name)),
    tools: Object.freeze(tools),
    stateScopes: Object.freeze([...AGENT_TOOL_STATE_SCOPES]),
    readOnly: flags.readOnly,
    destructive: flags.destructive,
    hasGuide: guide !== null,
    guide: guide === null ? null : guide.markdown,
    ...(guide?.metadata !== undefined ? { guideMetadata: guide.metadata } : {}),
    settings: settingsSummaryOf(manifest),
  });
};

const listGuideSummaries = (deps: GuideDeps): readonly PluginGuideSummary[] => {
  const plugins: PluginGuideSummary[] = [];
  const snapshots = [...deps.listPlugins()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (let i = 0; i < snapshots.length; i += 1) {
    const snapshot = snapshots[i];
    if (snapshot === undefined || snapshot.status !== 'active') continue;
    const summary = buildGuideSummary(deps, snapshot, deps.registry.snapshotPlugin(snapshot.id));
    if (summary !== undefined) plugins.push(summary);
  }
  return Object.freeze(plugins);
};

const parseGuideRequest = (
  rawRequest: unknown,
):
  | { readonly ok: true; readonly plugin: string | undefined }
  | { readonly ok: false; readonly response: PluginGuideResponse } => {
  if (!isRecord(rawRequest)) {
    return { ok: false, response: guideError('INVALID_REQUEST', 'guide request must be an object') };
  }
  const rawPlugin = rawRequest['plugin'];
  if (rawPlugin !== undefined && typeof rawPlugin !== 'string') {
    return { ok: false, response: guideError('INVALID_REQUEST', 'plugin field must be a string') };
  }
  const pluginId = rawPlugin?.trim();
  return { ok: true, plugin: pluginId === undefined || pluginId === '' ? undefined : pluginId };
};

const guidePluginError = (
  snapshot: PluginSnapshot | undefined,
  pluginId: string,
): PluginAgentToolError | undefined => {
  if (snapshot === undefined) {
    return { code: 'PLUGIN_NOT_FOUND', message: `unknown plugin '${pluginId}'` };
  }
  if (snapshot.status !== 'active') {
    return { code: 'PLUGIN_INACTIVE', message: `plugin '${pluginId}' is not active` };
  }
  if (!hasGrantedCapability(snapshot.grantedCaps, 'agent:tools')) {
    return {
      code: 'CAPABILITY_DENIED',
      message: `plugin '${pluginId}' lacks capability 'agent:tools'`,
    };
  }
  return undefined;
};

const resolveGuideDetailResponse = (deps: GuideDeps, pluginId: string): PluginGuideResponse => {
  const snapshot = deps.listPlugins().find((plugin) => plugin.id === pluginId);
  const pluginError = guidePluginError(snapshot, pluginId);
  if (pluginError !== undefined) return { ok: false, error: pluginError };
  if (snapshot === undefined) {
    return guideError('PLUGIN_NOT_FOUND', `unknown plugin '${pluginId}'`);
  }
  const detail = buildGuideDetail(deps, snapshot);
  if (detail === undefined) {
    return guideError('PLUGIN_INACTIVE', `plugin '${pluginId}' has no active agent tool generation`);
  }
  return { ok: true, plugin: detail };
};

const grantAllowsTool = (
  grant: EffectivePluginGrant,
  tool: { readonly name: string; readonly readOnly: boolean },
): boolean => {
  const mode = grant.toolModes.get(tool.name);
  return mode !== undefined && (mode === 'read-write' || tool.readOnly);
};

const filterSummaryForGrant = (
  summary: PluginGuideSummary,
  grant: EffectivePluginGrant,
): PluginGuideSummary => {
  const tools = summary.tools.filter((tool) => grantAllowsTool(grant, tool));
  const flags = guideFlags(tools);
  return Object.freeze({
    ...summary,
    toolNames: Object.freeze(tools.map((tool) => tool.name)),
    tools: Object.freeze(tools),
    readOnly: flags.readOnly,
    destructive: flags.destructive,
  });
};

const filterDetailForGrant = (detail: PluginGuideDetail, grant: EffectivePluginGrant): PluginGuideDetail => {
  const tools = detail.tools.filter((tool) => grantAllowsTool(grant, tool));
  const flags = guideFlags(tools);
  return Object.freeze({
    ...detail,
    toolNames: Object.freeze(tools.map((tool) => tool.name)),
    tools: Object.freeze(tools),
    readOnly: flags.readOnly,
    destructive: flags.destructive,
  });
};

export function createGuideHandler(
  deps: GuideDeps,
  isExecuting: () => boolean,
  grantStore: PluginExecutionGrantStore,
): (request: PluginGuideRequest) => Promise<PluginGuideResponse> {
  return async (request) => {
    if (isExecuting()) {
      return guideError('AGENT_TOOL_RECURSION', 'plugin tools cannot call plugin_guide recursively');
    }
    const parsed = parseGuideRequest(request);
    if (!parsed.ok) return parsed.response;
    const sessionId =
      typeof request.sessionId === 'string' && request.sessionId.trim() !== ''
        ? request.sessionId.trim()
        : undefined;
    if (parsed.plugin === undefined) {
      const summaries = listGuideSummaries(deps);
      if (sessionId === undefined) return { ok: true, plugins: summaries };
      const filtered: PluginGuideSummary[] = [];
      for (const summary of summaries) {
        const grant = grantStore.effectiveGrant(sessionId, summary.id);
        if (grant === undefined) continue;
        filtered.push(filterSummaryForGrant(summary, grant));
      }
      return { ok: true, plugins: Object.freeze(filtered) };
    }
    if (sessionId !== undefined && !grantStore.isPluginMentioned(sessionId, parsed.plugin)) {
      return { ok: false, error: pluginNotMentionedError(parsed.plugin) };
    }
    const detailResponse = resolveGuideDetailResponse(deps, parsed.plugin);
    if (!detailResponse.ok || !('plugin' in detailResponse) || sessionId === undefined) {
      return detailResponse;
    }
    const grant = grantStore.effectiveGrant(sessionId, parsed.plugin);
    if (grant === undefined) {
      return { ok: false, error: pluginNotMentionedError(parsed.plugin) };
    }
    return { ok: true, plugin: filterDetailForGrant(detailResponse.plugin, grant) };
  };
}
