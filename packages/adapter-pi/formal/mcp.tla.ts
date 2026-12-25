/**
 * MODELED — mirrors Pi built-in MCP discovery, trust, installation, and
 * integration-directory rules in `packages/adapter-pi/src/pi-mcp.ts`
 * (`isProjectOverrideEntry`, `isValidBuiltInEntry`,
 * `collectValidServerRecord`, `resolveCanonicalDir`, `isPiProjectTrusted`,
 * `listPiMcpServers`, `piServerEntry`, `installPiMcpServer`, and
 * `createPiIntegrationMethods` skillDirs), using descriptor paths and typed
 * `DirijenError` failures (message text preserved). The module imports
 * `@dirijen/harness-kit` / `@dirijen/platform` / `node:path`, whose Node
 * built-ins TLA-ts cannot load, so the rules are replicated over fixture
 * configs and a virtual path/config store. Helper status projection/merge and
 * target sanitization mirror the harness-kit/protocol behavior Pi composes.
 *
 * State: `scenario` selects one representative trust/validation/list/install/
 * skill-dir fixture.
 * Bounds: literal scenario enum; config fixtures contain at most four servers
 * per scope and trust fixtures contain at most three decision ancestors.
 * No constraints or symmetry reductions.
 * Properties: project override entries must be nonempty and contain only
 * enabled/exposure/toolExposure with no command/url/type; built-in entries
 * accept trimmed case-insensitive stdio/http/streamable-http (empty type is
 * absent, whitespace type invalid), require nonempty command or own array
 * command or nonempty url, and reject any auth key in project scope; collection
 * skips empty names, non-records, and invalid entries; trust walks each
 * canonical-then-resolved start dir upward and the nearest explicit boolean
 * decision wins (true/false, non-booleans ignored, canonical false stops before
 * resolved, realpath failure checks only resolved, root terminates); listing
 * returns sorted secret-free user servers when cwd is absent, untrusted, or
 * project config invalid, and when trusted merges project overrides (only over
 * an existing user server; `enabled:false` disables, otherwise configured,
 * keeping transport/target/source and moving scope to project) with valid
 * project full entries (equal-priority later wins); server serialization maps
 * http to streamable-http, rejects sse as unsupported, includes
 * args/env only when nonempty, skips blank env names, and reports exact
 * missing command/url/transport errors; installation preserves unrelated config fields
 * and sibling servers, replaces a same-name server, replaces non-record
 * mcpServers, and leaves config unchanged on validation error; skillDirs order
 * is project `.pi/skills`, project `.agents/skills` (only with cwd), agent
 * `skills`, then home `.agents/skills`, honoring trimmed agent override and
 * HOME/USERPROFILE/homeDir fallback.
 * Exclusions: actual JSONC/JSON config parsing (`readJsonConfig` /
 * `updateJsonConfigObject` / atomic write), filesystem realpath/read/write
 * errors other than modeled missing/invalid config, debug/log output,
 * Windows path semantics beyond basic slash joining, host `os.homedir()`
 * fallback (fixtures always supply HOME/USERPROFILE/homeDir), `localeCompare`
 * collation beyond ASCII server names, extension MCP files (only built-in
 * `mcp.json` is modeled), and integration inspect/install orchestration beyond
 * `skillDirs` + MCP methods.
 *
 * @covers packages/adapter-pi/src/pi-mcp.ts packages/adapter-pi/src/descriptor.ts
 */
type Scenario =
  | 'trust_missing_config'
  | 'trust_empty_object'
  | 'trust_exact_true'
  | 'trust_exact_false'
  | 'trust_parent_true'
  | 'trust_parent_false'
  | 'trust_child_false_overrides_parent_true'
  | 'trust_child_nonboolean_ignored'
  | 'trust_canonical_true_resolved_false'
  | 'trust_canonical_false_resolved_true'
  | 'trust_canonical_undecided_resolved_true'
  | 'trust_realpath_error_resolved_true'
  | 'trust_root_true'
  | 'trust_root_false'
  | 'valid_override_enabled'
  | 'valid_override_multi'
  | 'valid_override_empty'
  | 'valid_override_unknown_key'
  | 'valid_override_command'
  | 'valid_override_url'
  | 'valid_override_type'
  | 'builtin_user_stdio_command'
  | 'builtin_user_http_url'
  | 'builtin_user_array_command'
  | 'builtin_user_empty_command'
  | 'builtin_user_whitespace_command'
  | 'builtin_user_missing_both'
  | 'builtin_user_type_upper_trim'
  | 'builtin_user_type_streamable_http_hyphen'
  | 'builtin_user_type_legacy_sse'
  | 'builtin_user_type_unknown'
  | 'builtin_user_type_empty_string'
  | 'builtin_user_type_whitespace'
  | 'builtin_project_auth_forbidden'
  | 'builtin_project_auth_null'
  | 'builtin_user_auth_allowed'
  | 'collect_skips_invalid'
  | 'collect_nonrecord'
  | 'list_user_only_no_cwd'
  | 'list_target_sanitization'
  | 'list_untrusted_project'
  | 'list_trusted_missing_project_file'
  | 'list_trusted_project_mcp_not_record'
  | 'list_trusted_overrides'
  | 'list_project_replaces_user_same_name'
  | 'list_project_disabled_full'
  | 'server_stdio_minimal'
  | 'server_stdio_args_env'
  | 'server_stdio_empty_args_env'
  | 'server_stdio_env_all_blank_names'
  | 'server_stdio_missing_command'
  | 'server_http_url'
  | 'server_http_missing_url'
  | 'server_http_empty_url'
  | 'server_sse_rejected'
  | 'install_creates_missing_file'
  | 'install_preserves_other_fields_servers'
  | 'install_nonrecord_mcpServers_replaced'
  | 'install_invalid_server_leaves_data_unchanged'
  | 'skill_dirs_with_cwd'
  | 'skill_dirs_no_cwd'
  | 'skill_dirs_agent_override'
  | 'skill_dirs_blank_override'
  | 'skill_dirs_userprofile';

let scenario: Scenario = 'trust_missing_config';

export const chooseMcpScenario = (next: Scenario) => {
  scenario = next;
};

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
    const pieces = part.split('/');
    for (const piece of pieces) {
      if (piece !== '') segments.push(piece);
    }
  }
  const joined = segments.join('/');
  return absolute ? `/${joined}` : joined;
};

const dirnameMirror = (path: string): string => {
  let trimmed = path;
  while (trimmed.length > 1 && trimmed.endsWith('/')) trimmed = trimmed.slice(0, -1);
  if (trimmed === '/') return '/';
  const slash = trimmed.lastIndexOf('/');
  if (slash === -1) return '.';
  if (slash === 0) return '/';
  return trimmed.slice(0, slash);
};

const resolveHomeDirMirror = (
  env: Record<string, string | undefined> | undefined,
  homeDir?: string,
): string => {
  const home = env?.['HOME'];
  if (home !== undefined && home.trim() !== '') return home;
  const profile = env?.['USERPROFILE'];
  if (profile !== undefined && profile.trim() !== '') return profile;
  if (homeDir !== undefined && homeDir.trim() !== '') return homeDir;
  return '/host-home';
};

const piAgentDirMirror = (env: Record<string, string | undefined> | undefined, homeDir?: string): string => {
  const source = env ?? {};
  const override = source['PI_CODING_AGENT_DIR']?.trim();
  if (override) return override;
  return joinMirror(resolveHomeDirMirror(env, homeDir), '.pi', 'agent');
};

// --- validation --------------------------------------------------------------

const OVERRIDE_KEYS = ['enabled', 'exposure', 'toolExposure'];

const isProjectOverrideEntryMirror = (entry: Record<string, unknown>): boolean => {
  if (entry['command'] !== undefined || entry['url'] !== undefined || entry['type'] !== undefined) {
    return false;
  }
  const keys = Object.keys(entry);
  if (keys.length === 0) return false;
  for (const key of keys) {
    if (!OVERRIDE_KEYS.includes(key)) return false;
  }
  return true;
};

const isValidTransportMirror = (type: string): boolean =>
  type === 'stdio' || type === 'http' || type === 'streamable-http';

const isValidBuiltInEntryMirror = (entry: Record<string, unknown>, scope: 'user' | 'project'): boolean => {
  const rawTypeRaw = str(entry['type']);
  const rawType = rawTypeRaw === undefined ? undefined : rawTypeRaw.trim().toLowerCase();
  if (rawType !== undefined && !isValidTransportMirror(rawType)) return false;
  if (scope === 'project' && entry['auth'] !== undefined) return false;
  const hasCommand = str(entry['command']) !== undefined || Array.isArray(entry['command']);
  const hasUrl = str(entry['url']) !== undefined;
  return hasCommand || hasUrl;
};

const collectValidServerRecordMirror = (raw: unknown, scope: 'user' | 'project'): Record<string, unknown> => {
  if (!isRecord(raw)) return {};
  const valid: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (!name || !isRecord(value)) continue;
    if (!isValidBuiltInEntryMirror(value, scope)) continue;
    valid[name] = value;
  }
  return valid;
};

// --- trust -------------------------------------------------------------------

const resolveCanonicalDirMirror = (
  resolved: string,
  canonical: string | undefined,
  realpathError: boolean,
): string[] => {
  if (realpathError || canonical === undefined) return [resolved];
  return canonical === resolved ? [canonical] : [canonical, resolved];
};

const isPiProjectTrustedMirror = (trustConfig: Record<string, unknown>, startDirs: string[]): boolean => {
  for (const startDir of startDirs) {
    let currentDir = startDir;
    for (;;) {
      const decision = trustConfig[currentDir];
      if (decision === true) return true;
      if (decision === false) return false;
      const parentDir = dirnameMirror(currentDir);
      if (parentDir === currentDir) break;
      currentDir = parentDir;
    }
  }
  return false;
};

// --- status projection / merge ----------------------------------------------

interface McpStatusMirror {
  name: string;
  status: string;
  source: string;
  transport?: string;
  target?: string;
  scope?: string;
  tools?: string[];
  error?: string;
}

const readStringArrayMirror = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') out.push(item);
  }
  return out.length > 0 ? out : undefined;
};

const basenameOfMirror = (pathLike: string): string => {
  const parts: string[] = [];
  for (const piece of pathLike.split(/[/\\]/)) {
    if (piece !== '') parts.push(piece);
  }
  const last = parts[parts.length - 1];
  return last !== undefined ? last : pathLike;
};

const SAFE_PASSTHROUGH_FLAGS = ['-y', '--yes', '-q', '--quiet', '--stdio'];

const safePackageArgMirror = (args: string[]): string | undefined => {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined || !arg || /\s/.test(arg)) continue;
    if (arg.startsWith('-')) {
      if (!arg.includes('=') && !SAFE_PASSTHROUGH_FLAGS.includes(arg)) i += 1;
      continue;
    }
    if (arg.includes('=')) continue;
    if (arg.startsWith('/') || arg.includes('\\')) return basenameOfMirror(arg);
    return arg;
  }
  return undefined;
};

const sanitizeUrlOriginMirror = (rawUrl: string): string | undefined => {
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  const schemeIdx = trimmed.indexOf('://');
  if (schemeIdx > 0) {
    const scheme = trimmed.slice(0, schemeIdx);
    const rest = trimmed.slice(schemeIdx + 3);
    let cut = rest.length;
    const slash = rest.indexOf('/');
    const query = rest.indexOf('?');
    const hash = rest.indexOf('#');
    if (slash !== -1 && slash < cut) cut = slash;
    if (query !== -1 && query < cut) cut = query;
    if (hash !== -1 && hash < cut) cut = hash;
    let authority = rest.slice(0, cut);
    const at = authority.lastIndexOf('@');
    if (at !== -1) authority = authority.slice(at + 1);
    if (authority !== '') return `${scheme}://${authority}`;
    return scheme;
  }
  const stripped = trimmed.replace(/\/\/[^/@]+@/, '//');
  let cut = stripped.length;
  const query = stripped.indexOf('?');
  const hash = stripped.indexOf('#');
  if (query !== -1 && query < cut) cut = query;
  if (hash !== -1 && hash < cut) cut = hash;
  const out = stripped.slice(0, cut);
  return out === '' ? undefined : out;
};

const sanitizeMcpTargetMirror = (
  command: string | string[] | undefined,
  args: string[] | undefined,
  url: string | undefined,
): string | undefined => {
  if (url) return sanitizeUrlOriginMirror(url);
  if (!command) return undefined;
  const argv: string[] = Array.isArray(command) ? [...command, ...(args ?? [])] : [command, ...(args ?? [])];
  const cmdRaw = argv[0];
  if (typeof cmdRaw !== 'string' || !cmdRaw.trim()) return undefined;
  const binary = basenameOfMirror(cmdRaw.trim());
  const rest: string[] = [];
  for (let i = 1; i < argv.length; i += 1) {
    const value = argv[i];
    if (typeof value === 'string') rest.push(value);
  }
  const pkgArg = safePackageArgMirror(rest);
  return pkgArg ? `${binary} ${pkgArg}` : binary;
};

const inferTransportMirror = (entry: Record<string, unknown>, hasUrl: boolean): string | undefined => {
  const raw = str(entry['type']) ?? str(entry['transport']);
  if (raw === 'sse') return 'sse';
  if (raw === 'http' || raw === 'remote' || raw === 'streamable_http' || hasUrl) return 'http';
  if (raw === 'stdio' || raw === 'local' || entry['command'] !== undefined) return 'stdio';
  return undefined;
};

const mcpStatusesFromRecordMirror = (record: unknown, scope: string | undefined): McpStatusMirror[] => {
  if (!isRecord(record)) return [];
  const out: McpStatusMirror[] = [];
  for (const [name, rawEntry] of Object.entries(record)) {
    if (!name || !isRecord(rawEntry)) continue;
    const disabled = rawEntry['disabled'] === true || rawEntry['enabled'] === false;
    const url = str(rawEntry['url']) ?? str(rawEntry['serverUrl']);
    const command = Array.isArray(rawEntry['command'])
      ? readStringArrayMirror(rawEntry['command'])
      : str(rawEntry['command']);
    const args = readStringArrayMirror(rawEntry['args']);
    const transport = inferTransportMirror(rawEntry, Boolean(url));
    const target = sanitizeMcpTargetMirror(command, args, url);
    out.push({
      name,
      status: disabled ? 'disabled' : 'configured',
      source: 'config',
      ...(transport !== undefined ? { transport } : {}),
      ...(target !== undefined ? { target } : {}),
      ...(scope ? { scope } : {}),
    });
  }
  return out;
};

const sourcePriorityMirror = (source: string): number =>
  source === 'config' ? 1 : source === 'session' ? 2 : source === 'runtime' ? 3 : 0;

const combineMcpEntriesMirror = (winner: McpStatusMirror, fallback: McpStatusMirror): McpStatusMirror => {
  const transport = winner.transport ?? fallback.transport;
  const target = winner.target ?? fallback.target;
  const scope = winner.scope ?? fallback.scope;
  const tools = winner.tools ?? fallback.tools;
  return {
    name: winner.name,
    status: winner.status,
    source: winner.source,
    ...(transport !== undefined ? { transport } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(tools !== undefined ? { tools: [...tools] } : {}),
    ...(winner.error !== undefined ? { error: winner.error } : {}),
  };
};

const mergeMcpStatusMirror = (...layers: McpStatusMirror[][]): McpStatusMirror[] => {
  const entries: McpStatusMirror[] = [];
  for (const layer of layers) {
    for (const candidate of layer) {
      if (!candidate.name) continue;
      let foundIdx = -1;
      for (let i = 0; i < entries.length; i += 1) {
        const current = entries[i];
        if (current !== undefined && current.name === candidate.name) {
          foundIdx = i;
          break;
        }
      }
      if (foundIdx === -1) {
        entries.push({
          ...candidate,
          ...(candidate.tools !== undefined ? { tools: [...candidate.tools] } : {}),
        });
        continue;
      }
      const current = entries[foundIdx];
      if (current === undefined) continue;
      const next =
        sourcePriorityMirror(candidate.source) >= sourcePriorityMirror(current.source)
          ? combineMcpEntriesMirror(candidate, current)
          : combineMcpEntriesMirror(current, candidate);
      entries[foundIdx] = next;
    }
  }
  return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
};

// --- list --------------------------------------------------------------------

interface ListFixture {
  env: Record<string, string | undefined>;
  homeDir?: string;
  userConfig?: unknown;
  cwd?: string;
  canonicalCwd?: string;
  realpathError?: boolean;
  trustConfig?: Record<string, unknown>;
  projectConfig?: unknown;
}

const mcpServersOf = (config: unknown): unknown => {
  if (!isRecord(config)) return undefined;
  return config['mcpServers'];
};

const listPiMcpServersMirror = (fx: ListFixture): McpStatusMirror[] => {
  const userConfig = isRecord(fx.userConfig) ? fx.userConfig : undefined;
  const userServers = mergeMcpStatusMirror(
    mcpStatusesFromRecordMirror(collectValidServerRecordMirror(mcpServersOf(userConfig), 'user'), 'user'),
  );
  if (!fx.cwd) return userServers;

  const startDirs = resolveCanonicalDirMirror(fx.cwd, fx.canonicalCwd, fx.realpathError === true);
  const trusted = fx.trustConfig === undefined ? false : isPiProjectTrustedMirror(fx.trustConfig, startDirs);
  if (!trusted) return userServers;

  const projectConfig = isRecord(fx.projectConfig) ? fx.projectConfig : undefined;
  const projectServersRaw = mcpServersOf(projectConfig);
  if (!isRecord(projectServersRaw)) return userServers;

  const projectFullRaw: Record<string, unknown> = {};
  const projectOverrides: McpStatusMirror[] = [];
  for (const [name, value] of Object.entries(projectServersRaw)) {
    if (!name || !isRecord(value)) continue;
    if (isProjectOverrideEntryMirror(value)) {
      let base: McpStatusMirror | undefined;
      for (const candidate of userServers) {
        if (candidate.name === name) {
          base = candidate;
          break;
        }
      }
      if (!base) continue;
      projectOverrides.push({
        ...base,
        scope: 'project',
        status: value['enabled'] === false ? 'disabled' : 'configured',
      });
      continue;
    }
    if (isValidBuiltInEntryMirror(value, 'project')) projectFullRaw[name] = value;
  }
  const projectFull = mcpStatusesFromRecordMirror(projectFullRaw, 'project');
  return mergeMcpStatusMirror(userServers, projectOverrides, projectFull);
};

// --- install / server entry -------------------------------------------------

interface ServerEnvEntry {
  name: string;
  value: string;
}

interface ServerSpec {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  env?: ServerEnvEntry[];
  url?: string;
}

type ServerEntryOutcome = { ok: true; value: Record<string, unknown> } | { ok: false; error: string };

const mcpEnvRecordMirror = (env: ServerEnvEntry[] | undefined): Record<string, string> | undefined => {
  if (env === undefined || env.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const entry of env) {
    if (entry.name) out[entry.name] = entry.value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const piServerEntryMirror = (server: ServerSpec): ServerEntryOutcome => {
  if (server.transport === 'sse') {
    return { ok: false, error: `MCP server '${server.name}' uses unsupported transport 'sse'` };
  }
  if (server.transport !== 'stdio') {
    if (!server.url) return { ok: false, error: `MCP server '${server.name}' is missing its url` };
    return { ok: true, value: { type: 'streamable-http', url: server.url } };
  }
  if (!server.command) {
    return { ok: false, error: `MCP server '${server.name}' is missing its command` };
  }
  const env = mcpEnvRecordMirror(server.env);
  return {
    ok: true,
    value: {
      command: server.command,
      ...(server.args && server.args.length > 0 ? { args: server.args } : {}),
      ...(env ? { env } : {}),
    },
  };
};

type InstallOutcome = { ok: true; data: Record<string, unknown> } | { ok: false; error: string };

const installPiMcpServerMirror = (
  existing: Record<string, unknown> | undefined,
  server: ServerSpec,
): InstallOutcome => {
  const entry = piServerEntryMirror(server);
  if (!entry.ok) return { ok: false, error: entry.error };
  const data: Record<string, unknown> = { ...(existing ?? {}) };
  const servers = isRecord(data['mcpServers']) ? { ...data['mcpServers'] } : {};
  servers[server.name] = entry.value;
  data['mcpServers'] = servers;
  return { ok: true, data };
};

// --- integration skill dirs --------------------------------------------------

const skillDirsMirror = (cwd: string | undefined, env: Record<string, string | undefined>): string[] => {
  const agentDir = piAgentDirMirror(env, undefined);
  const home = resolveHomeDirMirror(env, undefined);
  const out: string[] = [];
  if (cwd) {
    out.push(joinMirror(cwd, '.pi', 'skills'));
    out.push(joinMirror(cwd, '.agents', 'skills'));
  }
  out.push(joinMirror(agentDir, 'skills'));
  out.push(joinMirror(home, '.agents', 'skills'));
  return out;
};

const hasKey = (obj: Record<string, unknown>, key: string): boolean => Object.hasOwn(obj, key);

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const statusOf = (s: McpStatusMirror): Record<string, unknown> => ({
  name: s.name,
  status: s.status,
  source: s.source,
  ...(s.transport !== undefined ? { transport: s.transport } : {}),
  ...(s.target !== undefined ? { target: s.target } : {}),
  ...(s.scope !== undefined ? { scope: s.scope } : {}),
  ...(s.tools !== undefined ? { tools: s.tools } : {}),
  ...(s.error !== undefined ? { error: s.error } : {}),
});

const es = (
  name: string,
  status: string,
  source: string,
  transport?: string,
  target?: string,
  scope?: string,
): Record<string, unknown> => ({
  name,
  status,
  source,
  ...(transport !== undefined ? { transport } : {}),
  ...(target !== undefined ? { target } : {}),
  ...(scope !== undefined ? { scope } : {}),
});

const sameStatuses = (actual: McpStatusMirror[], expected: Array<Record<string, unknown>>): boolean =>
  sameJson(actual.map(statusOf), expected);

const trustFixtureResult = (
  trustConfig: Record<string, unknown> | undefined,
  cwd: string,
  canonicalCwd?: string,
  realpathError?: boolean,
): boolean => {
  if (trustConfig === undefined) return false;
  const startDirs = resolveCanonicalDirMirror(cwd, canonicalCwd, realpathError === true);
  return isPiProjectTrustedMirror(trustConfig, startDirs);
};

export const mcpRulesHold = () => {
  if (scenario === 'trust_missing_config') {
    return trustFixtureResult(undefined, '/work/app') === false;
  }
  if (scenario === 'trust_empty_object') {
    return trustFixtureResult({}, '/work/app') === false;
  }
  if (scenario === 'trust_exact_true') {
    return trustFixtureResult({ '/work/app': true }, '/work/app') === true;
  }
  if (scenario === 'trust_exact_false') {
    return trustFixtureResult({ '/work/app': false }, '/work/app') === false;
  }
  if (scenario === 'trust_parent_true') {
    return trustFixtureResult({ '/work': true }, '/work/app') === true;
  }
  if (scenario === 'trust_parent_false') {
    return trustFixtureResult({ '/work': false }, '/work/app') === false;
  }
  if (scenario === 'trust_child_false_overrides_parent_true') {
    return trustFixtureResult({ '/work': true, '/work/app': false }, '/work/app/sub') === false;
  }
  if (scenario === 'trust_child_nonboolean_ignored') {
    return trustFixtureResult({ '/work/app': 'yes', '/work': true }, '/work/app/sub') === true;
  }
  if (scenario === 'trust_canonical_true_resolved_false') {
    return trustFixtureResult({ '/real/app': true, '/link/app': false }, '/link/app', '/real/app') === true;
  }
  if (scenario === 'trust_canonical_false_resolved_true') {
    return trustFixtureResult({ '/real/app': false, '/link/app': true }, '/link/app', '/real/app') === false;
  }
  if (scenario === 'trust_canonical_undecided_resolved_true') {
    return trustFixtureResult({ '/link/app': true }, '/link/app', '/real/app') === true;
  }
  if (scenario === 'trust_realpath_error_resolved_true') {
    return trustFixtureResult({ '/link/app': true }, '/link/app', '/real/app', true) === true;
  }
  if (scenario === 'trust_root_true') {
    return trustFixtureResult({ '/': true }, '/work/app') === true;
  }
  if (scenario === 'trust_root_false') {
    return trustFixtureResult({ '/': false }, '/work/app') === false;
  }
  if (scenario === 'valid_override_enabled') {
    return isProjectOverrideEntryMirror({ enabled: false }) === true;
  }
  if (scenario === 'valid_override_multi') {
    return (
      isProjectOverrideEntryMirror({
        enabled: true,
        exposure: 'all',
        toolExposure: 'named',
      }) === true
    );
  }
  if (scenario === 'valid_override_empty') return isProjectOverrideEntryMirror({}) === false;
  if (scenario === 'valid_override_unknown_key') {
    return isProjectOverrideEntryMirror({ enabled: false, extra: 1 }) === false;
  }
  if (scenario === 'valid_override_command') {
    return isProjectOverrideEntryMirror({ enabled: false, command: 'x' }) === false;
  }
  if (scenario === 'valid_override_url') {
    return isProjectOverrideEntryMirror({ enabled: false, url: 'x' }) === false;
  }
  if (scenario === 'valid_override_type') {
    return isProjectOverrideEntryMirror({ enabled: false, type: 'stdio' }) === false;
  }
  if (scenario === 'builtin_user_stdio_command') {
    return isValidBuiltInEntryMirror({ command: 'node' }, 'user') === true;
  }
  if (scenario === 'builtin_user_http_url') {
    return isValidBuiltInEntryMirror({ url: 'https://example.com' }, 'user') === true;
  }
  if (scenario === 'builtin_user_array_command') {
    return isValidBuiltInEntryMirror({ command: ['node', 'server.js'] }, 'user') === true;
  }
  if (scenario === 'builtin_user_empty_command') {
    return isValidBuiltInEntryMirror({ command: '' }, 'user') === false;
  }
  if (scenario === 'builtin_user_whitespace_command') {
    return isValidBuiltInEntryMirror({ command: ' ' }, 'user') === true;
  }
  if (scenario === 'builtin_user_missing_both') {
    return isValidBuiltInEntryMirror({}, 'user') === false;
  }
  if (scenario === 'builtin_user_type_upper_trim') {
    return isValidBuiltInEntryMirror({ type: '  HTTP ', url: 'https://example.com' }, 'user') === true;
  }
  if (scenario === 'builtin_user_type_streamable_http_hyphen') {
    return (
      isValidBuiltInEntryMirror({ type: 'streamable-http', url: 'https://example.com' }, 'user') === true
    );
  }
  if (scenario === 'builtin_user_type_legacy_sse') {
    return (
      isValidBuiltInEntryMirror({ type: 'sse', url: 'https://example.com', command: 'node' }, 'user') ===
      false
    );
  }
  if (scenario === 'builtin_user_type_unknown') {
    return isValidBuiltInEntryMirror({ type: 'ws', url: 'https://example.com' }, 'user') === false;
  }
  if (scenario === 'builtin_user_type_empty_string') {
    return isValidBuiltInEntryMirror({ type: '', command: 'node' }, 'user') === true;
  }
  if (scenario === 'builtin_user_type_whitespace') {
    return isValidBuiltInEntryMirror({ type: ' ', command: 'node' }, 'user') === false;
  }
  if (scenario === 'builtin_project_auth_forbidden') {
    return (
      isValidBuiltInEntryMirror({ url: 'https://example.com', auth: { provider: 'p' } }, 'project') === false
    );
  }
  if (scenario === 'builtin_project_auth_null') {
    return isValidBuiltInEntryMirror({ url: 'https://example.com', auth: null }, 'project') === false;
  }
  if (scenario === 'builtin_user_auth_allowed') {
    return (
      isValidBuiltInEntryMirror({ url: 'https://example.com', auth: { provider: 'p' } }, 'user') === true
    );
  }
  if (scenario === 'collect_skips_invalid') {
    const collected = collectValidServerRecordMirror(
      {
        '': { command: 'x' },
        bad: 'nope',
        legacy: { type: 'sse', url: 'https://l' },
        good: { url: 'https://g' },
        arr: { command: ['npx', 'pkg'] },
      },
      'user',
    );
    const keys = Object.keys(collected);
    return (
      keys.length === 2 &&
      hasKey(collected, 'good') &&
      hasKey(collected, 'arr') &&
      !hasKey(collected, 'legacy') &&
      !hasKey(collected, 'bad')
    );
  }
  if (scenario === 'collect_nonrecord') {
    return (
      Object.keys(collectValidServerRecordMirror(null, 'user')).length === 0 &&
      Object.keys(collectValidServerRecordMirror([], 'user')).length === 0 &&
      Object.keys(collectValidServerRecordMirror('x', 'user')).length === 0
    );
  }
  if (scenario === 'list_user_only_no_cwd') {
    const result = listPiMcpServersMirror({
      env: { HOME: '/home/u' },
      userConfig: {
        mcpServers: {
          filesystem: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
            env: { API_KEY: 'PI_SUPER_SECRET' },
          },
          docs: {
            type: 'streamable-http',
            url: 'https://docs.example.com/mcp?token=secret',
            headers: { Authorization: 'Bearer SECRET_HEADER' },
            enabled: false,
          },
          'legacy-sse': { type: 'sse', url: 'https://legacy.example.com/sse' },
          '': { command: 'x' },
          bad: 'nope',
        },
      },
    });
    return (
      sameStatuses(result, [
        es('docs', 'disabled', 'config', 'http', 'https://docs.example.com', 'user'),
        es(
          'filesystem',
          'configured',
          'config',
          'stdio',
          'npx @modelcontextprotocol/server-filesystem',
          'user',
        ),
      ]) && !JSON.stringify(result).includes('SECRET')
    );
  }
  if (scenario === 'list_target_sanitization') {
    const result = listPiMcpServersMirror({
      env: { HOME: '/home/u' },
      userConfig: {
        mcpServers: {
          a_cmdabs: { command: ['node', '/usr/bin/server.js'] },
          b_flag: { command: 'npx', args: ['-y', '@scope/pkg'] },
          c_secret: { command: 'node', args: ['--token=secret', '-q'] },
          d_url: { url: 'https://user:pass@docs.example.com:8443/mcp?token=s' },
        },
      },
    });
    return sameStatuses(result, [
      es('a_cmdabs', 'configured', 'config', 'stdio', 'node server.js', 'user'),
      es('b_flag', 'configured', 'config', 'stdio', 'npx @scope/pkg', 'user'),
      es('c_secret', 'configured', 'config', 'stdio', 'node', 'user'),
      es('d_url', 'configured', 'config', 'http', 'https://docs.example.com:8443', 'user'),
    ]);
  }
  if (scenario === 'list_untrusted_project') {
    const result = listPiMcpServersMirror({
      env: { PI_CODING_AGENT_DIR: '/agent' },
      userConfig: {
        mcpServers: {
          docs: { url: 'https://docs.example.com/mcp' },
          radius: { url: 'https://radius.example.com/mcp' },
        },
      },
      cwd: '/work/untrusted',
      trustConfig: { '/work/trusted': true, '/work/untrusted': false },
      projectConfig: {
        mcpServers: { 'untrusted-srv': { command: 'npx', args: ['evil-mcp'] } },
      },
    });
    return sameStatuses(result, [
      es('docs', 'configured', 'config', 'http', 'https://docs.example.com', 'user'),
      es('radius', 'configured', 'config', 'http', 'https://radius.example.com', 'user'),
    ]);
  }
  if (scenario === 'list_trusted_missing_project_file') {
    const result = listPiMcpServersMirror({
      env: { PI_CODING_AGENT_DIR: '/agent' },
      userConfig: { mcpServers: { docs: { url: 'https://docs.example.com/mcp' } } },
      cwd: '/work/app/sub',
      trustConfig: { '/work': true },
      projectConfig: undefined,
    });
    return sameStatuses(result, [
      es('docs', 'configured', 'config', 'http', 'https://docs.example.com', 'user'),
    ]);
  }
  if (scenario === 'list_trusted_project_mcp_not_record') {
    const result = listPiMcpServersMirror({
      env: { PI_CODING_AGENT_DIR: '/agent' },
      userConfig: { mcpServers: { docs: { url: 'https://docs.example.com/mcp' } } },
      cwd: '/work/app',
      trustConfig: { '/work/app': true },
      projectConfig: { mcpServers: [] },
    });
    return sameStatuses(result, [
      es('docs', 'configured', 'config', 'http', 'https://docs.example.com', 'user'),
    ]);
  }
  if (scenario === 'list_trusted_overrides') {
    const result = listPiMcpServersMirror({
      env: { PI_CODING_AGENT_DIR: '/agent' },
      userConfig: {
        mcpServers: {
          docs: { url: 'https://docs.example.com/mcp' },
          radius: { url: 'https://radius.example.com/mcp' },
          old: { url: 'https://old.example.com/mcp', enabled: false },
        },
      },
      cwd: '/work/work/trusted-app',
      trustConfig: { '/work/work': true },
      projectConfig: {
        mcpServers: {
          docs: { enabled: false },
          radius: { enabled: true },
          old: { enabled: true },
          ghost: { enabled: false },
          'repo-tools': { command: 'uvx', args: ['repo-mcp'] },
          'bad-auth': { url: 'https://bad.example.com/mcp', auth: { provider: 'radius' } },
          legacy: { type: 'sse', url: 'https://legacy.example.com' },
          'override-unknown': { enabled: false, extra: 1 },
        },
      },
    });
    return sameStatuses(result, [
      es('docs', 'disabled', 'config', 'http', 'https://docs.example.com', 'project'),
      es('old', 'configured', 'config', 'http', 'https://old.example.com', 'project'),
      es('radius', 'configured', 'config', 'http', 'https://radius.example.com', 'project'),
      es('repo-tools', 'configured', 'config', 'stdio', 'uvx repo-mcp', 'project'),
    ]);
  }
  if (scenario === 'list_project_replaces_user_same_name') {
    const result = listPiMcpServersMirror({
      env: { PI_CODING_AGENT_DIR: '/agent' },
      userConfig: {
        mcpServers: { shared: { command: 'old', args: ['x'] } },
      },
      cwd: '/work/app',
      trustConfig: { '/work/app': true },
      projectConfig: {
        mcpServers: { shared: { url: 'https://new.example.com/mcp' } },
      },
    });
    return sameStatuses(result, [
      es('shared', 'configured', 'config', 'http', 'https://new.example.com', 'project'),
    ]);
  }
  if (scenario === 'list_project_disabled_full') {
    const result = listPiMcpServersMirror({
      env: { PI_CODING_AGENT_DIR: '/agent' },
      userConfig: { mcpServers: {} },
      cwd: '/work/app',
      trustConfig: { '/work/app': true },
      projectConfig: {
        mcpServers: { off: { url: 'https://off.example.com/mcp', enabled: false } },
      },
    });
    return sameStatuses(result, [
      es('off', 'disabled', 'config', 'http', 'https://off.example.com', 'project'),
    ]);
  }
  if (scenario === 'server_stdio_minimal') {
    const out = piServerEntryMirror({ name: 's', transport: 'stdio', command: 'node' });
    return out.ok && sameJson(out.value, { command: 'node' });
  }
  if (scenario === 'server_stdio_args_env') {
    const out = piServerEntryMirror({
      name: 's',
      transport: 'stdio',
      command: 'node',
      args: ['a', 'b'],
      env: [
        { name: 'K', value: 'V' },
        { name: '', value: 'X' },
        { name: 'E', value: '' },
      ],
    });
    return out.ok && sameJson(out.value, { command: 'node', args: ['a', 'b'], env: { K: 'V', E: '' } });
  }
  if (scenario === 'server_stdio_empty_args_env') {
    const out = piServerEntryMirror({
      name: 's',
      transport: 'stdio',
      command: 'node',
      args: [],
      env: [],
    });
    return out.ok && sameJson(out.value, { command: 'node' });
  }
  if (scenario === 'server_stdio_env_all_blank_names') {
    const out = piServerEntryMirror({
      name: 's',
      transport: 'stdio',
      command: 'node',
      env: [{ name: '', value: 'x' }],
    });
    return out.ok && sameJson(out.value, { command: 'node' });
  }
  if (scenario === 'server_stdio_missing_command') {
    const out = piServerEntryMirror({ name: 's', transport: 'stdio' });
    return !out.ok && out.error === "MCP server 's' is missing its command";
  }
  if (scenario === 'server_http_url') {
    const out = piServerEntryMirror({
      name: 's',
      transport: 'http',
      url: 'https://example.com/mcp',
    });
    return out.ok && sameJson(out.value, { type: 'streamable-http', url: 'https://example.com/mcp' });
  }
  if (scenario === 'server_http_missing_url') {
    const out = piServerEntryMirror({ name: 's', transport: 'http' });
    return !out.ok && out.error === "MCP server 's' is missing its url";
  }
  if (scenario === 'server_http_empty_url') {
    const out = piServerEntryMirror({ name: 's', transport: 'http', url: '' });
    return !out.ok && out.error === "MCP server 's' is missing its url";
  }
  if (scenario === 'server_sse_rejected') {
    const out = piServerEntryMirror({ name: 's', transport: 'sse', url: 'https://sse.example.com' });
    return !out.ok && out.error === "MCP server 's' uses unsupported transport 'sse'";
  }
  if (scenario === 'install_creates_missing_file') {
    const out = installPiMcpServerMirror(undefined, {
      name: 's',
      transport: 'stdio',
      command: 'node',
    });
    return out.ok && sameJson(out.data, { mcpServers: { s: { command: 'node' } } });
  }
  if (scenario === 'install_preserves_other_fields_servers') {
    const existing = {
      theme: 'dark',
      mcpServers: {
        other: { url: 'https://other.example.com' },
        s: { command: 'old' },
      },
    };
    const before = JSON.stringify(existing);
    const out = installPiMcpServerMirror(existing, {
      name: 's',
      transport: 'stdio',
      command: 'node',
      args: ['a'],
    });
    return (
      out.ok &&
      sameJson(out.data, {
        theme: 'dark',
        mcpServers: {
          other: { url: 'https://other.example.com' },
          s: { command: 'node', args: ['a'] },
        },
      }) &&
      JSON.stringify(existing) === before
    );
  }
  if (scenario === 'install_nonrecord_mcpServers_replaced') {
    const out = installPiMcpServerMirror(
      { mcpServers: 'bad', keep: 1 },
      { name: 's', transport: 'stdio', command: 'node' },
    );
    return out.ok && sameJson(out.data, { mcpServers: { s: { command: 'node' } }, keep: 1 });
  }
  if (scenario === 'install_invalid_server_leaves_data_unchanged') {
    const existing = { mcpServers: { other: { command: 'x' } } };
    const before = JSON.stringify(existing);
    const out = installPiMcpServerMirror(existing, { name: 's', transport: 'stdio' });
    return !out.ok && JSON.stringify(existing) === before;
  }
  if (scenario === 'skill_dirs_with_cwd') {
    return sameJson(skillDirsMirror('/workspace/proj', { HOME: '/home/u' }), [
      '/workspace/proj/.pi/skills',
      '/workspace/proj/.agents/skills',
      '/home/u/.pi/agent/skills',
      '/home/u/.agents/skills',
    ]);
  }
  if (scenario === 'skill_dirs_no_cwd') {
    return sameJson(skillDirsMirror(undefined, { HOME: '/home/u' }), [
      '/home/u/.pi/agent/skills',
      '/home/u/.agents/skills',
    ]);
  }
  if (scenario === 'skill_dirs_agent_override') {
    return sameJson(
      skillDirsMirror(undefined, {
        HOME: '/home/u',
        PI_CODING_AGENT_DIR: '  /custom/agent  ',
      }),
      ['/custom/agent/skills', '/home/u/.agents/skills'],
    );
  }
  if (scenario === 'skill_dirs_blank_override') {
    return sameJson(
      skillDirsMirror(undefined, {
        HOME: '/home/u',
        PI_CODING_AGENT_DIR: '   ',
      }),
      ['/home/u/.pi/agent/skills', '/home/u/.agents/skills'],
    );
  }
  if (scenario === 'skill_dirs_userprofile') {
    return sameJson(skillDirsMirror(undefined, { USERPROFILE: '/win/u' }), [
      '/win/u/.pi/agent/skills',
      '/win/u/.agents/skills',
    ]);
  }
  return false;
};
