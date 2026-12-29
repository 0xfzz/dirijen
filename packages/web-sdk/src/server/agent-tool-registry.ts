/**
 * Generation-stamped pure agent-tool registry.
 *
 * Internal storage is a per-plugin generation map; every helper is a focused
 * pure function so the public `createAgentToolRegistry` facade stays thin.
 */
import { HttpError } from '../shared/http-error.ts';
import { isPlainRecord, textByteLength } from './agent-tool-json.ts';
import { normalizeAgentToolSchema } from './agent-tool-schema.ts';
import {
  AGENT_TOOL_DEFAULT_TIMEOUT_MS,
  AGENT_TOOL_MAX_GUIDE_BYTES,
  AGENT_TOOL_MAX_TIMEOUT_MS,
  AGENT_TOOL_NAME_RE,
  type AgentToolDescriptor,
  type AgentToolGuide,
  type AgentToolGuideMetadata,
  type AgentToolHandler,
  type AgentToolJsonSchema,
  type AgentToolPluginSnapshot,
  type AgentToolRegistry,
  PLUGIN_ID_RE,
  type PluginAgentToolSpec,
  type RegisteredAgentGuide,
  type RegisteredAgentTool,
} from './agent-tool-types.ts';

interface GenerationState {
  generation: number;
  active: boolean;
  readonly tools: Map<string, RegisteredAgentTool>;
  guide: RegisteredAgentGuide | null;
}

type Generations = Map<string, GenerationState>;

interface ParsedToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: AgentToolJsonSchema;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly timeoutMs: number;
}

const requirePluginId = (pluginId: string): void => {
  if (!PLUGIN_ID_RE.test(pluginId)) {
    throw new HttpError(
      400,
      'INVALID_AGENT_TOOL',
      `invalid plugin id '${pluginId}' for agent tool registration`,
    );
  }
};

const activeGenerationOf = (
  generations: Generations,
  pluginId: string,
  generation: number,
): GenerationState => {
  const state = generations.get(pluginId);
  if (state === undefined || !state.active || state.generation !== generation) {
    throw new HttpError(
      409,
      'AGENT_TOOL_STALE_GENERATION',
      `agent tool registration for plugin '${pluginId}' targets an inactive generation`,
    );
  }
  return state;
};

const lookupTool = (
  generations: Generations,
  pluginId: string,
  name: string,
): RegisteredAgentTool | undefined => {
  const state = generations.get(pluginId);
  if (state === undefined || !state.active) return undefined;
  return state.tools.get(name);
};

const parseToolName = (rawSpec: Record<string, unknown>): string => {
  const name = rawSpec['name'];
  if (typeof name !== 'string' || !AGENT_TOOL_NAME_RE.test(name)) {
    throw new HttpError(400, 'INVALID_AGENT_TOOL', `agent tool name must match ${AGENT_TOOL_NAME_RE.source}`);
  }
  return name;
};

const parseToolDescription = (rawSpec: Record<string, unknown>): string => {
  const description = rawSpec['description'];
  if (typeof description !== 'string' || description.trim() === '') {
    throw new HttpError(400, 'INVALID_AGENT_TOOL', 'agent tool description is required');
  }
  if (description.length > 2048) {
    throw new HttpError(400, 'INVALID_AGENT_TOOL', 'agent tool description is too long');
  }
  return description.trim();
};

const parseToolReadOnly = (rawSpec: Record<string, unknown>): boolean => {
  const rawReadOnly = rawSpec['readOnly'];
  if (rawReadOnly !== undefined && typeof rawReadOnly !== 'boolean') {
    throw new HttpError(400, 'INVALID_AGENT_TOOL', 'agent tool readOnly must be a boolean');
  }
  return rawReadOnly === true;
};

const parseToolDestructive = (rawSpec: Record<string, unknown>, readOnly: boolean): boolean => {
  const rawDestructive = rawSpec['destructive'];
  if (rawDestructive !== undefined && typeof rawDestructive !== 'boolean') {
    throw new HttpError(400, 'INVALID_AGENT_TOOL', 'agent tool destructive must be a boolean');
  }
  if (readOnly) return false;
  return rawDestructive !== false;
};

const parseToolTimeout = (rawSpec: Record<string, unknown>): number => {
  const rawTimeout = rawSpec['timeoutMs'];
  if (rawTimeout === undefined) return AGENT_TOOL_DEFAULT_TIMEOUT_MS;
  if (typeof rawTimeout !== 'number' || !Number.isFinite(rawTimeout) || rawTimeout <= 0) {
    throw new HttpError(400, 'INVALID_AGENT_TOOL', 'agent tool timeoutMs must be a positive finite number');
  }
  return Math.min(AGENT_TOOL_MAX_TIMEOUT_MS, Math.max(1, Math.floor(rawTimeout)));
};

const parseToolRegistrationSpec = (rawSpec: unknown, handler: unknown): ParsedToolSpec => {
  if (typeof handler !== 'function') {
    throw new HttpError(400, 'INVALID_AGENT_TOOL', 'agent tool handler must be a function');
  }
  if (!isPlainRecord(rawSpec)) {
    throw new HttpError(400, 'INVALID_AGENT_TOOL', 'agent tool spec must be an object');
  }
  const readOnly = parseToolReadOnly(rawSpec);
  return {
    name: parseToolName(rawSpec),
    description: parseToolDescription(rawSpec),
    inputSchema: normalizeAgentToolSchema(rawSpec['inputSchema']),
    readOnly,
    destructive: parseToolDestructive(rawSpec, readOnly),
    timeoutMs: parseToolTimeout(rawSpec),
  };
};

const beginGenerationFor = (generations: Generations, pluginId: string): number => {
  requirePluginId(pluginId);
  const existing = generations.get(pluginId);
  const next = existing === undefined ? 1 : existing.generation + 1;
  const state: GenerationState = {
    generation: next,
    active: true,
    tools: new Map<string, RegisteredAgentTool>(),
    guide: null,
  };
  generations.set(pluginId, state);
  return next;
};

const endGenerationFor = (generations: Generations, pluginId: string): void => {
  const state = generations.get(pluginId);
  if (state === undefined) return;
  state.active = false;
  state.tools.clear();
  state.guide = null;
};

const currentGenerationFor = (generations: Generations, pluginId: string): number | undefined => {
  const state = generations.get(pluginId);
  return state?.active ? state.generation : undefined;
};

const isGenerationActiveFor = (generations: Generations, pluginId: string, generation: number): boolean => {
  const state = generations.get(pluginId);
  return state?.active === true && state.generation === generation;
};

const createToolDisposer = (
  generations: Generations,
  pluginId: string,
  generation: number,
  name: string,
  entry: RegisteredAgentTool,
): (() => void) => {
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = generations.get(pluginId);
    if (
      current === undefined ||
      !current.active ||
      current.generation !== generation ||
      current.tools.get(name) !== entry
    ) {
      return;
    }
    current.tools.delete(name);
  };
};

const registerToolFor = (
  generations: Generations,
  pluginId: string,
  generation: number,
  spec: PluginAgentToolSpec,
  handler: AgentToolHandler,
): (() => void) => {
  const state = activeGenerationOf(generations, pluginId, generation);
  const parsed = parseToolRegistrationSpec(spec, handler);
  if (state.tools.has(parsed.name)) {
    throw new HttpError(
      409,
      'AGENT_TOOL_DUPLICATE',
      `plugin '${pluginId}' already registered agent tool '${parsed.name}'`,
    );
  }
  const entry: RegisteredAgentTool = Object.freeze({
    id: `${pluginId}.${parsed.name}`,
    pluginId,
    name: parsed.name,
    description: parsed.description,
    inputSchema: parsed.inputSchema,
    readOnly: parsed.readOnly,
    destructive: parsed.destructive,
    timeoutMs: parsed.timeoutMs,
    generation,
    handler,
  });
  state.tools.set(parsed.name, entry);
  return createToolDisposer(generations, pluginId, generation, parsed.name, entry);
};

const GUIDE_METADATA_FIELDS: ReadonlySet<string> = new Set(['title', 'description', 'summary']);

const readGuideMetadataField = (
  metadata: Record<string, unknown>,
  key: 'title' | 'description' | 'summary',
): string | undefined => {
  const value = metadata[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new HttpError(400, 'INVALID_AGENT_TOOL_GUIDE', `guide metadata '${key}' must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > 512) {
    throw new HttpError(400, 'INVALID_AGENT_TOOL_GUIDE', `guide metadata '${key}' is too long`);
  }
  return trimmed;
};

const normalizeGuideMetadata = (metadata: unknown): AgentToolGuideMetadata | undefined => {
  if (metadata === undefined) return undefined;
  if (!isPlainRecord(metadata)) {
    throw new HttpError(400, 'INVALID_AGENT_TOOL_GUIDE', 'agent tool guide metadata must be an object');
  }
  const unsupportedKey = Object.keys(metadata).find((key) => !GUIDE_METADATA_FIELDS.has(key));
  if (unsupportedKey !== undefined) {
    throw new HttpError(
      400,
      'INVALID_AGENT_TOOL_GUIDE',
      `unsupported agent tool guide metadata field '${unsupportedKey}'`,
    );
  }
  const title = readGuideMetadataField(metadata, 'title');
  const description = readGuideMetadataField(metadata, 'description');
  const summary = readGuideMetadataField(metadata, 'summary');
  if (title === undefined && description === undefined && summary === undefined) return undefined;
  return Object.freeze({
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(summary !== undefined ? { summary } : {}),
  });
};

const createGuideDisposer = (
  generations: Generations,
  pluginId: string,
  generation: number,
  entry: RegisteredAgentGuide,
): (() => void) => {
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = generations.get(pluginId);
    if (
      current === undefined ||
      !current.active ||
      current.generation !== generation ||
      current.guide !== entry
    ) {
      return;
    }
    current.guide = null;
  };
};

const registerGuideFor = (
  generations: Generations,
  pluginId: string,
  generation: number,
  markdown: string,
  metadata: AgentToolGuideMetadata | undefined,
): (() => void) => {
  const state = activeGenerationOf(generations, pluginId, generation);
  if (typeof markdown !== 'string' || markdown.trim() === '') {
    throw new HttpError(400, 'INVALID_AGENT_TOOL_GUIDE', 'agent tool guide markdown is required');
  }
  if (textByteLength(markdown) > AGENT_TOOL_MAX_GUIDE_BYTES) {
    throw new HttpError(400, 'INVALID_AGENT_TOOL_GUIDE', 'agent tool guide markdown is too large');
  }
  if (state.guide !== null) {
    throw new HttpError(
      409,
      'AGENT_TOOL_DUPLICATE',
      `plugin '${pluginId}' already registered an agent tool guide`,
    );
  }
  const normalizedMetadata = normalizeGuideMetadata(metadata);
  const entry: RegisteredAgentGuide = Object.freeze({
    pluginId,
    markdown,
    ...(normalizedMetadata !== undefined ? { metadata: normalizedMetadata } : {}),
    generation,
  });
  state.guide = entry;
  return createGuideDisposer(generations, pluginId, generation, entry);
};

const descriptorOf = (tool: RegisteredAgentTool): AgentToolDescriptor =>
  Object.freeze({
    id: tool.id,
    pluginId: tool.pluginId,
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    readOnly: tool.readOnly,
    destructive: tool.destructive,
    timeoutMs: tool.timeoutMs,
  });

const guideSnapshotOf = (guide: RegisteredAgentGuide): AgentToolGuide =>
  Object.freeze({
    pluginId: guide.pluginId,
    markdown: guide.markdown,
    ...(guide.metadata !== undefined ? { metadata: guide.metadata } : {}),
  });

const snapshotPluginFor = (
  generations: Generations,
  pluginId: string,
): AgentToolPluginSnapshot | undefined => {
  const state = generations.get(pluginId);
  if (state === undefined || !state.active) return undefined;
  const tools = [...state.tools.values()]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(descriptorOf);
  return Object.freeze({
    pluginId,
    generation: state.generation,
    tools: Object.freeze(tools),
    guide: state.guide === null ? null : guideSnapshotOf(state.guide),
  });
};

const snapshotAllFor = (generations: Generations): readonly AgentToolPluginSnapshot[] => {
  const snapshots: AgentToolPluginSnapshot[] = [];
  const pluginIds = [...generations.keys()].sort();
  for (let i = 0; i < pluginIds.length; i += 1) {
    const pluginId = pluginIds[i];
    if (pluginId === undefined) continue;
    const snapshot = snapshotPluginFor(generations, pluginId);
    if (snapshot !== undefined) snapshots.push(snapshot);
  }
  return Object.freeze(snapshots);
};

const getToolByCanonicalIdFor = (
  generations: Generations,
  canonicalId: string,
): RegisteredAgentTool | undefined => {
  const dot = canonicalId.indexOf('.');
  if (dot <= 0 || dot === canonicalId.length - 1) return undefined;
  const pluginId = canonicalId.slice(0, dot);
  const name = canonicalId.slice(dot + 1);
  if (name.includes('.')) return undefined;
  return lookupTool(generations, pluginId, name);
};

const getGuideFor = (generations: Generations, pluginId: string): RegisteredAgentGuide | undefined => {
  const state = generations.get(pluginId);
  if (state === undefined || !state.active || state.guide === null) return undefined;
  return state.guide;
};

/** Create an empty pure agent-tool registry (one host owns one registry). */
export function createAgentToolRegistry(): AgentToolRegistry {
  const generations: Generations = new Map<string, GenerationState>();
  return {
    beginGeneration: (pluginId) => beginGenerationFor(generations, pluginId),
    endGeneration: (pluginId) => endGenerationFor(generations, pluginId),
    currentGeneration: (pluginId) => currentGenerationFor(generations, pluginId),
    isGenerationActive: (pluginId, generation) => isGenerationActiveFor(generations, pluginId, generation),
    registerTool: (pluginId, generation, spec, handler) =>
      registerToolFor(generations, pluginId, generation, spec, handler),
    registerGuide: (pluginId, generation, markdown, metadata) =>
      registerGuideFor(generations, pluginId, generation, markdown, metadata),
    getTool: (pluginId, name) => lookupTool(generations, pluginId, name),
    getToolByCanonicalId: (canonicalId) => getToolByCanonicalIdFor(generations, canonicalId),
    getGuide: (pluginId) => getGuideFor(generations, pluginId),
    snapshotPlugin: (pluginId) => snapshotPluginFor(generations, pluginId),
    snapshot: () => snapshotAllFor(generations),
  };
}
