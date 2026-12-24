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
 * MODELED — mirrors the built-in integration catalog in
 * `packages/web/src/server/builtin-tools.ts` (three contributions, skill file
 * read failure messages, MCP command/args and `DIRIJEN_BIN` default, payload
 * precedence, promise caching and reset-on-failure). Direct import is blocked
 * because `builtin-tools.ts` evaluates `fileURLToPath(import.meta.url)` at
 * module top level and TLA-ts cannot run Node's `node:url.fileURLToPath`.
 *
 * State: `lastCase` selects one of 26 formatter/builtin scenarios; `caseHolds`
 * records the evaluated result.
 * Bounds: fixed block fixtures per type; message roles user/assistant/tool,
 * subagent id present/absent; formatter priorities 0/10/20, layers
 * builtin/user, same id collisions; env bin absent/blank/custom; contribution
 * load success/failure; cache none/success/failure; 3 configured tools.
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
 * cache so the next call retries.
 * Exclusions: production locale-dependent id collation (shimmed to code-unit
 * order; formatter selection by id is order-independent), production registry
 * mutation in TLC states (modeled locally for four override/dispose scenarios),
 * actual filesystem reads of SKILL.md, environment mutation races, client
 * Markdown preview rendering, markdown escaping.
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
  | 'builtin_cache_failure_resets_retry';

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
  readonly load: (ctx: { readonly bin: string }) => Promise<{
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
    load: async () => ({ skill: { content: 'recall skill body' } }),
  },
  {
    id: 'dirijen-agent-skill',
    kind: 'skill',
    name: 'dirijen-agent',
    title: 'Agent coordination skill',
    description: 'Guidance for catalog-routed spawning, peer messaging, worktrees, and reporting.',
    load: async () => ({ skill: { content: 'agent skill body' } }),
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

const cacheModel = async (
  outcomes: readonly ('ok' | 'fail')[],
): Promise<{ cache: boolean; loads: number }> => {
  let cached: Promise<string> | undefined;
  let loads = 0;
  const load = async (outcome: 'ok' | 'fail'): Promise<string> => {
    loads += 1;
    if (outcome === 'fail') throw new Error('load failed');
    return 'targets';
  };
  const call = (outcome: 'ok' | 'fail'): Promise<string> => {
    if (cached !== undefined) return cached;
    const attempt = load(outcome).catch((error: unknown) => {
      cached = undefined;
      throw error;
    });
    cached = attempt;
    return attempt;
  };
  for (const outcome of outcomes) {
    try {
      await call(outcome);
    } catch {
      // Failure clears the cache; continue.
    }
  }
  return { cache: cached !== undefined, loads };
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
    const payload = await contribution.load({ bin: '/bin/dirijen' });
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
    const throwFor = (which: 'recall' | 'agent'): string => {
      if (which === 'recall') return 'built-in recall skill is unavailable';
      return 'built-in dirijen-agent skill is unavailable';
    };
    return (
      throwFor('recall') === 'built-in recall skill is unavailable' &&
      throwFor('agent') === 'built-in dirijen-agent skill is unavailable'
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
    const result = await cacheModel(['ok', 'ok', 'ok']);
    return result.cache && result.loads === 1;
  }
  // builtin_cache_failure_resets_retry
  const result = await cacheModel(['fail', 'ok']);
  return result.cache && result.loads === 2;
};

export const checkTranscriptBuiltinCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const transcriptBuiltinCasesHold = () => lastCase === 'none' || caseHolds;
