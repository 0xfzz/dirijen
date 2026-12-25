/**
 * MODELED — mirrors Pi persisted-session path resolution, directory encoding,
 * transcript head scanning, lookup, and listing in
 * `packages/adapter-pi/src/pi-sessions.ts` (`piAgentDir`, `piSessionsRoot`,
 * `encodePiSessionDir`, `createHeadScanner`/`describePiSessionHead`,
 * `describePiSessionFile`, `findPiSessionFile`, `listPiSessions`) with path
 * names from `src/descriptor.ts` and canonical protocol `parseJson`. The module
 * imports `node:path` / `@dirijen/harness-kit` / `@dirijen/platform`, whose
 * Node built-ins TLA-ts cannot load, so the rules are replicated over virtual
 * filesystem fixtures. Head title truncation mirrors `truncateSessionTitle`
 * and text extraction mirrors `extractTextBlocks`.
 *
 * State: `scenario` selects one representative path/head/find/list fixture.
 * Bounds: literal scenario enum; virtual filesystems contain at most three
 * folders and three files per folder; transcripts contain at most six lines.
 * No constraints or symmetry reductions.
 * Properties: agent dir honors trimmed `PI_CODING_AGENT_DIR` then
 * HOME/USERPROFILE/homeDir under `.pi/agent`; sessions root honors trimmed
 * `PI_CODING_AGENT_SESSION_DIR` then agent `sessions`; directory encoding
 * strips leading slashes/backslashes, replaces `/`, `\\`, `:` with `-`, and
 * wraps in `--`; head scanning skips blank/bad/non-record lines and non-trigger
 * lines, takes first nonempty session id/cwd, last nonblank session_info name,
 * first nonblank user text (string or joined text blocks), and truncates/
 * collapses the chosen name over prompt to 80 chars with `...`; find rejects
 * native ids outside `[A-Za-z0-9._-]+`, scans the encoded cwd folder first
 * then all root folders, matches `.jsonl` exact or `_<id>.jsonl` suffix in
 * readdir order, ignores non-jsonl/prefix-only names, and when no filename
 * matches falls back to scanning session header ids across the folders
 * (including moved/missing cwd folders); list scans cwd folder only or all root
 * folders (cwd does not fall back), skips non-jsonl/stat-nonfile/readdir-error
 * entries, uses described native id then filename last `_` segment as fallback,
 * skips empty ids, applies opts.cwd over described cwd, and sorts by descending
 * mtime including duplicates.
 * Exclusions: real filesystem streams/readdir/stat/mtime values, `readLfLines`
 * CR handling and byte decoding beyond string line fixtures
 * (`rpc.tla.ts`), header scan reads files represented by their head text
 * fixtures rather than streaming stop-on-first-match control,
 * Windows path joining/separators beyond basic slash join, host `os.homedir()`
 * fallback (fixtures supply HOME/homeDir), case-insensitive filesystems,
 * streaming large-file behavior, exact error text/partial scanner discard
 * beyond modeled read errors.
 *
 * @covers packages/adapter-pi/src/pi-sessions.ts packages/adapter-pi/src/descriptor.ts
 */
type Scenario =
  | 'agent_default_home'
  | 'agent_home_dir_fallback'
  | 'agent_home_blank_userprofile'
  | 'agent_override_trimmed'
  | 'agent_override_blank_falls_home'
  | 'sessions_default_home'
  | 'sessions_override_trimmed'
  | 'sessions_override_blank_falls_agent'
  | 'sessions_follows_agent_override'
  | 'encode_posix'
  | 'encode_leading_slashes'
  | 'encode_windows'
  | 'encode_root'
  | 'encode_empty'
  | 'encode_trailing_slash'
  | 'encode_dots'
  | 'head_valid_session_info_user'
  | 'head_info_wins_over_prompt'
  | 'head_last_info_wins'
  | 'head_blank_info_ignored'
  | 'head_first_session_wins'
  | 'head_session_missing_id_cwd'
  | 'head_session_info_before_session'
  | 'head_first_user_prompt'
  | 'head_blank_user_ignored_later_wins'
  | 'head_second_user_ignored'
  | 'head_user_blocks_joined'
  | 'head_user_whitespace_only_ignored'
  | 'head_garbage_lines_skipped'
  | 'head_spaced_json_skipped'
  | 'head_title_collapse_trim'
  | 'head_title_80_unchanged'
  | 'head_title_81_truncated'
  | 'head_crlf_line'
  | 'head_session_missing_id_later_sets'
  | 'find_invalid_native_ids'
  | 'find_cwd_exact_filename'
  | 'find_cwd_timestamp_suffix'
  | 'find_cwd_miss_fallback_global'
  | 'find_no_cwd_scans_folders'
  | 'find_non_jsonl_ignored'
  | 'find_underscore_boundary'
  | 'find_prefix_without_underscore_ignored'
  | 'find_case_sensitive'
  | 'find_missing_folder_fallback'
  | 'find_root_readdir_error'
  | 'find_folder_readdir_error'
  | 'find_header_id_fallback'
  | 'find_header_id_moved_cwd'
  | 'find_dot_native_id_allowed'
  | 'list_cwd_one_folder_sorted'
  | 'list_no_cwd_described_cwd_fallback'
  | 'list_skips_non_jsonl'
  | 'list_skips_non_file_stat'
  | 'list_skip_empty_fallback'
  | 'list_read_error_falls_back_filename'
  | 'list_described_id_overrides_filename'
  | 'list_header_bad_json_falls_back_filename'
  | 'list_root_readdir_error'
  | 'list_folder_readdir_error_skipped'
  | 'list_cwd_folder_missing'
  | 'list_duplicates_allowed';

let scenario: Scenario = 'agent_default_home';

export const chooseSessionsScenario = (next: Scenario) => {
  scenario = next;
};

type EnvMap = Record<string, string | undefined>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const joinMirror = (...parts: string[]): string => {
  let absolute = false;
  const segments: string[] = [];
  for (let p = 0; p < parts.length; p += 1) {
    const part = parts[p];
    if (part === undefined) continue;
    if (p === 0 && part.startsWith('/')) absolute = true;
    for (const piece of part.split('/')) {
      if (piece !== '') segments.push(piece);
    }
  }
  const joined = segments.join('/');
  if (absolute) return `/${joined}`;
  return joined === '' ? '' : joined;
};

const resolveHomeDirMirror = (env: EnvMap | undefined, homeDir?: string): string => {
  const home = env?.['HOME'];
  if (home !== undefined && home.trim() !== '') return home;
  const profile = env?.['USERPROFILE'];
  if (profile !== undefined && profile.trim() !== '') return profile;
  if (homeDir !== undefined && homeDir.trim() !== '') return homeDir;
  return '/host-home';
};

const piAgentDirMirror = (env: EnvMap | undefined, homeDir?: string): string => {
  const source = env ?? {};
  const override = source['PI_CODING_AGENT_DIR']?.trim();
  if (override) return override;
  return joinMirror(resolveHomeDirMirror(env, homeDir), '.pi', 'agent');
};

const piSessionsRootMirror = (env: EnvMap | undefined): string => {
  const source = env ?? {};
  const override = source['PI_CODING_AGENT_SESSION_DIR']?.trim();
  if (override) return override;
  return joinMirror(piAgentDirMirror(env), 'sessions');
};

const encodePiSessionDirMirror = (cwd: string): string => {
  let cleaned = cwd;
  while (cleaned.startsWith('/') || cleaned.startsWith('\\')) cleaned = cleaned.slice(1);
  const chars: string[] = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned.charAt(i);
    chars.push(ch === '/' || ch === '\\' || ch === ':' ? '-' : ch);
  }
  return `--${chars.join('')}--`;
};

const extractTextBlocksMirror = (blocks: unknown, separator = '\n'): string | undefined => {
  if (typeof blocks === 'string') return blocks.length > 0 ? blocks : undefined;
  if (!Array.isArray(blocks)) return undefined;
  const parts: string[] = [];
  for (const item of blocks) {
    if (!isRecord(item)) continue;
    if (item['type'] === 'text' && typeof item['text'] === 'string' && item['text'] !== '') {
      parts.push(item['text']);
    }
  }
  return parts.length > 0 ? parts.join(separator) : undefined;
};

const userTextOfMirror = (content: unknown): string | undefined => {
  const text = extractTextBlocksMirror(content);
  return text && text.trim() !== '' ? text : undefined;
};

const truncateSessionTitleMirror = (text: string | undefined, maxLen = 80): string | undefined => {
  const normalized = (text ?? '').trim().replace(/\s+/g, ' ');
  if (normalized === '') return undefined;
  if (maxLen <= 0) return '';
  if (normalized.length <= maxLen) return normalized;
  const suffix = '...';
  if (maxLen <= suffix.length) return normalized.slice(0, maxLen);
  return `${normalized.slice(0, maxLen - suffix.length)}${suffix}`;
};

const describePiSessionHeadMirror = (text: string): Record<string, unknown> => {
  let nativeId: string | undefined;
  let cwd: string | undefined;
  let sessionName: string | undefined;
  let firstPrompt: string | undefined;

  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    if (raw === undefined || raw.trim() === '') continue;
    const maybeHeader = nativeId === undefined && raw.includes('"type":"session"');
    const maybeInfo = raw.includes('"type":"session_info"');
    const maybeUser = firstPrompt === undefined && raw.includes('"role":"user"');
    if (!maybeHeader && !maybeInfo && !maybeUser) continue;

    let entry: unknown;
    try {
      entry = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isRecord(entry)) continue;

    if (entry['type'] === 'session') {
      if (nativeId === undefined) {
        const id = str(entry['id']);
        if (id !== undefined) nativeId = id;
      }
      if (cwd === undefined) {
        const value = str(entry['cwd']);
        if (value !== undefined) cwd = value;
      }
    } else if (entry['type'] === 'session_info') {
      const name = str(entry['name']);
      if (name && name.trim() !== '') sessionName = name;
    } else if (firstPrompt === undefined && entry['type'] === 'message' && isRecord(entry['message'])) {
      if (entry['message']['role'] === 'user') {
        const prompt = userTextOfMirror(entry['message']['content']);
        if (prompt !== undefined) firstPrompt = prompt;
      }
    }
  }

  const title = truncateSessionTitleMirror(sessionName ?? firstPrompt);
  return {
    ...(nativeId ? { nativeId } : {}),
    ...(cwd ? { cwd } : {}),
    ...(title ? { title } : {}),
  };
};

interface VirtualFileEntry {
  name: string;
  kind?: 'file' | 'dir' | 'missing';
  mtime?: number;
  text?: string;
  readError?: boolean;
}

interface VirtualFolder {
  name: string;
  readdirError?: boolean;
  files?: VirtualFileEntry[];
}

interface SessionsFs {
  rootReaddirError?: boolean;
  folders: VirtualFolder[];
}

const folderEntryFor = (fs: SessionsFs, name: string): VirtualFolder | undefined => {
  for (const folder of fs.folders) {
    if (folder.name === name) return folder;
  }
  return undefined;
};

const folderFileEntries = (fs: SessionsFs, name: string): VirtualFileEntry[] => {
  const folder = folderEntryFor(fs, name);
  if (!folder || folder.readdirError === true) return [];
  return folder.files ?? [];
};

const findPiSessionFileMirror = (
  nativeId: string,
  opts: { cwd?: string; env?: EnvMap },
  fs: SessionsFs,
): string | undefined => {
  if (!/^[A-Za-z0-9._-]+$/.test(nativeId)) return undefined;
  const root = piSessionsRootMirror(opts.env);
  const allFolders = fs.rootReaddirError === true ? [] : fs.folders.map((folder) => folder.name);
  const cwdFolder = opts.cwd !== undefined ? encodePiSessionDirMirror(opts.cwd) : undefined;
  const folders =
    cwdFolder === undefined
      ? allFolders
      : [cwdFolder, ...allFolders.filter((folder) => folder !== cwdFolder)];

  for (const folder of folders) {
    const files = folderFileEntries(fs, folder);
    for (const file of files) {
      if (!file.name.endsWith('.jsonl')) continue;
      if (file.name === `${nativeId}.jsonl` || file.name.endsWith(`_${nativeId}.jsonl`)) {
        return joinMirror(root, folder, file.name);
      }
    }
  }

  for (const folder of folders) {
    const files = folderFileEntries(fs, folder);
    for (const file of files) {
      if (!file.name.endsWith('.jsonl')) continue;
      if (file.readError === true) continue;
      const described = describePiSessionHeadMirror(file.text ?? '');
      if (described['nativeId'] === nativeId) return joinMirror(root, folder, file.name);
    }
  }
  return undefined;
};

const listPiSessionsMirror = (
  opts: { cwd?: string; env?: EnvMap },
  fs: SessionsFs,
): Array<Record<string, unknown>> => {
  const dirs =
    opts.cwd !== undefined
      ? [encodePiSessionDirMirror(opts.cwd)]
      : fs.rootReaddirError === true
        ? []
        : fs.folders.map((folder) => folder.name);

  const found: Array<Record<string, unknown>> = [];
  for (const dir of dirs) {
    const files = folderFileEntries(fs, dir);
    for (const file of files) {
      if (!file.name.endsWith('.jsonl')) continue;
      if ((file.kind ?? 'file') !== 'file') continue;
      const described = file.readError === true ? {} : describePiSessionHeadMirror(file.text ?? '');
      const base = file.name.slice(0, file.name.length - '.jsonl'.length);
      const parts = base.split('_');
      const fallbackId = parts[parts.length - 1] ?? '';
      const describedId = described['nativeId'];
      const nativeId = typeof describedId === 'string' ? describedId : fallbackId;
      if (!nativeId) continue;
      const describedCwd = described['cwd'];
      const sessionCwd =
        opts.cwd !== undefined ? opts.cwd : typeof describedCwd === 'string' ? describedCwd : undefined;
      const title = described['title'];
      found.push({
        nativeId,
        updatedAt: file.mtime ?? 0,
        ...(typeof title === 'string' && title ? { title } : {}),
        ...(sessionCwd ? { cwd: sessionCwd } : {}),
      });
    }
  }
  found.sort((a, b) => ((b['updatedAt'] as number) ?? 0) - ((a['updatedAt'] as number) ?? 0));
  return found;
};

const jsonl = (...items: unknown[]): string => items.map((item) => JSON.stringify(item)).join('\n');
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const hasKey = (obj: Record<string, unknown>, key: string): boolean => Object.hasOwn(obj, key);

const ROOT_ENV = { PI_CODING_AGENT_SESSION_DIR: '/sessions' };

export const sessionsRulesHold = () => {
  if (scenario === 'agent_default_home') {
    return piAgentDirMirror({ HOME: '/home/u' }, '/fallback') === '/home/u/.pi/agent';
  }
  if (scenario === 'agent_home_dir_fallback') {
    return piAgentDirMirror({}, '/fallback') === '/fallback/.pi/agent';
  }
  if (scenario === 'agent_home_blank_userprofile') {
    return piAgentDirMirror({ HOME: '  ', USERPROFILE: '/win/u' }, '/fallback') === '/win/u/.pi/agent';
  }
  if (scenario === 'agent_override_trimmed') {
    return piAgentDirMirror({ HOME: '/home/u', PI_CODING_AGENT_DIR: ' /agent ' }, '/fallback') === '/agent';
  }
  if (scenario === 'agent_override_blank_falls_home') {
    return (
      piAgentDirMirror({ HOME: '/home/u', PI_CODING_AGENT_DIR: '   ' }, '/fallback') === '/home/u/.pi/agent'
    );
  }
  if (scenario === 'sessions_default_home') {
    return piSessionsRootMirror({ HOME: '/home/u' }) === '/home/u/.pi/agent/sessions';
  }
  if (scenario === 'sessions_override_trimmed') {
    return (
      piSessionsRootMirror({
        HOME: '/home/u',
        PI_CODING_AGENT_SESSION_DIR: ' /sess ',
      }) === '/sess'
    );
  }
  if (scenario === 'sessions_override_blank_falls_agent') {
    return (
      piSessionsRootMirror({
        HOME: '/home/u',
        PI_CODING_AGENT_SESSION_DIR: '  ',
      }) === '/home/u/.pi/agent/sessions'
    );
  }
  if (scenario === 'sessions_follows_agent_override') {
    return (
      piSessionsRootMirror({
        HOME: '/home/u',
        PI_CODING_AGENT_DIR: '/agent',
      }) === '/agent/sessions'
    );
  }
  if (scenario === 'encode_posix') {
    return encodePiSessionDirMirror('/workspace/repo') === '--workspace-repo--';
  }
  if (scenario === 'encode_leading_slashes') {
    return encodePiSessionDirMirror('///workspace//repo') === '--workspace--repo--';
  }
  if (scenario === 'encode_windows') {
    return encodePiSessionDirMirror('C:\\Users\\me\\repo') === '--C--Users-me-repo--';
  }
  if (scenario === 'encode_root') return encodePiSessionDirMirror('/') === '----';
  if (scenario === 'encode_empty') return encodePiSessionDirMirror('') === '----';
  if (scenario === 'encode_trailing_slash') {
    return encodePiSessionDirMirror('/a/') === '--a---';
  }
  if (scenario === 'encode_dots') {
    return encodePiSessionDirMirror('/a.b_c-d') === '--a.b_c-d--';
  }
  if (scenario === 'head_valid_session_info_user') {
    const head = describePiSessionHeadMirror(
      jsonl(
        { type: 'session', id: 'ses-1', cwd: '/workspace' },
        { type: 'session_info', name: 'Disk Session' },
        { type: 'message', message: { role: 'user', content: 'prompt' } },
      ),
    );
    return sameJson(head, { nativeId: 'ses-1', cwd: '/workspace', title: 'Disk Session' });
  }
  if (scenario === 'head_info_wins_over_prompt') {
    const head = describePiSessionHeadMirror(
      jsonl(
        { type: 'session_info', name: 'Named' },
        { type: 'message', message: { role: 'user', content: 'Prompt' } },
      ),
    );
    return head['title'] === 'Named' && !hasKey(head, 'nativeId') && !hasKey(head, 'cwd');
  }
  if (scenario === 'head_last_info_wins') {
    const head = describePiSessionHeadMirror(
      jsonl({ type: 'session_info', name: 'First' }, { type: 'session_info', name: 'Second' }),
    );
    return head['title'] === 'Second';
  }
  if (scenario === 'head_blank_info_ignored') {
    const head = describePiSessionHeadMirror(
      jsonl(
        { type: 'session_info', name: 'Named' },
        { type: 'session_info', name: '   ' },
        { type: 'message', message: { role: 'user', content: 'Prompt' } },
      ),
    );
    return head['title'] === 'Named';
  }
  if (scenario === 'head_first_session_wins') {
    const head = describePiSessionHeadMirror(
      jsonl(
        { type: 'session', id: 'first', cwd: '/first' },
        { type: 'session', id: 'second', cwd: '/second' },
      ),
    );
    return head['nativeId'] === 'first' && head['cwd'] === '/first';
  }
  if (scenario === 'head_session_missing_id_cwd') {
    const head = describePiSessionHeadMirror(
      jsonl({ type: 'session' }, { type: 'message', message: { role: 'user', content: 'Prompt' } }),
    );
    return sameJson(head, { title: 'Prompt' });
  }
  if (scenario === 'head_session_info_before_session') {
    const head = describePiSessionHeadMirror(
      jsonl({ type: 'session_info', name: 'N' }, { type: 'session', id: 'id', cwd: '/w' }),
    );
    return sameJson(head, { nativeId: 'id', cwd: '/w', title: 'N' });
  }
  if (scenario === 'head_first_user_prompt') {
    const head = describePiSessionHeadMirror(
      jsonl({ type: 'message', message: { role: 'user', content: 'Hello' } }),
    );
    return sameJson(head, { title: 'Hello' });
  }
  if (scenario === 'head_blank_user_ignored_later_wins') {
    const head = describePiSessionHeadMirror(
      jsonl(
        { type: 'message', message: { role: 'user', content: '   ' } },
        { type: 'message', message: { role: 'user', content: 'Later' } },
      ),
    );
    return head['title'] === 'Later';
  }
  if (scenario === 'head_second_user_ignored') {
    const head = describePiSessionHeadMirror(
      jsonl(
        { type: 'message', message: { role: 'user', content: 'First' } },
        { type: 'message', message: { role: 'user', content: 'Second' } },
      ),
    );
    return head['title'] === 'First';
  }
  if (scenario === 'head_user_blocks_joined') {
    const head = describePiSessionHeadMirror(
      jsonl({
        type: 'message',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'a' },
            { type: 'image', data: 'x' },
            { type: 'text', text: 'b' },
          ],
        },
      }),
    );
    return head['title'] === 'a b';
  }
  if (scenario === 'head_user_whitespace_only_ignored') {
    const head = describePiSessionHeadMirror(
      jsonl(
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: '  ' }] } },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'ok' }] } },
      ),
    );
    return head['title'] === 'ok';
  }
  if (scenario === 'head_garbage_lines_skipped') {
    const head = describePiSessionHeadMirror(
      [
        'not json',
        '[]',
        'null',
        '42',
        '{}',
        JSON.stringify({ type: 'other' }),
        JSON.stringify({ type: 'message' }),
        jsonl({ type: 'session', id: 'id', cwd: '/w' }),
        jsonl({ type: 'message', message: { role: 'user', content: 'P' } }),
      ].join('\n'),
    );
    return sameJson(head, { nativeId: 'id', cwd: '/w', title: 'P' });
  }
  if (scenario === 'head_spaced_json_skipped') {
    const head = describePiSessionHeadMirror(
      [
        '{"type": "session", "id": "x", "cwd": "/w"}',
        '{"type": "message", "message": {"role": "user", "content": "P"}}',
      ].join('\n'),
    );
    return sameJson(head, {});
  }
  if (scenario === 'head_title_collapse_trim') {
    const head = describePiSessionHeadMirror(jsonl({ type: 'session_info', name: '  My\n\tTask   Name  ' }));
    return head['title'] === 'My Task Name';
  }
  if (scenario === 'head_title_80_unchanged') {
    const prompt = 'a'.repeat(80);
    const head = describePiSessionHeadMirror(
      jsonl({ type: 'message', message: { role: 'user', content: prompt } }),
    );
    return head['title'] === prompt;
  }
  if (scenario === 'head_title_81_truncated') {
    const prompt = 'b'.repeat(81);
    const head = describePiSessionHeadMirror(
      jsonl({ type: 'message', message: { role: 'user', content: prompt } }),
    );
    return head['title'] === `${'b'.repeat(77)}...`;
  }
  if (scenario === 'head_crlf_line') {
    const head = describePiSessionHeadMirror(
      `${JSON.stringify({ type: 'session', id: 'id', cwd: '/w' })}\r\n${JSON.stringify({
        type: 'message',
        message: { role: 'user', content: 'P' },
      })}\r\n`,
    );
    return sameJson(head, { nativeId: 'id', cwd: '/w', title: 'P' });
  }
  if (scenario === 'head_session_missing_id_later_sets') {
    const head = describePiSessionHeadMirror(
      jsonl({ type: 'session' }, { type: 'session', id: 'later', cwd: '/later' }),
    );
    return sameJson(head, { nativeId: 'later', cwd: '/later' });
  }
  if (scenario === 'find_invalid_native_ids') {
    const fs: SessionsFs = {
      folders: [{ name: '--workspace--', files: [{ name: 'id.jsonl' }] }],
    };
    return (
      findPiSessionFileMirror('', { env: ROOT_ENV }, fs) === undefined &&
      findPiSessionFileMirror('a/b', { env: ROOT_ENV }, fs) === undefined &&
      findPiSessionFileMirror('a b', { env: ROOT_ENV }, fs) === undefined &&
      findPiSessionFileMirror('a:b', { env: ROOT_ENV }, fs) === undefined &&
      findPiSessionFileMirror('a_b.c-d', { env: ROOT_ENV }, fs) === undefined
    );
  }
  if (scenario === 'find_cwd_exact_filename') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--workspace-repo--',
          files: [{ name: 'id.jsonl' }],
        },
      ],
    };
    return (
      findPiSessionFileMirror('id', { cwd: '/workspace/repo', env: ROOT_ENV }, fs) ===
      '/sessions/--workspace-repo--/id.jsonl'
    );
  }
  if (scenario === 'find_cwd_timestamp_suffix') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--workspace-repo--',
          files: [{ name: '2026-11-01T00-00-00-000Z_id.jsonl' }],
        },
      ],
    };
    return (
      findPiSessionFileMirror('id', { cwd: '/workspace/repo', env: ROOT_ENV }, fs) ===
      '/sessions/--workspace-repo--/2026-11-01T00-00-00-000Z_id.jsonl'
    );
  }
  if (scenario === 'find_cwd_miss_fallback_global') {
    const fs: SessionsFs = {
      folders: [
        { name: '--workspace-repo--', files: [{ name: 'other.jsonl' }] },
        { name: '--other--', files: [{ name: 'ts_id.jsonl' }] },
      ],
    };
    return (
      findPiSessionFileMirror('id', { cwd: '/workspace/repo', env: ROOT_ENV }, fs) ===
      '/sessions/--other--/ts_id.jsonl'
    );
  }
  if (scenario === 'find_no_cwd_scans_folders') {
    const fs: SessionsFs = {
      folders: [
        { name: '--a--', files: [{ name: 'x.jsonl' }] },
        { name: '--b--', files: [{ name: 'id.jsonl' }] },
      ],
    };
    return findPiSessionFileMirror('id', { env: ROOT_ENV }, fs) === '/sessions/--b--/id.jsonl';
  }
  if (scenario === 'find_non_jsonl_ignored') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [{ name: 'id.txt' }, { name: 'id.jsonl.bak' }, { name: 'id.jsonl' }],
        },
      ],
    };
    return findPiSessionFileMirror('id', { env: ROOT_ENV }, fs) === '/sessions/--a--/id.jsonl';
  }
  if (scenario === 'find_underscore_boundary') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [{ name: 'xid.jsonl' }, { name: 'my-id.jsonl' }, { name: 'ts_id.jsonl' }],
        },
      ],
    };
    return findPiSessionFileMirror('id', { env: ROOT_ENV }, fs) === '/sessions/--a--/ts_id.jsonl';
  }
  if (scenario === 'find_prefix_without_underscore_ignored') {
    const fs: SessionsFs = {
      folders: [{ name: '--a--', files: [{ name: 'xid.jsonl' }, { name: 'my-id.jsonl' }] }],
    };
    return findPiSessionFileMirror('id', { env: ROOT_ENV }, fs) === undefined;
  }
  if (scenario === 'find_case_sensitive') {
    const fs: SessionsFs = {
      folders: [{ name: '--a--', files: [{ name: 'ID.jsonl' }] }],
    };
    return findPiSessionFileMirror('id', { env: ROOT_ENV }, fs) === undefined;
  }
  if (scenario === 'find_missing_folder_fallback') {
    const fs: SessionsFs = {
      folders: [{ name: '--other--', files: [{ name: 'id.jsonl' }] }],
    };
    return (
      findPiSessionFileMirror('id', { cwd: '/workspace/missing', env: ROOT_ENV }, fs) ===
      '/sessions/--other--/id.jsonl'
    );
  }
  if (scenario === 'find_root_readdir_error') {
    const fs: SessionsFs = {
      rootReaddirError: true,
      folders: [{ name: '--a--', files: [{ name: 'id.jsonl' }] }],
    };
    return (
      findPiSessionFileMirror('id', { env: ROOT_ENV }, fs) === undefined &&
      findPiSessionFileMirror('id', { cwd: '/workspace/repo', env: ROOT_ENV }, fs) === undefined
    );
  }
  if (scenario === 'find_folder_readdir_error') {
    const fs: SessionsFs = {
      folders: [{ name: '--a--', readdirError: true, files: [{ name: 'id.jsonl' }] }],
    };
    return findPiSessionFileMirror('id', { env: ROOT_ENV }, fs) === undefined;
  }
  if (scenario === 'find_header_id_fallback') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [
            {
              name: '2026-11-01_other.jsonl',
              text: jsonl({ type: 'session', id: 'ses-target' }),
            },
          ],
        },
      ],
    };
    return (
      findPiSessionFileMirror('ses-target', { env: ROOT_ENV }, fs) ===
        '/sessions/--a--/2026-11-01_other.jsonl' &&
      findPiSessionFileMirror('other', { env: ROOT_ENV }, fs) === '/sessions/--a--/2026-11-01_other.jsonl'
    );
  }
  if (scenario === 'find_header_id_moved_cwd') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [
            {
              name: '2026-11-01_other.jsonl',
              text: jsonl({ type: 'session', id: 'ses-target' }),
            },
          ],
        },
      ],
    };
    return (
      findPiSessionFileMirror('ses-target', { cwd: '/workspace/moved', env: ROOT_ENV }, fs) ===
      '/sessions/--a--/2026-11-01_other.jsonl'
    );
  }
  if (scenario === 'find_dot_native_id_allowed') {
    const fs: SessionsFs = {
      folders: [{ name: '--a--', files: [{ name: 'ts_a.b_c-d.jsonl' }] }],
    };
    return findPiSessionFileMirror('a.b_c-d', { env: ROOT_ENV }, fs) === '/sessions/--a--/ts_a.b_c-d.jsonl';
  }
  if (scenario === 'list_cwd_one_folder_sorted') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--workspace-repo--',
          files: [
            {
              name: 'a.jsonl',
              mtime: 10,
              text: jsonl(
                { type: 'session', id: 'id-a', cwd: '/described-a' },
                { type: 'message', message: { role: 'user', content: 'Prompt A' } },
              ),
            },
            {
              name: 'b.jsonl',
              mtime: 30,
              text: jsonl(
                { type: 'session', id: 'id-b', cwd: '/described-b' },
                { type: 'session_info', name: 'B title' },
              ),
            },
            {
              name: '2026_x_c.jsonl',
              mtime: 20,
              text: jsonl(),
            },
          ],
        },
      ],
    };
    return sameJson(listPiSessionsMirror({ cwd: '/workspace/repo', env: ROOT_ENV }, fs), [
      { nativeId: 'id-b', updatedAt: 30, title: 'B title', cwd: '/workspace/repo' },
      { nativeId: 'c', updatedAt: 20, cwd: '/workspace/repo' },
      {
        nativeId: 'id-a',
        updatedAt: 10,
        title: 'Prompt A',
        cwd: '/workspace/repo',
      },
    ]);
  }
  if (scenario === 'list_no_cwd_described_cwd_fallback') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [
            {
              name: 'a.jsonl',
              mtime: 5,
              text: jsonl({
                type: 'session',
                id: 'id-a',
                cwd: '/from-a',
              }),
            },
            {
              name: '2026_ts_fallback.jsonl',
              mtime: 9,
              text: jsonl({ type: 'message', message: { role: 'user', content: 'P' } }),
            },
          ],
        },
        {
          name: '--b--',
          files: [{ name: 'b.jsonl', mtime: 1, text: jsonl() }],
        },
      ],
    };
    return sameJson(listPiSessionsMirror({ env: ROOT_ENV }, fs), [
      { nativeId: 'fallback', updatedAt: 9, title: 'P' },
      { nativeId: 'id-a', updatedAt: 5, cwd: '/from-a' },
      { nativeId: 'b', updatedAt: 1 },
    ]);
  }
  if (scenario === 'list_skips_non_jsonl') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [
            { name: 'readme.txt', mtime: 3 },
            { name: 'data.json', mtime: 2 },
            { name: 'id.jsonl', mtime: 1, text: jsonl() },
          ],
        },
      ],
    };
    return sameJson(listPiSessionsMirror({ env: ROOT_ENV }, fs), [{ nativeId: 'id', updatedAt: 1 }]);
  }
  if (scenario === 'list_skips_non_file_stat') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [
            { name: 'dir.jsonl', kind: 'dir', mtime: 3 },
            { name: 'ghost.jsonl', kind: 'missing', mtime: 2 },
            { name: 'good.jsonl', kind: 'file', mtime: 1 },
          ],
        },
      ],
    };
    return sameJson(listPiSessionsMirror({ env: ROOT_ENV }, fs), [{ nativeId: 'good', updatedAt: 1 }]);
  }
  if (scenario === 'list_skip_empty_fallback') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [
            { name: '.jsonl', mtime: 3 },
            { name: 'a_.jsonl', mtime: 2 },
          ],
        },
      ],
    };
    return listPiSessionsMirror({ env: ROOT_ENV }, fs).length === 0;
  }
  if (scenario === 'list_read_error_falls_back_filename') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [
            {
              name: 'ts_readerr.jsonl',
              mtime: 4,
              readError: true,
              text: jsonl({ type: 'session', id: 'ignored' }),
            },
          ],
        },
      ],
    };
    return sameJson(listPiSessionsMirror({ env: ROOT_ENV }, fs), [{ nativeId: 'readerr', updatedAt: 4 }]);
  }
  if (scenario === 'list_described_id_overrides_filename') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [
            {
              name: 'ts_fallback.jsonl',
              mtime: 7,
              text: jsonl(
                { type: 'session', id: 'header-id', cwd: '/h' },
                { type: 'session_info', name: 'T' },
              ),
            },
          ],
        },
      ],
    };
    return sameJson(listPiSessionsMirror({ env: ROOT_ENV }, fs), [
      { nativeId: 'header-id', updatedAt: 7, title: 'T', cwd: '/h' },
    ]);
  }
  if (scenario === 'list_header_bad_json_falls_back_filename') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [{ name: 'ts_bad.jsonl', mtime: 2, text: 'not json' }],
        },
      ],
    };
    return sameJson(listPiSessionsMirror({ env: ROOT_ENV }, fs), [{ nativeId: 'bad', updatedAt: 2 }]);
  }
  if (scenario === 'list_root_readdir_error') {
    const fs: SessionsFs = {
      rootReaddirError: true,
      folders: [{ name: '--a--', files: [{ name: 'id.jsonl', text: jsonl() }] }],
    };
    return listPiSessionsMirror({ env: ROOT_ENV }, fs).length === 0;
  }
  if (scenario === 'list_folder_readdir_error_skipped') {
    const fs: SessionsFs = {
      folders: [
        { name: '--bad--', readdirError: true, files: [{ name: 'bad.jsonl', text: jsonl() }] },
        { name: '--good--', files: [{ name: 'good.jsonl', mtime: 1, text: jsonl() }] },
      ],
    };
    return sameJson(listPiSessionsMirror({ env: ROOT_ENV }, fs), [{ nativeId: 'good', updatedAt: 1 }]);
  }
  if (scenario === 'list_cwd_folder_missing') {
    const fs: SessionsFs = {
      folders: [{ name: '--other--', files: [{ name: 'id.jsonl', mtime: 1, text: jsonl() }] }],
    };
    return listPiSessionsMirror({ cwd: '/workspace/repo', env: ROOT_ENV }, fs).length === 0;
  }
  if (scenario === 'list_duplicates_allowed') {
    const fs: SessionsFs = {
      folders: [
        {
          name: '--a--',
          files: [
            { name: 'id.jsonl', mtime: 1, text: jsonl({ type: 'session', id: 'same' }) },
            { name: 'ts_same.jsonl', mtime: 2, text: jsonl({ type: 'session', id: 'same' }) },
          ],
        },
      ],
    };
    return sameJson(listPiSessionsMirror({ env: ROOT_ENV }, fs), [
      { nativeId: 'same', updatedAt: 2 },
      { nativeId: 'same', updatedAt: 1 },
    ]);
  }
  return false;
};
