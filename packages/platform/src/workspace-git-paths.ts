import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { FileSystem } from './fs.ts';
import type { GitRunner } from './git.ts';

export async function gitStdout(
  git: GitRunner,
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
  maxBytes: number,
): Promise<string> {
  const result = await git.exec(cwd, args, { timeoutMs, maxBytes });
  if (!result.ok) throw new Error(result.message);
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `git ${args[0] ?? ''} exited with status ${result.exitCode}`);
  }
  return result.stdout;
}

export function pathInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export interface CanonicalGitPathContext {
  fs: FileSystem;
  canonicalRoot: string;
}

async function missingGitPathContained(
  context: CanonicalGitPathContext,
  candidate: string,
): Promise<boolean> {
  // Tracked-but-deleted paths are useful in the picker. An existing path whose
  // canonical target cannot be resolved (including dangling links) is unsafe.
  const unresolved = await context.fs.lstat(candidate).catch(() => undefined);
  if (unresolved !== undefined) return false;
  // A missing leaf can still sit below a linked directory. Resolve the nearest
  // extant ancestor before accepting the lexical path.
  let ancestor = dirname(candidate);
  while (ancestor === context.canonicalRoot || pathInsideRoot(context.canonicalRoot, ancestor)) {
    const canonicalAncestor = await context.fs.realpath(ancestor).catch(() => undefined);
    if (canonicalAncestor !== undefined) {
      return (
        canonicalAncestor === context.canonicalRoot ||
        pathInsideRoot(context.canonicalRoot, canonicalAncestor)
      );
    }
    const dangling = await context.fs.lstat(ancestor).catch(() => undefined);
    if (dangling !== undefined || ancestor === context.canonicalRoot) break;
    ancestor = dirname(ancestor);
  }
  return false;
}

async function gitCandidateContained(context: CanonicalGitPathContext, candidate: string): Promise<boolean> {
  const canonicalCandidate = await context.fs.realpath(candidate).catch(() => undefined);
  if (canonicalCandidate !== undefined) return pathInsideRoot(context.canonicalRoot, canonicalCandidate);
  return missingGitPathContained(context, candidate);
}

export async function validateGitFile(
  context: CanonicalGitPathContext,
  raw: string,
): Promise<string | undefined> {
  const slashed = raw.replace(/\\/g, '/');
  // Git normally emits POSIX-relative names. Treat an injected runner as
  // untrusted too, including Windows drive paths consumed on another OS.
  if (slashed === '' || slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) return undefined;
  const candidate = resolve(context.canonicalRoot, slashed);
  if (!pathInsideRoot(context.canonicalRoot, candidate)) return undefined;
  if (!(await gitCandidateContained(context, candidate))) return undefined;
  return relative(context.canonicalRoot, candidate).split(sep).join('/');
}
