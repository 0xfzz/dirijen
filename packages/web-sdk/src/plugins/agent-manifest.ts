/**
 * The optional `agent` block of a plugin manifest: what job a plugin does for an agent.
 *
 * It is data only. The host uses it to offer "Auto" mode (an agent may use the plugin
 * without an `@plugin:` mention) and to stop two Auto plugins from claiming one job.
 * Every string is a single short line, because it may be shown to an agent as a card.
 */

export interface PluginAgentManifest {
  /** Job ids this plugin does, such as `tasks.board`. At most one Auto plugin may hold a claim. */
  readonly claims: readonly string[];
  /** One line: when an agent should use this plugin. */
  readonly useWhen: string;
  /** One line: when it should not. */
  readonly avoidWhen?: string;
}

export const AGENT_CLAIM_RE = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;
export const AGENT_MAX_CLAIMS = 8;
export const AGENT_LINE_MAX_CHARS = 200;

const hasControlChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

function lineProblem(field: string, value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return `agent.${field} must be a non-empty string`;
  if (value.length > AGENT_LINE_MAX_CHARS)
    return `agent.${field} must be at most ${AGENT_LINE_MAX_CHARS} characters`;
  if (hasControlChars(value)) return `agent.${field} must be a single line`;
  return undefined;
}

/** Problems with a manifest `agent` block; empty when it is valid (or absent). */
export function agentManifestProblems(
  value: unknown,
  capabilities: readonly unknown[] | undefined,
): string[] {
  if (value === undefined) return [];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return ['agent must be an object'];
  }
  const record = value as Record<string, unknown>;
  const problems: string[] = [];
  const claims = record['claims'];
  if (!Array.isArray(claims) || claims.length === 0 || claims.length > AGENT_MAX_CLAIMS) {
    problems.push(`agent.claims must be an array of 1 to ${AGENT_MAX_CLAIMS} job ids`);
  } else {
    const bad = claims.filter((claim) => typeof claim !== 'string' || !AGENT_CLAIM_RE.test(claim));
    if (bad.length > 0) problems.push(`agent.claims has invalid job ids: ${bad.map(String).join(', ')}`);
    if (new Set(claims).size !== claims.length) problems.push('agent.claims must not repeat a job id');
  }
  const useWhen = lineProblem('useWhen', record['useWhen']);
  if (useWhen !== undefined) problems.push(useWhen);
  if (record['avoidWhen'] !== undefined) {
    const avoidWhen = lineProblem('avoidWhen', record['avoidWhen']);
    if (avoidWhen !== undefined) problems.push(avoidWhen);
  }
  const unknownKeys = Object.keys(record).filter((key) => !['claims', 'useWhen', 'avoidWhen'].includes(key));
  if (unknownKeys.length > 0) problems.push(`agent has unknown keys: ${unknownKeys.join(', ')}`);
  if (!(capabilities ?? []).includes('agent:tools')) {
    problems.push("agent requires the 'agent:tools' capability");
  }
  return problems;
}
