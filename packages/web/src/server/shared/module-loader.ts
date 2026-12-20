/**
 * Web-side re-export: the contained module loader lives in `@dirijen/platform`
 * so the web host, CLI wrappers, and tests share one implementation.
 */
export { importContainedModule, resolveContainedEntry } from '@dirijen/platform';
