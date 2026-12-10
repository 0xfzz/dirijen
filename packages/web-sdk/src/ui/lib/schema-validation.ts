/**
 * JSON-schema field constraints and their validators.
 *
 * Re-exported from `../../shared/schema-validation.ts` so UI forms and server
 * settings checks share one implementation with no drift.
 */

export {
  type SchemaFieldConstraints,
  shouldShowFieldError,
  validateSchemaValue,
} from '../../shared/schema-validation.ts';
