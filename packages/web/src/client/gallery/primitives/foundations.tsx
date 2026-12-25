import { Badge, Separator } from '@dirijen/web-sdk/ui';
import { GallerySection } from './shared.tsx';

const TOKEN_SWATCHES = [
  { name: '--background', className: 'bg-background text-foreground border-border' },
  { name: '--card', className: 'bg-card text-card-foreground border-border' },
  { name: '--popover', className: 'bg-popover text-popover-foreground border-border' },
  { name: '--secondary', className: 'bg-secondary text-secondary-foreground border-border' },
  { name: '--muted', className: 'bg-muted text-muted-foreground border-border' },
  { name: '--primary', className: 'bg-primary text-primary-foreground border-transparent' },
  { name: '--destructive', className: 'bg-destructive text-destructive-foreground border-transparent' },
  { name: '--sidebar', className: 'bg-sidebar text-sidebar-foreground border-sidebar-border' },
  { name: '--positive-soft', className: 'bg-positive-soft text-foreground border-transparent' },
  { name: '--warning-soft', className: 'bg-warning-soft text-foreground border-transparent' },
  { name: '--info-soft', className: 'bg-info-soft text-foreground border-transparent' },
  { name: '--destructive-soft', className: 'bg-destructive-soft text-foreground border-transparent' },
] as const;

/** One name per intent; `-soft` and `-border` derive from the solid via color-mix. */
const INTENT_SWATCHES = [
  { name: '--info', label: 'Info', soft: 'bg-info-soft', fg: 'text-info', solid: 'bg-info' },
  {
    name: '--positive',
    label: 'Positive',
    soft: 'bg-positive-soft',
    fg: 'text-positive',
    solid: 'bg-positive',
  },
  { name: '--warning', label: 'Warning', soft: 'bg-warning-soft', fg: 'text-warning', solid: 'bg-warning' },
  {
    name: '--destructive',
    label: 'Destructive',
    soft: 'bg-destructive-soft',
    fg: 'text-destructive',
    solid: 'bg-destructive',
  },
] as const;

/** The whole shadow vocabulary: three magnitudes, plus two edge-anchored variants. */
const ELEVATION = [
  { token: '--elev-1', use: 'Cards, inputs, buttons at rest', className: 'shadow-elev-1' },
  { token: '--elev-2', use: 'Popovers, menus, hover surfaces', className: 'shadow-elev-2' },
  { token: '--elev-3', use: 'Dialogs, sheets, toasts', className: 'shadow-elev-3' },
] as const;

export const FOUNDATIONS_KEYWORDS =
  'foundations tokens palette colors intent typography roles radius elevation separation shadow';

/** Every semantic typography role rendered from its single source-of-truth class. */
const TYPOGRAPHY_ROLE_SPECIMENS = [
  { role: 'hero', className: 'type-hero', label: 'Hero', sample: 'What would you like to work on?' },
  { role: 'page-title', className: 'type-page-title', label: 'Page title', sample: 'UI Component Gallery' },
  { role: 'dialog-title', className: 'type-dialog-title', label: 'Dialog title', sample: 'New conversation' },
  {
    role: 'section-title',
    className: 'type-section-title',
    label: 'Section title',
    sample: 'Foundations & Tokens',
  },
  {
    role: 'section-title-compact',
    className: 'type-section-title-compact',
    label: 'Section title compact',
    sample: 'Compact card heading',
  },
  { role: 'body', className: 'type-body', label: 'Body', sample: 'Primary body copy and prose.' },
  {
    role: 'body-secondary',
    className: 'type-body-secondary',
    label: 'Body secondary',
    sample: 'Card, dialog, and alert descriptions.',
  },
  {
    role: 'caption',
    className: 'type-caption',
    label: 'Caption',
    sample: 'Hints, errors, metadata, timestamps.',
  },
  { role: 'label', className: 'type-label', label: 'Label', sample: 'Approval mode' },
  { role: 'control', className: 'type-control', label: 'Control', sample: 'Save settings' },
  {
    role: 'control-compact',
    className: 'type-control-compact',
    label: 'Control compact',
    sample: 'Clear search',
  },
  { role: 'overline', className: 'type-overline', label: 'Overline', sample: 'Group heading' },
  { role: 'code', className: 'type-code', label: 'Code', sample: 'const answer = 42;' },
  { role: 'code-prose', className: 'type-code-prose', label: 'Code prose', sample: 'bun run verify' },
  { role: 'code-inline', className: 'type-code-inline', label: 'Code inline', sample: 'rounded-ui-md' },
  { role: 'identifier', className: 'type-identifier', label: 'Identifier', sample: '/workspace/dirijen' },
  { role: 'kbd', className: 'type-kbd', label: 'Keyboard key (11px exception)', sample: '⌘K' },
  {
    role: 'dense-table',
    className: 'type-dense-table',
    label: 'Dense table (11px exception)',
    sample: '1,204',
  },
] as const;

export function FoundationsSection() {
  return (
    <GallerySection
      id="foundations"
      title="Foundations & Tokens"
      description="Warm neutral surfaces, a four-intent palette with derived tints, semantic typography roles, and a three-rung elevation ladder — one separation mechanism per surface."
    >
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {TOKEN_SWATCHES.map((swatch) => (
          <div key={swatch.name} className={`rounded-lg border px-3 py-2.5 ${swatch.className}`}>
            <div className="type-identifier">{swatch.name}</div>
          </div>
        ))}
      </div>

      <Separator />

      <div className="space-y-2">
        <div className="text-ui-xs font-medium text-muted-foreground">
          Intent palette — one name per intent; the soft and border tints derive from the solid
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {INTENT_SWATCHES.map((intent) => (
            <div key={intent.name} className={`space-y-1.5 rounded-lg p-2.5 ${intent.soft}`}>
              <div className="type-identifier">{intent.name}</div>
              <div className={`text-ui-sm font-medium ${intent.fg}`}>{intent.label}</div>
              <div className={`h-1.5 w-full rounded-full ${intent.solid}`} />
            </div>
          ))}
        </div>
      </div>

      <Separator />

      <div className="space-y-2">
        <div className="type-label text-muted-foreground">Semantic typography roles</div>
        <div className="grid gap-x-5 gap-y-2 sm:grid-cols-2">
          {TYPOGRAPHY_ROLE_SPECIMENS.map((specimen) => (
            <div key={specimen.role} className="min-w-0 space-y-0.5">
              <div className="type-caption text-muted-foreground">{specimen.label}</div>
              <div
                data-typography-role={specimen.role}
                className={`min-w-0 break-words text-foreground ${specimen.className}`}
              >
                {specimen.sample}
              </div>
            </div>
          ))}
        </div>
      </div>

      <Separator />

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <div className="type-label text-muted-foreground">Typography scale</div>
          <div className="type-kbd text-muted-foreground">
            ui-2xs (11px) · Kbd &amp; dense table cells only
          </div>
          <div className="type-caption text-muted-foreground">ui-xs (12px) · Captions &amp; metadata</div>
          <div className="type-body-secondary text-muted-foreground">
            ui-sm (13px) · Secondary body &amp; controls
          </div>
          <div className="type-body text-foreground">ui-md (14px) · Body — the default</div>
          <div className="type-section-title text-foreground">ui-lg (15px) · Section titles</div>
          <div className="type-dialog-title text-foreground">ui-xl (16px) · Page &amp; dialog titles</div>
        </div>
        <div className="space-y-2">
          <div className="type-label text-muted-foreground">Monospace &amp; Radius</div>
          <div className="type-code-prose text-foreground">Monospace stack · /api/sessions · 128k</div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Badge variant="outline">rounded-ui-sm (4px)</Badge>
            <Badge variant="outline">rounded-md (6px)</Badge>
            <Badge variant="outline">rounded-ui-md / lg (8px)</Badge>
            <Badge variant="outline">rounded-ui-lg (12px)</Badge>
            <Badge variant="outline">rounded-2xl (16px)</Badge>
          </div>
          <p className="type-caption text-muted-foreground">
            Prefer semantic <span className="type-code-inline">rounded-ui-md</span> (8px) — Tailwind{' '}
            <span className="type-code-inline">rounded-lg</span> resolves to the same value.
          </p>
        </div>
      </div>

      <Separator />

      <div className="space-y-2">
        <div className="text-ui-xs font-medium text-muted-foreground">
          Elevation ladder — three rungs, solid offsets, no inset highlights
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          {ELEVATION.map((step) => (
            <div key={step.token} className={`rounded-lg bg-popover p-3 ${step.className}`}>
              <div className="type-identifier">{step.token}</div>
              <div className="type-caption text-muted-foreground">{step.use}</div>
            </div>
          ))}
        </div>
      </div>

      <Separator />

      <div className="space-y-1">
        <div className="text-ui-xs font-medium text-muted-foreground">Separation rule</div>
        <p className="type-body-secondary text-foreground">
          Prefer one separation mechanism per neutral surface — fill, border, or shadow. Base surfaces
          separate by fill contrast; borders separate adjacent matching fills or act as whisper hairlines;
          only floating surfaces add an elevation rung. Semantic intent alerts and badges may pair a soft tint
          with a matching hairline border to make severity unmistakable. No semantic text is smaller than the
          11px floor, reserved for keyboard keys and dense table cells.
        </p>
      </div>
    </GallerySection>
  );
}
