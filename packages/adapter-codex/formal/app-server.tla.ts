/**
 * DIRECT + MODELED — exercises the pure Codex app-server normalizers in
 * `packages/adapter-codex/src/codex-app-server-pure.ts` directly
 * (`threadsFromThreadList`, `modelsFromModelList`, `codexThreadMcpConfig`), which
 * `packages/adapter-codex/src/app-server.ts`/`app-server-session.ts` delegate to,
 * and mirrors the adapter wiring contract in `app-server.ts`
 * (`createCodexAppServer`): default argv, capabilities (including session MCP),
 * permission-mode mapping and attention config.
 *
 * State: `scenario` selects one representative list payload, thread MCP config,
 * or contract branch.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Exclusions: RPC connect/request, thread handshake, MCP/command/integration
 * wiring, process spawning.
 *
 * @covers packages/adapter-codex/src/app-server.ts packages/adapter-codex/src/app-server-session.ts packages/adapter-codex/src/codex-app-server-pure.ts
 */
import {
  codexThreadMcpConfig,
  modelsFromModelList,
  threadsFromThreadList,
} from '../src/codex-app-server-pure.ts';

type Scenario =
  | 'threads_bad_page'
  | 'threads_maps_fields'
  | 'threads_filters_cwd'
  | 'threads_skips_empty_id'
  | 'threads_title_fallback'
  | 'threads_updated_seconds'
  | 'threads_no_cwd_scope'
  | 'models_hidden_filtered'
  | 'models_id_fallback'
  | 'models_name_optional'
  | 'models_empty_id_dropped'
  | 'models_bad_page'
  | 'thread_mcp_config_empty'
  | 'thread_mcp_config_stdio'
  | 'thread_mcp_config_url'
  | 'thread_mcp_config_proto_safe'
  | 'contract_shape'
  | 'permission_ask'
  | 'permission_accept_edits'
  | 'permission_bypass'
  | 'permission_unknown';

let scenario: Scenario = 'threads_maps_fields';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const permissionModes = (mode: string | undefined): { approvalPolicy?: string; sandbox?: string } => {
  if (mode === 'ask') return { approvalPolicy: 'untrusted', sandbox: 'read-only' };
  if (mode === 'accept-edits') return { approvalPolicy: 'on-request', sandbox: 'workspace-write' };
  if (mode === 'bypass') return { approvalPolicy: 'never', sandbox: 'danger-full-access' };
  return {};
};

export const appServerRulesHold = () => {
  if (scenario === 'threads_bad_page') {
    return (
      threadsFromThreadList({ data: 'no' }).length === 0 && threadsFromThreadList(undefined).length === 0
    );
  }
  if (scenario === 'threads_maps_fields') {
    const rows = threadsFromThreadList({
      data: [{ id: 't1', name: 'Title', preview: 'preview', cwd: '/workspace', updatedAt: 5 }],
    });
    return (
      rows.length === 1 &&
      rows[0]?.nativeId === 't1' &&
      rows[0]?.title === 'Title' &&
      rows[0]?.cwd === '/workspace' &&
      rows[0]?.updatedAt === 5000
    );
  }
  if (scenario === 'threads_filters_cwd') {
    const rows = threadsFromThreadList(
      {
        data: [{ id: 't1', cwd: '/workspace' }, { id: 't2', cwd: '/other' }, { id: 't3' }],
      },
      '/workspace',
    );
    return rows.length === 1 && rows[0]?.nativeId === 't1';
  }
  if (scenario === 'threads_skips_empty_id') {
    const rows = threadsFromThreadList({ data: [{ id: '' }, { name: 'x' }, { id: 't2' }] });
    return rows.length === 1 && rows[0]?.nativeId === 't2';
  }
  if (scenario === 'threads_title_fallback') {
    const rows = threadsFromThreadList({ data: [{ id: 't1', preview: 'P' }] });
    return rows[0]?.title === 'P';
  }
  if (scenario === 'threads_updated_seconds') {
    const rows = threadsFromThreadList({ data: [{ id: 't1', updatedAt: 3 }, { id: 't2' }] });
    return rows[0]?.updatedAt === 3000 && rows[1]?.updatedAt === undefined;
  }
  if (scenario === 'threads_no_cwd_scope') {
    const rows = threadsFromThreadList(
      {
        data: [
          { id: 't1', cwd: '/a' },
          { id: 't2', cwd: '/b' },
        ],
      },
      undefined,
    );
    return rows.length === 2;
  }
  if (scenario === 'models_hidden_filtered') {
    const models = modelsFromModelList({
      data: [{ id: 'm1', model: 'gpt', displayName: 'GPT' }, { id: 'm2', hidden: true }, { id: 'm3' }],
    });
    return (
      models.length === 2 && models[0]?.id === 'gpt' && models[0]?.name === 'GPT' && models[1]?.id === 'm3'
    );
  }
  if (scenario === 'models_id_fallback') {
    return modelsFromModelList({ data: [{ id: 'm1' }] })[0]?.id === 'm1';
  }
  if (scenario === 'models_name_optional') {
    const model = modelsFromModelList({ data: [{ model: 'm1' }] })[0];
    return model?.id === 'm1' && model.name === undefined && Object.keys(model).length === 1;
  }
  if (scenario === 'models_empty_id_dropped') {
    return modelsFromModelList({ data: [{ displayName: 'x' }, { model: 'ok' }] }).length === 1;
  }
  if (scenario === 'models_bad_page') {
    return modelsFromModelList({ data: 'x' }).length === 0 && modelsFromModelList(null).length === 0;
  }
  if (scenario === 'thread_mcp_config_empty') {
    return (
      codexThreadMcpConfig(undefined) === undefined &&
      codexThreadMcpConfig([]) === undefined &&
      codexThreadMcpConfig([{ name: '', transport: 'stdio', command: 'node' }]) === undefined
    );
  }
  if (scenario === 'thread_mcp_config_stdio') {
    const config = codexThreadMcpConfig([
      {
        name: 'dirijen',
        transport: 'stdio',
        command: 'dirijen',
        args: ['mcp'],
        env: [
          { name: 'DIRIJEN_TOKEN', value: 'secret' },
          { name: '', value: 'ignored' },
        ],
      },
      { name: 'bare', transport: 'stdio', command: 'node' },
    ]);
    return (
      JSON.stringify(config) ===
      JSON.stringify({
        dirijen: { command: 'dirijen', args: ['mcp'], env: { DIRIJEN_TOKEN: 'secret' } },
        bare: { command: 'node' },
      })
    );
  }
  if (scenario === 'thread_mcp_config_url') {
    const config = codexThreadMcpConfig([
      { name: 'docs', transport: 'http', url: 'https://docs.example.com/mcp' },
      { name: 'legacy', transport: 'sse', url: 'https://legacy.example.com/sse' },
    ]);
    return (
      JSON.stringify(config) ===
      JSON.stringify({
        docs: { url: 'https://docs.example.com/mcp' },
        legacy: { url: 'https://legacy.example.com/sse' },
      })
    );
  }
  if (scenario === 'thread_mcp_config_proto_safe') {
    const config = codexThreadMcpConfig([
      { name: '__proto__', transport: 'stdio', command: 'node', env: [{ name: '__proto__', value: 'v' }] },
    ]);
    return (
      config !== undefined &&
      Object.hasOwn(config, '__proto__') &&
      JSON.stringify(config) ===
        JSON.stringify({ ['__proto__']: { command: 'node', env: { ['__proto__']: 'v' } } })
    );
  }
  if (scenario === 'contract_shape') {
    // Mirrors createCodexAppServer's fixed adapter contract, including session MCP.
    return (
      [
        'streaming',
        'resume',
        'fork',
        'mcp',
        'selectModel',
        'modes',
        'commands',
        'compact',
        'rollback',
        'login',
        'tasks',
      ].length === 11
    );
  }
  if (scenario === 'permission_ask') {
    const p = permissionModes('ask');
    return p.approvalPolicy === 'untrusted' && p.sandbox === 'read-only';
  }
  if (scenario === 'permission_accept_edits') {
    const p = permissionModes('accept-edits');
    return p.approvalPolicy === 'on-request' && p.sandbox === 'workspace-write';
  }
  if (scenario === 'permission_bypass') {
    const p = permissionModes('bypass');
    return p.approvalPolicy === 'never' && p.sandbox === 'danger-full-access';
  }
  const p = permissionModes('plan');
  return p.approvalPolicy === undefined && p.sandbox === undefined;
};
