/**
 * Shared result and option types for the shadcn/ui consistency linter.
 */

export interface LintViolation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

export interface LintSummary {
  primitiveFiles: number;
  reusableFiles: number;
  consumerFiles: number;
  exportedPrimitives: number;
  coveredPrimitives: number;
  primitiveCoverage: number;
  exportedReusable: number;
  coveredReusable: number;
  reusableCoverage: number;
  coveredWorkspace: number;
  workspaceCoverage: number;
  exportedTemplates: number;
  coveredTemplates: number;
  templateCoverage: number;
}

export interface LintResult {
  violations: LintViolation[];
  summary: LintSummary;
}

export interface LintShadcnOptions {
  /**
   * Root of `@dirijen/web-sdk`. When set (or auto-detected as the sibling
   * workspace), UI primitives and reusable composites are read from the SDK and
   * only the app (consumers + gallery) is read from `rootDir`.
   */
  readonly sdkRoot?: string;
}

export interface SourceLintOptions {
  isPrimitive: boolean;
  allowAlertRole?: boolean;
}

export interface SourceLintResult {
  violations: LintViolation[];
  renderedTags: Set<string>;
  importsCn: boolean;
  hasDataSlot: boolean;
}
