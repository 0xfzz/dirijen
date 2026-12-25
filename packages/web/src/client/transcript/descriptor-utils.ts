/**
 * Small helpers for declarative descriptor tables.
 *
 * Tables are exhaustive `Record<Union, Descriptor>` maps, so a new variant fails
 * the build until its descriptor is added. These helpers add a runtime guard at
 * the lookup boundary and a single exhaustive default for interpreters.
 */

export function assertNever(value: never, label = 'variant'): never {
  throw new Error(`Unhandled ${label}: ${String(value)}`);
}

export function lookupDescriptor<K extends string, D>(
  table: Readonly<Record<K, D>>,
  key: K,
  label = 'descriptor',
): D {
  const descriptor = (table as Readonly<Record<string, D | undefined>>)[key];
  if (descriptor === undefined) return assertNever(key as never, label);
  return descriptor;
}

export function lookupDescriptorOrUndefined<K extends string, D>(
  table: Readonly<Record<K, D>>,
  key: string,
): D | undefined {
  return (table as Readonly<Record<string, D | undefined>>)[key];
}
