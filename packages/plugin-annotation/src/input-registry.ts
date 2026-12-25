import type * as SdkServer from '@dirijen/web-sdk/server';

export type InputValibot = typeof SdkServer.v;
export type InputSchema = SdkServer.v.BaseSchema<unknown, unknown, SdkServer.v.BaseIssue<unknown>>;
export type InputSafeParseResult<Schema extends InputSchema> = SdkServer.v.SafeParseResult<Schema>;

export type InputParseResult<Event> =
  | { readonly ok: true; readonly event: Event }
  | { readonly ok: false; readonly error: string };

/**
 * One declarative input variant: schema/parse describe the wire contract,
 * encode builds the wire body on the client, and apply translates the typed
 * event to a session action.
 */
export interface InputSpec<
  Event extends { readonly type: string },
  Schema extends InputSchema,
  Wire extends Record<string, unknown>,
  Context,
> {
  readonly type: Event['type'];
  schema(v: InputValibot): Schema;
  parse(parsed: InputSafeParseResult<Schema>): InputParseResult<Event>;
  encode(event: Event): Wire;
  apply(event: Event, context: Context): Promise<void> | void;
}

export function defineInputSpec<
  Event extends { readonly type: string },
  Schema extends InputSchema,
  Wire extends Record<string, unknown>,
  Context,
>(spec: InputSpec<Event, Schema, Wire, Context>): InputSpec<Event, Schema, Wire, Context> {
  return spec;
}

export function inputParseFailure(
  issues: readonly SdkServer.v.BaseIssue<unknown>[],
): InputParseResult<never> {
  const first = issues[0];
  if (first === undefined) return { ok: false, error: 'Invalid input.' };
  const path = first.path?.map((part) => String(part.key)).join('.');
  return { ok: false, error: path ? `${path}: ${first.message}` : first.message };
}

type BaseEvent = { readonly type: string };
type BaseInputSpec = InputSpec<BaseEvent, InputSchema, Record<string, unknown>, unknown>;

type SpecEvent<Spec> =
  Spec extends InputSpec<infer Event, infer _Schema, infer _Wire, infer _Context> ? Event : never;
type SpecWire<Spec> =
  Spec extends InputSpec<infer _Event, infer _Schema, infer Wire, infer _Context> ? Wire : never;
type SpecContext<Spec> =
  Spec extends InputSpec<infer _Event, infer _Schema, infer _Wire, infer Context> ? Context : never;

type EventOf<Specs> = {
  [Key in keyof Specs]: SpecEvent<Specs[Key]>;
}[keyof Specs];
type WireOf<Specs> = {
  [Key in keyof Specs]: SpecWire<Specs[Key]>;
}[keyof Specs];
type ContextOf<Specs> = {
  [Key in keyof Specs]: SpecContext<Specs[Key]>;
}[keyof Specs];

interface ErasedInputSpec {
  readonly type: string;
  parse(v: InputValibot, raw: unknown): InputParseResult<unknown>;
  encode(event: unknown): Record<string, unknown>;
  apply(event: unknown, context: unknown): Promise<void> | void;
}

function eraseSpec(spec: BaseInputSpec): ErasedInputSpec {
  return {
    type: spec.type,
    parse: (v, raw) => spec.parse(v.safeParse(spec.schema(v), raw)),
    encode: (event) => spec.encode(event as BaseEvent),
    apply: (event, context) => spec.apply(event as BaseEvent, context),
  };
}

export interface InputRegistry<
  Event extends { readonly type: string },
  Wire extends Record<string, unknown>,
  Context,
> {
  readonly types: readonly string[];
  has(type: string): boolean;
  parse(v: InputValibot, raw: unknown): InputParseResult<Event>;
  encode(event: Event): Wire;
  apply(event: Event, context: Context): Promise<void>;
}

/**
 * Build runtime dispatch for a `type -> InputSpec` map. Unknown types fail
 * with a stable error instead of falling through a closed switch.
 */
export function createInputRegistry<const Specs extends Readonly<Record<string, BaseInputSpec>>>(
  specs: Specs,
): InputRegistry<EventOf<Specs>, WireOf<Specs>, ContextOf<Specs>> {
  const byType = new Map<string, ErasedInputSpec>();
  for (const [key, spec] of Object.entries(specs)) {
    if (spec.type !== key) {
      throw new Error(`Input spec key '${key}' does not match type '${spec.type}'.`);
    }
    byType.set(key, eraseSpec(spec));
  }

  const requireSpec = (type: string): ErasedInputSpec => {
    const spec = byType.get(type);
    if (spec === undefined) throw new Error(`Unknown input type '${type}'.`);
    return spec;
  };

  return {
    types: Object.freeze([...byType.keys()]),
    has: (type) => byType.has(type),
    parse: (v, raw) => {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { ok: false, error: 'Input body must be an object.' };
      }
      const type = (raw as Record<string, unknown>)['type'];
      if (typeof type !== 'string' || type === '') {
        return { ok: false, error: "'type' is required." };
      }
      const spec = byType.get(type);
      if (spec === undefined) {
        return { ok: false, error: `Unknown input type '${type}'.` };
      }
      return spec.parse(v, raw) as InputParseResult<EventOf<Specs>>;
    },
    encode: (event) => requireSpec(event.type).encode(event) as WireOf<Specs>,
    apply: async (event, context) => {
      await requireSpec(event.type).apply(event, context);
    },
  };
}
