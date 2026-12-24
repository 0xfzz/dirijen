/**
 * MODELED — mirrors `packages/adapter-opencode/src/opencode-sessions.ts`:
 *   - `sessionsFromAcpList` ACP `session/list` entry conversion (child-session
 *     exclusion, cwd scoping/filtering, title trimming, timestamp parsing);
 *   - `listOpencodeSessions` pagination loop (cursor/nextCursor rules, error and
 *     malformed-reply breaks, cross-page dedupe, cwd forwarding, page cap, and
 *     initialize failure -> `[]`).
 * The module imports `@dirijen/exec`/`@dirijen/platform`, whose transitive Node
 * built-ins TLA-ts cannot load, so the pure rules and loop control are
 * replicated over bounded scripted replies.
 *
 * State: `scenario` selects one representative list-entry mapping or pagination
 * script branch.
 * Bounds: bounded literal scenario enum; list-entry fixtures have length ≤3;
 * scripted pagination uses at most 10 pages (the source `MAX_PAGES`) with one
 * response session per page, so the 200-session `LIST_LIMIT` cap is unreachable.
 * No constraints or symmetry reductions.
 * Exclusions: JSON-RPC stdio transport, process spawn/close, timeout/abort
 * cleanup, actual filesystem or CLI I/O, the unreachable 200-session output cap
 * (bounded fixtures produce at most 30 sessions), and host timezone details
 * beyond a fixed ISO timestamp.
 *
 * @covers packages/adapter-opencode/src/opencode-sessions.ts
 */
type Scenario =
  | 'map_not_array'
  | 'map_skips_invalid'
  | 'map_valid_full'
  | 'map_iso_timestamp'
  | 'map_invalid_timestamp_omitted'
  | 'map_trim_title'
  | 'map_blank_title_omitted'
  | 'map_blank_cwd_omitted'
  | 'map_nonstring_cwd_omitted'
  | 'map_child_session_dropped'
  | 'map_child_marker_nonrecord_kept'
  | 'map_child_marker_null_dropped'
  | 'map_cwd_filter_matches'
  | 'map_cwd_filter_unscoped_keeps_all'
  | 'map_cwd_filter_unknown_cwd_dropped'
  | 'map_order_preserved'
  | 'map_minimal_entry_fields_omitted'
  | 'list_two_pages_dedupe'
  | 'list_cursor_repeats'
  | 'list_blank_whitespace_cursor_accepted'
  | 'list_error_reply_breaks'
  | 'list_result_missing_breaks'
  | 'list_result_nonrecord_breaks'
  | 'list_bad_sessions_keeps_paging'
  | 'list_max_pages_cap'
  | 'list_cwd_forwarded_and_first_no_cursor'
  | 'list_init_ok_continues'
  | 'list_init_error_empty'
  | 'list_init_throw_empty';

let scenario: Scenario = 'map_valid_full';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- mirrored helpers --------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseUpdatedAt = (raw: unknown): number | undefined => {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

interface SessionOut {
  nativeId: string;
  title?: string;
  cwd?: string;
  updatedAt?: number;
}

const sessionsFromAcpList = (sessions: unknown, cwd?: string): SessionOut[] => {
  if (!Array.isArray(sessions)) return [];
  const found: SessionOut[] = [];
  for (const raw of sessions) {
    if (!isRecord(raw)) continue;
    const id = typeof raw['sessionId'] === 'string' ? raw['sessionId'] : '';
    if (id === '') continue;
    if (isRecord(raw['_meta']) && raw['_meta']['opencode/child-session'] !== undefined) continue;
    const directory = typeof raw['cwd'] === 'string' && raw['cwd'] !== '' ? raw['cwd'] : undefined;
    if (cwd !== undefined && directory !== cwd) continue;
    const title =
      typeof raw['title'] === 'string' && raw['title'].trim() !== '' ? raw['title'].trim() : undefined;
    const updatedAt = parseUpdatedAt(raw['updatedAt']);
    found.push({
      nativeId: id,
      ...(title === undefined ? {} : { title }),
      ...(directory === undefined ? {} : { cwd: directory }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
    });
  }
  return found;
};

type ListScript =
  | 'two_pages_dedupe'
  | 'cursor_repeats'
  | 'blank_whitespace_cursor'
  | 'error_reply'
  | 'result_missing'
  | 'result_nonrecord'
  | 'bad_sessions_keeps_paging'
  | 'max_pages';

const listReplyFor = (script: ListScript, page: number): Record<string, unknown> => {
  if (script === 'error_reply') return { error: { code: -1, message: 'list failed' } };
  if (script === 'result_missing') return {};
  if (script === 'result_nonrecord') return { result: 'nope' };
  if (script === 'cursor_repeats') {
    return {
      result: { sessions: [{ sessionId: `s${page + 1}` }], nextCursor: 'same' },
    };
  }
  if (script === 'blank_whitespace_cursor') {
    if (page === 0) {
      return { result: { sessions: [{ sessionId: 's1' }], nextCursor: '   ' } };
    }
    return { result: { sessions: [{ sessionId: 's2' }] } };
  }
  if (script === 'bad_sessions_keeps_paging') {
    if (page === 0) {
      return { result: { sessions: 'nope', nextCursor: 'p2' } };
    }
    return { result: { sessions: [{ sessionId: 's1' }] } };
  }
  if (script === 'max_pages') {
    return {
      result: {
        sessions: [{ sessionId: `ses_${page}`, title: `T${page}` }],
        nextCursor: `c${page + 1}`,
      },
    };
  }
  if (page === 0) {
    return {
      result: {
        sessions: [
          { sessionId: 's1', title: 'First' },
          { sessionId: 's2', title: 'Second' },
        ],
        nextCursor: 'p2',
      },
    };
  }
  return {
    result: {
      sessions: [
        { sessionId: 's1', title: 'Dup' },
        { sessionId: 's3', title: 'Third' },
      ],
    },
  };
};

interface ListResult {
  sessions: SessionOut[];
  requests: number;
  stop: 'none' | 'error' | 'bad_result' | 'no_cursor' | 'same_cursor' | 'page_cap' | 'limit';
  cwdSentOnEveryRequest: boolean;
  firstRequestHasNoCursor: boolean;
  cursorsSeen: string[];
}

const MAX_PAGES = 10;
const LIST_LIMIT = 200;

const listMirror = (cwd: string | undefined, script: ListScript): ListResult => {
  const out: SessionOut[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let requests = 0;
  let stop: ListResult['stop'] = 'none';
  let cwdOk = true;
  let firstNoCursor = true;
  const cursorsSeen: string[] = [];

  for (let page = 0; page < MAX_PAGES && out.length < LIST_LIMIT; page += 1) {
    const params: Record<string, unknown> = {};
    if (cwd !== undefined) params['cwd'] = cwd;
    if (cursor !== undefined) {
      params['cursor'] = cursor;
      cursorsSeen.push(cursor);
    }
    if (page === 0 && 'cursor' in params) firstNoCursor = false;
    if (cwd !== undefined && params['cwd'] !== cwd) cwdOk = false;

    requests += 1;
    const reply = listReplyFor(script, page);
    if (isRecord(reply['error']) || !isRecord(reply['result'])) {
      stop = isRecord(reply['error']) ? 'error' : 'bad_result';
      break;
    }
    const result = reply['result'];
    for (const item of sessionsFromAcpList(result['sessions'], cwd)) {
      if (seen.has(item.nativeId)) continue;
      seen.add(item.nativeId);
      out.push(item);
      if (out.length >= LIST_LIMIT) break;
    }
    const nextRaw = result['nextCursor'];
    const next = typeof nextRaw === 'string' && nextRaw !== '' ? nextRaw : undefined;
    if (!next) {
      stop = 'no_cursor';
      break;
    }
    if (next === cursor) {
      stop = 'same_cursor';
      break;
    }
    cursor = next;
  }
  if (stop === 'none') stop = out.length >= LIST_LIMIT ? 'limit' : 'page_cap';
  return {
    sessions: out,
    requests,
    stop,
    cwdSentOnEveryRequest: cwdOk,
    firstRequestHasNoCursor: firstNoCursor,
    cursorsSeen,
  };
};

type InitMode = 'ok' | 'error' | 'throw';

const initOutcomeMirror = (mode: InitMode): 'continue' | 'empty' => {
  try {
    if (mode === 'throw') throw new Error('transport closed');
    const init = mode === 'error' ? { error: { code: -1 } } : { protocolVersion: 1 };
    if (isRecord(init['error'])) return 'empty';
    return 'continue';
  } catch {
    return 'empty';
  }
};

const first = (out: SessionOut[]): SessionOut => out[0] ?? { nativeId: '' };
const at = (out: SessionOut[], index: number): SessionOut => out[index] ?? { nativeId: '' };

// --- invariants --------------------------------------------------------------

export const sessionMappingRulesHold = () => {
  if (!scenario.startsWith('map_')) return true;
  if (scenario === 'map_not_array') {
    return (
      sessionsFromAcpList(null).length === 0 &&
      sessionsFromAcpList({ sessions: [] }).length === 0 &&
      sessionsFromAcpList('[]').length === 0
    );
  }
  if (scenario === 'map_skips_invalid') {
    const out = sessionsFromAcpList([null, 'nope', 42, {}, { sessionId: '' }, { sessionId: 7 }]);
    return out.length === 0;
  }
  if (scenario === 'map_valid_full') {
    const out = sessionsFromAcpList([
      {
        sessionId: 'ses_1',
        title: '  Survey  ',
        cwd: '/workspace/a',
        updatedAt: 1779000000000,
      },
    ]);
    return (
      out.length === 1 &&
      first(out).nativeId === 'ses_1' &&
      first(out).title === 'Survey' &&
      first(out).cwd === '/workspace/a' &&
      first(out).updatedAt === 1779000000000
    );
  }
  if (scenario === 'map_iso_timestamp') {
    const out = sessionsFromAcpList([{ sessionId: 's1', updatedAt: '2026-10-01T12:13:08.877Z' }]);
    return out.length === 1 && first(out).updatedAt === 1790856788877;
  }
  if (scenario === 'map_invalid_timestamp_omitted') {
    const out = sessionsFromAcpList([
      { sessionId: 's1', updatedAt: 'not-a-date' },
      { sessionId: 's2', updatedAt: true },
      { sessionId: 's3', updatedAt: null },
    ]);
    return (
      out.length === 3 &&
      first(out).updatedAt === undefined &&
      at(out, 1).updatedAt === undefined &&
      at(out, 2).updatedAt === undefined
    );
  }
  if (scenario === 'map_trim_title') {
    const out = sessionsFromAcpList([
      { sessionId: 's1', title: '  Survey mobile  ' },
      { sessionId: 's2', title: 'plain' },
    ]);
    return out.length === 2 && first(out).title === 'Survey mobile' && at(out, 1).title === 'plain';
  }
  if (scenario === 'map_blank_title_omitted') {
    const out = sessionsFromAcpList([
      { sessionId: 's1', title: '' },
      { sessionId: 's2', title: '   ' },
      { sessionId: 's3', title: 7 },
    ]);
    return (
      out.length === 3 &&
      first(out).title === undefined &&
      at(out, 1).title === undefined &&
      at(out, 2).title === undefined
    );
  }
  if (scenario === 'map_blank_cwd_omitted') {
    const out = sessionsFromAcpList([{ sessionId: 's1', cwd: '' }]);
    return out.length === 1 && first(out).cwd === undefined;
  }
  if (scenario === 'map_nonstring_cwd_omitted') {
    const out = sessionsFromAcpList([
      { sessionId: 's1', cwd: null },
      { sessionId: 's2', cwd: 7 },
    ]);
    return out.length === 2 && first(out).cwd === undefined && at(out, 1).cwd === undefined;
  }
  if (scenario === 'map_child_session_dropped') {
    const out = sessionsFromAcpList([
      {
        sessionId: 'child',
        _meta: { 'opencode/child-session': { id: 'child', parentID: 'parent' } },
      },
      { sessionId: 'parent' },
    ]);
    return out.length === 1 && first(out).nativeId === 'parent';
  }
  if (scenario === 'map_child_marker_nonrecord_kept') {
    const out = sessionsFromAcpList([{ sessionId: 's1', _meta: 'nope' }]);
    return out.length === 1 && first(out).nativeId === 's1';
  }
  if (scenario === 'map_child_marker_null_dropped') {
    const out = sessionsFromAcpList([{ sessionId: 's1', _meta: { 'opencode/child-session': null } }]);
    return out.length === 0;
  }
  if (scenario === 'map_cwd_filter_matches') {
    const out = sessionsFromAcpList(
      [
        { sessionId: 's1', cwd: '/workspace/a' },
        { sessionId: 's2', cwd: '/workspace/b' },
        { sessionId: 's3' },
      ],
      '/workspace/a',
    );
    return out.length === 1 && first(out).nativeId === 's1' && first(out).cwd === '/workspace/a';
  }
  if (scenario === 'map_cwd_filter_unscoped_keeps_all') {
    const out = sessionsFromAcpList([
      { sessionId: 's1', cwd: '/workspace/a' },
      { sessionId: 's2' },
      { sessionId: 's3', cwd: '' },
    ]);
    return (
      out.length === 3 &&
      first(out).cwd === '/workspace/a' &&
      at(out, 1).cwd === undefined &&
      at(out, 2).cwd === undefined
    );
  }
  if (scenario === 'map_cwd_filter_unknown_cwd_dropped') {
    const out = sessionsFromAcpList(
      [{ sessionId: 's1', cwd: '/workspace/a' }, { sessionId: 's2' }],
      '/workspace/a',
    );
    return out.length === 1 && first(out).nativeId === 's1';
  }
  if (scenario === 'map_order_preserved') {
    const out = sessionsFromAcpList([{ sessionId: 's1' }, { sessionId: 's2' }, { sessionId: 's3' }]);
    return (
      out.length === 3 &&
      first(out).nativeId === 's1' &&
      at(out, 1).nativeId === 's2' &&
      at(out, 2).nativeId === 's3'
    );
  }
  const out = sessionsFromAcpList([{ sessionId: 's1' }]);
  return (
    out.length === 1 &&
    first(out).nativeId === 's1' &&
    first(out).title === undefined &&
    first(out).cwd === undefined &&
    first(out).updatedAt === undefined
  );
};

export const sessionPaginationRulesHold = () => {
  if (!scenario.startsWith('list_')) return true;
  if (scenario === 'list_two_pages_dedupe') {
    const result = listMirror(undefined, 'two_pages_dedupe');
    return (
      result.requests === 2 &&
      result.stop === 'no_cursor' &&
      result.sessions.length === 3 &&
      first(result.sessions).nativeId === 's1' &&
      first(result.sessions).title === 'First' &&
      at(result.sessions, 1).nativeId === 's2' &&
      at(result.sessions, 2).nativeId === 's3' &&
      at(result.sessions, 2).title === 'Third'
    );
  }
  if (scenario === 'list_cursor_repeats') {
    const result = listMirror(undefined, 'cursor_repeats');
    return (
      result.requests === 2 &&
      result.stop === 'same_cursor' &&
      result.sessions.length === 2 &&
      first(result.sessions).nativeId === 's1' &&
      at(result.sessions, 1).nativeId === 's2'
    );
  }
  if (scenario === 'list_blank_whitespace_cursor_accepted') {
    const result = listMirror(undefined, 'blank_whitespace_cursor');
    return (
      result.requests === 2 &&
      result.stop === 'no_cursor' &&
      result.sessions.length === 2 &&
      result.cursorsSeen.length === 1 &&
      result.cursorsSeen[0] === '   '
    );
  }
  if (scenario === 'list_error_reply_breaks') {
    const result = listMirror(undefined, 'error_reply');
    return result.requests === 1 && result.stop === 'error' && result.sessions.length === 0;
  }
  if (scenario === 'list_result_missing_breaks') {
    const result = listMirror(undefined, 'result_missing');
    return result.requests === 1 && result.stop === 'bad_result' && result.sessions.length === 0;
  }
  if (scenario === 'list_result_nonrecord_breaks') {
    const result = listMirror(undefined, 'result_nonrecord');
    return result.requests === 1 && result.stop === 'bad_result' && result.sessions.length === 0;
  }
  if (scenario === 'list_bad_sessions_keeps_paging') {
    const result = listMirror(undefined, 'bad_sessions_keeps_paging');
    return (
      result.requests === 2 &&
      result.stop === 'no_cursor' &&
      result.sessions.length === 1 &&
      first(result.sessions).nativeId === 's1'
    );
  }
  if (scenario === 'list_max_pages_cap') {
    const result = listMirror(undefined, 'max_pages');
    return (
      result.requests === 10 &&
      result.stop === 'page_cap' &&
      result.sessions.length === 10 &&
      first(result.sessions).nativeId === 'ses_0' &&
      at(result.sessions, 9).nativeId === 'ses_9' &&
      result.cursorsSeen.length === 9
    );
  }
  if (scenario === 'list_cwd_forwarded_and_first_no_cursor') {
    const result = listMirror('/workspace', 'two_pages_dedupe');
    return (
      result.requests === 2 &&
      result.cwdSentOnEveryRequest &&
      result.firstRequestHasNoCursor &&
      result.cursorsSeen.length === 1 &&
      result.cursorsSeen[0] === 'p2'
    );
  }
  if (scenario === 'list_init_ok_continues') return initOutcomeMirror('ok') === 'continue';
  if (scenario === 'list_init_error_empty') return initOutcomeMirror('error') === 'empty';
  return initOutcomeMirror('throw') === 'empty';
};
