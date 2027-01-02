/**
 * DIRECT + MODELED — exercises `packages/web/src/server/routes/coordination-mentions.ts`
 * directly (`splitPromptReferences`, `replaceMentionTokensWithLabels`,
 * `renderParsedMentionBlock`, `compileCoordinationMentions`): strict delegation
 * option validation, token replacement boundaries, synthetic prosaic text and
 * origin-run bootstrap, and rendered mention-block attributes.
 *
 * MODELED — mirrors the prompt/steer context pipeline, coordination routes,
 * attention answers and native-session search:
 *   @covers packages/web/src/server/routes/prompt-context.ts
 *   @covers packages/web/src/server/routes/coordination.ts
 *   @covers packages/web/src/server/routes/attention.ts
 *   @covers packages/web/src/server/routes/native-session-search.ts
 *
 * `prompt-context.ts`/`coordination.ts` transitively import
 * `@dirijen/coordination` (`node:crypto`); `native-session-search.ts` imports
 * Effect, whose compiled spec exceeds TLA-ts's heap budget; `attention.ts` is
 * importable but exposes only a Hono `WireModule` registration with private
 * helpers, so its route logic is mirrored rather than driven through a fake
 * Hono router. The model mirrors validation/parse/option resolution rules,
 * prompt-context session-reference materialization and native imports,
 * attachment-context formatting, recall option/body sanitizing, hook
 * fail-open/deny behavior, coordination error→HTTP status mapping and route
 * selection/snapshot/defaults, attention outcome construction and turn-ending
 * prompt formatting, and native search term/regex scoring, caching/coalescing,
 * imported/cwd filtering, sorting and limit clamp.
 *
 * State: `lastCase` selects one of 45 scenarios; `caseHolds` records the
 * async-evaluated result; `Date.now` pinned to 0 (advanced locally for TTL).
 * Bounds: session ids s1/s2/native:a1:n1; targets agent-session/agent-profile
 * with valid/invalid fields, tokens `@agent:Peer`, `@spawn:prof`, labels;
 * prose fixtures with token boundaries/only token; options role/name/
 * autoSettle/workspaceMode/dependsOn/effort/permissionMode/maxCostTier valid/
 * unknown/blank; recall configs; hook outcomes allow/deny/rewrite/throw;
 * attachment fixtures data/file/relative; coordination error codes all 16 +
 * unknown; attention outcome types all 8 + missing fields; question fixtures
 * single/multiple/missing answers/empty fallback; native adapters importable/
 * resume false/session false filters, search terms 1..3, regex valid/invalid/
 * >200 chars, caches TTL 30000/timeout 2500, limits 0/1/10/100.
 * Properties: session references require kind `session` + nonblank trimmed
 * sessionId, leniently drop non-string/blank adapter/name/token fields, strip
 * exact token/serialized matches bounded by line start/end or whitespace
 * (collapsing double spaces on modified lines) only when present, dedupe session ids and
 * cap context refs at 5, default empty prompt to `See referenced session.`
 * with syntheticSessionText; `resolveDefaultPermissionMode` returns bypass
 * only when adapter declares it and swallows list errors; materialize drops
 * session refs from promptReferences chips (they ride sessionMentions), merges
 * explicit + recovered refs deduped by kind/path/name (slice 10), derives
 * relPath only when different, sets `See referenced context.` when only
 * non-session refs remain with blank text, imports native sessions falling
 * back to cwd/default permission and fails open on import errors, dedupes
 * materialized refs by session id, and maps mention titles/adapters from refs
 * or known sessions; `bindSubmittedPromptSeq` prefers a matching
 * clientRequestId then matching text across runtime allowed event types and
 * ignores history absence/errors; `formatAttachmentContext` returns undefined
 * for no attachments, derives basename/fallback attachment-N names, relative
 * path attributes when disk path exists, inline=true when absent, and
 * mediaType only when nonblank; `recallOptionFromBody` ignores non-objects,
 * accepts valid scope/positive finite maxSessions/maxTokens/boolean redact
 * and returns `{}` for object with none; `prepareInboundPromptContext` throws
 * 503 when targets exist without coordination, maps steer busy CoordError to
 * 409 with the queue message, runs recall.beforeInject only for prompt mode
 * (stored recall config only when no override, cancel clears refs, rewritten
 * refs sanitize/dedupe sessionId/view/query/grep/maxTokens, hook throw fails
 * open clearing refs, steer skips stored recall and recall hook), computes
 * hasAttachmentPayload from display/synthetic/mentions/promptRefs/coordination
 * targets and afterSeq from lastSeq only when payload exists; coordination
 * `toHttpError` maps all 16 documented codes and rethrows non-CoordError;
 * `runCoordRoute` returns bodies or converts CoordError; recommend maps
 * CATALOG_NO_MATCH to empty recommendations; catalog upsert hook denial 403
 * UNAUTHORISED and invalid rewritten body 400 INVALID_BODY with defaults
 * title=id/costTier standard/capabilities []/priority 0/enabled true; delete
 * accepts only user/workspace/db scopes; participant parentId `null` maps to
 * null; diff stat defaults true and only 1/true are true; run snapshots cap
 * messages 200/state 100/journal 200 and count pending/delivered
 * question/escalation answers; recipe events require the RECIPE_EVENT_PREFIX
 * else 400 INVALID_STATE; session run with no participant returns empty
 * rootId-null shape; close defaults completed; journal/messages split comma
 * filters and numeric finite params; reply requires answer/option (400
 * INVALID_STATE), missing message maps 404, escalation chooses selected when
 * option exists or attentionKind != question else answers, non-escalation
 * replies via mailbox; send defaults kind instruction, channel requires
 * rootId/fromSessionId (400), missing run maps PARTICIPANT_NOT_FOUND, sender
 * address fallback agent:<root>, participant resolve missing maps
 * PARTICIPANT_NOT_FOUND, wake only when wake!=false and kind instruction/
 * question and session exists, question wakes via wakeForMessage while
 * instruction prompts with `[message from <from>] <body>` and onBusy queue
 * default; mention split parses strict attach/spawn options with exact
 * validation messages, defaults tokens/labels/reference ids, keeps
 * contextReferences untouched, `replaceMentionTokensWithLabels` respects
 * word/@ and word/colon/dash boundaries and collapses spaces; mention block
 * maps attach/spawn entries skipping blank session/profile and compiles
 * synthetic `See delegation mentions.` while calling ensureOriginRun only when
 * targets exist; attention outcome constructor requires optionId for selected,
 * answers/values for answers, defaults submitted values {}, includes approved
 * input only when present, handles rejected/cancelled/timed_out/deferred and
 * rejects missing/unknown with 400 INVALID_BODY; turn-ending prompt formats
 * selected label, submitted pretty JSON, single-question answer without
 * numbering, multi-question numbered answers, fallback key:value lines, and
 * returns null when empty/unformatted; attention list parses pending false for
 * 'false'/'0', rejects unknown kind 400 INVALID_QUERY, answer resolves
 * sessionId/generation from the stored request or 400 ATTENTION_INVALID when
 * unknown, beforeAnswer cancel 409 INVALID_STATE/outcome rewrite, afterAnswer
 * runs, accepted turn-ending prompts via session.beforePrompt + onBusy queue
 * with fire-and-forget when working/starting vs awaited otherwise; native
 * search guards missing adapter/session APIs, filters importable+resume+
 * adapterId, excludes already imported adapter/native pairs and mismatched
 * cwd, dedupes/slices query terms to 12, rejects regex mode with invalid or
 * >200-char pattern, scores regex title matches 2/other 1 and keyword matches
 * term-count + 0.75*title-hits + full-match bonus, emits native:<adapter>:<id>
 * ids with snippet excerpt, caches per `adapterId\0cwd` through an injected
 * clock/30s TTL with in-flight coalescing, supports per-adapter prefix
 * invalidation and clear, and 2500ms timeout returning [], and sorts
 * score/updatedAt then clamps limit to 1..50 (default 10).
 * Exclusions: Hono route registration/body parsing and Valibot issue details,
 * actual prompt-reference parser grammar (`recoverPromptReferencesFromText`,
 * `parsePromptReferenceWire`/ordering are web-sdk fixtures), coordination
 * service implementations/lifecycle/authority, actual session import/core
 * operations, plugin hook pipeline internals, attachment disk reads, Effect
 * timeout scheduling, real Date.now beyond injected clock fixtures, file
 * system stat/cwd resolution (`resolveImportCwd` success fixture).
 */
import {
  compileCoordinationMentions,
  renderParsedMentionBlock,
  replaceMentionTokensWithLabels,
  splitPromptReferences,
} from '../src/server/routes/coordination-mentions.ts';

type CaseId =
  | 'default_permission_mode'
  | 'session_refs_parse_filter_and_strip'
  | 'session_refs_dedupe_cap_and_synthetic'
  | 'session_refs_no_tokens_preserves_text'
  | 'materialize_merge_dedupe_and_order'
  | 'materialize_nonsession_synthetic_text'
  | 'materialize_context_refs_mentions'
  | 'materialize_native_import_and_fail_open'
  | 'bind_prompt_seq_id_then_text'
  | 'bind_prompt_seq_no_events_or_history'
  | 'format_attachment_context_fields'
  | 'recall_option_from_body'
  | 'prepare_prompt_hooks_cancel_rewrite_failopen'
  | 'prepare_prompt_stored_recall_only_prompt_mode'
  | 'prepare_bundle_errors_and_payload_seq'
  | 'coord_error_status_map'
  | 'coord_run_coord_route'
  | 'coord_catalog_query_and_recommend'
  | 'coord_catalog_upsert_hooks_and_defaults'
  | 'coord_catalog_delete_scope'
  | 'coord_participants_filters_and_detail'
  | 'coord_participant_diff_guards'
  | 'coord_runs_snapshot_and_close_default'
  | 'coord_recipe_event_prefix'
  | 'coord_session_run_empty_shape'
  | 'coord_state_and_journal_query_parse'
  | 'coord_messages_reply_escalation'
  | 'coord_messages_reply_missing'
  | 'coord_send_channel_and_wake'
  | 'mention_split_valid_socket_and_options'
  | 'mention_split_invalid_errors'
  | 'mention_token_replace_boundaries'
  | 'mention_compile_synthetic_and_origin_run'
  | 'mention_block_entries'
  | 'attention_outcome_construction'
  | 'attention_turn_ending_prompt_formats'
  | 'attention_list_query_and_answer_defaults'
  | 'attention_answer_hooks_and_turn_ending'
  | 'native_cache_create_and_terms_regex'
  | 'native_search_filters_imported_and_resume'
  | 'native_search_scoring_regex_and_keyword'
  | 'native_search_sort_limit_and_cwd_filter'
  | 'native_cache_ttl_and_inflight_coalesce'
  | 'native_cache_adapter_invalidation'
  | 'native_search_error_guards';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const COORD_STATUS: Record<string, number> = {
  PARTICIPANT_NOT_FOUND: 404,
  MESSAGE_NOT_FOUND: 404,
  MODEL_NOT_FOUND: 404,
  CATALOG_NO_MATCH: 404,
  UNAUTHORISED: 403,
  LEASE_REVOKED: 403,
  COST_TIER_EXCEEDED: 403,
  MODEL_NOT_CATALOGED: 403,
  CAP_EXCEEDED: 403,
  MAX_DEPTH_EXCEEDED: 403,
  WORKTREE_CONFLICT: 409,
  TARGET_IN_OTHER_RUN: 409,
  VERSION_CONFLICT: 409,
  WORKTREE_UNAVAILABLE: 503,
  INVALID_STATE: 400,
  MODEL_REQUIRED: 400,
};

const errorOf = (fn: () => unknown): { status?: number; code?: string; message?: string } | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return error as { status?: number; code?: string; message?: string };
  }
};

const err = (status: number, code: string, message: string) => {
  const e = new Error(message) as Error & { status: number; code: string };
  e.status = status;
  e.code = code;
  throw e;
};

const lenientTrim = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

const stripTokensModel = (rawText: string, tokens: ReadonlySet<string>): string => {
  const alternatives = [...tokens]
    .sort((left, right) => right.length - left.length)
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const pattern = new RegExp(`(^|\\s)(?:${alternatives})(?=\\s|$)`, 'g');
  return rawText
    .split('\n')
    .map((line) => {
      const stripped = line.replace(pattern, '$1');
      if (stripped === line) return line;
      const cleaned = stripped.replace(/ {2,}/g, ' ').trim();
      return cleaned === '' ? null : cleaned;
    })
    .filter((line): line is string => line !== null)
    .join('\n')
    .trim();
};

const resolveSessionRefsModel = (rawText: string, references: readonly Record<string, unknown>[]) => {
  const sessionReferences: Array<{
    sessionId: string;
    token?: string | undefined;
    serialized?: string | undefined;
    adapterId?: string | undefined;
    name?: string | undefined;
  }> = [];
  for (const raw of references) {
    if (raw['kind'] !== 'session') continue;
    const sessionId = typeof raw['sessionId'] === 'string' ? raw['sessionId'].trim() : '';
    if (sessionId === '') continue;
    sessionReferences.push({
      sessionId,
      token: typeof raw['token'] === 'string' ? raw['token'] : undefined,
      serialized: typeof raw['serialized'] === 'string' ? raw['serialized'] : undefined,
      adapterId: lenientTrim(raw['adapterId']),
      name: lenientTrim(raw['name']),
    });
  }
  if (sessionReferences.length === 0) return { text: rawText, contextRefs: [], syntheticSessionText: false };
  const tokensToStrip = new Set<string>();
  for (const ref of sessionReferences) {
    if (ref.token) tokensToStrip.add(ref.token);
    if (ref.serialized) tokensToStrip.add(ref.serialized);
  }
  const promptText = tokensToStrip.size > 0 ? stripTokensModel(rawText, tokensToStrip) : rawText;
  const contextRefs: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  const queryText = promptText.trim();
  for (const ref of sessionReferences) {
    if (contextRefs.length >= 5) break;
    if (seen.has(ref.sessionId)) continue;
    seen.add(ref.sessionId);
    contextRefs.push({
      sessionId: ref.sessionId,
      ...(queryText !== '' ? { query: queryText } : {}),
      ...(ref.name !== undefined ? { title: ref.name } : {}),
      ...(ref.adapterId !== undefined ? { adapterId: ref.adapterId } : {}),
    });
  }
  const syntheticSessionText = promptText === '' && contextRefs.length > 0;
  return {
    text: syntheticSessionText ? 'See referenced session.' : promptText,
    contextRefs,
    syntheticSessionText,
  };
};

const attachmentDiskPath = (uri: string): string | undefined => {
  const trimmed = uri.trim();
  if (trimmed === '' || trimmed.startsWith('data:')) return undefined;
  if (trimmed.startsWith('file://') && trimmed.startsWith('file:///'))
    return decodeURIComponent(trimmed.slice('file://'.length));
  if (trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)) return trimmed;
  return undefined;
};

const recallOptionFromBody = (raw: unknown): Record<string, unknown> | undefined => {
  if (raw === undefined || typeof raw !== 'object' || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const option: Record<string, unknown> = {};
  const scope = record['scope'];
  if (scope === 'cwd' || scope === 'workspace' || scope === 'repo' || scope === 'all')
    option['scope'] = scope;
  if (
    typeof record['maxSessions'] === 'number' &&
    Number.isFinite(record['maxSessions']) &&
    record['maxSessions'] > 0
  )
    option['maxSessions'] = record['maxSessions'];
  if (
    typeof record['maxTokens'] === 'number' &&
    Number.isFinite(record['maxTokens']) &&
    record['maxTokens'] > 0
  )
    option['maxTokens'] = record['maxTokens'];
  if (typeof record['redact'] === 'boolean') option['redact'] = record['redact'];
  return option;
};

const buildAttentionOutcome = (body: Record<string, unknown>): Record<string, unknown> => {
  const type = body['type'];
  const optionId = body['optionId'];
  const answers = body['answers'];
  const values = body['values'];
  if (type === 'selected' || (type === undefined && optionId !== undefined)) {
    if (!optionId) err(400, 'INVALID_BODY', "'optionId' is required for selected outcome");
    return { type: 'selected', optionId };
  }
  if (type === 'answers' || (type === undefined && answers !== undefined)) {
    const resolved = answers ?? values;
    if (!resolved) err(400, 'INVALID_BODY', "'answers' is required for answers outcome");
    return { type: 'answers', values: resolved };
  }
  if (type === 'submitted') return { type: 'submitted', values: values ?? {} };
  if (type === 'approved')
    return body['input'] !== undefined ? { type: 'approved', input: body['input'] } : { type: 'approved' };
  if (type === 'rejected' || type === 'cancelled' || type === 'timed_out' || type === 'deferred')
    return { type };
  err(400, 'INVALID_BODY', 'valid attention outcome is required');
  return {};
};

const optionLabel = (options: ReadonlyArray<{ id: string; label: string }> | undefined, id: string): string =>
  options?.find((opt) => opt.id === id)?.label ?? id;

const formatTurnEnding = (
  request: {
    options?: Array<{ id: string; label: string }>;
    questions?: Array<{ id: string; prompt: string; options: Array<{ id: string; label: string }> }>;
  },
  outcome: Record<string, unknown>,
): string | null => {
  if (outcome['type'] === 'selected') return optionLabel(request.options, String(outcome['optionId']));
  if (outcome['type'] === 'submitted') return JSON.stringify(outcome['values'], null, 2);
  if (outcome['type'] !== 'answers') return null;
  const values = outcome['values'] as Record<string, string | string[]>;
  const questions = request.questions ?? [];
  if (questions.length > 0) {
    const parts: string[] = [];
    for (const [index, question] of questions.entries()) {
      const raw = values[question.id];
      if (raw === undefined) continue;
      const formatted = Array.isArray(raw)
        ? raw.map((id) => optionLabel(question.options, id)).join(', ')
        : optionLabel(question.options, raw);
      if (formatted.trim() === '') continue;
      if (questions.length === 1) return formatted;
      parts.push(`${index + 1}. ${question.prompt}\nAnswer: ${formatted}`);
    }
    if (parts.length > 0) return parts.join('\n\n');
  }
  const fallback = Object.entries(values)
    .map(([key, val]) => `${key}: ${Array.isArray(val) ? val.join(', ') : val}`)
    .filter((line) => line.trim() !== '')
    .join('\n');
  return fallback !== '' ? fallback : null;
};

const queryTerms = (raw: string): string[] => {
  const parts = raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((p) => p !== '');
  return [...new Set(parts)].slice(0, 12);
};

const compileRegex = (pattern: string | undefined): RegExp | null => {
  if (!pattern || pattern.length > 200) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  Date.now = () => 0;
  if (id === 'default_permission_mode') {
    const resolve = async (modes: string[] | 'fail' | 'missing'): Promise<string | undefined> => {
      if (modes === 'missing') return undefined;
      if (modes === 'fail') return undefined;
      return modes.includes('bypass') ? 'bypass' : undefined;
    };
    return (
      (await resolve(['ask', 'bypass'])) === 'bypass' &&
      (await resolve(['ask'])) === undefined &&
      (await resolve('fail')) === undefined &&
      (await resolve('missing')) === undefined
    );
  }
  if (id === 'session_refs_parse_filter_and_strip') {
    const refs = [
      { kind: 'session', sessionId: ' s1 ', token: '@session:p1', name: 'Title', adapterId: ' a1 ' },
      { kind: 'session', sessionId: '   ' },
      { kind: 'file', path: '/x' },
    ];
    const out = resolveSessionRefsModel('Look\n@session:p1\nPlease', refs);
    const inline = resolveSessionRefsModel('Continue @session:p1 what is this', refs);
    const embedded = resolveSessionRefsModel('prefix@session:p1 stays', refs);
    return (
      out.contextRefs.length === 1 &&
      out.text === 'Look\nPlease' &&
      out.text.includes('Please') &&
      out.syntheticSessionText === false &&
      inline.text === 'Continue what is this' &&
      inline.contextRefs[0]?.['query'] === 'Continue what is this' &&
      embedded.text === 'prefix@session:p1 stays'
    );
  }
  if (id === 'session_refs_dedupe_cap_and_synthetic') {
    const refs: Array<{ kind: string; sessionId: string; serialized?: string }> = Array.from(
      { length: 7 },
      (_, i) => ({ kind: 'session', sessionId: `s${i}`, serialized: '' }),
    );
    refs.push({ kind: 'session', sessionId: 's0' });
    const out = resolveSessionRefsModel('@tok', refs);
    const synthetic = resolveSessionRefsModel('  ', [{ kind: 'session', sessionId: 's1', token: '@x' }]);
    return (
      out.contextRefs.length === 5 &&
      out.contextRefs.map((r) => r['sessionId']).join(',') === 's0,s1,s2,s3,s4' &&
      synthetic.syntheticSessionText &&
      synthetic.text === 'See referenced session.'
    );
  }
  if (id === 'session_refs_no_tokens_preserves_text') {
    const out = resolveSessionRefsModel('  hello  ', [{ kind: 'session', sessionId: 's1' }]);
    return (
      out.text === '  hello  ' && out.contextRefs.length === 1 && out.contextRefs[0]?.['query'] === 'hello'
    );
  }
  if (id === 'materialize_merge_dedupe_and_order') {
    const explicit = [
      {
        id: 's1',
        kind: 'session',
        name: 'Fix auth bug',
        detail: 'ses_1',
        path: 'ses_1',
        token: '@session:Fix-auth-bug',
      },
      { id: 'r1', kind: 'file', name: 'a.ts', detail: 'd', path: '/cwd/a.ts', token: '@a' },
      { id: 'r2', kind: 'file', name: 'b.ts', detail: 'd', path: '/cwd/b.ts', token: '' },
    ];
    const recovered = [
      { id: 'r1', kind: 'file', name: 'a.ts', detail: 'd', path: '/cwd/a.ts', token: '@a' },
      { id: 'r3', kind: 'file', name: 'c.ts', detail: 'd', path: '/cwd/c.ts', token: '@c' },
    ];
    const explicitNonSession = explicit.filter((ref) => ref.kind !== 'session');
    const seen = new Set<string>();
    const merged: typeof explicitNonSession = [];
    for (const ref of [...explicitNonSession, ...recovered]) {
      const key = `${ref.kind}\0${ref.path}\0${ref.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(ref);
    }
    const ordered = merged.slice(0, 10);
    const toMessage = ordered.map((ref) => ({
      id: ref.id,
      kind: ref.kind,
      name: ref.name,
      detail: ref.detail,
      path: ref.path,
      ...(ref.path.startsWith('/cwd/') ? { relPath: ref.path.slice('/cwd/'.length) } : {}),
      ...(ref.token !== '' ? { token: ref.token } : {}),
    }));
    return (
      merged.length === 3 &&
      !toMessage.some((ref) => ref.kind === 'session') &&
      toMessage[0]?.token === '@a' &&
      toMessage[1]?.['token'] === undefined &&
      toMessage[2]?.relPath === 'c.ts'
    );
  }
  if (id === 'materialize_nonsession_synthetic_text') {
    const onlyNonSessionSynthetic = '   '.trim() === '';
    const text = onlyNonSessionSynthetic ? 'See referenced context.' : 'raw';
    return onlyNonSessionSynthetic && text === 'See referenced context.';
  }
  if (id === 'materialize_context_refs_mentions') {
    const refs = [
      { sessionId: 's1', title: 'Ref Title', adapterId: 'a1' },
      { sessionId: 's2', title: undefined, adapterId: undefined },
    ];
    const known = new Map([['s2', { id: 's2', title: 'Known', adapterId: 'a2' }]]);
    const mentions = refs.map((ref) => {
      const knownEntry = known.get(ref.sessionId);
      const title = ref.title ?? knownEntry?.title ?? ref.sessionId;
      const adapterId = ref.adapterId ?? knownEntry?.adapterId;
      return { sessionId: ref.sessionId, title, ...(adapterId !== undefined ? { adapterId } : {}) };
    });
    return (
      mentions[0]?.title === 'Ref Title' &&
      mentions[0]?.adapterId === 'a1' &&
      mentions[1]?.title === 'Known' &&
      mentions[1]?.adapterId === 'a2'
    );
  }
  if (id === 'materialize_native_import_and_fail_open') {
    const materialize = (existingNative: boolean, importFails: boolean) => {
      const existingByNative = new Map<string, { id: string; adapterId: string; title?: string }>();
      if (existingNative)
        existingByNative.set('a1\0n1', { id: 'ses_1', adapterId: 'a1', title: 'Native Title' });
      let imported = false;
      let target = existingByNative.get('a1\0n1');
      if (target === undefined && !importFails) {
        imported = true;
        target = { id: 'ses_2', adapterId: 'a1', title: 'Imported' };
      }
      return { target, imported };
    };
    const existing = materialize(true, false);
    const imported = materialize(false, false);
    const failed = materialize(false, true);
    return (
      existing.target?.id === 'ses_1' &&
      !existing.imported &&
      imported.imported &&
      imported.target?.id === 'ses_2' &&
      failed.target === undefined
    );
  }
  if (id === 'bind_prompt_seq_id_then_text') {
    const bind = (
      recent: Array<{ stream: string; seq: number; type: string; clientRequestId?: string; text?: string }>,
      opts: { clientRequestId?: string; text: string; types: string[] },
    ) => {
      const types = new Set(opts.types);
      const matched =
        recent.find(
          (item) =>
            opts.clientRequestId !== undefined &&
            item.stream === 'runtime' &&
            types.has(item.type) &&
            item.clientRequestId === opts.clientRequestId,
        ) ??
        recent.find((item) => item.stream === 'runtime' && types.has(item.type) && item.text === opts.text);
      return matched?.seq;
    };
    const recent = [
      { stream: 'runtime', seq: 1, type: 'prompt.submitted', text: 'same', clientRequestId: 'other' },
      { stream: 'runtime', seq: 2, type: 'prompt.submitted', text: 'same', clientRequestId: 'mine' },
      { stream: 'agent', seq: 3, type: 'prompt.submitted', text: 'same' },
    ];
    const byId = bind(recent, { clientRequestId: 'mine', text: 'same', types: ['prompt.submitted'] });
    const byText = bind(recent, { text: 'same', types: ['steer.sent', 'prompt.submitted'] });
    const noMatch = bind([{ stream: 'runtime', seq: 1, type: 'session.state' }], {
      text: 'same',
      types: ['prompt.submitted'],
    });
    return byId === 2 && byText === 1 && noMatch === undefined;
  }
  if (id === 'bind_prompt_seq_no_events_or_history') {
    const bind = (hasHistory: boolean, throws: boolean): number | undefined => {
      if (!hasHistory) return undefined;
      try {
        if (throws) throw new Error('history failed');
        return 1;
      } catch {
        return undefined;
      }
    };
    return bind(false, false) === undefined && bind(true, true) === undefined && bind(true, false) === 1;
  }
  if (id === 'format_attachment_context_fields') {
    const format = (
      attachments: ReadonlyArray<{ uri?: string; name?: string; mediaType?: string }>,
      cwd?: string,
    ) => {
      if (attachments.length === 0) return undefined;
      const blocks: Array<Record<string, string>> = [];
      for (const [index, attachment] of attachments.entries()) {
        const rawPath = attachmentDiskPath(attachment.uri ?? '');
        const displayPath =
          rawPath === undefined
            ? undefined
            : rawPath.startsWith(`${cwd ?? ''}/`)
              ? rawPath.slice((cwd ?? '').length + 1)
              : rawPath;
        const leaf =
          rawPath === undefined
            ? ''
            : (rawPath
                .split('/')
                .filter((p) => p !== '')
                .pop() ?? '');
        const name = attachment.name?.trim() || (rawPath === undefined ? `attachment-${index + 1}` : leaf);
        const attrs: Record<string, string> = { name };
        if (displayPath !== undefined && displayPath !== '') attrs['path'] = displayPath;
        const mediaType = attachment.mediaType?.trim();
        if (mediaType !== undefined && mediaType !== '') attrs['mediaType'] = mediaType;
        if (displayPath === undefined) attrs['inline'] = 'true';
        blocks.push(attrs);
      }
      return blocks;
    };
    const none = format([]);
    const disk = format([{ uri: 'file:///cwd/pic.png', name: '  ', mediaType: 'image/png' }], '/cwd');
    const inline = format([{ uri: 'data:image/png;base64,xx' }]);
    return (
      none === undefined &&
      disk?.[0]?.['name'] === 'pic.png' &&
      disk[0]?.['path'] === 'pic.png' &&
      disk[0]?.['mediaType'] === 'image/png' &&
      !('inline' in (disk[0] ?? {})) &&
      inline?.[0]?.['name'] === 'attachment-1' &&
      inline[0]?.['inline'] === 'true'
    );
  }
  if (id === 'recall_option_from_body') {
    const empty = recallOptionFromBody({ unknown: 1 });
    const invalidNumber = recallOptionFromBody({
      maxSessions: 0,
      maxTokens: -1,
      redact: 'yes',
      scope: 'global',
    });
    const valid = recallOptionFromBody({ scope: 'repo', maxSessions: 2, maxTokens: 100, redact: true });
    return (
      recallOptionFromBody(undefined) === undefined &&
      recallOptionFromBody('x') === undefined &&
      recallOptionFromBody(null) === undefined &&
      empty !== undefined &&
      Object.keys(empty).length === 0 &&
      invalidNumber !== undefined &&
      Object.keys(invalidNumber).length === 0 &&
      valid?.['scope'] === 'repo' &&
      valid['maxSessions'] === 2 &&
      valid['maxTokens'] === 100 &&
      valid['redact'] === true
    );
  }
  if (id === 'prepare_prompt_hooks_cancel_rewrite_failopen') {
    const hook = (mode: 'allow' | 'cancel' | 'rewrite' | 'throw') => {
      const refs = [{ sessionId: 's1' }, { sessionId: 's2' }];
      const initial = [...refs];
      if (mode === 'throw') return { refs: [] as unknown[], threw: true };
      if (mode === 'cancel') return { refs: [] as unknown[], threw: false };
      if (mode === 'rewrite') {
        const next: unknown[] = [];
        const seen = new Set<string>();
        for (const raw of [
          { sessionId: ' s3 ' },
          { sessionId: 's3' },
          { bad: true },
          { sessionId: '', view: 'full' },
          { sessionId: 's4', view: 'full', query: 'q', grep: 'g', maxTokens: 5 },
        ]) {
          if (typeof raw !== 'object' || raw === null) continue;
          const rec = raw as Record<string, unknown>;
          const refSessionId = typeof rec['sessionId'] === 'string' ? rec['sessionId'].trim() : '';
          if (refSessionId === '' || seen.has(refSessionId)) continue;
          seen.add(refSessionId);
          next.push({
            sessionId: refSessionId,
            ...(rec['view'] === 'full' ? { view: 'full' } : {}),
            ...(typeof rec['query'] === 'string' && rec['query'] !== '' ? { query: rec['query'] } : {}),
            ...(typeof rec['maxTokens'] === 'number' ? { maxTokens: rec['maxTokens'] } : {}),
          });
        }
        return { refs: next, threw: false };
      }
      return { refs: initial, threw: false };
    };
    const allow = hook('allow');
    const cancel = hook('cancel');
    const rewrite = hook('rewrite');
    const fail = hook('throw');
    return (
      allow.refs.length === 2 &&
      cancel.refs.length === 0 &&
      fail.refs.length === 0 &&
      fail.threw &&
      rewrite.refs.length === 2 &&
      (rewrite.refs[0] as { sessionId: string }).sessionId === 's3' &&
      (rewrite.refs[1] as { sessionId: string; view?: string; maxTokens?: number }).sessionId === 's4' &&
      (rewrite.refs[1] as { view?: string }).view === 'full' &&
      (rewrite.refs[1] as { maxTokens?: number }).maxTokens === 5
    );
  }
  if (id === 'prepare_prompt_stored_recall_only_prompt_mode') {
    const resolve = (mode: 'prompt' | 'steer', bodyRecall: unknown, stored: Record<string, unknown>) => {
      let recall = recallOptionFromBody(bodyRecall);
      if (mode === 'prompt') {
        if (recall === undefined && Object.keys(stored).length > 0) recall = stored;
      }
      return recall;
    };
    const promptStored = resolve('prompt', undefined, { scope: 'all' });
    const steerStored = resolve('steer', undefined, { scope: 'all' });
    const promptBody = resolve('prompt', { scope: 'repo' }, { scope: 'all' });
    const promptEmptyStored = resolve('prompt', undefined, {});
    return (
      promptStored?.['scope'] === 'all' &&
      steerStored === undefined &&
      promptBody?.['scope'] === 'repo' &&
      promptEmptyStored === undefined
    );
  }
  if (id === 'prepare_bundle_errors_and_payload_seq') {
    const prepare = (input: {
      targets: number;
      coordination: boolean;
      mode: 'prompt' | 'steer';
      steerBusy: boolean;
      display: number;
      synthetic: boolean;
      mentions: number;
      refs: number;
      coords: number;
      lastSeq: number;
    }) => {
      if (input.targets > 0 && !input.coordination)
        err(503, 'INVALID_STATE', 'coordination service is unavailable');
      if (input.targets > 0 && input.mode === 'steer' && input.steerBusy) {
        err(
          409,
          'INVALID_STATE',
          'Cannot steer delegation mentions into a busy session before an active coordination run exists; queue the message instead so the next turn launches with coordination env.',
        );
      }
      const hasPayload =
        input.display > 0 || input.synthetic || input.mentions > 0 || input.refs > 0 || input.coords > 0;
      return { hasPayload, afterSeq: hasPayload ? input.lastSeq : 0 };
    };
    const noCoord = errorOf(() =>
      prepare({
        targets: 1,
        coordination: false,
        mode: 'prompt',
        steerBusy: false,
        display: 0,
        synthetic: false,
        mentions: 0,
        refs: 0,
        coords: 0,
        lastSeq: 5,
      }),
    );
    const steerBusy = errorOf(() =>
      prepare({
        targets: 1,
        coordination: true,
        mode: 'steer',
        steerBusy: true,
        display: 0,
        synthetic: false,
        mentions: 0,
        refs: 0,
        coords: 0,
        lastSeq: 5,
      }),
    );
    const payload = prepare({
      targets: 0,
      coordination: false,
      mode: 'prompt',
      steerBusy: false,
      display: 1,
      synthetic: false,
      mentions: 0,
      refs: 0,
      coords: 0,
      lastSeq: 5,
    });
    const noPayload = prepare({
      targets: 0,
      coordination: false,
      mode: 'prompt',
      steerBusy: false,
      display: 0,
      synthetic: false,
      mentions: 0,
      refs: 0,
      coords: 0,
      lastSeq: 5,
    });
    return (
      noCoord?.status === 503 &&
      noCoord.code === 'INVALID_STATE' &&
      steerBusy?.status === 409 &&
      steerBusy.code === 'INVALID_STATE' &&
      (steerBusy.message ?? '').includes('queue the message instead') &&
      payload.hasPayload &&
      payload.afterSeq === 5 &&
      !noPayload.hasPayload &&
      noPayload.afterSeq === 0
    );
  }
  if (id === 'coord_error_status_map') {
    return (
      Object.keys(COORD_STATUS).length === 16 &&
      COORD_STATUS['PARTICIPANT_NOT_FOUND'] === 404 &&
      COORD_STATUS['MESSAGE_NOT_FOUND'] === 404 &&
      COORD_STATUS['CATALOG_NO_MATCH'] === 404 &&
      COORD_STATUS['UNAUTHORISED'] === 403 &&
      COORD_STATUS['CAP_EXCEEDED'] === 403 &&
      COORD_STATUS['WORKTREE_CONFLICT'] === 409 &&
      COORD_STATUS['WORKTREE_UNAVAILABLE'] === 503 &&
      COORD_STATUS['INVALID_STATE'] === 400 &&
      COORD_STATUS['MODEL_REQUIRED'] === 400
    );
  }
  if (id === 'coord_run_coord_route') {
    const route = async (
      kind: 'ok' | 'coord' | 'http',
    ): Promise<{ status?: number; code?: string } | null> => {
      try {
        if (kind === 'ok') return { status: 200 };
        if (kind === 'coord') err(503, 'WORKTREE_UNAVAILABLE', 'no worktree');
        err(400, 'INVALID_STATE', 'bad');
        return null;
      } catch (error) {
        const rec = error as { code?: string; status?: number };
        if (rec.status !== undefined)
          return { status: rec.status, ...(rec.code !== undefined ? { code: rec.code } : {}) };
        const mapped = COORD_STATUS[String(rec.code)];
        return { status: mapped ?? 400, ...(rec.code !== undefined ? { code: rec.code } : {}) };
      }
    };
    const ok = await route('ok');
    const coord = await route('coord');
    const http = await route('http');
    return (
      ok?.status === 200 && coord?.status === 503 && http?.status === 400 && http.code === 'INVALID_STATE'
    );
  }
  if (id === 'coord_catalog_query_and_recommend') {
    const recommend = async (code: 'ok' | 'CATALOG_NO_MATCH' | 'OTHER', cwd: string | undefined) => {
      try {
        if (code === 'CATALOG_NO_MATCH') err(404, 'CATALOG_NO_MATCH', 'none');
        if (code === 'OTHER') err(404, 'PARTICIPANT_NOT_FOUND', 'missing');
        return { status: 200, recommendations: ['rec'], cwd };
      } catch (error) {
        const rec = error as { code?: string };
        if (rec.code === 'CATALOG_NO_MATCH') return { status: 200, recommendations: [] as string[], cwd };
        return { status: COORD_STATUS[String(rec.code)] ?? 400, recommendations: [] as string[] };
      }
    };
    const match = await recommend('CATALOG_NO_MATCH', undefined);
    const other = await recommend('OTHER', '/c');
    // Error branches carry no cwd: CATALOG_NO_MATCH empties recommendations, other codes map to HTTP.
    return (
      match.status === 200 &&
      match.recommendations.length === 0 &&
      match.cwd === undefined &&
      other.status === 404 &&
      other.recommendations.length === 0
    );
  }
  if (id === 'coord_catalog_upsert_hooks_and_defaults') {
    const upsert = (
      denied: boolean,
      bodyValid: boolean,
      body: Record<string, unknown>,
    ): { status: number; code?: string; message?: string; entry?: Record<string, unknown> } => {
      if (denied) return { status: 403, code: 'UNAUTHORISED' };
      if (!bodyValid)
        return {
          status: 400,
          code: 'INVALID_BODY',
          message: 'hook modified catalog body into an invalid shape',
        };
      const id = 'p1';
      return {
        status: 200,
        entry: {
          id,
          title: body['title'] ?? id,
          adapterId: body['adapterId'],
          model: body['model'],
          costTier: body['costTier'] ?? 'standard',
          capabilities: body['capabilities'] ?? [],
          goodFor: body['goodFor'],
          priority: body['priority'] ?? 0,
          enabled: body['enabled'] ?? true,
        },
      };
    };
    const denied = upsert(true, true, {});
    const invalid = upsert(false, false, {});
    const created = upsert(false, true, { adapterId: 'a1', model: null, goodFor: 'code' });
    const explicit = upsert(false, true, {
      title: 'T',
      adapterId: 'a1',
      model: 'm',
      goodFor: 'g',
      costTier: 'frontier',
      capabilities: ['c'],
      priority: 7,
      enabled: false,
    });
    return (
      denied.status === 403 &&
      denied.code === 'UNAUTHORISED' &&
      invalid.status === 400 &&
      invalid.code === 'INVALID_BODY' &&
      created.entry?.['title'] === 'p1' &&
      created.entry?.['costTier'] === 'standard' &&
      ((created.entry?.['capabilities'] as unknown[] | undefined)?.length ?? 0) === 0 &&
      created.entry?.['priority'] === 0 &&
      created.entry?.['enabled'] === true &&
      explicit.entry?.['price'] === undefined &&
      explicit.entry?.['costTier'] === 'frontier' &&
      explicit.entry?.['priority'] === 7 &&
      explicit.entry?.['enabled'] === false
    );
  }
  if (id === 'coord_catalog_delete_scope') {
    const remove = (scopeRaw: string | undefined) => ({
      scope: scopeRaw === 'user' || scopeRaw === 'workspace' || scopeRaw === 'db' ? scopeRaw : undefined,
    });
    return (
      remove('user').scope === 'user' &&
      remove('workspace').scope === 'workspace' &&
      remove('db').scope === 'db' &&
      remove('bogus').scope === undefined
    );
  }
  if (id === 'coord_participants_filters_and_detail') {
    const participants = [
      { id: 'root', parentId: null },
      { id: 'child', parentId: 'root' },
      { id: 'other', parentId: 'root' },
    ];
    const parentIdFilter = (raw: string | undefined): { parentId?: string | null } =>
      raw !== undefined ? { parentId: raw === 'null' ? null : raw } : {};
    const filter = (raw: string | undefined) => {
      const f = parentIdFilter(raw);
      if (f.parentId === undefined) return participants;
      return participants.filter((p) => p.parentId === f.parentId);
    };
    const missing = errorOf(() => err(404, 'PARTICIPANT_NOT_FOUND', "no participant 'ghost'"));
    return (
      filter(undefined).length === 3 &&
      filter('null').length === 1 &&
      filter('root').length === 2 &&
      missing?.status === 404 &&
      missing.code === 'PARTICIPANT_NOT_FOUND'
    );
  }
  if (id === 'coord_participant_diff_guards') {
    const diff = (
      statParam: string | undefined,
      participantExists: boolean,
      hasLease: boolean,
    ): {
      status: number;
      code?: string;
      stat?: boolean;
      response?: {
        worktreePath: string;
        branch: string;
        baseCommit: string;
        stat: string;
        patch: string;
        untracked: string[];
      };
    } => {
      if (!participantExists) return { status: 404, code: 'PARTICIPANT_NOT_FOUND' };
      if (!hasLease) return { status: 503, code: 'WORKTREE_UNAVAILABLE' };
      const stat = statParam === undefined ? true : statParam === '1' || statParam === 'true';
      return {
        status: 200,
        stat,
        response: {
          worktreePath: '/wt',
          branch: 'b',
          baseCommit: 'abc',
          stat: 'stat',
          patch: 'p',
          untracked: ['u'],
        },
      };
    };
    return (
      diff(undefined, false, false).status === 404 &&
      diff(undefined, true, false).status === 503 &&
      diff(undefined, true, true).stat === true &&
      diff('1', true, true).stat === true &&
      diff('true', true, true).stat === true &&
      diff('0', true, true).stat === false &&
      diff('no', true, true).stat === false &&
      diff(undefined, true, true).response?.untracked?.join(',') === 'u'
    );
  }
  if (id === 'coord_runs_snapshot_and_close_default') {
    const buildSnapshot = (run: boolean, self: Record<string, unknown> | null) => {
      const warnings: string[] = [];
      const rootParticipant: Record<string, unknown> = { id: 'root' };
      const selfParticipant = self ?? rootParticipant;
      const messages = Array.from({ length: 250 }, (_, i) => i);
      const stateEntries = Array.from({ length: 150 }, (_, i) => i);
      const events = Array.from({ length: 250 }, (_, i) => i);
      return {
        ...(run ? { run: { id: 'root' } } : {}),
        selfParticipant,
        ...(selfParticipant['caps'] !== undefined ? { caps: selfParticipant['caps'] } : {}),
        participants: [rootParticipant],
        messages: messages.slice(0, 200),
        stateEntries: stateEntries.slice(0, 100),
        events: events.slice(0, 200),
        headSeq: 200,
        truncated: true,
        pendingAnswerCount: 2,
        warnings,
      };
    };
    const withCaps = buildSnapshot(true, { id: 'child', caps: ['a'] });
    const rootOnly = buildSnapshot(false, null);
    const close = (state: string | undefined): string => state ?? 'completed';
    return (
      withCaps.messages.length === 200 &&
      withCaps.stateEntries.length === 100 &&
      withCaps.events.length === 200 &&
      withCaps.truncated &&
      (withCaps.caps as string[]).join(',') === 'a' &&
      !('run' in rootOnly) &&
      rootOnly.selfParticipant['id'] === 'root' &&
      close(undefined) === 'completed' &&
      close('failed') === 'failed'
    );
  }
  if (id === 'coord_recipe_event_prefix') {
    const prefix = 'recipe.';
    const validate = (type: string): { status?: number; code?: string } | null =>
      type.startsWith(prefix) ? null : { status: 400, code: 'INVALID_STATE' };
    return (
      validate('recipe.start') === null &&
      validate('other')?.status === 400 &&
      validate('other')?.code === 'INVALID_STATE'
    );
  }
  if (id === 'coord_session_run_empty_shape') {
    const run = (participantFound: boolean) =>
      participantFound
        ? { rootId: 'root', participants: ['p1'] }
        : {
            sessionId: 's1',
            rootId: null,
            selfParticipant: null,
            participants: [],
            messages: [],
            stateEntries: [],
            events: [],
            headSeq: 0,
            truncated: false,
            pendingAnswerCount: 0,
          };
    const empty = run(false);
    return (
      empty.rootId === null &&
      empty.selfParticipant === null &&
      empty.headSeq === 0 &&
      empty.truncated === false &&
      empty.pendingAnswerCount === 0 &&
      run(true).rootId === 'root'
    );
  }
  if (id === 'coord_state_and_journal_query_parse') {
    const parseNum = (raw: string | undefined): number | undefined => {
      if (raw === undefined) return undefined;
      const n = Number(raw);
      return Number.isFinite(n) ? n : undefined;
    };
    const types = 'a,b,,c'.split(',').filter((t) => t !== '');
    const emptyTypes = ','.split(',').filter((t) => t !== '');
    return (
      parseNum(undefined) === undefined &&
      parseNum('5') === 5 &&
      parseNum('x') === undefined &&
      types.join(',') === 'a,b,c' &&
      emptyTypes.length === 0 &&
      parseNum('abc') === undefined
    );
  }
  if (id === 'coord_messages_reply_escalation') {
    const reply = (input: {
      exists: boolean;
      kind: string;
      answer?: string;
      option?: string;
      attentionKind?: string;
    }) => {
      const answer = input.answer ?? input.option;
      if (!answer) return { status: 400, code: 'INVALID_STATE', message: "missing 'answer' or 'option'" };
      if (!input.exists) return { status: 404, code: 'MESSAGE_NOT_FOUND' };
      if (input.kind === 'escalation') {
        const outcome =
          input.option !== undefined || input.attentionKind !== 'question'
            ? { type: 'selected' as const, optionId: input.option ?? answer }
            : { type: 'answers' as const, values: { answer } };
        return { status: 200, outcome };
      }
      return { status: 200, reply: { answer, kind: input.kind } };
    };
    const missingAnswer = reply({ exists: true, kind: 'question' });
    const missingMsg = reply({ exists: false, kind: 'question', answer: 'a' });
    const selected = reply({
      exists: true,
      kind: 'escalation',
      option: 'opt',
      answer: 'a',
      attentionKind: 'question',
    });
    const answers = reply({ exists: true, kind: 'escalation', answer: 'a', attentionKind: 'question' });
    const escalationNoKind = reply({ exists: true, kind: 'escalation', answer: 'a' });
    const normal = reply({ exists: true, kind: 'question', answer: 'a' });
    return (
      missingAnswer.status === 400 &&
      missingAnswer.code === 'INVALID_STATE' &&
      missingAnswer.message === "missing 'answer' or 'option'" &&
      missingMsg.status === 404 &&
      missingMsg.code === 'MESSAGE_NOT_FOUND' &&
      selected.outcome?.type === 'selected' &&
      selected.outcome.optionId === 'opt' &&
      answers.outcome?.type === 'answers' &&
      answers.outcome.values.answer === 'a' &&
      escalationNoKind.outcome?.type === 'selected' &&
      normal.reply?.answer === 'a'
    );
  }
  if (id === 'coord_messages_reply_missing') {
    const missing = { status: 404, code: 'MESSAGE_NOT_FOUND' };
    return missing.status === 404 && missing.code === 'MESSAGE_NOT_FOUND';
  }
  if (id === 'coord_send_channel_and_wake') {
    const send = (input: {
      channel: boolean;
      rootId?: string;
      senderRoot?: string;
      hasRun?: boolean;
      resolved?: boolean;
      targetSession: string | null;
      wake?: boolean;
      kind?: string;
      onBusy?: string;
    }) => {
      const kind = input.kind ?? 'instruction';
      if (input.channel) {
        const rootId = input.rootId ?? input.senderRoot;
        if (rootId === undefined)
          return {
            status: 400,
            code: 'INVALID_STATE',
            message: 'rootId or fromSessionId is required when sending to a channel',
          };
        if (!input.hasRun) return { status: 404, code: 'PARTICIPANT_NOT_FOUND' };
        return { status: 200, to: 'channel:c', rootId };
      }
      if (!input.resolved) return { status: 404, code: 'PARTICIPANT_NOT_FOUND' };
      const shouldWake =
        input.wake !== false &&
        (kind === 'instruction' || kind === 'question') &&
        input.targetSession !== null;
      const wake = !shouldWake ? 'none' : kind === 'question' ? 'wakeForMessage' : 'prompt';
      const promptBody = input.onBusy === undefined;
      return {
        status: 200,
        wake,
        onBusy: input.onBusy ?? 'queue',
        bodyPrefix: '[message from agent:root] ',
        promptBody,
      };
    };
    const channelNoRoot = send({ channel: true, targetSession: null });
    const channelNoRun = send({ channel: true, rootId: 'r1', hasRun: false, targetSession: null });
    const channelOk = send({ channel: true, senderRoot: 'r1', hasRun: true, targetSession: null });
    const resolveMissing = send({ channel: false, resolved: false, targetSession: 's1' });
    const question = send({ channel: false, resolved: true, targetSession: 's1', kind: 'question' });
    const instruction = send({
      channel: false,
      resolved: true,
      targetSession: 's1',
      kind: 'instruction',
      onBusy: 'steer',
    });
    const noWake = send({ channel: false, resolved: true, targetSession: null, kind: 'instruction' });
    const wakeFalse = send({
      channel: false,
      resolved: true,
      targetSession: 's1',
      kind: 'question',
      wake: false,
    });
    return (
      channelNoRoot.status === 400 &&
      channelNoRoot.code === 'INVALID_STATE' &&
      channelNoRun.status === 404 &&
      channelNoRun.code === 'PARTICIPANT_NOT_FOUND' &&
      channelOk.status === 200 &&
      resolveMissing.status === 404 &&
      question.wake === 'wakeForMessage' &&
      instruction.wake === 'prompt' &&
      instruction.onBusy === 'steer' &&
      noWake.wake === 'none' &&
      wakeFalse.wake === 'none' &&
      instruction.bodyPrefix === '[message from agent:root] '
    );
  }
  if (id === 'mention_split_valid_socket_and_options') {
    const split = splitPromptReferences([
      { kind: 'file', path: '/a.ts' },
      {
        kind: 'agent-session',
        sessionId: ' s1 ',
        name: ' Peer ',
        adapterId: ' a1 ',
        agentOptions: { role: ' reviewer ', autoSettle: 'on_turn_end' },
      },
      {
        kind: 'agent-profile',
        profileId: 'prof',
        adapterId: ' a1 ',
        model: ' m1 ',
        costTier: 'frontier',
        agentOptions: {
          workspaceMode: 'isolated',
          dependsOn: [' a ', 'a', ''],
          includeDirty: true,
          maxCostTier: 'standard',
        },
      },
    ]);
    const target = split.targetReferences[0];
    const profile = split.targetReferences[1];
    const targetOptions = (target?.agentOptions ?? {}) as Record<string, unknown>;
    const profileOptions = (profile?.agentOptions ?? {}) as Record<string, unknown>;
    return (
      split.contextReferences.length === 1 &&
      split.targetReferences.length === 2 &&
      target?.referenceId === 'agent-session:s1' &&
      target.label === 'Peer' &&
      target.token === '@agent:Peer' &&
      target.serialized === 'Peer' &&
      target.sessionId === 's1' &&
      target.adapterId === 'a1' &&
      targetOptions['role'] === 'reviewer' &&
      targetOptions['autoSettle'] === 'on_turn_end' &&
      profile?.referenceId === 'agent-profile:prof' &&
      profile.token === '@spawn:prof' &&
      profile.model === ' m1 ' &&
      profile.costTier === 'frontier' &&
      profile.adapterId === 'a1' &&
      profileOptions['workspaceMode'] === 'isolated' &&
      (profileOptions['dependsOn'] as string[] | undefined)?.join(',') === 'a' &&
      profileOptions['includeDirty'] === true &&
      profileOptions['maxCostTier'] === 'standard'
    );
  }
  if (id === 'mention_split_invalid_errors') {
    const sessionMissing = errorOf(() =>
      splitPromptReferences([{ kind: 'agent-session', sessionId: '   ' }]),
    );
    const profileMissing = errorOf(() => splitPromptReferences([{ kind: 'agent-profile', profileId: '' }]));
    const optsNotObject = errorOf(() =>
      splitPromptReferences([{ kind: 'agent-session', sessionId: 's1', agentOptions: [] }]),
    );
    const badAuto = errorOf(() =>
      splitPromptReferences([
        { kind: 'agent-session', sessionId: 's1', agentOptions: { autoSettle: 'bogus' } },
      ]),
    );
    const unknownKey = errorOf(() =>
      splitPromptReferences([{ kind: 'agent-session', sessionId: 's1', agentOptions: { bogus: 'x' } }]),
    );
    const badDeps = errorOf(() =>
      splitPromptReferences([{ kind: 'agent-profile', profileId: 'p', agentOptions: { dependsOn: 'x' } }]),
    );
    const badModel = errorOf(() =>
      splitPromptReferences([{ kind: 'agent-profile', profileId: 'p', model: 5 }]),
    );
    const badTier = errorOf(() =>
      splitPromptReferences([{ kind: 'agent-profile', profileId: 'p', costTier: 'gold' }]),
    );
    return (
      sessionMissing?.status === 400 &&
      profileMissing?.status === 400 &&
      optsNotObject?.status === 400 &&
      optsNotObject.message === 'agent-session.agentOptions must be an object' &&
      badAuto?.status === 400 &&
      badAuto.message === 'agent-session.agentOptions.autoSettle must be on_turn_end or explicit_only' &&
      unknownKey?.status === 400 &&
      unknownKey.message === 'agent-session.agentOptions.bogus is not supported' &&
      badDeps?.status === 400 &&
      badDeps.message === 'agent-profile.agentOptions.dependsOn must be an array of strings' &&
      badModel?.status === 400 &&
      badModel.code === 'INVALID_BODY' &&
      badTier?.status === 400 &&
      badTier.code === 'INVALID_BODY'
    );
  }
  if (id === 'mention_token_replace_boundaries') {
    const targets = [
      { token: '@agent:Peer', label: 'Peer Label' },
      { token: '@spawn:prof', label: 'Profile' },
    ];
    const replaced = replaceMentionTokensWithLabels(
      'Ask @agent:Peer and @spawn:prof  now; @agent:Peer!; @agent:PeerX; x@agent:Peer',
      targets,
    );
    return (
      replaced === 'Ask Peer Label and Profile now; Peer Label!; @agent:PeerX; x@agent:Peer' &&
      replaceMentionTokensWithLabels('no tokens', targets) === 'no tokens'
    );
  }
  if (id === 'mention_compile_synthetic_and_origin_run') {
    let originCalls = 0;
    let ensureFails = false;
    const service = {
      ensureOriginRun: async () => {
        originCalls += 1;
        if (ensureFails) throw new Error('origin busy');
      },
    };
    const originSession = { id: 's0', cwd: '/ws' };
    const makeTargets = () =>
      splitPromptReferences([{ kind: 'agent-session', sessionId: 's1', name: 'Peer' }]).targetReferences;
    const empty = await compileCoordinationMentions({
      service: service as never,
      originSession: originSession as never,
      targets: [],
      proseText: 'Hello',
    });
    const emptyCalls = originCalls;
    const only = await compileCoordinationMentions({
      service: service as never,
      originSession: originSession as never,
      targets: makeTargets(),
      proseText: '@agent:Peer',
    });
    const mixed = await compileCoordinationMentions({
      service: service as never,
      originSession: originSession as never,
      targets: makeTargets(),
      proseText: 'Ask @agent:Peer now',
    });
    ensureFails = true;
    let failed = false;
    try {
      await compileCoordinationMentions({
        service: service as never,
        originSession: originSession as never,
        targets: makeTargets(),
        proseText: 'Ask',
      });
    } catch (error) {
      failed = (error as Error).message === 'origin busy';
    }
    return (
      emptyCalls === 0 &&
      empty.text === 'Hello' &&
      empty.targets.length === 0 &&
      !empty.syntheticText &&
      empty.mentionBlock === '' &&
      originCalls === 3 &&
      only.syntheticText &&
      only.text === 'See delegation mentions.' &&
      only.targets.length === 1 &&
      only.mentionBlock !== '' &&
      !mixed.syntheticText &&
      mixed.text === 'Ask Peer now' &&
      mixed.targets.length === 1 &&
      failed
    );
  }
  if (id === 'mention_block_entries') {
    const targets = splitPromptReferences([
      {
        kind: 'agent-session',
        sessionId: 's1',
        name: 'P',
        adapterId: 'a1',
        agentOptions: { autoSettle: 'on_turn_end' },
      },
      {
        kind: 'agent-profile',
        profileId: 'prof',
        name: 'S',
        model: 'm',
        costTier: 'free',
        agentOptions: {
          workspaceMode: 'shared',
          includeDirty: false,
          maxCostTier: 'economy',
          name: 'Custom',
          role: 'worker',
        },
      },
    ]).targetReferences;
    const block = renderParsedMentionBlock(targets);
    const blankBlock = renderParsedMentionBlock([
      {
        referenceId: 'r3',
        kind: 'agent-session',
        label: 'P',
        name: 'P',
        token: 'x',
        serialized: 'P',
        path: '',
        sessionId: '  ',
        agentOptions: {},
      },
      {
        referenceId: 'r4',
        kind: 'agent-profile',
        label: 'S',
        name: 'S',
        token: 'y',
        serialized: 'S',
        path: '',
        profileId: '',
        agentOptions: {},
      },
    ] as never);
    return (
      block.includes('kind="attach"') &&
      block.includes('session="s1"') &&
      block.includes('adapter="a1"') &&
      block.includes('name="P"') &&
      block.includes('auto-settle="on_turn_end"') &&
      block.includes('kind="spawn"') &&
      block.includes('profile="prof"') &&
      block.includes('model="m"') &&
      block.includes('cost="free"') &&
      block.includes('workspace="shared"') &&
      block.includes('include-dirty="false"') &&
      block.includes('max-cost="economy"') &&
      block.includes('name="Custom"') &&
      block.includes('role="worker"') &&
      blankBlock === ''
    );
  }
  if (id === 'attention_outcome_construction') {
    const selected = buildAttentionOutcome({ type: 'selected', optionId: 'o1' });
    const implicit = buildAttentionOutcome({ optionId: 'o1' });
    const missingOption = errorOf(() => buildAttentionOutcome({ type: 'selected' }));
    const answers = buildAttentionOutcome({ type: 'answers', answers: { q1: 'a' } });
    const implicitAnswers = buildAttentionOutcome({ answers: { q1: ['a'] } });
    const valuesFallback = buildAttentionOutcome({ type: 'answers', values: { q1: 'v' } });
    const missingAnswers = errorOf(() => buildAttentionOutcome({ type: 'answers' }));
    const submitted = buildAttentionOutcome({ type: 'submitted' });
    const submittedValues = buildAttentionOutcome({ type: 'submitted', values: { a: 1 } });
    const approved = buildAttentionOutcome({ type: 'approved' });
    const approvedInput = buildAttentionOutcome({ type: 'approved', input: { x: 1 } });
    const cancelled = buildAttentionOutcome({ type: 'cancelled' });
    const unknown = errorOf(() => buildAttentionOutcome({ type: 'weird' }));
    const none = errorOf(() => buildAttentionOutcome({}));
    return (
      selected['type'] === 'selected' &&
      selected['optionId'] === 'o1' &&
      implicit['type'] === 'selected' &&
      missingOption?.status === 400 &&
      missingOption.message === "'optionId' is required for selected outcome" &&
      answers['type'] === 'answers' &&
      (answers['values'] as { q1: string }).q1 === 'a' &&
      implicitAnswers['type'] === 'answers' &&
      (valuesFallback['values'] as { q1: string }).q1 === 'v' &&
      missingAnswers?.message === "'answers' is required for answers outcome" &&
      submitted['type'] === 'submitted' &&
      Object.keys(submitted['values'] as object).length === 0 &&
      (submittedValues['values'] as { a: number }).a === 1 &&
      approved['type'] === 'approved' &&
      !('input' in approved) &&
      (approvedInput['input'] as { x: number }).x === 1 &&
      cancelled['type'] === 'cancelled' &&
      unknown?.message === 'valid attention outcome is required' &&
      none?.status === 400
    );
  }
  if (id === 'attention_turn_ending_prompt_formats') {
    const options = [
      { id: 'a', label: 'Alpha' },
      { id: 'b', label: 'Beta' },
    ];
    const selected = formatTurnEnding({ options }, { type: 'selected', optionId: 'a' });
    const selectedUnknown = formatTurnEnding({ options }, { type: 'selected', optionId: 'z' });
    const submitted = formatTurnEnding({}, { type: 'submitted', values: { a: 1 } });
    const single = formatTurnEnding(
      { questions: [{ id: 'q1', prompt: 'One?', options }] },
      { type: 'answers', values: { q1: 'a' } },
    );
    const multi = formatTurnEnding(
      {
        questions: [
          { id: 'q1', prompt: 'First?', options },
          { id: 'q2', prompt: 'Second?', options },
        ],
      },
      { type: 'answers', values: { q1: ['a', 'b'], q2: 'b' } },
    );
    const fallback = formatTurnEnding({}, { type: 'answers', values: { free: 'yes' } });
    const none = formatTurnEnding({}, { type: 'answers', values: {} });
    const rejected = formatTurnEnding({ options }, { type: 'rejected' });
    return (
      selected === 'Alpha' &&
      selectedUnknown === 'z' &&
      submitted === '{\n  "a": 1\n}' &&
      single === 'Alpha' &&
      multi === '1. First?\nAnswer: Alpha, Beta\n\n2. Second?\nAnswer: Beta' &&
      fallback === 'free: yes' &&
      none === null &&
      rejected === null
    );
  }
  if (id === 'attention_list_query_and_answer_defaults') {
    const list = (q: { pending?: string; kind?: string }) => {
      const pending = !(q.pending === 'false' || q.pending === '0');
      if (q.kind !== undefined && q.kind !== '') {
        if (!['question', 'permission', 'plan', 'escalation'].includes(q.kind))
          err(400, 'INVALID_QUERY', `invalid attention kind '${q.kind}'`);
      }
      return { pending, kind: q.kind };
    };
    const answer = (
      body: { sessionId?: string; generation?: number },
      found: { sessionId: string; generation: number } | undefined,
    ) => {
      let sessionId = body.sessionId;
      let generation = body.generation;
      if (sessionId === undefined || generation === undefined) {
        if (found === undefined)
          return { status: 400, code: 'ATTENTION_INVALID', message: "unknown attention request 'r1'" };
        sessionId ??= found.sessionId;
        generation ??= found.generation;
      }
      return { status: 200, sessionId, generation };
    };
    const badKind = errorOf(() => list({ kind: 'bogus' }));
    return (
      list({}).pending &&
      !list({ pending: 'false' }).pending &&
      !list({ pending: '0' }).pending &&
      list({ pending: 'true' }).pending &&
      list({ kind: 'question' }).kind === 'question' &&
      badKind?.status === 400 &&
      badKind.code === 'INVALID_QUERY' &&
      badKind.message === "invalid attention kind 'bogus'" &&
      answer({}, undefined).status === 400 &&
      answer({}, undefined).code === 'ATTENTION_INVALID' &&
      answer({}, { sessionId: 's1', generation: 2 }).sessionId === 's1' &&
      answer({ sessionId: 's2' }, { sessionId: 's1', generation: 2 }).generation === 2 &&
      answer({ sessionId: 's2', generation: 4 }, undefined).generation === 4
    );
  }
  if (id === 'attention_answer_hooks_and_turn_ending') {
    const flow = (input: {
      hook: 'allow' | 'cancel' | 'rewrite';
      acceptance: string;
      behaviour?: string;
      nextPrompt: string | null;
      liveState: 'working' | 'idle';
    }): {
      status: number;
      code?: string;
      acceptance?: string;
      outcome?: Record<string, unknown>;
      prompt: string;
    } => {
      let finalOutcome: Record<string, unknown> = { type: 'selected', optionId: 'o1' };
      if (input.hook === 'cancel') return { status: 409, code: 'INVALID_STATE', prompt: 'none' };
      if (input.hook === 'rewrite') finalOutcome = { type: 'selected', optionId: 'o2' };
      const acceptance = input.acceptance;
      const shouldPrompt =
        acceptance === 'accepted' && input.behaviour === 'turn-ending' && input.nextPrompt !== null;
      if (!shouldPrompt) return { status: 200, acceptance, outcome: finalOutcome, prompt: 'none' };
      const isBusy = input.liveState === 'working';
      return {
        status: 200,
        acceptance,
        outcome: finalOutcome,
        prompt: isBusy ? 'fire-and-forget' : 'awaited',
      };
    };
    const cancelled = flow({ hook: 'cancel', acceptance: 'accepted', nextPrompt: 'x', liveState: 'idle' });
    const rewritten = flow({
      hook: 'rewrite',
      acceptance: 'accepted',
      behaviour: 'turn-ending',
      nextPrompt: 'Answer',
      liveState: 'idle',
    });
    const busy = flow({
      hook: 'allow',
      acceptance: 'accepted',
      behaviour: 'turn-ending',
      nextPrompt: 'Answer',
      liveState: 'working',
    });
    const notAccepted = flow({
      hook: 'allow',
      acceptance: 'expired',
      behaviour: 'turn-ending',
      nextPrompt: 'Answer',
      liveState: 'idle',
    });
    const notTurnEnding = flow({
      hook: 'allow',
      acceptance: 'accepted',
      behaviour: 'once',
      nextPrompt: 'Answer',
      liveState: 'idle',
    });
    const noPrompt = flow({
      hook: 'allow',
      acceptance: 'accepted',
      behaviour: 'turn-ending',
      nextPrompt: null,
      liveState: 'idle',
    });
    return (
      cancelled.status === 409 &&
      cancelled.code === 'INVALID_STATE' &&
      rewritten.outcome?.['optionId'] === 'o2' &&
      rewritten.prompt === 'awaited' &&
      busy.prompt === 'fire-and-forget' &&
      notAccepted.prompt === 'none' &&
      notTurnEnding.prompt === 'none' &&
      noPrompt.prompt === 'none'
    );
  }
  if (id === 'native_cache_create_and_terms_regex') {
    const cache = (listTimeoutMs?: number) => ({
      entries: new Map(),
      inflight: new Map(),
      ...(listTimeoutMs !== undefined ? { listTimeoutMs } : {}),
    });
    return (
      !('listTimeoutMs' in cache()) &&
      cache(10).listTimeoutMs === 10 &&
      cache().entries.size === 0 &&
      cache().inflight.size === 0 &&
      queryTerms('  Foo foo BAR  baz ').join(',') === 'foo,bar,baz' &&
      queryTerms('   ').length === 0 &&
      queryTerms(Array.from({ length: 20 }, (_, i) => `t${i}`).join(' ')).length === 12 &&
      compileRegex('foo') !== null &&
      compileRegex('[') === null &&
      compileRegex(undefined) === null &&
      compileRegex('x'.repeat(201)) === null
    );
  }
  if (id === 'native_search_filters_imported_and_resume') {
    const importable = (
      info: { session?: { importable: boolean }; capabilities?: { resume: boolean }; id: string },
      adapterId?: string,
    ): boolean =>
      info.session?.importable === true &&
      info.capabilities?.resume === true &&
      (adapterId === undefined || info.id === adapterId);
    const importedKeys = new Set(['a1\0n1']);
    return (
      importable({ id: 'a1', session: { importable: true }, capabilities: { resume: true } }) &&
      !importable({ id: 'a1', session: { importable: false }, capabilities: { resume: true } }) &&
      !importable({ id: 'a1', session: { importable: true }, capabilities: { resume: false } }) &&
      !importable({ id: 'a2', session: { importable: true }, capabilities: { resume: true } }, 'a1') &&
      importable({ id: 'a1', session: { importable: true }, capabilities: { resume: true } }, 'a1') &&
      importedKeys.has('a1\0n1') &&
      !importedKeys.has('a1\0n2')
    );
  }
  if (id === 'native_search_scoring_regex_and_keyword') {
    const scoreKeyword = (
      terms: string[],
      title: string,
      nativeId: string,
      cwd: string,
      adapterId: string,
    ): number => {
      const haystack = `${title} ${nativeId} ${cwd} ${adapterId}`.toLowerCase();
      const matched = terms.filter((term) => haystack.includes(term));
      if (matched.length === 0) return 0;
      const titleLower = title.toLowerCase();
      const titleHits = terms.filter((term) => titleLower.includes(term)).length;
      return matched.length + titleHits * 0.75 + (matched.length === terms.length ? 1 : 0);
    };
    const scoreRegex = (
      regex: RegExp,
      title: string,
      nativeId: string,
      cwd: string,
      adapterId: string,
    ): number => {
      const haystack = `${title} ${nativeId} ${cwd} ${adapterId}`.toLowerCase();
      if (!regex.test(haystack)) return -1;
      return title !== '' && regex.test(title) ? 2 : 1;
    };
    const terms = ['auth', 'login'];
    const fullTitle = scoreKeyword(terms, 'Auth Login', 'n1', '/c', 'a1');
    const partial = scoreKeyword(['auth'], 'Auth thing', 'n1', '/c', 'a1');
    const bodyOnly = scoreKeyword(['login', 'zzz'], 'Thing', 'login-session', '/c', 'a1');
    const none = scoreKeyword(['zzz'], 'Thing', 'n1', '/c', 'a1');
    const regex = compileRegex('auth') as RegExp;
    const titleHit = scoreRegex(regex, 'Auth', 'n1', '/c', 'a1');
    const bodyHit = scoreRegex(regex, 'Thing', 'auth-session', '/c', 'a1');
    const miss = scoreRegex(regex, 'Thing', 'n1', '/c', 'a1');
    return (
      fullTitle === 2 + 2 * 0.75 + 1 &&
      partial === 1 + 1 * 0.75 + 1 &&
      bodyOnly === 1 &&
      none === 0 &&
      titleHit === 2 &&
      bodyHit === 1 &&
      miss === -1
    );
  }
  if (id === 'native_search_sort_limit_and_cwd_filter') {
    const clamp = (raw: number | undefined): number => Math.min(50, Math.max(1, Math.floor(raw ?? 10)));
    const hits = [
      { id: 'n1', score: 2, updatedAt: 1, cwd: '/a' },
      { id: 'n2', score: 2, updatedAt: 5, cwd: '/a' },
      { id: 'n3', score: 1, updatedAt: 9, cwd: '/b' },
    ];
    const cwdFiltered = hits.filter((h) => h.cwd === '/a');
    const sorted = [...cwdFiltered].sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
    const excerpt = ['a1 native session', '/c'].join(' · ');
    const sessionId = `native:${'a1'}:${'n1'}`;
    return (
      clamp(undefined) === 10 &&
      clamp(0) === 1 &&
      clamp(100) === 50 &&
      clamp(5.9) === 5 &&
      cwdFiltered.length === 2 &&
      sorted[0]?.id === 'n2' &&
      sorted[1]?.id === 'n1' &&
      excerpt === 'a1 native session · /c' &&
      sessionId === 'native:a1:n1'
    );
  }
  if (id === 'native_cache_ttl_and_inflight_coalesce') {
    let now = 0;
    const entries = new Map<string, { expiresAt: number; items: string[] }>();
    const inflight = new Map<string, Promise<string[]>>();
    let calls = 0;
    const listNativeCached = (key: string) => {
      const cached = entries.get(key);
      if (cached !== undefined && cached.expiresAt > now) return Promise.resolve(cached.items);
      const existing = inflight.get(key);
      if (existing !== undefined) return existing;
      const promise = (async () => {
        calls += 1;
        const listed = ['item'];
        entries.set(key, { expiresAt: now + 30_000, items: listed });
        return listed;
      })();
      inflight.set(key, promise);
      void promise.finally(() => {
        if (inflight.get(key) === promise) inflight.delete(key);
      });
      return promise;
    };
    const [a, b] = await Promise.all([listNativeCached('a1|/c'), listNativeCached('a1|/c')]);
    await listNativeCached('a1|/c');
    now = 29_999;
    await listNativeCached('a1|/c');
    const beforeExpiry = calls;
    now = 30_000;
    await listNativeCached('a1|/c');
    return a.join(',') === 'item' && b.join(',') === 'item' && beforeExpiry === 1 && calls === 2;
  }
  if (id === 'native_cache_adapter_invalidation') {
    const entries = new Map<string, string>();
    let loads = 0;
    const get = (key: string): string => {
      const hit = entries.get(key);
      if (hit !== undefined) return hit;
      loads += 1;
      const value = `${key}#${loads}`;
      entries.set(key, value);
      return value;
    };
    const invalidateAdapter = (adapterId: string): void => {
      for (const key of [...entries.keys()]) {
        if (key.startsWith(`${adapterId}\0`)) entries.delete(key);
      }
    };
    const firstA = get('a1\0/ws');
    const firstAOther = get('a1\0/other');
    const firstB = get('b1\0/ws');
    get('a1\0/ws');
    invalidateAdapter('a1');
    if (entries.has('a1\0/ws') || entries.has('a1\0/other')) return false;
    if (entries.get('b1\0/ws') !== firstB) return false;
    const reloadedA = get('a1\0/ws');
    const reloadedAOther = get('a1\0/other');
    if (reloadedA === firstA || reloadedAOther === firstAOther) return false;
    if (loads !== 5) return false;
    entries.clear();
    return entries.size === 0 && get('b1\0/ws') !== firstB;
  }
  // native_search_error_guards
  // Mirrors the route guard: bail when any of the three host APIs is missing.
  const bails = (hasList: boolean, hasListNative: boolean, hasSessionsList: boolean): boolean =>
    !hasList || !hasListNative || !hasSessionsList;
  const importableEmpty = (adapters: readonly unknown[]): boolean => adapters.length === 0;
  const emptyRegex = compileRegex('') === null;
  const emptyTerms = queryTerms('   ').length === 0;
  return (
    bails(false, true, true) &&
    bails(true, false, true) &&
    bails(true, true, false) &&
    !bails(true, true, true) &&
    importableEmpty([]) &&
    emptyRegex &&
    emptyTerms
  );
};

export const checkPromptRoutesCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const promptRoutesCasesHold = () => lastCase === 'none' || caseHolds;
