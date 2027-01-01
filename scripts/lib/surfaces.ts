/**
 * Pure rules for the plugin-surface guard: every exported UI component is either
 * a surface or listed, with a reason, in `scripts/surface-exemptions.json`, and
 * the surface catalog matches what the client actually declares.
 */

export interface SurfaceInput {
  /** Client-relative path -> source, for every `.tsx` outside the gallery. */
  readonly sources: Readonly<Record<string, string>>;
  /** Reason -> `file#Component` entries. */
  readonly exemptions: Readonly<Record<string, readonly string[]>>;
  /** Every fixed id in the surface catalog. */
  readonly catalog: readonly string[];
}

const EXPORTED = /^export (?:default )?(?:async )?(?:function|const) ([A-Z]\w*)\b([^\n]*)/gm;
/** Providers and contexts carry state, not UI. SCREAMING_CASE names are constants. */
const NOT_UI = /(?:Context|Provider)$|^[A-Z0-9_]+$/;
const DYNAMIC_ID = /^(?:page|settings)\./;

/** Top-level arguments of the call whose `(` is at `open`. */
function callArguments(source: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === '(' || char === '{' || char === '[') depth += 1;
    else if (char === ')' || char === '}' || char === ']') depth -= 1;
    else if (char === ',' && depth === 1) {
      args.push(source.slice(start, index).trim());
      start = index + 1;
    }
    if (depth === 0) {
      args.push(source.slice(start, index).trim());
      break;
    }
  }
  return args.filter((arg) => arg !== '');
}

interface Declarations {
  readonly components: ReadonlySet<string>;
  readonly ids: ReadonlySet<string>;
}

function declarations(sources: SurfaceInput['sources']): Declarations {
  const components = new Set<string>();
  const ids = new Set<string>();
  for (const source of Object.values(sources)) {
    for (const match of source.matchAll(/\bdefineSurface\(/g)) {
      const [id, component] = callArguments(source, match.index + match[0].length - 1);
      const literal = id === undefined ? null : /^'([^']+)'$/.exec(id);
      if (literal?.[1] !== undefined) ids.add(literal[1]);
      if (component !== undefined && /^\w+$/.test(component)) components.add(component);
    }
    for (const match of source.matchAll(/<Overridable\s+id="([^"]+)"/g)) {
      if (match[1] !== undefined) ids.add(match[1]);
    }
  }
  return { components, ids };
}

/** `file#Component` for every export that is not itself wired as a surface. */
export function unwiredComponents(sources: SurfaceInput['sources']): string[] {
  const { components } = declarations(sources);
  const found: string[] = [];
  for (const [file, source] of Object.entries(sources)) {
    for (const [, name, rest] of source.matchAll(EXPORTED)) {
      if (name === undefined || NOT_UI.test(name) || components.has(name)) continue;
      if (rest?.includes('defineSurface(')) continue;
      found.push(`${file}#${name}`);
    }
  }
  return found.sort();
}

export function evaluateSurfaces({ sources, exemptions, catalog }: SurfaceInput): string[] {
  const failures: string[] = [];
  const unwired = new Set(unwiredComponents(sources));
  const exempt = new Set(Object.values(exemptions).flat());
  for (const entry of unwired) {
    if (!exempt.has(entry)) {
      failures.push(
        `${entry}: wrap it with defineSurface, or add it to surface-exemptions.json with a reason`,
      );
    }
  }
  for (const entry of exempt) {
    if (!unwired.has(entry)) failures.push(`${entry}: stale exemption (gone, renamed, or now a surface)`);
  }
  const { ids } = declarations(sources);
  const known = new Set(catalog);
  for (const id of ids) {
    if (!(known.has(id) || DYNAMIC_ID.test(id))) failures.push(`${id}: not in the surface catalog`);
  }
  for (const id of known) {
    if (!ids.has(id)) failures.push(`${id}: in the surface catalog but no component declares it`);
  }
  return failures.sort();
}
