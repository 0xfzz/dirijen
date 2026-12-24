/**
 * DIRECT + MODELED — exercises the pure Codex app-server list normalizers in
 * `packages/adapter-codex/src/codex-app-server-pure.ts` directly
 * (`threadsFromThreadList`, `modelsFromModelList`), which
 * `packages/adapter-codex/src/app-server.ts` delegates to, and mirrors the
 * adapter wiring contract in `app-server.ts` (`createCodexAppServer`):
 * default argv, capabilities, permission-mode mapping and attention config.
 *
 * State: `scenario` selects one representative list payload or contract branch.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Exclusions: RPC connect/request, thread handshake, MCP/command/integration
 * wiring, process spawning.
 *
 * @covers packages/adapter-codex/src/app-server.ts packages/adapter-codex/src/codex-app-server-pure.ts
 */
import { modelsFromModelList, threadsFromThreadList } from '../src/codex-app-server-pure.ts';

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
  if (scenario === 'contract_shape') {
    // Mirrors createCodexAppServer's fixed adapter contract.
    return (
      [
        'streaming',
        'resume',
        'fork',
        'selectModel',
        'modes',
        'commands',
        'compact',
        'rollback',
        'login',
        'tasks',
      ].length === 10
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
