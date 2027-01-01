/**
 * Modules compiled into a single-program build of a host. Source builds register
 * nothing, so every lookup misses and modules load from disk as usual.
 */
export type EmbeddedLoader = () => Promise<Record<string, unknown>>;

interface Embedded {
  /** Keyed by the absolute path of the source file the module was built from. */
  readonly modules: Map<string, EmbeddedLoader>;
  /** Host packages that code loaded from disk must share, by specifier. */
  readonly packages: Map<string, EmbeddedLoader>;
  /** When the program was built; a newer source file is loaded from disk. */
  builtAtMs: number;
}

const embedded: Embedded = { modules: new Map(), packages: new Map(), builtAtMs: 0 };

export function embedModules(opts: {
  readonly builtAtMs: number;
  readonly modules: Readonly<Record<string, EmbeddedLoader>>;
  readonly packages: Readonly<Record<string, EmbeddedLoader>>;
}): void {
  embedded.builtAtMs = opts.builtAtMs;
  for (const [path, load] of Object.entries(opts.modules)) embedded.modules.set(path, load);
  for (const [specifier, load] of Object.entries(opts.packages)) embedded.packages.set(specifier, load);
}

/** The compiled-in module for `path`, unless the file changed since the build. */
export function embeddedModule(path: string, modifiedMs: number): EmbeddedLoader | undefined {
  return modifiedMs <= embedded.builtAtMs ? embedded.modules.get(path) : undefined;
}

export const embeddedPackages = (): ReadonlyMap<string, EmbeddedLoader> => embedded.packages;
