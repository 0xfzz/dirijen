/**
 * Harness-neutral integration provisioning contract.
 *
 * A host can ship portable capabilities — a skill file and a persistent MCP
 * server entry — and ask each adapter whether its harness already has them and
 * to install them into that harness's own user-level configuration. The
 * protocol carries only neutral descriptors; paths and config formats stay in
 * the wrapper.
 */
import type { McpServerSpec } from './adapter.ts';

export type IntegrationKind = 'skill' | 'mcp';

/** One portable capability a host wants a harness to know about. */
export interface IntegrationTarget {
  /** Stable caller-chosen id, echoed on every status. */
  id: string;
  kind: IntegrationKind;
  /** Skill directory name, or MCP server name. */
  name: string;
  title?: string;
  description?: string;
  /** Canonical `SKILL.md` content for a skill integration. */
  skill?: { content: string };
  /** Persistent server definition for an MCP integration. */
  mcp?: McpServerSpec;
}

export interface IntegrationStatus {
  id: string;
  kind: IntegrationKind;
  /** Present in a location the harness discovers. */
  installed: boolean;
  /** Whether the adapter knows how to inspect/install this integration kind. */
  supported: boolean;
  /** Whether the installed copy matches the canonical target definition. */
  upToDate?: boolean;
  /** Credential-free location or config scope where it was found. */
  location?: string;
  /** Short human-readable note for missing/disabled/outdated states. */
  detail?: string;
}

export interface IntegrationInspectOptions {
  targets: readonly IntegrationTarget[];
  cwd?: string;
  env?: Record<string, string>;
}

export interface IntegrationInstallOptions {
  target: IntegrationTarget;
  cwd?: string;
  env?: Record<string, string>;
}
