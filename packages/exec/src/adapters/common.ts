/**
 * Shared internals for spec builders: core's exec builder, and any builder a
 * wrapper writes for its own protocol.
 *
 * Every "read this field" is a function from the spec and every "declare this" is
 * a typed object. Shared spec helpers live in `@dirijen/harness-kit`; the exec
 * package's own modules under `common/` are:
 *
 *   launch        argv building
 *   rules         the stdio attention convention and the line -> event mapper
 *   validate      what must hold before anything runs
 *
 * This file only re-exports them, so callers keep one import path.
 */
export {
  attentionFor,
  type CapabilityInput,
  capabilitiesFor,
  loginWith,
  modelsWith,
  probeWith,
  validateSpec,
} from '@dirijen/harness-kit';
export * from './common/launch.ts';
export * from './common/rules.ts';
export * from './common/validate.ts';
