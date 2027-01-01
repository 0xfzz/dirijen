/**
 * Components Gallery coverage contract and evaluation.
 */
import type { LintViolation } from './shadcn-types.ts';

/** Providers mounted globally around the root app rather than instantiated inside gallery cards. */
const GALLERY_GLOBAL_PROVIDERS = new Set(['ToastProvider']);

/**
 * Production workspace surfaces that must be rendered by the live gallery.
 * SDK coverage above only sees `@dirijen/web-sdk/ui`; this set closes the
 * drift gap for `@dirijen/web`'s reusable host components.
 */
export const REQUIRED_WORKSPACE_GALLERY_COMPONENTS = new Set([
  'HarnessGlyph',
  'Composer',
  'ComposerReferencesBar',
  'ContextMeter',
  'OnboardingState',
  'WorkspaceGroupSection',
  'SessionRowItem',
  'PaneSection',
  'PaneTemplatePreview',
  'ThreadHeaderView',
  'SessionCwdContextBarView',
  'WorkspacePaneBar',
  'DetailPanel',
  'OverviewPanel',
  'FileBrowser',
  'GitDiffView',
  'PluginCard',
  'HarnessCard',
  'PermissionCard',
  'QuestionCard',
  'PlanCard',
  'FormCard',
  'AuthCard',
  'TrustCard',
  'LimitCard',
  'GenericCard',
  'AttentionInboxView',
  'BlockView',
  'DisplayRenderer',
  'AgentsPanel',
  'LogsPanel',
  'FilesPanel',
  'GitPanel',
  'InspectorNoSessionState',
  'PanelErrorAlert',
  'AgentsCancelAllDialog',
  'AgentsCloseRunDialog',
  'GeneralSettingsPane',
  'AppearanceSettingsPane',
  'HarnessesManagerContent',
  'CoordinationCatalogPane',
  'CoordinationRecipesPane',
  'PolicySettingsPane',
  'RecallSettingsPane',
  'PluginsSettingsPane',
  'ShortcutsSettingsPane',
  'LoginScreen',
  'CommandPalette',
  'PluginInstallDialog',
  'MobileListingState',
  'MarkdownPreview',
  'CsvPreview',
  'UnsupportedPreview',
  'InboxView',
  'RunView',
  'StateView',
] as const);

const GALLERY_DIR = 'src/client/gallery/';

export interface GalleryCoverageInput {
  readonly exportedPrimitives: ReadonlySet<string>;
  readonly exportedReusable: ReadonlySet<string>;
  readonly exportedTemplates: ReadonlySet<string>;
  readonly galleryRenderedTags: ReadonlySet<string>;
  readonly galleryFiles: readonly string[];
  readonly sdkRoot: string | undefined;
}

export interface GalleryCoverageResult {
  readonly violations: LintViolation[];
  readonly coveredPrimitives: number;
  readonly coveredReusable: number;
  readonly coveredTemplates: number;
  readonly coveredWorkspace: number;
}

function coverageViolation(message: string): LintViolation {
  return { file: GALLERY_DIR, line: 1, rule: 'shadcn/gallery-coverage', message };
}

export function evaluateGalleryCoverage(input: GalleryCoverageInput): GalleryCoverageResult {
  const {
    exportedPrimitives,
    exportedReusable,
    exportedTemplates,
    galleryRenderedTags,
    galleryFiles,
    sdkRoot,
  } = input;
  const violations: LintViolation[] = [];

  let coveredPrimitives = 0;
  for (const sym of exportedPrimitives) {
    if (galleryRenderedTags.has(sym) || GALLERY_GLOBAL_PROVIDERS.has(sym)) {
      coveredPrimitives++;
    } else {
      violations.push(coverageViolation(`UI primitive <${sym}> is missing from the UI Components Gallery.`));
    }
  }

  let coveredReusable = 0;
  for (const sym of exportedReusable) {
    if (galleryRenderedTags.has(sym) || GALLERY_GLOBAL_PROVIDERS.has(sym)) {
      coveredReusable++;
    } else {
      violations.push(
        coverageViolation(`Shared component <${sym}> is missing from the UI Components Gallery.`),
      );
    }
  }

  let coveredTemplates = 0;
  for (const sym of exportedTemplates) {
    if (galleryRenderedTags.has(sym)) coveredTemplates++;
    else violations.push(coverageViolation(`Template <${sym}> is missing from the UI Components Gallery.`));
  }

  let coveredWorkspace = 0;
  if (sdkRoot !== undefined && galleryFiles.length > 0) {
    for (const sym of REQUIRED_WORKSPACE_GALLERY_COMPONENTS) {
      if (galleryRenderedTags.has(sym)) coveredWorkspace++;
      else {
        violations.push(
          coverageViolation(`Workspace component <${sym}> is missing from the UI Components Gallery.`),
        );
      }
    }
  }

  return { violations, coveredPrimitives, coveredReusable, coveredTemplates, coveredWorkspace };
}
