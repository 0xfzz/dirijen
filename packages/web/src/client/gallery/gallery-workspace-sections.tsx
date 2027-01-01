/**
 * Individual showcase sections mounted by `gallery-workspace.tsx`.
 *
 * Implementation lives one file per section under `./sections/`; this module
 * keeps the historical import path stable for callers and tests.
 */

export { CoordinationSection } from './gallery-coordination-section.tsx';
export { GalleryProviders, GalleryViewportFrame } from './gallery-workspace-shared.tsx';
export { AttentionSection, GALLERY_UNKNOWN_ATTENTION_KIND } from './sections/attention.tsx';
export { AttentionInboxGallerySection } from './sections/attention-inbox.tsx';
export { ComposerSection } from './sections/composer.tsx';
export { HarnessMarksSection } from './sections/harness-marks.tsx';
export { HeadersSection } from './sections/headers.tsx';
export { InspectorSectionPreview } from './sections/inspector.tsx';
export { InspectorPanelsSection } from './sections/inspector-panels.tsx';
export { OnboardingSection } from './sections/onboarding.tsx';
export { OpenUiSection } from './sections/openui.tsx';
export { PagesSection } from './sections/pages.tsx';
export { PluginsSection } from './sections/plugins.tsx';
export { SettingsPanesSection } from './sections/settings.tsx';
export { SidebarSection } from './sections/sidebar.tsx';
export { TranscriptMotionSection } from './sections/transcript-motion.tsx';
