/**
 * MCP Skills extension (SEP-2640) serving and the fallback `skill_load` tool.
 *
 * Uses the host bridge `/v1/skills` endpoint when the session has a bridge;
 * recall-only hosts fall back to the canonical bundled runtime assets. All
 * served manifest digests/sizes are computed from the exact bytes returned by
 * `resources/read`, and strict `skill://dirijen/<name>/<path>` parsing rejects
 * traversal, percent-encoding, query/hash, and unknown names.
 */

import { sha256Hex } from '@dirijen/platform';
import { nodeFileSystem } from '@dirijen/platform/fs';
import { errorMessage } from '@dirijen/protocol';
import {
  createSkillAssetLoader,
  createSkillRegistry,
  isSkillName,
  parseSkillFrontmatter,
  parseSkillResourceUri,
  type RenderedSkill,
  type RenderedSkillFile,
  recipeIdFromSkillName,
  SKILL_FILE_NAME,
  type SkillRegistry,
  type SkillRenderContext,
  type SkillResourceDescriptor,
  type SkillResourceRead,
  type SkillSummary,
  skillDigest,
  skillResourceUri,
} from '@dirijen/runtime';
import type { BridgeClient } from './bridge-client.ts';
import { toolSpecFor } from './operations.ts';
import { McpToolError, type McpToolHandler } from './protocol.ts';

export interface SkillsProvider {
  readonly backend: 'bridge' | 'local';
  list(context?: SkillRenderContext): Promise<readonly SkillSummary[]>;
  get(name: string, context?: SkillRenderContext): Promise<RenderedSkill | undefined>;
  read(uri: string, context?: SkillRenderContext): Promise<SkillResourceRead | undefined>;
}

export interface SkillsProviderOptions {
  readonly bridge?: BridgeClient;
  readonly registry?: SkillRegistry;
  readonly sessionId?: string;
  readonly context?: SkillRenderContext;
}

export interface SkillManifestResource {
  readonly uri: string;
  readonly digest: string;
  readonly size: number;
}

export interface SkillEntry {
  readonly uri: string;
  readonly frontmatter: Readonly<Record<string, unknown>>;
  readonly resources: readonly SkillManifestResource[] | 'dynamic';
}

export interface SkillListResult {
  readonly resultType: 'complete';
  readonly skills: readonly SkillEntry[];
  readonly ttlMs: number;
  readonly cacheScope: 'public' | 'private';
}

export interface SkillGetResult {
  readonly resultType: 'complete';
  readonly skill: SkillEntry;
  readonly ttlMs: number;
  readonly cacheScope: 'public' | 'private';
}

export interface SkillsService {
  readonly backend: 'bridge' | 'local';
  listEntries(context?: SkillRenderContext): Promise<readonly SkillEntry[]>;
  getEntry(uriOrName: string, context?: SkillRenderContext): Promise<SkillEntry | undefined>;
  readResource(uri: string, context?: SkillRenderContext): Promise<SkillResourceRead | undefined>;
  loadSkill(name: string, context?: SkillRenderContext): Promise<RenderedSkill | undefined>;
  resourceDescriptors(context?: SkillRenderContext): Promise<readonly SkillResourceDescriptor[]>;
}

const RESULT_TTL_MS = 300_000;

function mergeContext(
  defaults: SkillRenderContext,
  extra: SkillRenderContext | undefined,
): SkillRenderContext {
  return {
    ...defaults,
    ...(extra ?? {}),
    toolSurface: extra?.toolSurface ?? defaults.toolSurface ?? 'mcp',
  };
}

function contextRecord(context: SkillRenderContext): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    if (value !== undefined) record[key] = value;
  }
  return record;
}

function normalizeFile(value: unknown): RenderedSkillFile | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const path = record['path'];
  const content = record['content'];
  if (typeof path !== 'string' || typeof content !== 'string') return null;
  return {
    path,
    content,
    bytes: Buffer.byteLength(content, 'utf8'),
    sha256: sha256Hex(content),
  };
}

function normalizeRenderedSkill(value: unknown): RenderedSkill | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const name = record['name'];
  if (typeof name !== 'string' || !Array.isArray(record['files'])) return null;
  const files: RenderedSkillFile[] = [];
  for (const raw of record['files']) {
    const file = normalizeFile(raw);
    if (file === null) return null;
    files.push(file);
  }
  const skillFile = files.find((file) => file.path === SKILL_FILE_NAME) ?? files[0];
  if (skillFile === undefined) return null;
  const description = typeof record['description'] === 'string' ? record['description'] : '';
  const triggers = Array.isArray(record['triggers'])
    ? record['triggers'].filter((entry): entry is string => typeof entry === 'string')
    : [];
  const recipeId = recipeIdFromSkillName(name);
  const kind = recipeId === undefined ? 'builtin' : 'recipe';
  const resources = record['resources'] === 'dynamic' ? 'dynamic' : 'static';
  return {
    name,
    kind,
    ...(recipeId !== undefined ? { recipeId } : {}),
    description,
    triggers,
    ...(typeof record['version'] === 'string' ? { version: record['version'] } : {}),
    digest: typeof record['digest'] === 'string' ? record['digest'] : skillDigest(files),
    resources,
    files,
    skillFile,
  };
}

function normalizeSummary(value: unknown): SkillSummary | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const name = record['name'];
  if (typeof name !== 'string') return null;
  const recipeId = recipeIdFromSkillName(name);
  return {
    name,
    kind: recipeId === undefined ? 'builtin' : 'recipe',
    ...(recipeId !== undefined ? { recipeId } : {}),
    description: typeof record['description'] === 'string' ? record['description'] : '',
    triggers: Array.isArray(record['triggers'])
      ? record['triggers'].filter((entry): entry is string => typeof entry === 'string')
      : [],
    ...(typeof record['version'] === 'string' ? { version: record['version'] } : {}),
    digest: typeof record['digest'] === 'string' ? record['digest'] : '',
    resources: record['resources'] === 'dynamic' ? 'dynamic' : 'static',
  };
}

function normalizeResourceRead(value: unknown): SkillResourceRead | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const uri = record['uri'];
  const name = record['name'];
  const path = record['path'];
  const content = record['content'];
  if (
    typeof uri !== 'string' ||
    typeof name !== 'string' ||
    typeof path !== 'string' ||
    typeof content !== 'string'
  ) {
    return null;
  }
  return {
    uri,
    name,
    path,
    content,
    bytes: Buffer.byteLength(content, 'utf8'),
    sha256: sha256Hex(content),
    digest: typeof record['digest'] === 'string' ? record['digest'] : '',
    resources: record['resources'] === 'dynamic' ? 'dynamic' : 'static',
    ...(typeof record['version'] === 'string' ? { version: record['version'] } : {}),
  };
}

function createLocalProvider(options: SkillsProviderOptions, defaults: SkillRenderContext): SkillsProvider {
  const registry = options.registry ?? createSkillRegistry(createSkillAssetLoader({ fs: nodeFileSystem }));
  return {
    backend: 'local',
    list: (context) => registry.list(mergeContext(defaults, context)),
    get: (name, context) => registry.get(name, mergeContext(defaults, context)),
    read: (uri, context) => registry.readResource(uri, mergeContext(defaults, context)),
  };
}

function createBridgeProvider(bridge: BridgeClient, defaults: SkillRenderContext): SkillsProvider {
  return {
    backend: 'bridge',
    async list(context) {
      const result = await bridge.callSkills({
        action: 'list',
        context: contextRecord(mergeContext(defaults, context)),
      });
      if (!Array.isArray(result)) {
        throw new McpToolError('SKILLS_PROTOCOL_ERROR', 'bridge skills/list returned a non-array');
      }
      const summaries: SkillSummary[] = [];
      for (const item of result) {
        const summary = normalizeSummary(item);
        if (summary === null) {
          throw new McpToolError('SKILLS_PROTOCOL_ERROR', 'bridge skills/list returned an invalid entry');
        }
        summaries.push(summary);
      }
      return summaries;
    },
    async get(name, context) {
      let result: unknown;
      try {
        result = await bridge.callSkills({
          action: 'get',
          name,
          context: contextRecord(mergeContext(defaults, context)),
        });
      } catch (error) {
        if (error instanceof McpToolError && error.code === 'SKILL_NOT_FOUND') return undefined;
        throw error;
      }
      if (result === null || result === undefined) return undefined;
      const skill = normalizeRenderedSkill(result);
      if (skill === null) {
        throw new McpToolError('SKILLS_PROTOCOL_ERROR', 'bridge skills/get returned an invalid skill');
      }
      return skill;
    },
    async read(uri, context) {
      const parsed = parseSkillResourceUri(uri);
      if (parsed === null) return undefined;
      let result: unknown;
      try {
        result = await bridge.callSkills({
          action: 'read',
          uri,
          context: contextRecord(mergeContext(defaults, context)),
        });
      } catch (error) {
        if (error instanceof McpToolError && error.code === 'SKILL_NOT_FOUND') return undefined;
        throw error;
      }
      if (result === null || result === undefined) return undefined;
      const resource = normalizeResourceRead(result);
      if (resource === null) {
        throw new McpToolError('SKILLS_PROTOCOL_ERROR', 'bridge skills/read returned an invalid resource');
      }
      if (resource.uri !== uri || resource.name !== parsed.name || resource.path !== parsed.path) {
        throw new McpToolError('SKILLS_PROTOCOL_ERROR', 'bridge skills/read returned a mismatched resource');
      }
      return resource;
    },
  };
}

export function createSkillsProvider(options: SkillsProviderOptions = {}): SkillsProvider {
  const defaults: SkillRenderContext = {
    toolSurface: 'mcp',
    ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
    ...(options.context ?? {}),
  };
  if (options.bridge?.configured === true) {
    return createBridgeProvider(options.bridge, defaults);
  }
  return createLocalProvider(options, defaults);
}

/** Convert a rendered skill to a SEP-2640 skill entry (complete manifest or dynamic). */
export function toSkillEntry(skill: RenderedSkill): SkillEntry {
  const parsed = parseSkillFrontmatter(skill.skillFile.content);
  const frontmatter: Record<string, unknown> =
    parsed !== null
      ? { ...parsed }
      : {
          name: skill.name,
          description: skill.description,
          ...(skill.version !== undefined ? { version: skill.version } : {}),
        };
  const uri = skillResourceUri(skill.name, SKILL_FILE_NAME);
  if (skill.resources === 'dynamic') {
    return { uri, frontmatter, resources: 'dynamic' };
  }
  const manifest: SkillManifestResource[] = skill.files.map((file) => ({
    uri: skillResourceUri(skill.name, file.path),
    digest: `sha256:${file.sha256}`,
    size: file.bytes,
  }));
  return { uri, frontmatter, resources: manifest };
}

export function createSkillsService(provider: SkillsProvider): SkillsService {
  const getEntry = async (
    uriOrName: string,
    context?: SkillRenderContext,
  ): Promise<SkillEntry | undefined> => {
    let name: string;
    if (uriOrName.startsWith('skill://')) {
      const parsed = parseSkillResourceUri(uriOrName);
      if (parsed === null || parsed.path !== SKILL_FILE_NAME) return undefined;
      name = parsed.name;
    } else {
      if (!isSkillName(uriOrName)) return undefined;
      name = uriOrName;
    }
    const skill = await provider.get(name, context);
    return skill === undefined ? undefined : toSkillEntry(skill);
  };

  const listEntries = async (context?: SkillRenderContext): Promise<readonly SkillEntry[]> => {
    const summaries = await provider.list(context);
    const entries: SkillEntry[] = [];
    for (const summary of summaries) {
      const skill = await provider.get(summary.name, context);
      if (skill === undefined) continue;
      entries.push(toSkillEntry(skill));
    }
    return entries;
  };

  const staticDescriptors = (entry: SkillEntry): SkillResourceDescriptor[] => {
    if (entry.resources === 'dynamic') return [];
    const descriptors: SkillResourceDescriptor[] = [];
    for (const resource of entry.resources) {
      const parsed = parseSkillResourceUri(resource.uri);
      if (parsed === null) continue;
      const name = typeof entry.frontmatter['name'] === 'string' ? entry.frontmatter['name'] : parsed.name;
      descriptors.push({
        uri: resource.uri,
        name,
        path: parsed.path,
        bytes: resource.size,
        sha256: resource.digest.replace(/^sha256:/, ''),
        mimeType: 'text/markdown',
      });
    }
    return descriptors;
  };

  const dynamicDescriptors = async (
    entry: SkillEntry,
    context?: SkillRenderContext,
  ): Promise<SkillResourceDescriptor[]> => {
    if (entry.resources !== 'dynamic') return [];
    const parsedEntry = parseSkillResourceUri(entry.uri);
    if (parsedEntry === null) return [];
    const skill = await provider.get(parsedEntry.name, context);
    if (skill === undefined) return [];
    return skill.files.map((file) => ({
      uri: skillResourceUri(skill.name, file.path),
      name: skill.name,
      path: file.path,
      bytes: file.bytes,
      sha256: file.sha256,
      mimeType: 'text/markdown',
    }));
  };

  const resourceDescriptors = async (
    context?: SkillRenderContext,
  ): Promise<readonly SkillResourceDescriptor[]> => {
    const entries = await listEntries(context);
    const descriptors: SkillResourceDescriptor[] = [];
    for (const entry of entries) {
      descriptors.push(...staticDescriptors(entry));
      descriptors.push(...(await dynamicDescriptors(entry, context)));
    }
    return descriptors;
  };

  return {
    backend: provider.backend,
    listEntries,
    getEntry,
    async readResource(uri, context) {
      const parsed = parseSkillResourceUri(uri);
      if (parsed === null) return undefined;
      return provider.read(uri, context);
    },
    async loadSkill(name, context) {
      if (!isSkillName(name)) return undefined;
      return provider.get(name, context);
    },
    resourceDescriptors,
  };
}

function cacheScopeFor(entries: readonly SkillEntry[]): 'public' | 'private' {
  return entries.some((entry) => entry.resources === 'dynamic') ? 'private' : 'public';
}

export function skillListResult(skills: readonly SkillEntry[]): SkillListResult {
  return { resultType: 'complete', skills, ttlMs: RESULT_TTL_MS, cacheScope: cacheScopeFor(skills) };
}

export function skillGetResult(skill: SkillEntry): SkillGetResult {
  return {
    resultType: 'complete',
    skill,
    ttlMs: RESULT_TTL_MS,
    cacheScope: skill.resources === 'dynamic' ? 'private' : 'public',
  };
}

/** Build the fallback `skill_load({name})` tool handler. */
export function createSkillLoadHandler(service: SkillsService): McpToolHandler {
  return async (args) => {
    const name = typeof args['name'] === 'string' ? args['name'].trim() : '';
    if (name === '') {
      throw new McpToolError('INVALID_PARAMS', "skill_load requires 'name'");
    }
    let skill: RenderedSkill | undefined;
    try {
      skill = await service.loadSkill(name);
    } catch (error) {
      if (error instanceof McpToolError) throw error;
      throw new McpToolError('SKILLS_UNAVAILABLE', errorMessage(error));
    }
    if (skill === undefined) {
      throw new McpToolError('SKILL_NOT_FOUND', `unknown skill '${name}'`, {
        nextStep: 'Call skills/list (or agent_guide) to list available builtin and recipe skills.',
      });
    }
    return skill;
  };
}

/** Skill-load tool descriptor (used by server composition/tests). */
export function skillLoadRegisteredTool(service: SkillsService): {
  readonly spec: NonNullable<ReturnType<typeof toolSpecFor>>;
  readonly handler: McpToolHandler;
} {
  const spec = toolSpecFor('skill_load');
  if (spec === undefined) throw new McpToolError('INTERNAL_ERROR', 'skill_load tool spec missing');
  return { spec, handler: createSkillLoadHandler(service) };
}
