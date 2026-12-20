/**
 * Built-in harness tool catalog offered from the web UI.
 *
 * Each entry is a declarative tool contribution (a portable skill, an MCP
 * server, or a future harness integration kind). Adding a new Dirijen tool
 * only requires registering its target payload here; the HTTP routes, adapter
 * inspection/install contract, and Tools settings pane stay generic.
 *
 * Payloads stay server-side; the client receives only metadata and
 * inspection/install statuses.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeFileSystem } from '@dirijen/platform/fs';
import type { IntegrationKind, IntegrationTarget } from '@dirijen/protocol';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_PATH = resolve(HERE, '..', '..', '..', '..', '.agents', 'skills', 'dirijen-recall', 'SKILL.md');
const AGENT_SKILL_PATH = resolve(
  HERE,
  '..',
  '..',
  '..',
  '..',
  '.agents',
  'skills',
  'dirijen-agent',
  'SKILL.md',
);

export interface BuiltinToolPayload {
  readonly skill?: IntegrationTarget['skill'];
  readonly mcp?: IntegrationTarget['mcp'];
}

export interface BuiltinToolContribution {
  readonly id: string;
  readonly kind: IntegrationKind;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly load: (ctx: { readonly bin: string }) => Promise<BuiltinToolPayload>;
}

/**
 * Host-shipped tools. Keep each item self-contained so adding future skills or
 * MCP servers is one registry entry, never a UI or route branch.
 */
const BUILTIN_TOOL_CONTRIBUTIONS: readonly BuiltinToolContribution[] = [
  {
    id: 'dirijen-recall-skill',
    kind: 'skill',
    name: 'dirijen-recall',
    title: 'Recall skill',
    description: 'Optional explicit-invocation guidance for searching past sessions and expanding pointers.',
    async load() {
      let content: string;
      try {
        content = await nodeFileSystem.readFile(SKILL_PATH, 'utf8');
      } catch {
        throw new Error('built-in recall skill is unavailable');
      }
      return { skill: { content } };
    },
  },
  {
    id: 'dirijen-agent-skill',
    kind: 'skill',
    name: 'dirijen-agent',
    title: 'Agent coordination skill',
    description: 'Guidance for catalog-routed spawning, peer messaging, worktrees, and reporting.',
    async load() {
      let content: string;
      try {
        content = await nodeFileSystem.readFile(AGENT_SKILL_PATH, 'utf8');
      } catch {
        throw new Error('built-in dirijen-agent skill is unavailable');
      }
      return { skill: { content } };
    },
  },
  {
    id: 'dirijen-recall-mcp',
    kind: 'mcp',
    name: 'dirijen-recall',
    title: 'Recall MCP server',
    description: 'Read-only stdio MCP server exposing recall search, view, and session listing tools.',
    async load({ bin }) {
      return {
        mcp: {
          name: 'dirijen-recall',
          transport: 'stdio',
          command: bin,
          args: ['recall', 'mcp'],
        },
      };
    },
  },
];

let cachedTargets: Promise<IntegrationTarget[]> | undefined;

async function loadBuiltinTargets(): Promise<IntegrationTarget[]> {
  const bin = process.env['DIRIJEN_BIN']?.trim() || 'dirijen';
  return Promise.all(
    BUILTIN_TOOL_CONTRIBUTIONS.map(async (contribution): Promise<IntegrationTarget> => {
      const payload = await contribution.load({ bin });
      const target: IntegrationTarget = {
        id: contribution.id,
        kind: contribution.kind,
        name: contribution.name,
        title: contribution.title,
        description: contribution.description,
      };
      if (payload.skill !== undefined) return { ...target, skill: payload.skill };
      if (payload.mcp !== undefined) return { ...target, mcp: payload.mcp };
      return target;
    }),
  );
}

export function builtinIntegrationTargets(): Promise<IntegrationTarget[]> {
  cachedTargets ??= loadBuiltinTargets().catch((error: unknown) => {
    cachedTargets = undefined;
    throw error;
  });
  return cachedTargets;
}
