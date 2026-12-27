/**
 * Local `agent_guide` MCP tool: loads canonical guidance sections from the
 * bundled/runtime skill registry (`dirijen-agent` / `dirijen-recall` / recipes)
 * without requiring a host bridge.
 */

import type { RenderedSkill } from '@dirijen/runtime';
import { recipeIdFromSkillName } from '@dirijen/runtime';
import { type McpToolSpec, toolSpecFor } from './operations.ts';
import { McpToolError, type McpToolHandler } from './protocol.ts';
import type { SkillsService } from './skills.ts';

export interface GuideToolOptions {
  readonly skills: SkillsService;
}

export interface RegisteredGuideTool {
  readonly spec: McpToolSpec;
  readonly handler: McpToolHandler;
}

const SECTION_SKILLS: Readonly<Record<string, string>> = {
  coordination: 'dirijen-agent',
  agent: 'dirijen-agent',
  recall: 'dirijen-recall',
};

function normalizeRecipeName(raw: string): string {
  const trimmed = raw.trim();
  const normalized = trimmed.startsWith('dirijen-recipe-') ? trimmed : `dirijen-recipe-${trimmed}`;
  if (recipeIdFromSkillName(normalized) === undefined) {
    throw new McpToolError(
      'INVALID_PARAMS',
      "agent_guide 'recipe' must be a valid recipe id such as council or dirijen-recipe-council",
    );
  }
  return normalized;
}

function resolveSkillName(args: Record<string, unknown>): { section: string; skillName: string } {
  const recipeArg = typeof args['recipe'] === 'string' ? args['recipe'].trim() : '';
  const sectionRaw = typeof args['section'] === 'string' ? args['section'].trim() : '';
  if (recipeArg !== '') {
    return { section: 'recipe', skillName: normalizeRecipeName(recipeArg) };
  }
  if (sectionRaw === 'recipe') {
    return { section: 'recipe-list', skillName: '' };
  }
  if (sectionRaw === 'skills') return { section: 'skills', skillName: '' };
  const section = sectionRaw === '' ? 'coordination' : sectionRaw;
  const skillName = SECTION_SKILLS[section];
  if (skillName === undefined) {
    throw new McpToolError(
      'INVALID_PARAMS',
      "agent_guide 'section' must be one of: coordination, recall, recipe, skills",
    );
  }
  return { section, skillName };
}

async function recipeIndex(service: SkillsService): Promise<{
  readonly section: 'recipe';
  readonly recipes: readonly {
    readonly name: string;
    readonly description: string;
    readonly uri: string;
  }[];
}> {
  const entries = await service.listEntries();
  return {
    section: 'recipe',
    recipes: entries
      .filter((entry) => typeof entry.frontmatter['name'] === 'string')
      .map((entry) => ({
        name: String(entry.frontmatter['name']),
        description:
          typeof entry.frontmatter['description'] === 'string' ? entry.frontmatter['description'] : '',
        uri: entry.uri,
      }))
      .filter((entry) => recipeIdFromSkillName(entry.name) !== undefined),
  };
}

function guideHandler(options: GuideToolOptions): McpToolHandler {
  return async (args) => {
    const resolved = resolveSkillName(args);
    if (resolved.section === 'skills') {
      const entries = await options.skills.listEntries();
      return {
        section: 'skills',
        skills: entries.map((entry) => ({
          uri: entry.uri,
          frontmatter: entry.frontmatter,
          resources: entry.resources === 'dynamic' ? 'dynamic' : entry.resources.length,
        })),
      };
    }
    if (resolved.section === 'recipe-list') {
      return recipeIndex(options.skills);
    }
    const role =
      typeof args['role'] === 'string' && args['role'].trim() !== '' ? args['role'].trim() : undefined;
    let skill: RenderedSkill | undefined;
    try {
      skill = await options.skills.loadSkill(resolved.skillName, role !== undefined ? { role } : undefined);
    } catch (error) {
      if (error instanceof McpToolError) throw error;
      throw new McpToolError('SKILLS_UNAVAILABLE', 'failed to load bundled skill guidance');
    }
    if (skill === undefined) {
      throw new McpToolError('SKILL_NOT_FOUND', `unknown guide skill '${resolved.skillName}'`, {
        nextStep: 'Call agent_guide({ section: "skills" }) to list available skills.',
      });
    }
    return {
      section: resolved.section,
      ...(role !== undefined ? { role } : {}),
      ...(resolved.section === 'recipe' ? { recipe: skill.name.replace(/^dirijen-recipe-/, '') } : {}),
      name: skill.name,
      description: skill.description,
      ...(skill.version !== undefined ? { version: skill.version } : {}),
      digest: skill.digest,
      resources: skill.resources,
      content: skill.skillFile.content,
      files: skill.files.map((file) => ({
        path: file.path,
        bytes: file.bytes,
        sha256: file.sha256,
      })),
    };
  };
}

export function createGuideTool(options: GuideToolOptions): RegisteredGuideTool {
  const spec = toolSpecFor('agent_guide');
  if (spec === undefined) throw new McpToolError('INTERNAL_ERROR', 'agent_guide tool spec missing');
  return { spec, handler: guideHandler(options) };
}
