/**
 * MODELED — mirrors `packages/adapter-commandcode/src/commandcode-sessions.ts`
 * and the streaming scanner in `commandcode-transcript.ts`
 * (`readCommandCodeFirstLine`, `scanCommandCodeTranscript`,
 * `parseCommandCodeSessionHeader`):
 *   - v3 session header and sidecar meta parsing (`parseCommandCodeSessionHeader`,
 *     `parseCommandCodeSessionMeta`);
 *   - transcript filename filtering (`isTranscriptFileName`);
 *   - streaming session description facts (last `session_info` name, first
 *     nonblank user prompt, latest timestamp) and `describeSessionFile` title
 *     precedence, print-session hiding, title truncation and timestamp/mtime
 *     fallback;
 *   - directory listing scope/sort (`listCommandCodeSessions`) and
 *     `findCommandCodeSessionFile` fallback/header-cwd preference;
 *   - `commandCodeProjectsRoot` POSIX path construction for HOME/USERPROFILE
 *     using descriptor path names.
 * The module imports `node:path`/`@dirijen/harness-kit`/`@dirijen/platform`,
 * whose transitive Node built-ins TLA-ts cannot load, so the rules are
 * replicated over fixed file/directory fixtures; the streaming reader has the
 * same line/fact semantics as the modeled full-text scan.
 *
 * State: `scenario` selects one representative parser/list/find branch.
 * Bounds: literal scenario enum; fixed literal fixture trees (at most 2
 * project dirs and a few files per state); POSIX paths only; modeled relative
 * `resolve` base is `/workspace`.
 * No constraints or symmetry reductions.
 * Properties: v3 session header/meta validation; transcript filename filtering;
 * title precedence (meta > last session_info > first user text), whitespace
 * collapse/truncation and print hiding; latest timestamp > mtime fallback;
 * scoped listing cwd normalization/filtering/sorting; findSessionFile header
 * cwd preference with fallback; HOME/USERPROFILE projects root.
 * Exclusions: filesystem reads/stat errors beyond fixture flags, host
 * `os.homedir()` fallback, non-POSIX path semantics, `Date.parse` formats and
 * timezones outside the modeled ISO timestamp fixtures, `extractTextBlocks`
 * shapes beyond string/`{type:'text'}` arrays.
 *
 * @covers packages/adapter-commandcode/src/commandcode-sessions.ts packages/adapter-commandcode/src/commandcode-transcript.ts packages/adapter-commandcode/src/descriptor.ts
 */
type Scenario =
  | 'header_valid'
  | 'header_invalid_json'
  | 'header_version_not_3'
  | 'header_wrong_type'
  | 'header_blank_id'
  | 'header_optional_fields_omitted'
  | 'meta_from_string'
  | 'meta_from_object'
  | 'meta_empty_fields'
  | 'meta_non_object'
  | 'meta_partial_parent'
  | 'filename_plain'
  | 'filename_reject_non_jsonl'
  | 'filename_reject_sidecars'
  | 'filename_accept_versioned'
  | 'describe_print_hidden'
  | 'describe_blank_first_line'
  | 'describe_bad_header'
  | 'describe_bad_native_id'
  | 'describe_title_meta_precedence'
  | 'describe_title_session_info_last_wins'
  | 'describe_title_first_user_string'
  | 'describe_title_first_user_blocks'
  | 'describe_title_blank_session_info_falls_back'
  | 'describe_title_truncated_whitespace'
  | 'describe_updated_latest_over_mtime'
  | 'describe_updated_mtime_fallback'
  | 'describe_updated_missing'
  | 'describe_cwd_preserved'
  | 'list_unscoped_keeps_all'
  | 'list_scoped_filters_mismatch'
  | 'list_scoped_skips_unknown_cwd'
  | 'list_scoped_blank_cwd_unscoped'
  | 'list_scoped_normalizes_cwd'
  | 'list_sorted_updated_desc'
  | 'list_hides_print'
  | 'list_skips_invalid'
  | 'list_dir_read_failure'
  | 'find_invalid_native_id'
  | 'find_missing'
  | 'find_unscoped_first_existing'
  | 'find_scoped_matches_header_cwd'
  | 'find_scoped_returns_fallback_no_match'
  | 'find_scoped_normalizes_cwd'
  | 'find_not_file_skipped'
  | 'find_unreadable_header_fallback'
  | 'root_home'
  | 'root_userprofile_fallback';

let scenario: Scenario = 'header_valid';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- mirrored helpers --------------------------------------------------------

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const joinPosix = (...parts: Array<string>): string => {
  const raw: string[] = [];
  for (const part of parts) {
    if (part === '') continue;
    for (const piece of part.split('/')) raw.push(piece);
  }
  const out: string[] = [];
  for (const piece of raw) {
    if (piece === '' || piece === '.') continue;
    if (piece === '..') {
      const last = out[out.length - 1];
      if (last !== undefined && last !== '..') out.pop();
      else if (out.length === 0 && !parts[0]?.startsWith('/')) out.push('..');
      continue;
    }
    out.push(piece);
  }
  const first = parts[0];
  const absolute = first?.startsWith('/');
  const joined = out.join('/');
  if (absolute) return `/${joined}`;
  return joined;
};

const resolveHomeDir = (env?: Record<string, string>): string | undefined => {
  if (!env) return undefined;
  const home = env['HOME'];
  if (home !== undefined && home.trim() !== '') return home;
  const userProfile = env['USERPROFILE'];
  if (userProfile !== undefined && userProfile.trim() !== '') return userProfile;
  return undefined;
};

// node:path.resolve on POSIX over bounded fixtures; relative paths resolve
// against the modeled base directory `/workspace`.
const resolvePosix = (input: string): string => {
  const absolute = input.startsWith('/');
  const joined = absolute ? input : `/workspace/${input}`;
  const parts = joined.split('/');
  const out: string[] = [];
  for (const piece of parts) {
    if (piece === '' || piece === '.') continue;
    if (piece === '..') {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(piece);
  }
  return `/${out.join('/')}`;
};

// normalizeCwd.
const normalizeCwd = (path: string | undefined): string | undefined => {
  if (!path) return undefined;
  const trimmed = path.trim();
  if (trimmed === '') return undefined;
  return resolvePosix(trimmed);
};

// parseCommandCodeSessionHeader.
const parseHeader = (line: string): { id: string; cwd?: string; timestamp?: string } | undefined => {
  const record = obj(parseJson(line.trim()));
  if (!record) return undefined;
  if (record['type'] !== 'session') return undefined;
  if (num(record['version']) !== 3) return undefined;
  const id = str(record['id']);
  if (!id) return undefined;
  const cwd = str(record['cwd']);
  const timestamp = str(record['timestamp']);
  return { id, ...(cwd ? { cwd } : {}), ...(timestamp ? { timestamp } : {}) };
};

// parseCommandCodeSessionMeta.
const parseMeta = (
  raw: unknown,
): { title?: string; entrypoint?: string; parentSessionId?: string } | undefined => {
  const record = obj(typeof raw === 'string' ? parseJson(raw) : raw);
  if (!record) return undefined;
  const title = str(record['title']);
  const entrypoint = str(record['entrypoint']);
  const parentSessionId = str(record['parentSessionId']);
  if (title === undefined && entrypoint === undefined && parentSessionId === undefined) {
    return undefined;
  }
  return {
    ...(title ? { title } : {}),
    ...(entrypoint ? { entrypoint } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
  };
};

const TRANSCRIPT_SUFFIX = '.jsonl';

const isTranscriptFileName = (name: string): boolean =>
  name.endsWith(TRANSCRIPT_SUFFIX) &&
  !name.includes('.checkpoints.') &&
  !name.includes('.prompts.') &&
  !name.includes('.scheduled-tasks.') &&
  !name.endsWith('.v2.bak');

// harness-kit extractTextBlocks over its bounded text shapes.
const extractTextBlocks = (blocks: unknown): string | undefined => {
  if (typeof blocks === 'string') return blocks.length > 0 ? blocks : undefined;
  if (!Array.isArray(blocks)) return undefined;
  const parts: string[] = [];
  for (const item of blocks) {
    const record = obj(item);
    if (!record) continue;
    if (record['type'] === 'text' && typeof record['text'] === 'string' && record['text'] !== '') {
      parts.push(record['text']);
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
};

// harness-kit truncateSessionTitle.
const truncateSessionTitle = (text: string | undefined, maxLen = 80): string | undefined => {
  const normalized = (text ?? '').trim().replace(/\s+/g, ' ');
  if (normalized === '') return undefined;
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 3)}...`;
};

const T0_ISO = '2026-01-01T00:00:00.000Z';
const T1_ISO = '2026-01-01T00:00:01.000Z';
const T2_ISO = '2026-01-01T00:00:02.000Z';
const T3_ISO = '2026-01-01T00:00:03.000Z';
const T0 = 1767225600000;
const T1 = 1767225601000;
const T2 = 1767225602000;
const T3 = 1767225603000;

// Date.parse over the modeled ISO timestamp fixtures.
const parseTimestamp = (raw: string): number | undefined => {
  if (raw === T0_ISO) return T0;
  if (raw === T1_ISO) return T1;
  if (raw === T2_ISO) return T2;
  if (raw === T3_ISO) return T3;
  return undefined;
};

// sessionInfoTitle.
const sessionInfoTitle = (text: string): string | undefined => {
  let name: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.includes('"session_info"')) continue;
    const record = obj(parseJson(raw));
    if (record?.['type'] !== 'session_info') continue;
    const candidate = str(record['name']);
    if (candidate && candidate.trim() !== '') name = candidate;
  }
  return name;
};

// firstUserText.
const firstUserText = (text: string): string | undefined => {
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.includes('"message"')) continue;
    const record = obj(parseJson(raw));
    if (record?.['type'] !== 'message') continue;
    const message = obj(record['message']);
    if (message?.['role'] !== 'user') continue;
    const said = extractTextBlocks(message['content']);
    if (said && said.trim() !== '') return said;
  }
  return undefined;
};

// latestEntryTimestamp.
const latestEntryTimestamp = (text: string): number | undefined => {
  let latest: number | undefined;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.includes('"timestamp"')) continue;
    const record = obj(parseJson(raw));
    const timestamp = str(record?.['timestamp']);
    if (!timestamp) continue;
    const parsed = parseTimestamp(timestamp);
    if (parsed !== undefined && (latest === undefined || parsed > latest)) latest = parsed;
  }
  return latest;
};

interface FileFixture {
  dir: string;
  name: string;
  isFile: boolean;
  readable: boolean;
  text: string;
  metaRaw?: string;
  mtimeMs?: number;
}

interface SessionInfoOut {
  nativeId: string;
  title?: string;
  cwd?: string;
  updatedAt?: number;
}

// readMeta + describeSessionFile (file read/stat failures modeled by flags).
const describeSessionFile = (file: FileFixture): SessionInfoOut | undefined => {
  if (!file.readable) return undefined;
  const newline = file.text.indexOf('\n');
  const first = (newline === -1 ? file.text : file.text.slice(0, newline)).trim();
  if (first === '') return undefined;
  const header = parseHeader(first);
  if (!header) return undefined;
  const nativeId = header.id;
  if (!nativeId || !/^[A-Za-z0-9._-]+$/.test(nativeId)) return undefined;
  const meta = file.metaRaw === undefined ? undefined : parseMeta(file.metaRaw);
  if (meta?.entrypoint === 'print') return undefined;
  const titleSource = meta?.title ?? sessionInfoTitle(file.text) ?? firstUserText(file.text);
  const title = truncateSessionTitle(titleSource);
  const updatedAt = latestEntryTimestamp(file.text) ?? file.mtimeMs;
  const cwd = header.cwd;
  return {
    nativeId,
    ...(title ? { title } : {}),
    ...(cwd ? { cwd } : {}),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
};

interface ProjectFixture {
  dirs: string[];
  files: FileFixture[];
}

// listCommandCodeSessions.
const listSessions = (fixture: ProjectFixture, cwdRaw?: string): SessionInfoOut[] => {
  const wantedCwd = normalizeCwd(cwdRaw);
  const found: SessionInfoOut[] = [];
  for (const dir of fixture.dirs) {
    for (const file of fixture.files) {
      if (file.dir !== dir) continue;
      if (!isTranscriptFileName(file.name)) continue;
      const info = describeSessionFile(file);
      if (!info) continue;
      const sessionCwd = normalizeCwd(info.cwd);
      if (wantedCwd && sessionCwd && wantedCwd !== sessionCwd) continue;
      if (wantedCwd && !sessionCwd) continue;
      found.push(info);
    }
  }
  // Stable insertion sort by descending updatedAt ?? 0.
  for (let index = 1; index < found.length; index += 1) {
    const current = found[index];
    if (!current) continue;
    let slot = index;
    while (slot > 0) {
      const prior = found[slot - 1];
      if (!prior) break;
      const priorAt = prior.updatedAt ?? 0;
      const currentAt = current.updatedAt ?? 0;
      if (priorAt >= currentAt) break;
      found[slot] = prior;
      slot -= 1;
    }
    found[slot] = current;
  }
  return found;
};

// firstLine + findCommandCodeSessionFile.
const firstLine = (file: FileFixture): string | undefined => {
  if (!file.readable) return undefined;
  const newline = file.text.indexOf('\n');
  const line = newline === -1 ? file.text : file.text.slice(0, newline);
  return line.trim() === '' ? undefined : line;
};

const findSessionFile = (fixture: ProjectFixture, nativeId: string, cwdRaw?: string): string | undefined => {
  if (!/^[A-Za-z0-9._-]+$/.test(nativeId)) return undefined;
  const wantedCwd = normalizeCwd(cwdRaw);
  let fallback: string | undefined;
  for (const dir of fixture.dirs) {
    const path = joinPosix(dir, `${nativeId}${TRANSCRIPT_SUFFIX}`);
    let file: FileFixture | undefined;
    for (const candidate of fixture.files) {
      if (candidate.dir === dir && candidate.name === `${nativeId}${TRANSCRIPT_SUFFIX}`) {
        file = candidate;
      }
    }
    if (!file?.isFile) continue;
    if (!wantedCwd) return path;
    if (fallback === undefined) fallback = path;
    const first = firstLine(file);
    const header = first ? parseHeader(first) : undefined;
    if (normalizeCwd(header?.cwd) === wantedCwd) return path;
  }
  return fallback;
};

const projectsRoot = (env?: Record<string, string>): string | undefined => {
  const home = resolveHomeDir(env);
  if (home === undefined) return undefined;
  return joinPosix(home, '.commandcode', 'projects');
};

const jsonl = (...items: Array<unknown>): string => items.map((item) => JSON.stringify(item)).join('\n');

const transcriptFile = (overrides: Partial<FileFixture> & { dir: string; name: string }): FileFixture => ({
  isFile: true,
  readable: true,
  text: jsonl({
    type: 'session',
    version: 3,
    id: overrides.name.replace(/\.jsonl$/, ''),
    timestamp: T0_ISO,
    cwd: '/workspace',
  }),
  ...overrides,
});

// --- invariants --------------------------------------------------------------

export const headerAndMetaRulesHold = () => {
  if (scenario === 'header_valid') {
    const header = parseHeader(
      jsonl({ type: 'session', version: 3, id: 's1', cwd: '/workspace', timestamp: T0_ISO }),
    );
    return header?.id === 's1' && header.cwd === '/workspace' && header.timestamp === T0_ISO;
  }
  if (scenario === 'header_invalid_json') return parseHeader('not json') === undefined;
  if (scenario === 'header_version_not_3') {
    return parseHeader(jsonl({ type: 'session', version: 2, id: 's1' })) === undefined;
  }
  if (scenario === 'header_wrong_type') {
    return parseHeader(jsonl({ type: 'message', version: 3, id: 's1' })) === undefined;
  }
  if (scenario === 'header_blank_id') {
    return parseHeader(jsonl({ type: 'session', version: 3, id: '' })) === undefined;
  }
  if (scenario === 'header_optional_fields_omitted') {
    const header = parseHeader(jsonl({ type: 'session', version: 3, id: 's1', cwd: '', timestamp: '' }));
    return header?.id === 's1' && header.cwd === undefined && header.timestamp === undefined;
  }
  if (scenario === 'meta_from_string') {
    const meta = parseMeta('{"title":"Chat","entrypoint":"interactive"}');
    return meta?.title === 'Chat' && meta.entrypoint === 'interactive';
  }
  if (scenario === 'meta_from_object') {
    const meta = parseMeta({ title: 'Object Chat', parentSessionId: 'p1' });
    return meta?.title === 'Object Chat' && meta.parentSessionId === 'p1' && meta.entrypoint === undefined;
  }
  if (scenario === 'meta_empty_fields') {
    return parseMeta('{}') === undefined && parseMeta({ title: '' }) === undefined;
  }
  if (scenario === 'meta_non_object') {
    return (
      parseMeta('not json') === undefined && parseMeta([1]) === undefined && parseMeta(null) === undefined
    );
  }
  if (scenario === 'meta_partial_parent') {
    const meta = parseMeta({ parentSessionId: 'p1', title: '' });
    return meta?.parentSessionId === 'p1' && meta.title === undefined;
  }
  return true;
};

export const fileNameRulesHold = () => {
  if (scenario === 'filename_plain') return isTranscriptFileName('s-one.jsonl');
  if (scenario === 'filename_reject_non_jsonl') {
    return !isTranscriptFileName('s-one.txt') && !isTranscriptFileName('s-one.jsonl.bak');
  }
  if (scenario === 'filename_reject_sidecars') {
    return (
      !isTranscriptFileName('s.checkpoints.jsonl') &&
      !isTranscriptFileName('s.prompts.jsonl') &&
      !isTranscriptFileName('s.scheduled-tasks.jsonl') &&
      !isTranscriptFileName('s.v2.bak')
    );
  }
  if (scenario === 'filename_accept_versioned') return isTranscriptFileName('a.b.jsonl');
  return true;
};

export const describeRulesHold = () => {
  if (!scenario.startsWith('describe_')) return true;
  if (scenario === 'describe_print_hidden') {
    return (
      describeSessionFile(
        transcriptFile({
          dir: '/p/a',
          name: 's-print.jsonl',
          metaRaw: JSON.stringify({ entrypoint: 'print' }),
        }),
      ) === undefined
    );
  }
  if (scenario === 'describe_blank_first_line') {
    return (
      describeSessionFile(transcriptFile({ dir: '/p/a', name: 'blank.jsonl', text: '   \n{}' })) === undefined
    );
  }
  if (scenario === 'describe_bad_header') {
    return (
      describeSessionFile(
        transcriptFile({
          dir: '/p/a',
          name: 'bad.jsonl',
          text: jsonl({ type: 'session', version: 2, id: 'bad' }),
        }),
      ) === undefined
    );
  }
  if (scenario === 'describe_bad_native_id') {
    return (
      describeSessionFile(
        transcriptFile({
          dir: '/p/a',
          name: 'traversal.jsonl',
          text: jsonl({ type: 'session', version: 3, id: '../s', cwd: '/workspace' }),
        }),
      ) === undefined
    );
  }
  if (scenario === 'describe_title_meta_precedence') {
    const info = describeSessionFile(
      transcriptFile({
        dir: '/p/a',
        name: 's-one.jsonl',
        text: jsonl(
          { type: 'session', version: 3, id: 's-one', cwd: '/workspace' },
          { type: 'session_info', id: 'i1', name: 'Info title' },
          {
            type: 'message',
            id: 'u1',
            message: { role: 'user', content: 'first prompt' },
          },
        ),
        metaRaw: JSON.stringify({ title: 'Meta title' }),
      }),
    );
    return info?.title === 'Meta title';
  }
  if (scenario === 'describe_title_session_info_last_wins') {
    const info = describeSessionFile(
      transcriptFile({
        dir: '/p/a',
        name: 's-info.jsonl',
        text: jsonl(
          { type: 'session', version: 3, id: 's-info', cwd: '/workspace' },
          { type: 'session_info', id: 'i1', name: 'First title' },
          'not json "session_info"',
          { type: 'label', id: 'l1', name: 'Ignored label' },
          { type: 'session_info', id: 'i2', name: '' },
          { type: 'session_info', id: 'i3', name: 'Last title' },
          {
            type: 'message',
            id: 'u1',
            message: { role: 'user', content: 'first prompt' },
          },
        ),
      }),
    );
    return info?.title === 'Last title';
  }
  if (scenario === 'describe_title_first_user_string') {
    const info = describeSessionFile(
      transcriptFile({
        dir: '/p/a',
        name: 's-user.jsonl',
        text: jsonl(
          { type: 'session', version: 3, id: 's-user', cwd: '/workspace' },
          { type: 'message', id: 'a1', message: { role: 'assistant', content: 'assistant' } },
          { type: 'message', id: 'u1', message: { role: 'user', content: '  plain prompt  ' } },
        ),
      }),
    );
    return info?.title === 'plain prompt';
  }
  if (scenario === 'describe_title_first_user_blocks') {
    const info = describeSessionFile(
      transcriptFile({
        dir: '/p/a',
        name: 's-blocks.jsonl',
        text: jsonl(
          { type: 'session', version: 3, id: 's-blocks', cwd: '/workspace' },
          {
            type: 'message',
            id: 'u1',
            message: {
              role: 'user',
              content: [
                { type: 'image', image: 'data:image/png;base64,AAAA' },
                { type: 'text', text: 'block prompt' },
                { type: 'text', text: '' },
              ],
            },
          },
        ),
      }),
    );
    return info?.title === 'block prompt';
  }
  if (scenario === 'describe_title_blank_session_info_falls_back') {
    const info = describeSessionFile(
      transcriptFile({
        dir: '/p/a',
        name: 's-blank.jsonl',
        text: jsonl(
          { type: 'session', version: 3, id: 's-blank', cwd: '/workspace' },
          { type: 'session_info', id: 'i1', name: '   ' },
          { type: 'message', id: 'u1', message: { role: 'user', content: 'fallback prompt' } },
        ),
      }),
    );
    return info !== undefined && info.title === 'fallback prompt';
  }
  if (scenario === 'describe_title_truncated_whitespace') {
    const long = 'word '.repeat(30);
    const info = describeSessionFile(
      transcriptFile({
        dir: '/p/a',
        name: 's-long.jsonl',
        text: jsonl(
          { type: 'session', version: 3, id: 's-long', cwd: '/workspace' },
          {
            type: 'message',
            id: 'u1',
            message: { role: 'user', content: `  ${long}\n\tnext  ` },
          },
        ),
      }),
    );
    const title = info?.title ?? '';
    return title.length === 80 && title.endsWith('...') && title.startsWith('word word');
  }
  if (scenario === 'describe_updated_latest_over_mtime') {
    const info = describeSessionFile(
      transcriptFile({
        dir: '/p/a',
        name: 's-time.jsonl',
        mtimeMs: T3,
        text: jsonl(
          { type: 'session', version: 3, id: 's-time', cwd: '/workspace' },
          { type: 'message', id: 'u1', timestamp: T0_ISO, message: { role: 'user', content: 'a' } },
          { type: 'message', id: 'u2', timestamp: 'not-a-date', message: { role: 'user', content: 'b' } },
          { type: 'message', id: 'u3', timestamp: T2_ISO, message: { role: 'user', content: 'c' } },
        ),
      }),
    );
    return info?.updatedAt === T2;
  }
  if (scenario === 'describe_updated_mtime_fallback') {
    const info = describeSessionFile(
      transcriptFile({
        dir: '/p/a',
        name: 's-mtime.jsonl',
        mtimeMs: T1,
        text: jsonl(
          { type: 'session', version: 3, id: 's-mtime', cwd: '/workspace' },
          { type: 'message', id: 'u1', message: { role: 'user', content: 'a' } },
        ),
      }),
    );
    return info?.updatedAt === T1;
  }
  if (scenario === 'describe_updated_missing') {
    const info = describeSessionFile(
      transcriptFile({
        dir: '/p/a',
        name: 's-none.jsonl',
        text: jsonl(
          { type: 'session', version: 3, id: 's-none', cwd: '/workspace' },
          { type: 'message', id: 'u1', message: { role: 'user', content: 'a' } },
        ),
      }),
    );
    return info !== undefined && info.updatedAt === undefined;
  }
  if (scenario === 'describe_cwd_preserved') {
    const info = describeSessionFile(
      transcriptFile({
        dir: '/p/a',
        name: 's-cwd.jsonl',
        text: jsonl({ type: 'session', version: 3, id: 's-cwd', cwd: '/workspace/project' }),
      }),
    );
    return info?.cwd === '/workspace/project' && info.nativeId === 's-cwd' && info.title === undefined;
  }
  return true;
};

export const listRulesHold = () => {
  if (!scenario.startsWith('list_')) return true;
  if (scenario === 'list_unscoped_keeps_all') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a', '/p/b'],
      files: [
        transcriptFile({ dir: '/p/a', name: 's-one.jsonl', mtimeMs: T1 }),
        transcriptFile({
          dir: '/p/b',
          name: 's-unknown.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-unknown', timestamp: T0_ISO }),
        }),
        transcriptFile({ dir: '/p/b', name: 'notes.txt' }),
      ],
    };
    const listed = listSessions(fixture);
    const ids = listed.map((item) => item.nativeId);
    return ids.length === 2 && ids[0] === 's-one' && ids[1] === 's-unknown';
  }
  if (scenario === 'list_scoped_filters_mismatch') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a'],
      files: [
        transcriptFile({
          dir: '/p/a',
          name: 's-other.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-other', cwd: '/other', timestamp: T0_ISO }),
        }),
      ],
    };
    return listSessions(fixture, '/workspace').length === 0;
  }
  if (scenario === 'list_scoped_skips_unknown_cwd') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a'],
      files: [
        transcriptFile({
          dir: '/p/a',
          name: 's-one.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-one', cwd: '/workspace', timestamp: T0_ISO }),
        }),
        transcriptFile({
          dir: '/p/a',
          name: 's-unknown.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-unknown', timestamp: T0_ISO }),
        }),
        transcriptFile({
          dir: '/p/a',
          name: 's-other.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-other', cwd: '/other', timestamp: T0_ISO }),
        }),
      ],
    };
    const listed = listSessions(fixture, '/workspace');
    return listed.length === 1 && listed[0]?.nativeId === 's-one';
  }
  if (scenario === 'list_scoped_blank_cwd_unscoped') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a'],
      files: [
        transcriptFile({
          dir: '/p/a',
          name: 's-one.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-one', cwd: '/workspace', timestamp: T0_ISO }),
        }),
        transcriptFile({
          dir: '/p/a',
          name: 's-unknown.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-unknown', timestamp: T0_ISO }),
        }),
      ],
    };
    return listSessions(fixture, '   ').length === 2;
  }
  if (scenario === 'list_scoped_normalizes_cwd') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a'],
      files: [
        transcriptFile({
          dir: '/p/a',
          name: 's-one.jsonl',
          text: jsonl({
            type: 'session',
            version: 3,
            id: 's-one',
            cwd: '/workspace/a/../b',
            timestamp: T0_ISO,
          }),
        }),
      ],
    };
    const listed = listSessions(fixture, '  /workspace/b/  ');
    return listed.length === 1 && listed[0]?.nativeId === 's-one';
  }
  if (scenario === 'list_sorted_updated_desc') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a'],
      files: [
        transcriptFile({
          dir: '/p/a',
          name: 's-old.jsonl',
          text: jsonl(
            { type: 'session', version: 3, id: 's-old', cwd: '/workspace' },
            { type: 'message', id: 'u1', timestamp: T0_ISO, message: { role: 'user', content: 'a' } },
          ),
        }),
        transcriptFile({
          dir: '/p/a',
          name: 's-new.jsonl',
          text: jsonl(
            { type: 'session', version: 3, id: 's-new', cwd: '/workspace' },
            { type: 'message', id: 'u1', timestamp: T2_ISO, message: { role: 'user', content: 'a' } },
          ),
        }),
        transcriptFile({
          dir: '/p/a',
          name: 's-mid.jsonl',
          mtimeMs: T1,
          text: jsonl({ type: 'session', version: 3, id: 's-mid', cwd: '/workspace' }),
        }),
      ],
    };
    const listed = listSessions(fixture);
    return (
      listed.length === 3 &&
      listed[0]?.nativeId === 's-new' &&
      listed[1]?.nativeId === 's-mid' &&
      listed[2]?.nativeId === 's-old'
    );
  }
  if (scenario === 'list_hides_print') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a'],
      files: [
        transcriptFile({
          dir: '/p/a',
          name: 's-print.jsonl',
          metaRaw: JSON.stringify({ entrypoint: 'print' }),
        }),
      ],
    };
    return listSessions(fixture).length === 0;
  }
  if (scenario === 'list_skips_invalid') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a'],
      files: [
        transcriptFile({ dir: '/p/a', name: 'broken.jsonl', text: 'not json' }),
        transcriptFile({ dir: '/p/a', name: 'blank.jsonl', text: '   ' }),
        transcriptFile({ dir: '/p/a', name: 'side.checkpoints.jsonl' }),
        transcriptFile({ dir: '/p/a', name: 'side.prompts.jsonl' }),
        transcriptFile({ dir: '/p/a', name: 'unreadable.jsonl', readable: false }),
      ],
    };
    return listSessions(fixture).length === 0;
  }
  if (scenario === 'list_dir_read_failure') {
    return listSessions({ dirs: ['/missing'], files: [] }).length === 0;
  }
  return true;
};

export const findRulesHold = () => {
  if (!scenario.startsWith('find_')) return true;
  if (scenario === 'find_invalid_native_id') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a'],
      files: [transcriptFile({ dir: '/p/a', name: 's-one.jsonl' })],
    };
    return (
      findSessionFile(fixture, '../s-one') === undefined &&
      findSessionFile(fixture, 'a/b') === undefined &&
      findSessionFile(fixture, '') === undefined
    );
  }
  if (scenario === 'find_missing') {
    const fixture: ProjectFixture = { dirs: ['/p/a'], files: [] };
    return findSessionFile(fixture, 'missing') === undefined;
  }
  if (scenario === 'find_unscoped_first_existing') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a', '/p/b'],
      files: [
        transcriptFile({
          dir: '/p/b',
          name: 's-one.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-one', cwd: '/other' }),
        }),
      ],
    };
    const too: ProjectFixture = {
      dirs: ['/p/a', '/p/b'],
      files: [
        transcriptFile({ dir: '/p/a', name: 's-one.jsonl' }),
        transcriptFile({ dir: '/p/b', name: 's-one.jsonl' }),
      ],
    };
    return (
      findSessionFile(fixture, 's-one') === '/p/b/s-one.jsonl' &&
      findSessionFile(too, 's-one') === '/p/a/s-one.jsonl'
    );
  }
  if (scenario === 'find_scoped_matches_header_cwd') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a', '/p/b'],
      files: [
        transcriptFile({
          dir: '/p/a',
          name: 's-one.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-one', cwd: '/other' }),
        }),
        transcriptFile({
          dir: '/p/b',
          name: 's-one.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-one', cwd: '/workspace' }),
        }),
      ],
    };
    return findSessionFile(fixture, 's-one', '/workspace') === '/p/b/s-one.jsonl';
  }
  if (scenario === 'find_scoped_returns_fallback_no_match') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a', '/p/b'],
      files: [
        transcriptFile({
          dir: '/p/a',
          name: 's-one.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-one', cwd: '/other' }),
        }),
      ],
    };
    return findSessionFile(fixture, 's-one', '/workspace') === '/p/a/s-one.jsonl';
  }
  if (scenario === 'find_scoped_normalizes_cwd') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a'],
      files: [
        transcriptFile({
          dir: '/p/a',
          name: 's-one.jsonl',
          text: jsonl({ type: 'session', version: 3, id: 's-one', cwd: '/workspace/./x' }),
        }),
      ],
    };
    return findSessionFile(fixture, 's-one', '/workspace/x') === '/p/a/s-one.jsonl';
  }
  if (scenario === 'find_not_file_skipped') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a', '/p/b'],
      files: [
        transcriptFile({ dir: '/p/a', name: 's-one.jsonl', isFile: false }),
        transcriptFile({ dir: '/p/b', name: 's-one.jsonl' }),
      ],
    };
    return findSessionFile(fixture, 's-one') === '/p/b/s-one.jsonl';
  }
  if (scenario === 'find_unreadable_header_fallback') {
    const fixture: ProjectFixture = {
      dirs: ['/p/a'],
      files: [transcriptFile({ dir: '/p/a', name: 's-one.jsonl', readable: false })],
    };
    return findSessionFile(fixture, 's-one', '/workspace') === '/p/a/s-one.jsonl';
  }
  return true;
};

export const rootRulesHold = () => {
  if (scenario === 'root_home') {
    return projectsRoot({ HOME: '/home/user' }) === '/home/user/.commandcode/projects';
  }
  if (scenario === 'root_userprofile_fallback') {
    return projectsRoot({ HOME: ' ', USERPROFILE: '/home/win' }) === '/home/win/.commandcode/projects';
  }
  return true;
};
