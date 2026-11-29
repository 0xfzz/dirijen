/**
 * Shared internals for spec builders: core's exec builder, and any builder a
 * wrapper writes for its own protocol.
 *
 * Every "read this field" is a function from the spec and every "declare this" is
 * a typed object. The code lives in `common/`, one module per concern:
 *
 *   launch        argv building
 *   rules         the stdio attention convention and the line -> event mapper
 *   probe         probing, model listing, login
 *   validate      what must hold before anything runs
 *   capabilities  capabilities and attention, derived from the spec
 *
 * This file only re-exports them, so callers keep one import path.
 */
import { CONTRACT_VERSION } from '../contract/version.ts';

export * from './common/capabilities.ts';
export * from './common/launch.ts';
export * from './common/probe.ts';
export * from './common/rules.ts';
export * from './common/validate.ts';

export const CONTRACT = CONTRACT_VERSION;
