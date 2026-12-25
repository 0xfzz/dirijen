import { BadgeAlertCardSection } from './badge-alert-card-section.tsx';
import { ButtonSection } from './button-section.tsx';
import { DisclosureLayoutSection } from './disclosure-layout-section.tsx';
import { FormInputsSection } from './form-inputs-section.tsx';
import { OverlaysSection } from './overlays-section.tsx';
import { SelectionControlsSection } from './selection-controls-section.tsx';
import { GalleryEmptyState } from './shared.tsx';

export const PRIMITIVES_KEYWORDS = [
  'button variants sizes shape asChild',
  'badge alert card status variants svg canvas',
  'input textarea select label form',
  'checkbox radio switch selection controls',
  'tabs collapsible separator scroll area skeleton disclosure',
  'dialog sheet popover dropdown menu tooltip toast overlays',
].join(' ');

export function PrimitivesShowcase({
  matches,
  query = '',
  onClearFilter,
  hideEmpty = false,
}: {
  matches: (text: string) => boolean;
  query?: string | undefined;
  onClearFilter?: (() => void) | undefined;
  hideEmpty?: boolean | undefined;
}) {
  const hasMatch =
    matches('button variants sizes shape asChild') ||
    matches('badge alert card status variants svg canvas dirijen brand mark logo') ||
    matches('input textarea select label form') ||
    matches('checkbox radio switch selection controls') ||
    matches('tabs collapsible separator scroll area skeleton disclosure') ||
    matches('dialog sheet popover dropdown menu tooltip toast overlays');
  if (!hasMatch) {
    return hideEmpty ? null : <GalleryEmptyState query={query} onClear={onClearFilter} />;
  }

  return (
    <div className="space-y-4">
      {matches('button variants sizes shape asChild') ? <ButtonSection /> : null}

      {matches('badge alert card status variants svg canvas dirijen brand mark logo') ? (
        <BadgeAlertCardSection />
      ) : null}

      {matches('input textarea select label form') ? <FormInputsSection /> : null}

      {matches('checkbox radio switch selection controls') ? <SelectionControlsSection /> : null}

      {matches('tabs collapsible separator scroll area skeleton disclosure') ? (
        <DisclosureLayoutSection />
      ) : null}

      {matches('dialog sheet popover dropdown menu tooltip toast overlays') ? <OverlaysSection /> : null}
    </div>
  );
}
