/**
 * `@dirijen/web-sdk` contracts — the shared, isomorphic surface.
 *
 * Everything a server route, a browser component, or an external plugin needs to
 * agree on lives here: the interface-C wire schema (`api`), file classification,
 * git panel types, and prompt-reference helpers. These modules are imported by
 * both halves of the app, so they carry no server-only weight.
 */
export * from './adapters.ts';
export * from './api.ts';
export * from './attachments.ts';
export * from './coordination.ts';
export * from './coordination-mentions.ts';
export * from './delegation.ts';
export * from './file-kind.ts';
export * from './git-types.ts';
export * from './plugin-auto.ts';
export * from './plugin-index-block.ts';
export * from './plugin-mentions.ts';
export * from './plugins.ts';
export * from './prompt-block.ts';
export * from './prompt-reference.ts';
export * from './prompt-reference-kinds.ts';
export * from './prompt-reference-text.ts';
export * from './recipe-mentions.ts';
export * from './review-comments.ts';
export * from './slot-context.ts';
export * from './surfaces.ts';
export * from './version.ts';
export * from './vocabularies.ts';
