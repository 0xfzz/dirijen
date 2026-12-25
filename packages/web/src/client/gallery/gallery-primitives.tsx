/**
 * UI primitive gallery showcase sections and shared section wrappers.
 *
 * Implementation is split by primitive group under `./primitives/`; this
 * module keeps the historical import path stable for callers and tests.
 */

export { FOUNDATIONS_KEYWORDS, FoundationsSection } from './primitives/foundations.tsx';
export {
  GALLERY_SCHEMA_FORM_ENTRIES,
  GalleryEmptyState,
  GallerySection,
} from './primitives/shared.tsx';
export { PRIMITIVES_KEYWORDS, PrimitivesShowcase } from './primitives/showcase.tsx';
