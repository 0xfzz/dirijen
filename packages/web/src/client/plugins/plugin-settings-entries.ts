/**
 * Back-compat entry point for pure JSON-schema entry adaptation.
 *
 * The canonical implementation lives in `settings/schema-settings.ts`; formal
 * models and older imports keep resolving through this shim.
 */
export { type SchemaLike, schemaEntriesFrom, schemaEntriesOf } from '../settings/schema-settings.ts';
