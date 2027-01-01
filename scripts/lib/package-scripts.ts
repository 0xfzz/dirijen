/**
 * Shared package-script uniformity rules for workspace manifests.
 *
 * Workspace packages and plugins follow one shared script template:
 *   - every workspace declares `test` and `typecheck`;
 *   - `typecheck` runs `tsc -p .`;
 *   - `test` runs `bun test` (with optional `build` before dist-based tests;
 *     `typecheck` runs once at the workspace root during `bun run verify`);
 *   - every plugin declares `build` (`bun build.mjs`);
 *   - `packages/web` declares `build` and `start` for the host bundle/server;
 *   - the repo root declares `verify`, `check`, `typecheck`, `test`, `formal`,
 *     `lint`, and `format`.
 *
 * Extra scripts are allowed; uniformity only covers the shared contract.
 */

export type WorkspaceKind = 'package' | 'plugin';

export interface WorkspaceManifest {
  /** Repo-relative workspace directory, e.g. `packages/runtime` or `plugins/aquarium`. */
  readonly dir: string;
  readonly kind: WorkspaceKind;
  readonly name?: string;
  readonly scripts: Readonly<Record<string, unknown>>;
}

export interface RootManifest {
  readonly scripts: Readonly<Record<string, unknown>>;
}

export interface PackageScriptFinding {
  readonly file: string;
  readonly script: string;
  readonly detail: string;
}

export const ROOT_REQUIRED_SCRIPTS = [
  'verify',
  'check',
  'typecheck',
  'test',
  'formal',
  'lint',
  'format',
] as const;

const TYPECHECK_SCRIPT = 'tsc -p .';
const PLUGIN_BUILD_SCRIPT = 'bun build.mjs';
const WEB_BUILD_SCRIPT = 'bun build.mjs';
const WEB_START_SCRIPT = 'bun server.ts';

function normalizeCommand(script: unknown): string | undefined {
  if (typeof script !== 'string') return undefined;
  const trimmed = script.trim();
  return trimmed === '' ? undefined : trimmed.replace(/\s+/g, ' ');
}

function addMissingScript(findings: PackageScriptFinding[], file: string, script: string): void {
  findings.push({ file, script, detail: `missing required script "${script}"` });
}

function addInvalidScript(
  findings: PackageScriptFinding[],
  file: string,
  script: string,
  detail: string,
): void {
  findings.push({ file, script, detail });
}

function requireScript(
  findings: PackageScriptFinding[],
  file: string,
  scripts: Readonly<Record<string, unknown>>,
  script: string,
): string | undefined {
  const command = normalizeCommand(scripts[script]);
  if (command === undefined) {
    addMissingScript(findings, file, script);
    return undefined;
  }
  return command;
}

function requireExactCommand(
  findings: PackageScriptFinding[],
  file: string,
  script: string,
  command: string | undefined,
  expected: string,
): void {
  if (command === undefined) return;
  if (command !== expected) {
    addInvalidScript(findings, file, script, `expected "${expected}", found "${command}"`);
  }
}

function requiresBunTest(command: string): boolean {
  return /\bbun\s+test\b/.test(command);
}

function checkRootManifest(root: RootManifest): PackageScriptFinding[] {
  const findings: PackageScriptFinding[] = [];
  const file = 'package.json';
  const scripts = root.scripts;
  for (const script of ROOT_REQUIRED_SCRIPTS) requireScript(findings, file, scripts, script);

  const verify = normalizeCommand(scripts.verify);
  if (verify !== undefined) {
    for (const step of ['check', 'typecheck', 'test']) {
      if (!new RegExp(`\\bbun\\s+run\\s+${step}\\b`).test(verify)) {
        addInvalidScript(findings, file, 'verify', `must invoke "bun run ${step}"`);
      }
    }
  }

  const formal = normalizeCommand(scripts.formal);
  if (formal !== undefined && !/\bscripts\/run-formal\.ts\b/.test(formal)) {
    addInvalidScript(findings, file, 'formal', 'must run scripts/run-formal.ts');
  }

  const check = normalizeCommand(scripts.check);
  if (check !== undefined && !/\bscripts\/run-checks\.ts\b/.test(check)) {
    addInvalidScript(findings, file, 'check', 'must run scripts/run-checks.ts');
  }

  for (const script of ['typecheck', 'test'] as const) {
    const command = normalizeCommand(scripts[script]);
    if (command !== undefined && !/\bbun\s+/.test(command)) {
      addInvalidScript(findings, file, script, 'must invoke bun');
    }
  }

  return findings;
}

function checkWorkspaceManifest(workspace: WorkspaceManifest): PackageScriptFinding[] {
  const findings: PackageScriptFinding[] = [];
  const file = `${workspace.dir}/package.json`;
  const scripts = workspace.scripts;

  if (workspace.name === undefined || workspace.name.trim() === '') {
    findings.push({ file, script: '(manifest)', detail: 'missing package name' });
  }

  const typecheck = requireScript(findings, file, scripts, 'typecheck');
  requireExactCommand(findings, file, 'typecheck', typecheck, TYPECHECK_SCRIPT);

  const test = requireScript(findings, file, scripts, 'test');
  if (test !== undefined && !requiresBunTest(test)) {
    addInvalidScript(findings, file, 'test', 'must run "bun test"');
  }

  if (workspace.kind === 'plugin') {
    const build = requireScript(findings, file, scripts, 'build');
    requireExactCommand(findings, file, 'build', build, PLUGIN_BUILD_SCRIPT);
  }

  if (workspace.dir === 'packages/web') {
    const build = requireScript(findings, file, scripts, 'build');
    requireExactCommand(findings, file, 'build', build, WEB_BUILD_SCRIPT);
    const start = requireScript(findings, file, scripts, 'start');
    requireExactCommand(findings, file, 'start', start, WEB_START_SCRIPT);
  }

  return findings;
}

export function auditPackageScripts(
  root: RootManifest,
  workspaces: readonly WorkspaceManifest[],
): PackageScriptFinding[] {
  const findings: PackageScriptFinding[] = [];
  findings.push(...checkRootManifest(root));
  for (const workspace of workspaces) findings.push(...checkWorkspaceManifest(workspace));
  return findings.sort(
    (a, b) =>
      a.file.localeCompare(b.file) || a.script.localeCompare(b.script) || a.detail.localeCompare(b.detail),
  );
}
