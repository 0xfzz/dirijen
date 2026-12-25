/**
 * DIRECT — exercises the untrusted-row decoding boundary in
 * `packages/web/src/server/state/schemas.ts` (`decodeLegacyWorkspace`,
 * `decodeStoredSessionMeta`, `decodeAuthSnapshot`, `decodePane`,
 * `decodePaneSettings`, `decodePromptReferences`, `decodeStoredAttachments`).
 *
 * State: `rawCase` selects one representative raw JSON value.
 * Bounds: 40 representative valid/malformed payloads; no numeric ranges beyond
 * literals. 1 distinct state per case.
 * No constraints or symmetry reductions.
 * Exclusions: SQLite row extraction and JSON.parse error branches in
 * `store.ts` (modeled separately), `decodePanes`, `promptHistoryRowSchema`
 * (module-private), loose-object preservation of unknown schema fields,
 * valibot issue messages.
 */
import * as v from 'valibot';
import {
  decodeAuthSnapshot,
  decodeLegacyWorkspace,
  decodePane,
  decodePaneSettings,
  decodePromptReferences,
  decodeStoredAttachments,
  decodeStoredSessionMeta,
  paneRowSchema,
  sessionMetaRowSchema,
  workspaceRowSchema,
} from '../src/server/state/schemas.ts';

type RawCase =
  | 'ws_trim'
  | 'ws_blank'
  | 'ws_missing'
  | 'ws_name_blank'
  | 'ws_created_str'
  | 'ws_extra'
  | 'ws_not_object'
  | 'meta_valid'
  | 'meta_missing'
  | 'meta_blank'
  | 'meta_bad_seen'
  | 'meta_bad_title'
  | 'meta_auth_snapshot'
  | 'meta_bad_auth_snapshot'
  | 'auth_snapshot_valid'
  | 'auth_snapshot_invalid'
  | 'pane_valid'
  | 'pane_bad_ids'
  | 'pane_missing_created'
  | 'pane_bad_settings'
  | 'pane_good_settings'
  | 'settings_valid'
  | 'settings_bad_slot'
  | 'settings_bad_size'
  | 'settings_extra'
  | 'refs_valid'
  | 'refs_not_array'
  | 'refs_empty'
  | 'att_valid'
  | 'att_invalid'
  | 'att_empty'
  | 'att_bad_mention'
  | 'workspace_row_valid'
  | 'workspace_row_bad'
  | 'session_meta_row_valid'
  | 'session_meta_row_bad'
  | 'session_meta_row_auth_snapshot_valid'
  | 'session_meta_row_auth_snapshot_bad'
  | 'pane_row_valid'
  | 'pane_row_bad';

let rawCase: RawCase = 'ws_trim';

export const chooseRawCase = (next: RawCase) => {
  rawCase = next;
};

export const legacyWorkspaceDecoding = () => {
  if (rawCase === 'ws_trim') {
    const result = decodeLegacyWorkspace({ id: ' w1 ', name: 'N', createdAt: 1 });
    return result !== undefined && result.id === 'w1' && result.name === 'N' && result.createdAt === 1;
  }
  if (rawCase === 'ws_blank') return decodeLegacyWorkspace({ id: '   ', name: 'N' }) === undefined;
  if (rawCase === 'ws_missing') return decodeLegacyWorkspace({ name: 'N' }) === undefined;
  if (rawCase === 'ws_name_blank') {
    const result = decodeLegacyWorkspace({ id: 'w2', name: '   ' });
    return result !== undefined && result.id === 'w2' && result.name === '   ';
  }
  if (rawCase === 'ws_created_str') return decodeLegacyWorkspace({ id: 'w1', createdAt: 'x' }) === undefined;
  if (rawCase === 'ws_extra') {
    const result = decodeLegacyWorkspace({ id: 'w1', extra: true });
    return result !== undefined && result.id === 'w1' && Object.keys(result).length === 1;
  }
  if (rawCase === 'ws_not_object') return decodeLegacyWorkspace('w1') === undefined;
  return true;
};

export const sessionMetaDecoding = () => {
  if (rawCase === 'meta_valid') {
    const result = decodeStoredSessionMeta({
      workspaceId: 'w1',
      seen: true,
      archived: true,
      customTitle: 't',
      titleSource: 'user',
    });
    return (
      result !== undefined &&
      result.workspaceId === 'w1' &&
      result.seen === true &&
      result.archived === true &&
      result.customTitle === 't' &&
      result.titleSource === 'user'
    );
  }
  if (rawCase === 'meta_missing') {
    const direct = decodeStoredSessionMeta({ seen: true });
    const fallback = decodeStoredSessionMeta({ seen: true, workspaceId: '' });
    return direct === undefined && fallback !== undefined && fallback.workspaceId === '';
  }
  if (rawCase === 'meta_blank') {
    const result = decodeStoredSessionMeta({ workspaceId: '' });
    return result !== undefined && result.workspaceId === '';
  }
  if (rawCase === 'meta_bad_seen') {
    return decodeStoredSessionMeta({ workspaceId: 'w1', seen: 'yes' }) === undefined;
  }
  if (rawCase === 'meta_bad_title') {
    return decodeStoredSessionMeta({ workspaceId: 'w1', titleSource: 'other' }) === undefined;
  }
  if (rawCase === 'meta_auth_snapshot') {
    const result = decodeStoredSessionMeta({
      workspaceId: 'w1',
      authSnapshot: { mode: 'oauth', account: 'user@example.com', provider: 'demo' },
    });
    return (
      result !== undefined &&
      result.authSnapshot !== undefined &&
      result.authSnapshot.mode === 'oauth' &&
      result.authSnapshot.account === 'user@example.com' &&
      result.authSnapshot.provider === 'demo'
    );
  }
  if (rawCase === 'meta_bad_auth_snapshot') {
    return (
      decodeStoredSessionMeta({ workspaceId: 'w1', authSnapshot: { account: 'missing-mode' } }) === undefined
    );
  }
  return true;
};

export const authSnapshotDecoding = () => {
  if (rawCase === 'auth_snapshot_valid') {
    const result = decodeAuthSnapshot({
      mode: 'api-key',
      account: 'user@example.com',
      provider: 'demo',
      extra: true,
    });
    return (
      result !== undefined &&
      result.mode === 'api-key' &&
      result.account === 'user@example.com' &&
      result.provider === 'demo'
    );
  }
  if (rawCase === 'auth_snapshot_invalid') {
    return (
      decodeAuthSnapshot({ mode: 1 }) === undefined &&
      decodeAuthSnapshot('oauth') === undefined &&
      decodeAuthSnapshot(null) === undefined
    );
  }
  return true;
};

export const paneDecoding = () => {
  if (rawCase === 'pane_valid') {
    const result = decodePane({ id: 'p1', name: 'P', sessionIds: ['s1'], createdAt: 1 });
    return (
      result !== undefined &&
      result.id === 'p1' &&
      result.name === 'P' &&
      result.sessionIds.length === 1 &&
      result.sessionIds[0] === 's1' &&
      result.createdAt === 1
    );
  }
  if (rawCase === 'pane_bad_ids') {
    return decodePane({ id: 'p1', name: 'P', sessionIds: [1], createdAt: 1 }) === undefined;
  }
  if (rawCase === 'pane_missing_created') {
    return decodePane({ id: 'p1', name: 'P', sessionIds: [] }) === undefined;
  }
  if (rawCase === 'pane_bad_settings') {
    return (
      decodePane({ id: 'p1', name: 'P', sessionIds: [], createdAt: 1, settings: { sizes: { a: 'x' } } }) ===
      undefined
    );
  }
  if (rawCase === 'pane_good_settings') {
    const result = decodePane({
      id: 'p1',
      name: 'P',
      sessionIds: [],
      createdAt: 1,
      settings: { template: 't', sizes: { a: 1 } },
    });
    return result !== undefined && result.settings !== undefined && result.settings.template === 't';
  }
  return true;
};

export const paneSettingsDecoding = () => {
  if (rawCase === 'settings_valid') {
    const result = decodePaneSettings({
      template: 't',
      slots: ['s1', null],
      sizes: { a: 1 },
      maximizedSessionId: 's1',
    });
    return (
      result !== undefined &&
      result.template === 't' &&
      result.maximizedSessionId === 's1' &&
      result.slots !== undefined &&
      result.slots.length === 2 &&
      result.slots[1] === null &&
      result.sizes !== undefined &&
      result.sizes['a'] === 1
    );
  }
  if (rawCase === 'settings_bad_slot') return decodePaneSettings({ slots: [1] }) === undefined;
  if (rawCase === 'settings_bad_size') return decodePaneSettings({ sizes: { a: 'x' } }) === undefined;
  if (rawCase === 'settings_extra') return decodePaneSettings({ unknown: 1 }) !== undefined;
  return true;
};

export const promptReferencesDecoding = () => {
  if (rawCase === 'refs_valid') {
    const result = decodePromptReferences([
      { id: 'r1', kind: 'file', name: 'a', detail: 'd', token: 't', path: '/x', serialized: 's' },
      { id: 'r2', kind: '   ', name: 'a', detail: 'd', token: 't', path: '/x', serialized: 's' },
      { id: 'r3' },
      'x',
    ]);
    return result.length === 1 && result[0] !== undefined && result[0].id === 'r1';
  }
  if (rawCase === 'refs_not_array') {
    return decodePromptReferences({ id: 'r1' }).length === 0;
  }
  if (rawCase === 'refs_empty') return decodePromptReferences([]).length === 0;
  return true;
};

export const storedAttachmentsDecoding = () => {
  if (rawCase === 'att_valid') {
    const result = decodeStoredAttachments({
      promptAttachments: {
        s1: { attachments: [{ id: 'a1', name: 'f', mediaType: 'text/plain', size: 1 }] },
      },
    });
    return (
      result !== undefined && result.promptAttachments !== undefined && result.turnAttachments === undefined
    );
  }
  if (rawCase === 'att_invalid') {
    return decodeStoredAttachments({ promptAttachments: { s1: { attachments: 'no' } } }) === undefined;
  }
  if (rawCase === 'att_empty') {
    const result = decodeStoredAttachments({});
    return (
      result !== undefined && result.promptAttachments === undefined && result.turnAttachments === undefined
    );
  }
  if (rawCase === 'att_bad_mention') {
    return (
      decodeStoredAttachments({
        promptAttachments: { s1: { attachments: [], sessionMentions: [{ sessionId: 's1' }] } },
      }) === undefined
    );
  }
  return true;
};

export const rowSchemasDecoding = () => {
  if (rawCase === 'workspace_row_valid') {
    const parsed = v.safeParse(workspaceRowSchema, {
      id: 'w1',
      name: 'N',
      created_at: 1,
      panes_json: null,
    });
    return parsed.success && parsed.output.id === 'w1' && parsed.output.panes_json === null;
  }
  if (rawCase === 'workspace_row_bad') {
    const parsed = v.safeParse(workspaceRowSchema, {
      id: 'w1',
      name: 1,
      created_at: 1,
      panes_json: null,
    });
    return !parsed.success;
  }
  if (rawCase === 'session_meta_row_valid') {
    const parsed = v.safeParse(sessionMetaRowSchema, {
      session_id: 's1',
      workspace_id: 'w1',
      seen: 1,
      unread_turn: 0,
      archived: 0,
      custom_title: null,
      title_source: 'user',
      auth_snapshot_json: null,
      prompt_attachments_json: null,
    });
    return parsed.success && parsed.output.session_id === 's1' && parsed.output.seen === 1;
  }
  if (rawCase === 'session_meta_row_bad') {
    const parsed = v.safeParse(sessionMetaRowSchema, {
      session_id: 's1',
      seen: 1,
      unread_turn: 0,
      archived: 0,
      custom_title: null,
      title_source: null,
      auth_snapshot_json: null,
      prompt_attachments_json: null,
    });
    return !parsed.success;
  }
  if (rawCase === 'session_meta_row_auth_snapshot_valid') {
    const parsed = v.safeParse(sessionMetaRowSchema, {
      session_id: 's1',
      workspace_id: 'w1',
      seen: 1,
      unread_turn: 0,
      archived: 0,
      custom_title: null,
      title_source: null,
      auth_snapshot_json: '{"mode":"oauth"}',
      prompt_attachments_json: null,
    });
    return parsed.success && parsed.output.auth_snapshot_json === '{"mode":"oauth"}';
  }
  if (rawCase === 'session_meta_row_auth_snapshot_bad') {
    const parsed = v.safeParse(sessionMetaRowSchema, {
      session_id: 's1',
      workspace_id: 'w1',
      seen: 1,
      unread_turn: 0,
      archived: 0,
      custom_title: null,
      title_source: null,
      auth_snapshot_json: 1,
      prompt_attachments_json: null,
    });
    return !parsed.success;
  }
  if (rawCase === 'pane_row_valid') {
    const parsed = v.safeParse(paneRowSchema, {
      id: 'p1',
      name: 'P',
      session_ids_json: '[]',
      settings_json: null,
      created_at: 1,
    });
    return parsed.success && parsed.output.id === 'p1' && parsed.output.session_ids_json === '[]';
  }
  if (rawCase === 'pane_row_bad') {
    const parsed = v.safeParse(paneRowSchema, {
      id: 'p1',
      name: 'P',
      session_ids_json: 1,
      settings_json: null,
      created_at: 1,
    });
    return !parsed.success;
  }
  return true;
};

export const everyRawCaseIsCovered = () => {
  const cases: RawCase[] = [
    'ws_trim',
    'ws_blank',
    'ws_missing',
    'ws_name_blank',
    'ws_created_str',
    'ws_extra',
    'ws_not_object',
    'meta_valid',
    'meta_missing',
    'meta_blank',
    'meta_bad_seen',
    'meta_bad_title',
    'meta_auth_snapshot',
    'meta_bad_auth_snapshot',
    'auth_snapshot_valid',
    'auth_snapshot_invalid',
    'pane_valid',
    'pane_bad_ids',
    'pane_missing_created',
    'pane_bad_settings',
    'pane_good_settings',
    'settings_valid',
    'settings_bad_slot',
    'settings_bad_size',
    'settings_extra',
    'refs_valid',
    'refs_not_array',
    'refs_empty',
    'att_valid',
    'att_invalid',
    'att_empty',
    'att_bad_mention',
    'workspace_row_valid',
    'workspace_row_bad',
    'session_meta_row_valid',
    'session_meta_row_bad',
    'session_meta_row_auth_snapshot_valid',
    'session_meta_row_auth_snapshot_bad',
    'pane_row_valid',
    'pane_row_bad',
  ];
  for (const entry of cases) {
    if (entry === rawCase) return true;
  }
  return false;
};
