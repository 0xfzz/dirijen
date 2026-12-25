/**
 * DIRECT — exercises the pure row-codec surface of
 * `packages/coordination/src/store/rows.ts` (`asRow`, JSON/record/array/tier
 * parsers, state-row typed JSON decoding, aggregate-row decoders,
 * report/workspace/caps/scope decoders, participant/run/message/event/lease/
 * workspace/catalog row decoders, and `leaseClaimsFromRecord`).
 *
 * State: `caseId` selects one decoding scenario; `caseHolds` records the
 * evaluated result of the real decoder in the action.
 * Bounds: 18 literal row scenarios over fixed small rows; no generated rows.
 * Actions: `checkRowsCase`.
 * Properties: malformed JSON and non-object rows fall back to documented
 * empty/default values; persisted state rows decode validated JSON and throw a
 * typed `CoordError('INVALID_STATE')` on corrupt value JSON; aggregate count/
 * total/bounds/queued-brief decoders coerce numeric columns; enum/scope/cost
 * parsers reject invalid or partially invalid data wholesale; participant/run/
 * message/event/lease/workspace/catalog decoders omit absent optional fields,
 * supply defaults, filter invalid nested arrays, and coerce stored strings to
 * numbers exactly; lease claims preserve expiry only when non-null and never
 * leak token hashes.
 * Exclusions: SQL parameter binding / statement text, SQLite row storage,
 * schema migrations (`store-schema.tla.ts`), serialization direction
 * (`participants.ts` writes), real `bun:sqlite` driver values.
 * @covers packages/coordination/src/store/rows.ts
 */
import {
  asRow,
  leaseClaimsFromRecord,
  parseCaps,
  parseCatalogRow,
  parseCostTier,
  parseCountRow,
  parseEvent,
  parseEventBounds,
  parseHeadSeqRow,
  parseJson,
  parseLease,
  parseMessage,
  parseParticipant,
  parseQueuedBrief,
  parseQueuedBriefRow,
  parseRecord,
  parseReport,
  parseRunRow,
  parseScopes,
  parseStateRow,
  parseStateVersionRow,
  parseStringArray,
  parseTurnTotalRow,
  parseWorkspace,
  parseWorkspaceRow,
} from '../src/store/rows.ts';
import { CoordError } from '../src/types.ts';

type CaseId =
  | 'as_row'
  | 'state_and_aggregate_rows'
  | 'parse_json'
  | 'parse_record'
  | 'parse_string_array'
  | 'parse_cost_tier'
  | 'parse_report'
  | 'parse_workspace'
  | 'parse_caps'
  | 'parse_scopes'
  | 'parse_participant_minimal'
  | 'parse_participant_rich'
  | 'parse_run'
  | 'parse_message'
  | 'parse_event'
  | 'parse_lease'
  | 'parse_catalog'
  | 'parse_workspace_row';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

const sameList = (left: readonly string[], right: readonly string[]): boolean => {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
};

const sortedKeys = (value: object): readonly string[] => Object.keys(value).sort();

const evaluate = (id: CaseId): boolean => {
  if (id === 'as_row') {
    const valid = asRow({ a: 1, b: 'x' });
    const nonObject = asRow(null);
    const arrayRow = asRow([1, 2]);
    return (
      valid['a'] === 1 &&
      valid['b'] === 'x' &&
      Object.keys(nonObject).length === 0 &&
      arrayRow['0'] === 1 &&
      arrayRow['1'] === 2
    );
  }
  if (id === 'state_and_aggregate_rows') {
    const state = parseStateRow({
      root_id: 'r1',
      key: 'k1',
      value_json: '{"v":1}',
      version: '2',
      updated_by: 'agent:r1',
      updated_at: '9',
    });
    const stateValue = state.value as { v?: number } | null;
    const versionProbe = parseStateVersionRow({ version: '3' });
    const count = parseCountRow({ cnt: '4' });
    const total = parseTurnTotalRow({ total: 7 });
    const bounds = parseEventBounds({ head: '9', minSeq: 2 });
    const head = parseHeadSeqRow({ head: 9 });
    const brief = parseQueuedBriefRow({ queued_brief_json: '{"brief":"go","timeoutMs":500}' });
    const badBrief = parseQueuedBriefRow({ queued_brief_json: '{bad' });
    const rawBrief = parseQueuedBrief('{"brief":"after","timeoutMs":10}');
    let malformedTyped = false;
    try {
      parseStateRow({
        root_id: 'r1',
        key: 'bad',
        value_json: '{bad',
        version: 1,
        updated_by: 'a',
        updated_at: 1,
      });
    } catch (error) {
      malformedTyped = error instanceof CoordError && error.code === 'INVALID_STATE';
    }
    return (
      state.rootId === 'r1' &&
      state.key === 'k1' &&
      stateValue !== null &&
      typeof stateValue === 'object' &&
      stateValue.v === 1 &&
      state.version === 2 &&
      state.updatedAt === 9 &&
      versionProbe === 3 &&
      count === 4 &&
      total === 7 &&
      bounds.headSeq === 9 &&
      bounds.minSeq === 2 &&
      head === 9 &&
      brief !== null &&
      brief.brief === 'go' &&
      brief.timeoutMs === 500 &&
      badBrief === null &&
      rawBrief !== null &&
      rawBrief.timeoutMs === 10 &&
      malformedTyped
    );
  }
  if (id === 'parse_json') {
    const object = parseJson('{"a":1}');
    const array = parseJson('[1,2]');
    return (
      typeof object === 'object' &&
      object !== null &&
      (object as Record<string, unknown>)['a'] === 1 &&
      Array.isArray(array) &&
      parseJson('{bad') === undefined &&
      parseJson(42) === undefined
    );
  }
  if (id === 'parse_record') {
    return (
      parseRecord('{"a":1,"b":"x"}')['a'] === 1 &&
      parseRecord('[1,2]')['0'] === 1 &&
      Object.keys(parseRecord('"str"')).length === 0 &&
      Object.keys(parseRecord('{bad')).length === 0
    );
  }
  if (id === 'parse_string_array') {
    const filtered = parseStringArray('["a",1,"b",null]');
    const normal = parseStringArray('["x","y"]');
    return (
      filtered !== undefined &&
      sameList(filtered, ['a', 'b']) &&
      normal !== undefined &&
      sameList(normal, ['x', 'y']) &&
      parseStringArray('{"a":1}') === undefined &&
      parseStringArray('{bad') === undefined &&
      parseStringArray(7) === undefined
    );
  }
  if (id === 'parse_cost_tier') {
    return (
      parseCostTier('free') === 'free' &&
      parseCostTier('economy') === 'economy' &&
      parseCostTier('standard') === 'standard' &&
      parseCostTier('frontier') === 'frontier' &&
      parseCostTier('bogus') === undefined &&
      parseCostTier('Free') === undefined &&
      parseCostTier(2) === undefined
    );
  }
  if (id === 'parse_report') {
    const valid = parseReport(
      JSON.stringify({
        outcome: 'succeeded',
        summary: 'done',
        artifacts: [{ label: 'diff', path: 'a.patch' }, { label: '', path: 'bad' }, { label: 'x' }],
      }),
    );
    const noArtifacts = parseReport(JSON.stringify({ outcome: 'blocked', summary: 'wait' }));
    return (
      valid !== undefined &&
      valid.outcome === 'succeeded' &&
      valid.summary === 'done' &&
      valid.artifacts !== undefined &&
      valid.artifacts.length === 1 &&
      valid.artifacts[0]?.label === 'diff' &&
      noArtifacts !== undefined &&
      noArtifacts.artifacts === undefined &&
      parseReport(JSON.stringify({ outcome: 'bogus', summary: 'x' })) === undefined &&
      parseReport(JSON.stringify({ outcome: 'failed', summary: '' })) === undefined &&
      parseReport('{bad') === undefined
    );
  }
  if (id === 'parse_workspace') {
    const raw = {
      id: 'w1',
      participantId: 'p1',
      rootCwd: '/work',
      worktreePath: '/work/.wt',
      branch: 'dirijen/w1',
      baseCommit: 'abc',
      seededSkillPath: '',
      createdAt: '12',
      integratedAt: '34',
    };
    const parsed = parseWorkspace(raw);
    const missing = parseWorkspace({ id: 'w1', participantId: 'p1' });
    return (
      parsed !== undefined &&
      parsed.id === 'w1' &&
      parsed.createdAt === 12 &&
      parsed.integratedAt === 34 &&
      !('seededSkillPath' in parsed) &&
      missing === undefined
    );
  }
  if (id === 'parse_caps') {
    const partial = parseCaps({ maxDepth: 5, maxTotalTurns: 10, maxRunDurationMs: 20 });
    const badTier = parseCaps({ maxDepth: 5, maxCostTier: 'bogus' });
    const fallback = parseCaps('[bad]');
    const invalidOptional = parseCaps({ maxDepth: 5, maxTotalTurns: Number.NaN });
    return (
      partial.maxDepth === 5 &&
      partial.maxConcurrent === 4 &&
      partial.maxCostTier === 'frontier' &&
      partial.maxTotalTurns === 10 &&
      partial.maxRunDurationMs === 20 &&
      badTier.maxDepth === 2 &&
      badTier.maxCostTier === 'frontier' &&
      fallback.maxDepth === 2 &&
      fallback.maxCostTier === 'frontier' &&
      fallback.maxTotalTurns === undefined &&
      invalidOptional.maxDepth === 2 &&
      invalidOptional.maxTotalTurns === undefined
    );
  }
  if (id === 'parse_scopes') {
    const valid = parseScopes({ scopes: ['message', 'spawn'] });
    const invalidMember = parseScopes({ scopes: ['message', 'bogus'] });
    const badRaw = parseScopes('{bad');
    return sameList(valid, ['message', 'spawn']) && sameList(invalidMember, []) && sameList(badRaw, []);
  }
  if (id === 'parse_participant_minimal') {
    const p = parseParticipant({
      id: 'p1',
      address: 'agent:p1',
      root_id: 'r1',
      parent_id: null,
      depth: 1,
      role: 'worker',
      name: null,
      session_id: null,
      profile_id: null,
      adapter_id: null,
      model: null,
      cost_tier: null,
      cwd: '/work',
      state: 'running',
      data_json: JSON.stringify({ turnCount: 2 }),
      created_at: 5,
      updated_at: 6,
    });
    return (
      p.id === 'p1' &&
      p.address === 'agent:p1' &&
      p.rootId === 'r1' &&
      p.parentId === null &&
      p.depth === 1 &&
      p.state === 'running' &&
      p.turnCount === 2 &&
      !('name' in p) &&
      !('profileId' in p) &&
      !('caps' in p) &&
      !('workspace' in p) &&
      !('report' in p) &&
      !('dependsOn' in p) &&
      !('meta' in p) &&
      p.sessionId === null &&
      p.createdAt === 5 &&
      p.updatedAt === 6 &&
      sameList(sortedKeys(p), [
        'adapterId',
        'address',
        'createdAt',
        'cwd',
        'depth',
        'id',
        'model',
        'parentId',
        'role',
        'rootId',
        'sessionId',
        'state',
        'turnCount',
        'updatedAt',
      ])
    );
  }
  if (id === 'parse_participant_rich') {
    const p = parseParticipant({
      id: 'p2',
      address: 'agent:p2',
      root_id: 'r1',
      parent_id: 'r1',
      depth: 1,
      role: 'reviewer',
      name: null,
      session_id: 's2',
      profile_id: null,
      adapter_id: 'a1',
      model: 'm1',
      cost_tier: 'economy',
      cwd: '/work',
      state: 'blocked',
      data_json: JSON.stringify({
        name: 'data-name',
        profileId: 'profile-data',
        effort: 'high',
        autoSettle: 'explicit_only',
        wakeParentOnEvent: true,
        caps: { maxDepth: 3 },
        report: { outcome: 'blocked', summary: 'need input' },
        reportSource: 'explicit_cli',
        error: 'cause',
        dependsOn: ['p1', 7, 'p3'],
        onDepFailure: 'cancel',
        inspectParticipantIds: ['p9', 4],
        meta: { ticket: 'T1' },
        workspace: {
          id: 'w1',
          participantId: 'p2',
          rootCwd: '/work',
          worktreePath: '/work/.wt/p2',
          branch: 'b',
          baseCommit: 'c',
          createdAt: 1,
          integratedAt: null,
        },
      }),
      created_at: 7,
      updated_at: 8,
    });
    return (
      p.name === 'data-name' &&
      p.profileId === 'profile-data' &&
      p.model === 'm1' &&
      p.costTier === 'economy' &&
      p.effort === 'high' &&
      p.autoSettle === 'explicit_only' &&
      p.wakeParentOnEvent === true &&
      p.caps !== undefined &&
      p.caps.maxDepth === 3 &&
      p.caps.maxConcurrent === 4 &&
      p.report !== undefined &&
      p.report.outcome === 'blocked' &&
      p.report.summary === 'need input' &&
      p.reportSource === 'explicit_cli' &&
      p.error === 'cause' &&
      p.dependsOn !== undefined &&
      sameList(p.dependsOn, ['p1', 'p3']) &&
      p.onDepFailure === 'cancel' &&
      p.inspectParticipantIds !== undefined &&
      sameList(p.inspectParticipantIds, ['p9']) &&
      p.meta !== undefined &&
      p.meta['ticket'] === 'T1' &&
      p.workspace !== undefined &&
      p.workspace.id === 'w1' &&
      p.parentId === 'r1' &&
      p.sessionId === 's2'
    );
  }
  if (id === 'parse_run') {
    const known = parseRunRow({
      id: 'r1',
      origin_session_id: null,
      cwd: '/work',
      kind: '',
      title: '',
      state: 'failed',
      meta_json: '{"a":1}',
      deadline_at: '123',
      created_at: 1,
      updated_at: 2,
    });
    const unknownState = parseRunRow({
      id: 'r2',
      origin_session_id: 's1',
      cwd: '/work',
      kind: 'council',
      title: 'Topic',
      state: 'weird',
      meta_json: '{bad',
      deadline_at: null,
      created_at: 3,
      updated_at: 4,
    });
    return (
      known.state === 'failed' &&
      known.deadlineAt === 123 &&
      !('kind' in known) &&
      !('title' in known) &&
      known.meta !== undefined &&
      known.meta['a'] === 1 &&
      known.originSessionId === null &&
      unknownState.state === 'active' &&
      unknownState.kind === 'council' &&
      unknownState.title === 'Topic' &&
      unknownState.meta !== undefined &&
      Object.keys(unknownState.meta).length === 0 &&
      unknownState.deadlineAt === null &&
      unknownState.originSessionId === 's1'
    );
  }
  if (id === 'parse_message') {
    const m = parseMessage({
      id: 'm1',
      seq: 9,
      root_id: '',
      from_address: 'agent:p1',
      to_address: 'agent:r1',
      thread_id: '',
      reply_to_id: undefined,
      kind: 'question',
      status: 'pending',
      body: 'hi',
      options_json: '["a","b"]',
      answer: 'yes',
      meta_json: '{"k":1}',
      created_at: 10,
      resolved_at: '11',
    });
    return (
      m.id === 'm1' &&
      m.seq === 9 &&
      !('rootId' in m) &&
      m.from === 'agent:p1' &&
      m.to === 'agent:r1' &&
      m.threadId === '' &&
      !('replyToId' in m) &&
      m.kind === 'question' &&
      m.status === 'pending' &&
      m.body === 'hi' &&
      m.options !== undefined &&
      sameList(m.options, ['a', 'b']) &&
      m.answer === 'yes' &&
      m.meta !== undefined &&
      m.meta['k'] === 1 &&
      m.createdAt === 10 &&
      m.resolvedAt === 11
    );
  }
  if (id === 'parse_event') {
    const e = parseEvent({
      seq: '4',
      type: 'run.created',
      root_id: 'r1',
      subject_id: 's1',
      data_json: '{"x":1}',
      ts: 8,
    });
    const sparse = parseEvent({ seq: 5, type: 'state.updated', data_json: '{bad', ts: 9 });
    return (
      e.seq === 4 &&
      e.type === 'run.created' &&
      e.rootId === 'r1' &&
      e.subjectId === 's1' &&
      e.data['x'] === 1 &&
      e.ts === 8 &&
      sparse.seq === 5 &&
      !('rootId' in sparse) &&
      !('subjectId' in sparse) &&
      Object.keys(sparse.data).length === 0
    );
  }
  if (id === 'parse_lease') {
    const coordinator = parseLease({
      id: 'l1',
      subject_id: 'p1',
      kind: 'coordinator',
      root_id: 'r1',
      parent_id: null,
      depth: 0,
      token_sha256: 'hash1',
      scopes_json: '{"scopes":["message","spawn"]}',
      caps_json: '{"maxDepth":5}',
      issued_at: 1,
      expires_at: '99',
      revoked_at: null,
    });
    const participant = parseLease({
      id: 'l2',
      subject_id: 'p2',
      kind: 'weird',
      root_id: 'r1',
      parent_id: 'p1',
      depth: 1,
      token_sha256: 'hash2',
      scopes_json: '{bad',
      caps_json: '{bad',
      issued_at: 2,
      expires_at: null,
      revoked_at: '5',
    });
    const claims = leaseClaimsFromRecord(coordinator);
    const noExpiry = leaseClaimsFromRecord(participant);
    return (
      coordinator.kind === 'coordinator' &&
      sameList(coordinator.scopes, ['message', 'spawn']) &&
      coordinator.caps.maxDepth === 5 &&
      coordinator.expiresAt === 99 &&
      coordinator.revokedAt === null &&
      claims.leaseId === 'l1' &&
      claims.expiresAt === 99 &&
      !('tokenSha256' in claims) &&
      participant.kind === 'participant' &&
      sameList(participant.scopes, []) &&
      participant.caps.maxDepth === 2 &&
      participant.revokedAt === 5 &&
      !('expiresAt' in noExpiry)
    );
  }
  if (id === 'parse_catalog') {
    const enabled = parseCatalogRow({
      id: 'c1',
      title: 'T',
      adapter_id: 'a1',
      model: 'm1',
      effort: '',
      permission_mode: '',
      cost_tier: 'economy',
      capabilities_json: '["x","y"]',
      good_for: 'g',
      avoid_for: '',
      priority: 4,
      enabled: 1,
      updated_at: 7,
    });
    const disabled = parseCatalogRow({
      id: 'c2',
      title: 'T2',
      adapter_id: 'a2',
      model: null,
      effort: 'low',
      permission_mode: 'plan',
      cost_tier: 'bogus',
      capabilities_json: '{bad',
      good_for: 'g',
      avoid_for: 'a',
      priority: 0,
      enabled: 0,
      updated_at: 8,
    });
    return (
      enabled.enabled === true &&
      enabled.costTier === 'economy' &&
      sameList(enabled.capabilities, ['x', 'y']) &&
      !('effort' in enabled) &&
      !('permissionMode' in enabled) &&
      !('avoidFor' in enabled) &&
      enabled.source === 'db' &&
      disabled.enabled === false &&
      disabled.costTier === 'standard' &&
      sameList(disabled.capabilities, []) &&
      disabled.effort === 'low' &&
      disabled.permissionMode === 'plan' &&
      disabled.avoidFor === 'a' &&
      disabled.model === null
    );
  }
  const row = parseWorkspaceRow({
    id: 'w1',
    participant_id: 'p1',
    root_cwd: '/work',
    worktree_path: '/work/.wt',
    branch: 'b',
    base_commit: 'c',
    created_at: 1,
    seeded_skill_path: '',
    integrated_at: '5',
  });
  const noSkill = parseWorkspaceRow({
    id: 'w2',
    participant_id: 'p2',
    root_cwd: '/work',
    worktree_path: '/work/.wt2',
    branch: 'b2',
    base_commit: 'c2',
    created_at: 2,
    seeded_skill_path: 'skill/path',
    integrated_at: null,
  });
  return (
    row.id === 'w1' &&
    row.createdAt === 1 &&
    row.integratedAt === 5 &&
    !('seededSkillPath' in row) &&
    noSkill.seededSkillPath === 'skill/path' &&
    noSkill.integratedAt === null
  );
};

export const checkRowsCase = (id: CaseId) => {
  caseId = id;
  caseHolds = evaluate(id);
};

export const rowDecodingCasesHold = () => caseId === 'none' || caseHolds;

export const invalidJsonNeverProducesRecords = () =>
  Object.keys(parseRecord('{bad')).length === 0 &&
  Object.keys(parseRecord('"str"')).length === 0 &&
  parseStringArray('{bad') === undefined &&
  parseReport('{bad') === undefined;
