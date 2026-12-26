/**
 * DIRECT — exercises `packages/web-sdk/src/server/agent-tools.ts`
 * (`createAgentToolRegistry`, `endGeneration`, tool/guide registration,
 * canonical-id lookup, idempotent scoped disposal, immutable snapshots) and
 * the non-privileged `agent:tools` capability policy in
 * `plugins/manifest.ts` / `plugins/trust.ts`.
 *
 * State: `checked` flag and `failures` list (empty when every scenario holds).
 * Bounds: two plugins (`alpha`, `beta`), three generations for `alpha`, fixed
 * tool/guide specs and fixture arguments; one guarded action runs all
 * scenarios once. No generated combinations.
 * Properties: `agentToolRegistryChecksPass` — untrusted sources retain the
 * non-privileged `agent:tools` grant; canonical ids are `<pluginId>.<name>`
 * and unique; duplicate/invalid names and unsupported schemas reject; disposal
 * is idempotent and cannot remove another generation's tool; stale generations
 * reject registration and never resolve; endGeneration clears tools/guides;
 * snapshots are sorted, immutable, list only registered tools, and guides carry
 * metadata.
 * Exclusions: host dispatcher queue/timeouts/hooks/state views (covered by
 * package tests and web dispatcher tests), manifest file discovery.
 */
import { hasGrantedCapability, type PluginCapability } from '../src/plugins/manifest.ts';
import { grantedCapabilities } from '../src/plugins/trust.ts';
import { type AgentToolJsonSchema, createAgentToolRegistry } from '../src/server/agent-tools.ts';

let checked = false;
let failures: string[] = [];

const errorCodeOf = (error: unknown): string => {
  if (typeof error === 'object' && error !== null) {
    const record = error as { code?: unknown };
    return typeof record.code === 'string' ? record.code : 'UNKNOWN';
  }
  return 'UNKNOWN';
};

const expectThrows = (fn: () => unknown, expectedCode: string, label: string, found: string[]): void => {
  try {
    fn();
    found.push(`${label} did not throw`);
  } catch (error) {
    const code = errorCodeOf(error);
    if (code !== expectedCode) found.push(`${label} threw ${code} instead of ${expectedCode}`);
  }
};

const STATUS_SCHEMA: AgentToolJsonSchema = {
  type: 'object',
  properties: {
    verbose: { type: 'boolean' },
    mode: { type: 'string', enum: ['brief', 'full'] },
  },
  required: [],
  additionalProperties: false,
};

export const checkAgentToolRegistry = () => {
  if (checked) return;
  checked = true;
  const found: string[] = [];

  // Non-privileged capability: an untrusted source keeps agent:tools.
  const untrustedCaps = grantedCapabilities(
    {
      layer: 'user',
      source: 'user',
      manifest: { capabilities: ['agent:tools', 'wire:override'] satisfies readonly PluginCapability[] },
    },
    undefined,
  );
  if (!untrustedCaps.includes('agent:tools')) found.push('untrusted source lost agent:tools');
  if (untrustedCaps.includes('wire:override')) found.push('untrusted source kept privileged wire:override');
  if (!hasGrantedCapability(untrustedCaps, 'agent:tools'))
    found.push('hasGrantedCapability missed agent:tools');

  const registry = createAgentToolRegistry();
  const alphaGen1 = registry.beginGeneration('alpha');
  const betaGen1 = registry.beginGeneration('beta');
  if (alphaGen1 !== 1 || betaGen1 !== 1) found.push('generation counters did not start at 1');
  if (registry.currentGeneration('alpha') !== 1) found.push('currentGeneration mismatch');
  if (!registry.isGenerationActive('alpha', alphaGen1)) found.push('new generation not active');

  const disposeAlphaStatus = registry.registerTool(
    'alpha',
    alphaGen1,
    {
      name: 'status',
      description: 'Read alpha status',
      inputSchema: STATUS_SCHEMA,
      readOnly: true,
    },
    () => ({ ok: true }),
  );
  const disposeBetaStatus = registry.registerTool(
    'beta',
    betaGen1,
    {
      name: 'status',
      description: 'Read beta status',
      inputSchema: STATUS_SCHEMA,
    },
    () => ({ ok: true }),
  );
  const disposeBetaOther = registry.registerTool(
    'beta',
    betaGen1,
    {
      name: 'other_tool',
      description: 'Second beta tool',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      timeoutMs: 5,
    },
    () => null,
  );
  const disposeGuide = registry.registerGuide('beta', betaGen1, '# Beta guide', {
    title: 'Beta',
    summary: 'Beta tools',
  });

  const alphaTool = registry.getTool('alpha', 'status');
  const betaTool = registry.getTool('beta', 'status');
  if (alphaTool?.id !== 'alpha.status' || alphaTool.generation !== alphaGen1) {
    found.push('canonical alpha status id/generation mismatch');
  }
  if (betaTool?.id !== 'beta.status' || betaTool.generation !== betaGen1) {
    found.push('canonical beta status id/generation mismatch');
  }
  if (alphaTool?.timeoutMs !== 30_000) found.push('default timeout not 30000ms');
  if (registry.getTool('beta', 'other_tool')?.timeoutMs !== 5) found.push('explicit timeout not kept');
  if (registry.getToolByCanonicalId('alpha.status') !== alphaTool) {
    found.push('canonical lookup failed for alpha.status');
  }
  if (registry.getToolByCanonicalId('alpha.status.extra') !== undefined) {
    found.push('malformed canonical id resolved');
  }
  if (registry.getToolByCanonicalId('missing') !== undefined) {
    found.push('plugin-only id resolved');
  }
  if (registry.getGuide('beta')?.markdown !== '# Beta guide') found.push('guide missing');
  if (registry.getGuide('beta')?.metadata?.title !== 'Beta') found.push('guide metadata missing');

  // Invalid names/specs/schemas/duplicates fail closed.
  expectThrows(
    () =>
      registry.registerTool(
        'alpha',
        alphaGen1,
        { name: 'Bad.Name', description: 'bad', inputSchema: STATUS_SCHEMA },
        () => null,
      ),
    'INVALID_AGENT_TOOL',
    'bad tool name',
    found,
  );
  expectThrows(
    () =>
      registry.registerTool(
        'alpha',
        alphaGen1,
        { name: 'status', description: 'dup', inputSchema: STATUS_SCHEMA },
        () => null,
      ),
    'AGENT_TOOL_DUPLICATE',
    'duplicate tool',
    found,
  );
  const unsupportedSchema = { type: 'object', properties: { x: { $ref: '#/x' } } };
  expectThrows(
    () =>
      registry.registerTool(
        'alpha',
        alphaGen1,
        {
          name: 'refs',
          description: 'bad schema',
          inputSchema: unsupportedSchema as AgentToolJsonSchema,
        },
        () => null,
      ),
    'INVALID_AGENT_TOOL_SCHEMA',
    'unsupported schema keyword',
    found,
  );
  expectThrows(
    () => registry.registerGuide('beta', betaGen1, '# duplicate'),
    'AGENT_TOOL_DUPLICATE',
    'duplicate guide',
    found,
  );
  expectThrows(
    () =>
      registry.registerTool(
        'alpha',
        99,
        { name: 'stale', description: 'x', inputSchema: STATUS_SCHEMA },
        () => null,
      ),
    'AGENT_TOOL_STALE_GENERATION',
    'stale generation register',
    found,
  );

  // Snapshot consistency: sorted tools, unique namespaced canonical ids,
  // immutable earlier snapshots, guide lists only registered tools.
  const snapshot1 = registry.snapshot();
  const betaSnapshot1 = snapshot1.find((entry) => entry.pluginId === 'beta');
  if (betaSnapshot1 === undefined) {
    found.push('beta missing from snapshot');
  } else {
    if (betaSnapshot1.tools.map((tool) => tool.name).join(',') !== 'other_tool,status') {
      found.push('snapshot tools not sorted by name');
    }
    if (betaSnapshot1.guide?.markdown !== '# Beta guide') found.push('snapshot guide missing');
    if (betaSnapshot1.generation !== betaGen1) found.push('snapshot generation mismatch');
  }
  const ids = snapshot1.flatMap((entry) => entry.tools.map((tool) => tool.id));
  if (new Set(ids).size !== ids.length) found.push('canonical ids not unique');
  for (const id of ids) {
    const dot = id.indexOf('.');
    if (dot <= 0 || id.includes('.', dot + 1)) found.push(`bad canonical id ${id}`);
  }
  const beforeSnapshotText = JSON.stringify(snapshot1);

  const disposeAlphaOther = registry.registerTool(
    'alpha',
    alphaGen1,
    {
      name: 'other',
      description: 'Second alpha tool',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    () => null,
  );
  if (JSON.stringify(snapshot1) !== beforeSnapshotText) {
    found.push('earlier snapshot mutated by later registration');
  }
  const alphaSnapshot2 = registry.snapshotPlugin('alpha');
  if (alphaSnapshot2?.tools.map((tool) => tool.name).join(',') !== 'other,status') {
    found.push('later snapshot missing sorted alpha tools');
  }
  if (alphaSnapshot2?.guide !== null) found.push('unguided plugin snapshot should have null guide');

  // Disposal is idempotent and scoped to the exact registration/generation.
  disposeAlphaStatus();
  disposeAlphaStatus();
  if (registry.getTool('alpha', 'status') !== undefined) found.push('dispose did not remove alpha.status');
  if (registry.getTool('beta', 'status') === undefined) found.push('alpha dispose removed beta.status');

  const disposeAlphaStatusAgain = registry.registerTool(
    'alpha',
    alphaGen1,
    { name: 'status', description: 'Read alpha status', inputSchema: STATUS_SCHEMA },
    () => null,
  );
  const reRegistered = registry.getTool('alpha', 'status');
  disposeAlphaStatus();
  if (registry.getTool('alpha', 'status') !== reRegistered) {
    found.push('old disposer removed re-registered tool');
  }
  disposeAlphaStatusAgain();
  if (registry.getTool('alpha', 'status') !== undefined) found.push('new disposer did not remove tool');

  // Generation isolation: reload hides old tools/guides; stale registration
  // fails; old disposers cannot touch the new generation.
  const alphaGen2 = registry.beginGeneration('alpha');
  if (alphaGen2 !== 2) found.push('second generation counter mismatch');
  if (registry.getTool('alpha', 'other') !== undefined) found.push('old tool visible in new generation');
  if (registry.snapshotPlugin('alpha')?.tools.length !== 0) {
    found.push('new generation snapshot retained old tools');
  }
  disposeAlphaOther();
  expectThrows(
    () =>
      registry.registerTool(
        'alpha',
        alphaGen1,
        { name: 'stale2', description: 'x', inputSchema: STATUS_SCHEMA },
        () => null,
      ),
    'AGENT_TOOL_STALE_GENERATION',
    'old generation register after reload',
    found,
  );
  const disposeGen2Status = registry.registerTool(
    'alpha',
    alphaGen2,
    { name: 'status', description: 'Read alpha status', inputSchema: STATUS_SCHEMA },
    () => null,
  );
  disposeAlphaStatusAgain();
  if (registry.getTool('alpha', 'status')?.generation !== alphaGen2) {
    found.push('old generation disposer removed new generation tool');
  }

  registry.endGeneration('alpha');
  if (registry.currentGeneration('alpha') !== undefined)
    found.push('endGeneration left currentGeneration set');
  if (registry.isGenerationActive('alpha', alphaGen2)) found.push('ended generation reported active');
  if (registry.getTool('alpha', 'status') !== undefined) found.push('ended generation tool still resolvable');
  if (registry.snapshotPlugin('alpha') !== undefined) found.push('inactive plugin still snapshot-visible');
  registry.endGeneration('alpha');
  if (registry.beginGeneration('alpha') !== 3) found.push('generation counter not monotonic after end');
  disposeGen2Status();
  disposeBetaStatus();
  disposeBetaOther();
  disposeGuide();
  if (registry.getTool('beta', 'status') !== undefined) found.push('beta dispose failed');
  if (registry.getGuide('beta') !== undefined) found.push('guide dispose failed');

  failures = found;
};

export const agentToolRegistryChecksPass = () => {
  if (!checked) return true;
  return failures.length === 0;
};
