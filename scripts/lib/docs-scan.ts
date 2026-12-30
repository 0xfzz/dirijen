/**
 * Pure documentation scanners for guard checks.
 *
 * Rules:
 *   - doc-link: relative Markdown links/images resolve to existing paths.
 *   - doc-script: documented `bun run <script>` / `--cwd` commands exist in the
 *     target package or root manifest (placeholders are ignored).
 *   - state-root: docs keep global config/state under `<home>/.dirijen`
 *     (`STATE_DIR_NAME`) and working-directory artifacts under `<cwd>/.ansambel`
 *     (`WORKSPACE_DIR_NAME`); explicit legacy/migration discussion is allowed.
 *   - api-export: explicit export tables and `exported from` / `re-exports ...`
 *     claims name symbols exported by the target package/subpath or source file.
 *   - test-count: hardcoded numeric test-count claims are flagged unless marked
 *     with `<!-- docs-check: allow-test-count -->` on the line or previous line.
 *   - formal-count: the model totals and catalog in `FORMAL.md` match the models
 *     on disk (see `formal-catalog.ts`).
 */

import { posix } from 'node:path';
import { scanExportClaims } from './doc-claims.ts';
import { docPackageDir, type ExportScanContext, normalizeDocPath } from './doc-exports.ts';

export type DocsRule =
  | 'doc-link'
  | 'doc-script'
  | 'state-root'
  | 'api-export'
  | 'test-count'
  | 'formal-count';

export interface DocsFinding {
  readonly rule: DocsRule;
  readonly file: string;
  readonly line: number;
  readonly detail: string;
}

export interface StateDirConstants {
  readonly canonical: string;
  readonly legacy: string;
}

export interface ScriptScanContext {
  readonly rootScripts: ReadonlySet<string>;
  readonly scriptsByDir: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface DocsScanContext {
  readonly exists: (repoRelativePath: string) => boolean;
  readonly scripts: ScriptScanContext;
  readonly stateDirs: StateDirConstants;
  readonly exports: ExportScanContext | null;
}

const TEST_COUNT_ALLOW_MARKER = '<!-- docs-check: allow-test-count -->';
const EXTERNAL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const PLACEHOLDER = /[<>*$}{[\]]/;

export function parseStateDirConstants(source: string): StateDirConstants | undefined {
  const canonical = /export\s+const\s+STATE_DIR_NAME\s*=\s*['"]([^'"]+)['"]/.exec(source)?.[1];
  const workspace =
    /export\s+const\s+WORKSPACE_DIR_NAME\s*=\s*['"]([^'"]+)['"]/.exec(source)?.[1] ??
    /export\s+const\s+LEGACY_STATE_DIR_NAME\s*=\s*['"]([^'"]+)['"]/.exec(source)?.[1];
  if (canonical === undefined || workspace === undefined || canonical === workspace) return undefined;
  return { canonical, legacy: workspace };
}

/* ---------- Markdown links ---------- */

function stripInlineCode(line: string): string {
  return line.replace(/(`+)[^`]*?\1/g, (match) => ' '.repeat(match.length));
}

function skipLinkTarget(target: string): boolean {
  return (
    target === '' ||
    target.startsWith('#') ||
    target.startsWith('//') ||
    target.startsWith('{{') ||
    target.includes('$') ||
    target.includes('<') ||
    target.includes('>') ||
    EXTERNAL_SCHEME.test(target)
  );
}

export function scanRelativeDocLinks(
  docPath: string,
  markdown: string,
  exists: (repoRelativePath: string) => boolean,
): DocsFinding[] {
  const findings: DocsFinding[] = [];
  const lines = markdown.split('\n');
  let fence: string | null = null;

  const checkTarget = (lineNumber: number, rawTarget: string): void => {
    let target = rawTarget.trim();
    if (target.startsWith('<')) {
      const end = target.indexOf('>');
      if (end !== -1) target = target.slice(1, end);
    }
    if (skipLinkTarget(target)) return;
    const hash = target.indexOf('#');
    if (hash !== -1) target = target.slice(0, hash);
    const query = target.indexOf('?');
    if (query !== -1) target = target.slice(0, query);
    if (target === '') return;
    try {
      target = decodeURIComponent(target);
    } catch {
      // Keep the raw target when percent-decoding fails.
    }
    const resolved = target.startsWith('/')
      ? normalizeDocPath(target.slice(1))
      : normalizeDocPath(posix.join(posix.dirname(docPath), target));
    if (resolved === '..' || resolved.startsWith('../')) {
      findings.push({
        rule: 'doc-link',
        file: docPath,
        line: lineNumber,
        detail: `relative link escapes repository: ${rawTarget.trim()}`,
      });
      return;
    }
    if (!exists(resolved)) {
      findings.push({
        rule: 'doc-link',
        file: docPath,
        line: lineNumber,
        detail: `missing relative link target: ${rawTarget.trim()}`,
      });
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]?.[0] ?? '`';
      if (fence === null) fence = marker;
      else if (line.trim().startsWith(fence.repeat(3))) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const masked = stripInlineCode(line);
    const reference = /^\s{0,3}\[[^\]]+\]:\s*(<[^>]+>|\S+)/.exec(masked);
    if (reference?.[1] !== undefined) checkTarget(index + 1, reference[1]);
    for (const match of masked.matchAll(/!?\[[^\]]*\]\(([^)\n]+)\)/g)) {
      const inside = match[1]?.trim() ?? '';
      const target = inside.startsWith('<')
        ? inside.slice(0, inside.indexOf('>') === -1 ? undefined : inside.indexOf('>') + 1)
        : (inside.split(/\s+/)[0] ?? '');
      if (target !== '') checkTarget(index + 1, target);
    }
  }
  return findings;
}

/* ---------- Documented package scripts ---------- */

function shellWords(input: string): string[] {
  const words: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let hadToken = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i] ?? '';
    if (quote !== null) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        i += 1;
        current += input[i] ?? '';
      } else current += ch;
      hadToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hadToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      i += 1;
      current += input[i] ?? '';
      hadToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hadToken) {
        words.push(current);
        current = '';
        hadToken = false;
      }
      continue;
    }
    current += ch;
    hadToken = true;
  }
  if (hadToken) words.push(current);
  return words;
}

function splitShellSegments(line: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? '';
    const next = line[i + 1] ?? '';
    if (quote !== null) {
      current += ch;
      if (ch === '\\' && quote === '"' && i + 1 < line.length) {
        i += 1;
        current += line[i] ?? '';
      } else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1] ?? ''))) break;
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|') || ch === ';') {
      segments.push(current);
      current = '';
      if (next === '&' || next === '|') i += 1;
      continue;
    }
    current += ch;
  }
  segments.push(current);
  return segments;
}

const BUN_VALUE_FLAGS = new Set([
  '--cwd',
  '-c',
  '--filter',
  '-F',
  '--env-file',
  '--preload',
  '-r',
  '--config',
  '--conditions',
  '--define',
  '--loader',
  '--tsconfig-override',
]);

interface BunInvocation {
  readonly script: string;
  readonly cwd: string | undefined;
}

function parseBunSegment(segment: string): BunInvocation[] {
  const results: BunInvocation[] = [];
  for (const match of segment.matchAll(/\bbun\b/g)) {
    const start = (match.index ?? 0) + match[0].length;
    const words = shellWords(segment.slice(start));
    let cwd: string | undefined;
    let index = 0;
    let runMode = false;
    while (index < words.length) {
      const word = words[index] ?? '';
      if (word === 'run') {
        runMode = true;
        index += 1;
        break;
      }
      if (word.startsWith('--cwd=')) {
        cwd = word.slice('--cwd='.length);
        index += 1;
        continue;
      }
      if (BUN_VALUE_FLAGS.has(word)) {
        if (word === '--cwd' || word === '-c') cwd = words[index + 1];
        index += 2;
        continue;
      }
      if (word.startsWith('-')) {
        index += 1;
        continue;
      }
      if (cwd !== undefined) {
        runMode = true;
        break;
      }
      break;
    }
    if (!runMode) continue;
    while (index < words.length) {
      const word = words[index] ?? '';
      if (word === '--') {
        index = words.length;
        break;
      }
      if (word.startsWith('--cwd=')) {
        cwd = word.slice('--cwd='.length);
        index += 1;
        continue;
      }
      if (BUN_VALUE_FLAGS.has(word)) {
        if (word === '--cwd' || word === '-c') cwd = words[index + 1];
        index += 2;
        continue;
      }
      if (word.startsWith('-')) {
        index += 1;
        continue;
      }
      const script = word;
      if (
        PLACEHOLDER.test(script) ||
        script === 'script' ||
        script === 'run' ||
        /^\.+$/.test(script) ||
        (cwd !== undefined && PLACEHOLDER.test(cwd))
      ) {
        break;
      }
      results.push({ script, cwd });
      break;
    }
  }
  return results;
}

function extractBunInvocations(text: string): BunInvocation[] {
  const invocations: BunInvocation[] = [];
  for (const segment of splitShellSegments(text)) {
    if (!/\bbun\b/.test(segment)) continue;
    invocations.push(...parseBunSegment(segment));
  }
  return invocations;
}

function resolveCwd(cwd: string, docDir: string | undefined, context: ScriptScanContext): string | undefined {
  const candidates: string[] = [];
  if (cwd.startsWith('.')) {
    candidates.push(normalizeDocPath(posix.join(docDir ?? '', cwd)));
  } else {
    const fromRoot = normalizeDocPath(cwd);
    candidates.push(fromRoot);
    if (docDir !== undefined) {
      const fromDoc = normalizeDocPath(posix.join(docDir, cwd));
      if (!candidates.includes(fromDoc)) candidates.push(fromDoc);
    }
  }
  return candidates.find((candidate) => context.scriptsByDir.has(candidate)) ?? candidates[0];
}

export function scanDocumentedScripts(
  docPath: string,
  markdown: string,
  context: ScriptScanContext,
): DocsFinding[] {
  const findings: DocsFinding[] = [];
  const docDir = docPackageDir(docPath);
  const resolvedDocDir = docDir !== undefined && context.scriptsByDir.has(docDir) ? docDir : undefined;
  const lines = markdown.split('\n');
  let fence: { marker: string; mode: 'shell' | 'inline' | 'skip' } | null = null;

  const checkInvocation = (line: number, invocation: BunInvocation): void => {
    const { script, cwd } = invocation;
    if (cwd !== undefined) {
      const dir = resolveCwd(cwd, resolvedDocDir, context);
      if (dir === undefined || !context.scriptsByDir.has(dir)) {
        findings.push({
          rule: 'doc-script',
          file: docPath,
          line,
          detail: `unknown --cwd package directory "${cwd}" for script "${script}"`,
        });
        return;
      }
      if (!context.scriptsByDir.get(dir)?.has(script)) {
        findings.push({
          rule: 'doc-script',
          file: docPath,
          line,
          detail: `unknown script "${script}" in ${dir}/package.json (from --cwd ${cwd})`,
        });
      }
      return;
    }
    if (resolvedDocDir === undefined) {
      if (!context.rootScripts.has(script)) {
        findings.push({
          rule: 'doc-script',
          file: docPath,
          line,
          detail: `unknown root script "${script}"`,
        });
      }
      return;
    }
    if (context.scriptsByDir.get(resolvedDocDir)?.has(script)) return;
    if (context.rootScripts.has(script)) return;
    findings.push({
      rule: 'doc-script',
      file: docPath,
      line,
      detail: `unknown script "${script}" in ${resolvedDocDir}/package.json (or root package.json)`,
    });
  };

  const scanInline = (lineNumber: number, line: string): void => {
    for (const span of line.matchAll(/(`+)([^`]*?)\1/g)) {
      const content = span[2] ?? '';
      if (!/\bbun\b/.test(content)) continue;
      for (const invocation of extractBunInvocations(content)) checkInvocation(lineNumber, invocation);
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const fenceMatch = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
    if (fenceMatch !== null) {
      if (fence === null) {
        const info = (fenceMatch[2] ?? '').toLowerCase();
        const mode = ['bash', 'sh', 'shell', 'zsh', 'console', 'shellsession', 'fish'].includes(info)
          ? 'shell'
          : ['', 'text'].includes(info)
            ? 'inline'
            : 'skip';
        fence = { marker: fenceMatch[1]?.[0] ?? '`', mode };
      } else if (line.trim().startsWith(fence.marker.repeat(3))) {
        fence = null;
      }
      continue;
    }
    if (fence !== null) {
      if (fence.mode === 'skip') continue;
      if (fence.mode === 'inline') {
        scanInline(index + 1, line);
        continue;
      }
      for (const invocation of extractBunInvocations(line)) checkInvocation(index + 1, invocation);
      continue;
    }
    scanInline(index + 1, line);
  }

  let inFence = false;
  for (let index = 0; index < lines.length - 1; index += 1) {
    const headerLine = lines[index] ?? '';
    if (/^\s*(`{3,}|~{3,})/.test(headerLine)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const separatorLine = lines[index + 1] ?? '';
    if (!/^\s*\|/.test(headerLine) || !/^\s*\|[\s:|-]+\|\s*$/.test(separatorLine)) continue;
    const headers = headerLine
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.replace(/`/g, '').trim().toLowerCase());
    const scriptColumn = headers.findIndex((header) => /^scripts?$/.test(header));
    if (scriptColumn === -1) continue;
    let cursor = index + 2;
    while (cursor < lines.length && /^\s*\|/.test(lines[cursor] ?? '')) {
      const cells = (lines[cursor] ?? '').split('|').slice(1, -1);
      const cell = cells[scriptColumn]?.trim() ?? '';
      const script = /`([^`]+)`/.exec(cell)?.[1]?.trim() ?? /^[A-Za-z][A-Za-z0-9:_-]*$/.exec(cell)?.[1] ?? '';
      if (/^[A-Za-z][A-Za-z0-9:_-]*$/.test(script)) {
        if (resolvedDocDir === undefined) {
          if (!context.rootScripts.has(script)) {
            findings.push({
              rule: 'doc-script',
              file: docPath,
              line: cursor + 1,
              detail: `unknown root script "${script}" (from script table)`,
            });
          }
        } else if (!context.scriptsByDir.get(resolvedDocDir)?.has(script)) {
          findings.push({
            rule: 'doc-script',
            file: docPath,
            line: cursor + 1,
            detail: `unknown script "${script}" in ${resolvedDocDir}/package.json (from script table)`,
          });
        }
      }
      cursor += 1;
    }
    index = cursor - 1;
  }
  return findings;
}

/* ---------- State-root constants ---------- */

export function scanStateRootClaims(
  docPath: string,
  markdown: string,
  constants: StateDirConstants,
): DocsFinding[] {
  const findings: DocsFinding[] = [];
  const globalDir = constants.canonical;
  const workspaceDir = constants.legacy;
  if (globalDir === '' || workspaceDir === '') return findings;
  const legacyMarker =
    /legacy|read[- ]?only|alias|fallback|migration|migrated|deprecated|compat|sibling|previous|older|lookalike|suffix/i;
  const quotedGlobal = globalDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const quotedWorkspace = workspaceDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const globalRootPattern = new RegExp(`(?:~|<home>|\\$HOME)[\\\\/]${quotedWorkspace}(?![A-Za-z0-9_-])`);
  const workspaceMisusePattern = new RegExp(
    `(?:<cwd>|<repo(?:Root)?>|(?:^|[\\s(\`'"\\[])\\.)[\\\\/]${quotedGlobal}(?![A-Za-z0-9_-])`,
  );
  const lines = markdown.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const window = `${line}\n${lines[index + 1] ?? ''}`;
    if (legacyMarker.test(window)) continue;
    if (globalRootPattern.test(line)) {
      findings.push({
        rule: 'state-root',
        file: docPath,
        line: index + 1,
        detail: `global config/state must use "${globalDir}" (not "${workspaceDir}")`,
      });
    }
    if (workspaceMisusePattern.test(line)) {
      findings.push({
        rule: 'state-root',
        file: docPath,
        line: index + 1,
        detail: `working-directory artifacts must use "${workspaceDir}" (not "${globalDir}")`,
      });
    }
  }
  return findings;
}

/* ---------- Test-count claims ---------- */

const TEST_COUNT_PATTERNS = [
  /\b\d[\d,]*\s+(?:(?:offline|unit|integration|property|passing|fast-check|e2e|live)\s+)*(?:test\s+files?|test\s+cases?|tests?)\b/gi,
  /\btests?\s*\(\s*\d[\d,]*\s+(?:test\s+)?files?\b/gi,
];

export function scanTestCountClaims(docPath: string, markdown: string): DocsFinding[] {
  const findings: DocsFinding[] = [];
  const lines = markdown.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.includes(TEST_COUNT_ALLOW_MARKER)) continue;
    if (index > 0 && (lines[index - 1] ?? '').includes(TEST_COUNT_ALLOW_MARKER)) continue;
    for (const pattern of TEST_COUNT_PATTERNS) {
      pattern.lastIndex = 0;
      for (const match of line.matchAll(pattern)) {
        const matchIndex = match.index ?? 0;
        const prefix = line.slice(Math.max(0, matchIndex - 32), matchIndex);
        if (/(?:^|\s)--?[A-Za-z0-9:_-]+\s*$/.test(prefix)) continue;
        findings.push({
          rule: 'test-count',
          file: docPath,
          line: index + 1,
          detail: `hardcoded test count "${match[0]}"; remove the count or add ${TEST_COUNT_ALLOW_MARKER}`,
        });
      }
    }
  }
  return findings;
}

export function scanDocs(docs: Readonly<Record<string, string>>, context: DocsScanContext): DocsFinding[] {
  const findings: DocsFinding[] = [];
  for (const [docPath, markdown] of Object.entries(docs).sort(([a], [b]) => a.localeCompare(b))) {
    findings.push(...scanRelativeDocLinks(docPath, markdown, context.exists));
    findings.push(...scanDocumentedScripts(docPath, markdown, context.scripts));
    findings.push(...scanStateRootClaims(docPath, markdown, context.stateDirs));
    findings.push(...scanTestCountClaims(docPath, markdown));
    if (context.exports !== null) findings.push(...scanExportClaims(docPath, markdown, context.exports));
  }
  return findings.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.rule.localeCompare(b.rule) ||
      a.detail.localeCompare(b.detail),
  );
}
