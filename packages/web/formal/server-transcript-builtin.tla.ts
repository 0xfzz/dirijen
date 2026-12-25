/**
 * DIRECT + MODELED — exercises `packages/web/src/server/transcript-markdown.ts`
 * directly (`registerBlockFormatter`, `toMarkdown`,
 * `transcriptMarkdownExtensionPoint`): all 14 built-in block formatters,
 * `toMarkdown` message headers/subagent labels/trimming and unknown-block
 * fallback. The extension registry's default sort calls
 * `String.prototype.localeCompare`, whose host Intl collation table TLA-ts
 * omits; the model installs a deterministic code-unit comparison shim before
 * invoking production sort. Four formatter-registry mutation scenarios
 * (priority/layer/sequence winner and disposer restore) remain MODELED: calling
 * production `registerBlockFormatter` mutates the module-level registry during
 * a TLC transition, which makes TLA-ts enumerate unbounded heap states; the
 * local registry mirrors the same priority/layer/seq winner rule.
 *
 * MODELED — mirrors the built-in integration registry in
 * `packages/web/src/server/builtin-tools.ts` (`createIntegrationRegistry`):
 * three host-shipped contributions, skill paths resolved from an
 * injected/package-relative skills directory, skill file read failure
 * messages, MCP command/args and captured `DIRIJEN_BIN` default, payload
 * precedence, per-host coalescing cache keyed by captured config, explicit
 * invalidation, plugin `register`/dispose invalidating the cache, duplicate-id
 * rejection, and failure reset-on-retry. Direct import is blocked because
 * `builtin-tools.ts` imports the platform FS binding and `host-resources.ts`
 * evaluates `node:url.fileURLToPath`, which TLA-ts cannot run.
 *
 * State: `lastCase` selects one of 29 formatter/builtin scenarios; `caseHolds`
 * records the evaluated result.
 * Bounds: fixed block fixtures per type; message roles user/assistant/tool,
 * subagent id present/absent; formatter priorities 0/10/20, layers
 * builtin/user, same id collisions; env bin absent/blank/custom; resolved
 * skillsDir null/present; contribution load success/failure; registry cache
 * none/success/failure; plugin register/dispose/duplicate; two isolated hosts;
 * 3 configured tools.
 * Properties: each built-in formatter emits its exact Markdown shape (text,
 * thinking details wrapper, tool call status + optional input/output/result
 * JSON fences, diff change default edit + unified fence, task/subagent titles
 * or ids + status, attention outcome JSON, plan step checklist, compaction,
 * notice, retry final marker, usage non-undefined key/value list or
 * `no figures reported`, error); `toMarkdown` prefixes `## role` plus
 * ` (subagent <id>)`, joins blocks/messages with newlines and trims, and
 * renders unknown types via the JSON fallback; registering a formatter with
 * higher priority or higher layer rank or later sequence wins for the same id,
 * builtin default layer/priority/pluginId apply, and disposer removes only
 * that contribution; builtin catalog exposes exactly the recall skill, agent
 * skill and recall MCP entries with documented ids/names/titles/descriptions,
 * commands `bin` + `['recall','mcp']` stdio, `DIRIJEN_BIN` trim fallback to
 * `dirijen`, skill read failures throw their exact message, target loading
 * prefers skill payload over mcp when both exist, successful load caches the
 * promise so a second call does not reload, and a rejected load clears the
 * cache so the next call retries; registry hosts capture bin/skills config in
 * isolation, plugin `register` adds a contribution and invalidates the cache,
 * dispose removes it and invalidates again, duplicate ids throw, and explicit
 * invalidation reloads updated resources.
 * Exclusions: production locale-dependent id collation (shimmed to code-unit
 * order; formatter selection by id is order-independent), production registry
 * mutation in TLC states (modeled locally for four override/dispose scenarios),
 * actual filesystem reads of SKILL.md, real host-resource resolution,
 * environment mutation races, client Markdown preview rendering, markdown
 * escaping.
 */
import { toMarkdown, transcriptMarkdownExtensionPoint } from '../src/server/transcript-markdown.ts';

type CaseId =
  | 'text_formatter'
  | 'thinking_formatter'
  | 'tool_call_formatter'
  | 'diff_formatter'
  | 'task_formatter'
  | 'subagent_formatter'
  | 'attention_formatter'
  | 'plan_formatter'
  | 'compaction_formatter'
  | 'notice_formatter'
  | 'retry_formatter'
  | 'usage_formatter_and_empty'
  | 'error_formatter'
  | 'unknown_block_fallback'
  | 'to_markdown_message_and_trim'
  | 'formatter_registry_priority_wins'
  | 'formatter_registry_layer_wins'
  | 'formatter_registry_later_seq_wins'
  | 'formatter_disposer_restores'
  | 'builtin_contributions_catalog'
  | 'builtin_mcp_payload_bin'
  | 'builtin_env_bin_trim_fallback'
  | 'builtin_skill_read_failure_messages'
  | 'builtin_payload_precedence'
  | 'builtin_cache_hit_no_reload'
  | 'builtin_cache_failure_resets_retry'
  | 'builtin_registry_per_host_config'
  | 'builtin_registry_plugin_registration'
  | 'builtin_registry_explicit_invalidation';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

// --- Transcript formatter helpers ------------------------------------------

type Lines = string[];

const installLocaleShim = (): void => {
  (String.prototype as never as Record<string, unknown>)['localeCompare'] = function (
    this: string,
    other: string,
  ): number {
    return this < other ? -1 : this > other ? 1 : 0;
  };
};

const formatWithProduction = (type: string, block: Record<string, unknown>): string | null => {
  installLocaleShim();
  const contribution = transcriptMarkdownExtensionPoint.find(type);
  if (contribution === undefined) return null;
  const lines: Lines = [];
  contribution.spec.format(lines, block as never);
  return lines.join('\n');
};

const renderProductionBlock = (_type: string, block: Record<string, unknown>): string => {
  installLocaleShim();
  return toMarkdown([{ role: 'assistant', blocks: [block] }] as never);
};

interface LocalContribution {
  readonly id: string;
  readonly layer: string;
  readonly priority: number;
  readonly seq: number;
  readonly format: (lines: Lines) => void;
}

const makeModelRegistry = () => {
  const entries: LocalContribution[] = [];
  let seq = 0;
  const layerRank: Record<string, number> = { kernel: 0, builtin: 1, harness: 2, user: 3, override: 4 };
  const find = (id: string): LocalContribution | undefined => {
    let winner: LocalContribution | undefined;
    for (const entry of entries) {
      if (entry.id !== id) continue;
      if (
        winner === undefined ||
        entry.priority > winner.priority ||
        (entry.priority === winner.priority &&
          (layerRank[entry.layer] ?? 3) > (layerRank[winner.layer] ?? 3)) ||
        (entry.priority === winner.priority &&
          (layerRank[entry.layer] ?? 3) === (layerRank[winner.layer] ?? 3) &&
          entry.seq > winner.seq)
      ) {
        winner = entry;
      }
    }
    return winner;
  };
  return {
    entries,
    find,
    contribute(input: Omit<LocalContribution, 'seq'>): () => void {
      seq += 1;
      const entry = { ...input, seq };
      entries.push(entry);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const index = entries.indexOf(entry);
        if (index >= 0) entries.splice(index, 1);
      };
    },
  };
};

const renderModelRegistry = (registry: ReturnType<typeof makeModelRegistry>, id: string): string => {
  const entry = registry.find(id);
  if (entry === undefined) return '';
  const lines: Lines = [];
  entry.format(lines);
  return lines.join('\n');
};

// --- Builtin tools model ---------------------------------------------------

interface BuiltinContribution {
  readonly id: string;
  readonly kind: 'skill' | 'mcp';
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly load: (ctx: { readonly bin: string; readonly skillsDir?: string | null }) => Promise<{
    skill?: { content: string };
    mcp?: { name: string; transport: string; command: string; args: string[] };
  }>;
}

const CONTRIBUTIONS: readonly BuiltinContribution[] = [
  {
    id: 'dirijen-recall-skill',
    kind: 'skill',
    name: 'dirijen-recall',
    title: 'Recall skill',
    description: 'Optional explicit-invocation guidance for searching past sessions and expanding pointers.',
    load: async (ctx) => {
      if (ctx.skillsDir === null) throw new Error('built-in recall skill is unavailable');
      return { skill: { content: 'recall skill body' } };
    },
  },
  {
    id: 'dirijen-agent-skill',
    kind: 'skill',
    name: 'dirijen-agent',
    title: 'Agent coordination skill',
    description: 'Guidance for catalog-routed spawning, peer messaging, worktrees, and reporting.',
    load: async (ctx) => {
      if (ctx.skillsDir === null) throw new Error('built-in dirijen-agent skill is unavailable');
      return { skill: { content: 'agent skill body' } };
    },
  },
  {
    id: 'dirijen-recall-mcp',
    kind: 'mcp',
    name: 'dirijen-recall',
    title: 'Recall MCP server',
    description: 'Read-only stdio MCP server exposing recall search, view, and session listing tools.',
    load: async ({ bin }) => ({
      mcp: { name: 'dirijen-recall', transport: 'stdio', command: bin, args: ['recall', 'mcp'] },
    }),
  },
];

interface RegistryModel {
  readonly contributions: Map<string, { readonly id: string }>;
  skills: string;
  cached: Promise<string> | undefined;
  loads: number;
  readonly bin: string;
}

const makeRegistryModel = (config: { readonly bin: string; readonly skills: string }): RegistryModel => ({
  contributions: new Map(
    ['dirijen-recall-skill', 'dirijen-agent-skill', 'dirijen-recall-mcp'].map((id) => [id, { id }]),
  ),
  skills: config.skills,
  cached: undefined,
  loads: 0,
  bin: config.bin,
});

const registryLoads = (model: RegistryModel): number => model.loads;

const registryTargets = (model: RegistryModel): Promise<string> => {
  if (model.cached !== undefined) return model.cached;
  const attempt = (async (): Promise<string> => {
    model.loads += 1;
    if (model.skills === 'fail') throw new Error('load failed');
    return `${model.bin}|${model.skills}|${[...model.contributions.keys()].join(',')}`;
  })().catch((error: unknown) => {
    if (model.cached === attempt) model.cached = undefined;
    throw error;
  });
  model.cached = attempt;
  return attempt;
};

const registerRegistryContribution = (model: RegistryModel, id: string): (() => void) => {
  if (model.contributions.has(id)) throw new Error(`duplicate ${id}`);
  model.contributions.set(id, { id });
  model.cached = undefined;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    model.contributions.delete(id);
    model.cached = undefined;
  };
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'text_formatter') {
    return formatWithProduction('text', { type: 'text', text: 'hello' }) === '\nhello';
  }
  if (id === 'thinking_formatter') {
    return (
      formatWithProduction('thinking', { type: 'thinking', text: 'hmm' }) ===
      '\n<details><summary>thinking</summary>\n\nhmm\n\n</details>'
    );
  }
  if (id === 'tool_call_formatter') {
    const text = formatWithProduction('tool_call', {
      type: 'tool_call',
      name: 'bash',
      status: 'ok',
      input: { cmd: 'ls' },
      output: 'out',
      result: { code: 0 },
    });
    return (
      text !== null &&
      text.includes('**tool** `bash` — ok') &&
      text.includes('```json\n{\n  "cmd": "ls"\n}\n```') &&
      text.includes('```\nout\n```') &&
      text.includes('"code": 0')
    );
  }
  if (id === 'diff_formatter') {
    const text = formatWithProduction('diff', {
      type: 'diff',
      path: 'a.ts',
      unified: '@@ -1 +1 @@',
    });
    const second = formatWithProduction('diff', { type: 'diff', change: 'create', path: 'b.ts' });
    return (
      text !== null &&
      text.includes('**diff** edit `a.ts`') &&
      text.includes('```diff') &&
      second !== null &&
      second.includes('**diff** create `b.ts`')
    );
  }
  if (id === 'task_formatter') {
    const text = formatWithProduction('task', {
      type: 'task',
      title: 'Build',
      taskId: 't1',
      status: 'done',
      output: 'ok',
    });
    const fallback = formatWithProduction('task', { type: 'task', taskId: 't2', status: 'running' });
    return (
      text !== null &&
      text.includes('**task** Build — done') &&
      text.includes('```\nok\n```') &&
      fallback !== null &&
      fallback.includes('**task** t2 — running')
    );
  }
  if (id === 'subagent_formatter') {
    const text = formatWithProduction('subagent', {
      type: 'subagent',
      agentId: 'sub1',
      status: 'working',
    });
    const titled = formatWithProduction('subagent', {
      type: 'subagent',
      title: 'Helper',
      agentId: 'sub2',
      status: 'done',
    });
    return (
      text === '\n**subagent** sub1 — working' &&
      titled !== null &&
      titled.includes('**subagent** Helper — done')
    );
  }
  if (id === 'attention_formatter') {
    const text = formatWithProduction('attention', {
      type: 'attention',
      kind: 'question',
      title: 'Which?',
      outcome: { type: 'selected', optionId: 'a' },
    });
    return (
      text !== null &&
      text.includes('**attention** (question) — Which?') &&
      text.includes('→ {"type":"selected","optionId":"a"}')
    );
  }
  if (id === 'plan_formatter') {
    const text = formatWithProduction('plan', {
      type: 'plan',
      steps: [{ title: 'One' }, { title: 'Two', status: 'done' }],
    });
    const titled = formatWithProduction('plan', { type: 'plan', title: 'Plan A', steps: [] });
    return text === '\n**plan**: \n- [pending] One\n- [done] Two' && titled === '\n**plan**: Plan A';
  }
  if (id === 'compaction_formatter') {
    return (
      formatWithProduction('compaction', { type: 'compaction', status: 'completed' }) ===
      '\n_compaction: completed_'
    );
  }
  if (id === 'notice_formatter') {
    return (
      formatWithProduction('notice', { type: 'notice', level: 'warn', message: 'careful' }) ===
      '\n_warn: careful_'
    );
  }
  if (id === 'retry_formatter') {
    const text = formatWithProduction('retry', {
      type: 'retry',
      attempt: 2,
      reason: 'timeout',
      willRetry: true,
    });
    const finalText = formatWithProduction('retry', {
      type: 'retry',
      attempt: 3,
      reason: 'timeout',
      willRetry: false,
    });
    return text === '\n_retry 2: timeout_' && finalText === '\n_retry 3: timeout (final)_';
  }
  if (id === 'usage_formatter_and_empty') {
    const text = formatWithProduction('usage', {
      type: 'usage',
      inputTokens: 10,
      outputTokens: 5,
      cached: undefined,
    });
    const empty = formatWithProduction('usage', { type: 'usage' });
    return (
      text === '\n_usage: inputTokens: 10 · outputTokens: 5_' && empty === '\n_usage: no figures reported_'
    );
  }
  if (id === 'error_formatter') {
    return formatWithProduction('error', { type: 'error', message: 'failed' }) === '\n**error**: failed';
  }
  if (id === 'unknown_block_fallback') {
    return (
      renderProductionBlock('mystery', { type: 'mystery', a: 1 }) ===
      '## assistant\n\n_mystery: {"type":"mystery","a":1}_'
    );
  }
  if (id === 'to_markdown_message_and_trim') {
    installLocaleShim();
    const text = toMarkdown([
      { role: 'assistant', agentId: 'sub1', blocks: [{ type: 'text', text: 'a' }] },
      {
        role: 'user',
        blocks: [
          { type: 'text', text: 'b' },
          { type: 'error', message: 'e' },
        ],
      },
    ] as never);
    return (
      text === '## assistant (subagent sub1)\n\na\n\n## user\n\nb\n\n**error**: e' &&
      !text.startsWith('\n') &&
      !text.endsWith('\n')
    );
  }
  if (id === 'formatter_registry_priority_wins') {
    const registry = makeModelRegistry();
    const low = registry.contribute({ id: 'text', layer: 'user', priority: 1, format: (l) => l.push('LOW') });
    const high = registry.contribute({
      id: 'text',
      layer: 'builtin',
      priority: 10,
      format: (l) => l.push('HIGH'),
    });
    const text = renderModelRegistry(registry, 'text');
    low();
    high();
    return text === 'HIGH';
  }
  if (id === 'formatter_registry_layer_wins') {
    const registry = makeModelRegistry();
    const disposeBuiltin = registry.contribute({
      id: 'text',
      layer: 'builtin',
      priority: 5,
      format: (l) => l.push('BUILTIN'),
    });
    const disposeUser = registry.contribute({
      id: 'text',
      layer: 'user',
      priority: 5,
      format: (l) => l.push('USER'),
    });
    const text = renderModelRegistry(registry, 'text');
    disposeBuiltin();
    disposeUser();
    return text === 'USER';
  }
  if (id === 'formatter_registry_later_seq_wins') {
    const registry = makeModelRegistry();
    const disposeFirst = registry.contribute({
      id: 'text',
      layer: 'builtin',
      priority: 5,
      format: (l) => l.push('FIRST'),
    });
    const disposeLast = registry.contribute({
      id: 'text',
      layer: 'builtin',
      priority: 5,
      format: (l) => l.push('LAST'),
    });
    const text = renderModelRegistry(registry, 'text');
    disposeFirst();
    disposeLast();
    return text === 'LAST';
  }
  if (id === 'formatter_disposer_restores') {
    const registry = makeModelRegistry();
    const dispose = registry.contribute({
      id: 'text',
      layer: 'user',
      priority: 10,
      format: (l) => l.push('CUSTOM'),
    });
    const custom = renderModelRegistry(registry, 'text');
    dispose();
    dispose();
    const expired = renderModelRegistry(registry, 'text');
    return custom === 'CUSTOM' && expired === '' && registry.entries.length === 0;
  }
  if (id === 'builtin_contributions_catalog') {
    return (
      CONTRIBUTIONS.length === 3 &&
      CONTRIBUTIONS[0]?.id === 'dirijen-recall-skill' &&
      CONTRIBUTIONS[0]?.kind === 'skill' &&
      CONTRIBUTIONS[1]?.id === 'dirijen-agent-skill' &&
      CONTRIBUTIONS[2]?.id === 'dirijen-recall-mcp' &&
      CONTRIBUTIONS[2]?.kind === 'mcp' &&
      CONTRIBUTIONS.every((c) => c.title !== '' && c.description !== '' && c.name !== '')
    );
  }
  if (id === 'builtin_mcp_payload_bin') {
    const contribution = CONTRIBUTIONS[2];
    if (contribution === undefined) return false;
    const payload = await contribution.load({ bin: '/bin/dirijen', skillsDir: '/pkg/skills' });
    return (
      payload.mcp?.name === 'dirijen-recall' &&
      payload.mcp.transport === 'stdio' &&
      payload.mcp.command === '/bin/dirijen' &&
      payload.mcp.args.join(',') === 'recall,mcp' &&
      payload.skill === undefined
    );
  }
  if (id === 'builtin_env_bin_trim_fallback') {
    const pick = (raw: string | undefined): string => raw?.trim() || 'dirijen';
    return (
      pick(undefined) === 'dirijen' && pick('   ') === 'dirijen' && pick('  /usr/bin/x  ') === '/usr/bin/x'
    );
  }
  if (id === 'builtin_skill_read_failure_messages') {
    const throwFor = async (which: 'recall' | 'agent'): Promise<string> => {
      const contribution = which === 'recall' ? CONTRIBUTIONS[0] : CONTRIBUTIONS[1];
      if (contribution === undefined) return 'missing contribution';
      try {
        await contribution.load({ bin: 'dirijen', skillsDir: null });
        return 'no error';
      } catch (error) {
        return error instanceof Error ? error.message : 'unknown error';
      }
    };
    const recallError = await throwFor('recall');
    const agentError = await throwFor('agent');
    return (
      recallError === 'built-in recall skill is unavailable' &&
      agentError === 'built-in dirijen-agent skill is unavailable'
    );
  }
  if (id === 'builtin_payload_precedence') {
    const shape = (payload: { skill?: unknown; mcp?: unknown }): string => {
      if (payload.skill !== undefined) return 'skill';
      if (payload.mcp !== undefined) return 'mcp';
      return 'none';
    };
    return (
      shape({ skill: { content: 'x' }, mcp: { name: 'n' } }) === 'skill' &&
      shape({ mcp: {} }) === 'mcp' &&
      shape({}) === 'none'
    );
  }
  if (id === 'builtin_cache_hit_no_reload') {
    const registry = makeRegistryModel({ bin: '/bin/dirijen', skills: 'A' });
    const [a, b] = await Promise.all([registryTargets(registry), registryTargets(registry)]);
    const c = await registryTargets(registry);
    return a === b && b === c && registry.loads === 1 && registry.cached !== undefined;
  }
  if (id === 'builtin_cache_failure_resets_retry') {
    const registry = makeRegistryModel({ bin: '/bin/dirijen', skills: 'fail' });
    let failed = false;
    try {
      await registryTargets(registry);
    } catch {
      failed = true;
    }
    if (!failed || registry.cached !== undefined || registryLoads(registry) !== 1) return false;
    registry.skills = 'B';
    const recovered = await registryTargets(registry);
    return (
      recovered === '/bin/dirijen|B|dirijen-recall-skill,dirijen-agent-skill,dirijen-recall-mcp' &&
      registryLoads(registry) === 2
    );
  }
  if (id === 'builtin_registry_per_host_config') {
    const hostA = makeRegistryModel({ bin: '/bin/a', skills: 'A' });
    const hostB = makeRegistryModel({ bin: '/bin/b', skills: 'B' });
    const [a, b] = await Promise.all([registryTargets(hostA), registryTargets(hostB)]);
    const aAgain = await registryTargets(hostA);
    return (
      a.startsWith('/bin/a|A|') &&
      b.startsWith('/bin/b|B|') &&
      aAgain === a &&
      hostA.loads === 1 &&
      hostB.loads === 1
    );
  }
  if (id === 'builtin_registry_plugin_registration') {
    const registry = makeRegistryModel({ bin: '/bin/a', skills: 'A' });
    const before = await registryTargets(registry);
    const dispose = registerRegistryContribution(registry, 'plugin-tool');
    const withPlugin = await registryTargets(registry);
    let duplicateRejected = false;
    try {
      registerRegistryContribution(registry, 'plugin-tool');
    } catch {
      duplicateRejected = true;
    }
    dispose();
    dispose();
    const after = await registryTargets(registry);
    return (
      !before.includes('plugin-tool') &&
      withPlugin.endsWith(',plugin-tool') &&
      duplicateRejected &&
      !after.includes('plugin-tool') &&
      registry.loads === 3
    );
  }
  // builtin_registry_explicit_invalidation
  const registry = makeRegistryModel({ bin: '/bin/a', skills: 'A' });
  const first = await registryTargets(registry);
  registry.skills = 'A2';
  const cached = await registryTargets(registry);
  registry.cached = undefined;
  const reloaded = await registryTargets(registry);
  return cached === first && reloaded.includes('|A2|') && registry.loads === 2;
};

export const checkTranscriptBuiltinCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const transcriptBuiltinCasesHold = () => lastCase === 'none' || caseHolds;
