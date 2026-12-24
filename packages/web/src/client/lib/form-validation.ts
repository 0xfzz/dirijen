/**
 * Shared client-side form validation helpers so dialogs, settings panels, and
 * dynamic schema forms apply consistent, specific real-time rules.
 *
 * The schema-driven validators (and the "show the error yet?" rule) are NOT
 * duplicated here: they live in `@dirijen/web-sdk/ui` alongside the form that
 * uses them, so a plugin rendering its own settings form validates exactly like
 * a host dialog. The plain rules live in `validation-rules.ts` (pure seam).
 */
export {
  type SchemaFieldConstraints,
  shouldShowFieldError,
  validateSchemaValue,
} from '@dirijen/web-sdk/ui';
export {
  validateGitBranchName,
  validateJsonInput,
  validateRequiredText,
} from './validation-rules.ts';
