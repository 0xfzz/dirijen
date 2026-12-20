import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DirijenMark,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  EmptyState,
  Input,
  Kbd,
  Label,
  ListFrame,
  PaneHeading,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
  RadioGroup,
  RadioGroupItem,
  type SchemaSettingEntry,
  ScrollArea,
  ScrollBar,
  Select,
  SelectItem,
  Separator,
  Sheet,
  SheetBody,
  SheetClose,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Skeleton,
  SvgCanvas,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  Toast,
  ToastViewport,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  useToast,
} from '@dirijen/web-sdk/ui';
import {
  CaretDown,
  CaretRight,
  FolderSimple,
  Plus,
  Sparkle,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import { type ReactNode, useState } from 'react';

const BUTTON_VARIANTS = ['default', 'secondary', 'outline', 'ghost', 'destructive', 'link'] as const;
const BUTTON_SIZES = ['2xs', 'xs', 'sm', 'default', 'lg'] as const;
const ALERT_VARIANTS = ['default', 'info', 'success', 'warning', 'destructive'] as const;
const BADGE_VARIANTS = [
  'default',
  'secondary',
  'outline',
  'success',
  'warning',
  'info',
  'destructive',
  'success-subtle',
  'warning-subtle',
  'info-subtle',
  'destructive-subtle',
] as const;
const TOAST_VARIANTS = ['default', 'info', 'success', 'warning', 'destructive'] as const;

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

/** A small schema fixture so the shared settings form has something real to render. */
export const GALLERY_SCHEMA_FORM_ENTRIES: SchemaSettingEntry[] = [
  ['binary', { type: 'string', title: 'Executable path', description: 'When the harness is not on PATH.' }],
  ['extraArgs', { type: 'array', items: { type: 'string' }, title: 'Additional arguments' }],
  ['timeoutMs', { type: 'integer', title: 'Turn timeout (ms)', default: 60000 }],
  ['stream', { type: 'boolean', title: 'Stream partial output', default: true }],
  ['mode', { type: 'string', title: 'Default mode', enum: ['ask', 'auto', 'plan'] }],
];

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

export function GallerySection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Card id={id} data-gallery-section={id}>
      <CardHeader className="border-b border-border pb-3">
        <h2 className="type-page-title text-card-foreground">{title}</h2>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 pt-4">{children}</CardContent>
    </Card>
  );
}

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

export function GalleryEmptyState({
  query,
  onClear,
  hint = 'Nothing in this gallery tab matches this filter.',
}: {
  readonly query: string;
  readonly onClear?: (() => void) | undefined;
  readonly hint?: string | undefined;
}) {
  return (
    <EmptyState
      variant="list"
      title={`No matches for "${query}"`}
      hint={hint}
      action={
        onClear === undefined ? undefined : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClear}
            className="min-h-8 px-2 text-muted-foreground touch-or-compact:min-h-10"
          >
            Clear search
          </Button>
        )
      }
    />
  );
}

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
  const toast = useToast();
  const [checkedA, setCheckedA] = useState(true);
  const [checkedB, setCheckedB] = useState(false);
  const [radioValue, setRadioValue] = useState('ask');
  const [radioOrient, setRadioOrient] = useState('auto');
  const [switchOn, setSwitchOn] = useState(true);
  const [selectVal, setSelectVal] = useState('alpha-model-1');
  const [tabVal, setTabVal] = useState('first');
  const [dialogSize, setDialogSize] = useState<'default' | 'wide' | null>(null);
  const [sheetSide, setSheetSide] = useState<'left' | 'right' | 'bottom' | 'responsive' | null>(null);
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
      {matches('button variants sizes shape asChild') ? (
        <GallerySection
          id="button"
          title="Button"
          description="button.tsx — 6 variants, 8 sizes (including icon-xs/icon-md with coarse touch targets), pill shape, and asChild Slot."
        >
          <div className="flex flex-wrap items-center gap-2">
            {BUTTON_VARIANTS.map((variant) => (
              <Button key={variant} type="button" variant={variant}>
                {variant}
              </Button>
            ))}
            <Button type="button" disabled>
              disabled
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {BUTTON_SIZES.map((size) => (
              <Button key={size} type="button" variant="outline" size={size}>
                {`size=${size}`}
              </Button>
            ))}
            <span className="type-caption text-muted-foreground">icon / sm / xs / md</span>
            <Button type="button" variant="outline" size="icon" aria-label="Add item">
              <Plus size={15} aria-hidden="true" />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Small action">
              <Sparkle size={14} aria-hidden="true" />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="Tiny action">
              <Sparkle size={12} aria-hidden="true" />
            </Button>
            <Button type="button" variant="ghost" size="icon-md" aria-label="Medium action">
              <Sparkle size={16} aria-hidden="true" />
            </Button>
            <Button type="button" variant="secondary" size="2xs">
              2xs
            </Button>
            <Button type="button" variant="secondary" shape="pill">
              pill shape
            </Button>
            <Button asChild variant="outline" size="sm">
              <a href="#button">asChild link</a>
            </Button>
          </div>
        </GallerySection>
      ) : null}

      {matches('badge alert card status variants svg canvas dirijen brand mark logo') ? (
        <GallerySection
          id="badge-alert-card"
          title="Badge, Alert & Card"
          description="badge.tsx (11 semantic variants + 2 sizes), alert.tsx (default, warning, destructive), and card.tsx."
        >
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {BADGE_VARIANTS.map((variant) => (
                <Badge key={variant} variant={variant}>
                  {variant}
                </Badge>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" size="sm">
                size=sm
              </Badge>
              <Badge variant="outline" size="xs" mono>
                size=xs mono
              </Badge>
              <Badge variant="success-subtle" size="sm" shape="pill">
                compact pill
              </Badge>
              <Badge variant="info-subtle" size="status">
                size=status
              </Badge>
              <Badge variant="warning" size="count">
                3
              </Badge>
              <Badge variant="outline" size="sm" onRemove={() => {}}>
                Removable chip
              </Badge>
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            {ALERT_VARIANTS.map((variant) => (
              <Alert key={variant} variant={variant} size="compact">
                <AlertDescription>{`Alert variant=${variant}`}</AlertDescription>
              </Alert>
            ))}
            <Alert
              variant="warning"
              size="strip"
              action={
                <Button type="button" size="2xs" variant="ghost">
                  Fix
                </Button>
              }
            >
              <WarningCircle size={15} aria-hidden="true" />
              <AlertDescription>Strip warning alert.</AlertDescription>
            </Alert>
          </div>

          <Card variant="outlined">
            <CardHeader>
              <CardTitle>Nested Card Surface</CardTitle>
              <CardDescription>
                CardHeader, CardTitle, CardDescription, CardContent, and CardFooter.
              </CardDescription>
            </CardHeader>
            <CardContent className="text-ui-sm text-muted-foreground">
              Single-mechanism separation: tonal fill by default, hairline outline when resting on a matching
              surface.
            </CardContent>
            <CardFooter className="border-t border-border pt-3">
              <Button type="button" size="xs" variant="outline">
                Footer action
              </Button>
            </CardFooter>
          </Card>

          <Card variant="outlined" surface="inset" radius="lg" padding="compact" interactive>
            <CardHeader>
              <CardTitle>Compact inset card</CardTitle>
              <CardDescription>padding=compact, radius=lg, surface=inset, interactive</CardDescription>
            </CardHeader>
            <CardContent className="text-ui-xs text-muted-foreground">
              Tightened spacing for dense lists.
            </CardContent>
          </Card>

          <ListFrame>
            <div className="px-3 py-2 text-ui-sm">ListFrame row one</div>
            <div className="px-3 py-2 text-ui-sm">ListFrame row two</div>
          </ListFrame>

          <div className="space-y-2 rounded-lg border border-border bg-surface-panel p-3">
            <PaneHeading
              title="PaneHeading (pane)"
              description="Shared heading rhythm used across settings panes and embedded managers."
            />
            <PaneHeading
              as="h2"
              size="section"
              title="PaneHeading (section)"
              description="Compact nested section heading with optional action."
              action={
                <Button type="button" size="xs" variant="outline">
                  Action
                </Button>
              }
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-ui-xs font-medium text-muted-foreground">
              DirijenMark (inverted header brand tile)
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <DirijenMark size={20} />
              <DirijenMark size={22} />
              <DirijenMark size={28} />
              <DirijenMark size={36} />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-ui-xs font-medium text-muted-foreground">
              SvgCanvas (sparkline primitive)
            </div>
            <SvgCanvas viewBox="0 0 120 24" className="h-6 w-40 text-info" aria-hidden="true">
              <path d="M 2 18 Q 30 2 58 12 T 118 6" fill="none" stroke="currentColor" strokeWidth="2" />
            </SvgCanvas>
          </div>
        </GallerySection>
      ) : null}

      {matches('input textarea select label form') ? (
        <GallerySection
          id="form-inputs"
          title="Input, Textarea, Select & Label"
          description="input.tsx (default, bare, xs/sm/default sizes), textarea.tsx (default, mono, bare), select.tsx, and label.tsx."
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="gallery-input-default">Default Input</Label>
              <Input
                id="gallery-input-default"
                placeholder="Type text…"
                defaultValue="Refactor UI primitives"
              />
              <Label htmlFor="gallery-input-invalid">Invalid Input</Label>
              <Input id="gallery-input-invalid" aria-invalid="true" defaultValue="invalid value" />
              <div className="rounded-lg border border-border px-3">
                <Input variant="bare" aria-label="Bare input" placeholder="Borderless bare variant…" />
              </div>
              <Input size="sm" aria-label="Small input" placeholder="size=sm" />
              <Input size="xs" aria-label="Extra small input" placeholder="size=xs" />
              <Input disabled aria-label="Disabled input" value="Disabled input" readOnly />
              <div className="flex items-center gap-1.5 pt-1 text-ui-xs text-muted-foreground">
                <span>Kbd:</span>
                <Kbd>⌘K</Kbd>
                <Kbd size="md">⌘ ⇧ P</Kbd>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="gallery-select">Custom Dropdown Select</Label>
              <Select id="gallery-select" value={selectVal} onValueChange={setSelectVal}>
                <SelectItem value="alpha-model-1">Alpha Model 1</SelectItem>
                <SelectItem value="beta-model-1">Beta Model 1</SelectItem>
                <SelectItem value="zeta-model-1">Zeta 2.5 Pro</SelectItem>
              </Select>
              <Label htmlFor="gallery-textarea">Textarea (default &amp; mono &amp; bare)</Label>
              <Textarea id="gallery-textarea" rows={2} placeholder="Multi-line prompt or answer…" />
              <Textarea
                variant="mono"
                rows={2}
                aria-label="Mono textarea"
                defaultValue='[{"allow": "Read"}]'
              />
              <div className="rounded-lg border border-border px-3 py-2">
                <Textarea
                  variant="bare"
                  rows={1}
                  aria-label="Bare textarea"
                  placeholder="Bare composer textarea…"
                />
              </div>
            </div>
          </div>
        </GallerySection>
      ) : null}

      {matches('checkbox radio switch selection controls') ? (
        <GallerySection
          id="selection-controls"
          title="Checkbox, RadioGroup & Switch"
          description="checkbox.tsx, radio-group.tsx (vertical & horizontal), and switch.tsx with coarse 44px hit areas."
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <div className="text-ui-xs font-medium text-muted-foreground">Checkbox</div>
              <Label className="flex items-center gap-2 font-normal">
                <Checkbox checked={checkedA} onCheckedChange={setCheckedA} aria-label="Checked option" />
                <span>Confirm rollback</span>
              </Label>
              <Label className="flex items-center gap-2 font-normal">
                <Checkbox checked={checkedB} onCheckedChange={setCheckedB} aria-label="Unchecked option" />
                <span>Remember choice</span>
              </Label>
              <Label className="flex items-center gap-2 font-normal opacity-60">
                <Checkbox checked={true} disabled onCheckedChange={() => {}} aria-label="Disabled checkbox" />
                <span>Disabled</span>
              </Label>
            </div>

            <div className="space-y-2">
              <div className="text-ui-xs font-medium text-muted-foreground">
                RadioGroup (vertical &amp; horizontal)
              </div>
              <RadioGroup value={radioValue} onValueChange={setRadioValue}>
                <Label className="flex items-center gap-2 font-normal">
                  <RadioGroupItem value="ask" aria-label="Ask each time" />
                  <span>Ask each time</span>
                </Label>
                <Label className="flex items-center gap-2 font-normal">
                  <RadioGroupItem value="allow" aria-label="Allow session" />
                  <span>Allow session</span>
                </Label>
              </RadioGroup>
              <RadioGroup orientation="horizontal" value={radioOrient} onValueChange={setRadioOrient}>
                <Label className="flex items-center gap-1.5 font-normal">
                  <RadioGroupItem value="auto" aria-label="Auto" />
                  <span>Auto</span>
                </Label>
                <Label className="flex items-center gap-1.5 font-normal">
                  <RadioGroupItem value="manual" aria-label="Manual" />
                  <span>Manual</span>
                </Label>
              </RadioGroup>
            </div>

            <div className="space-y-2">
              <div className="text-ui-xs font-medium text-muted-foreground">Switch</div>
              <div className="flex items-center gap-2.5">
                <Switch checked={switchOn} onCheckedChange={setSwitchOn} aria-label="Toggle auto-follow" />
                <span className="text-ui-sm">{switchOn ? 'Enabled' : 'Disabled'}</span>
              </div>
              <div className="flex items-center gap-2.5 opacity-60">
                <Switch checked={false} disabled onCheckedChange={() => {}} aria-label="Locked switch" />
                <span className="text-ui-sm">Locked off</span>
              </div>
            </div>
          </div>
        </GallerySection>
      ) : null}

      {matches('tabs collapsible separator scroll area skeleton disclosure') ? (
        <GallerySection
          id="disclosure-layout"
          title="Tabs, Collapsible, Separator, ScrollArea & Skeleton"
          description="tabs.tsx, collapsible.tsx (default & subtle), separator.tsx (horizontal & vertical), scroll-area.tsx, and skeleton.tsx."
        >
          <div className="flex flex-wrap items-center gap-3">
            <TabsList variant="solid" aria-label="Solid tabs preview">
              <TabsTrigger value="solid-a">Solid</TabsTrigger>
              <TabsTrigger value="solid-b" count={2}>
                Count
              </TabsTrigger>
            </TabsList>
            <TabsList variant="plain" size="sm" aria-label="Plain tabs preview">
              <TabsTrigger value="plain-a">Plain</TabsTrigger>
              <TabsTrigger value="plain-b" count={4}>
                Badge
              </TabsTrigger>
            </TabsList>
          </div>
          <Tabs value={tabVal} onValueChange={setTabVal}>
            <TabsList variant="line">
              <TabsTrigger value="first">Overview</TabsTrigger>
              <TabsTrigger value="second">ScrollArea</TabsTrigger>
              <TabsTrigger value="third">Skeletons</TabsTrigger>
            </TabsList>
            <TabsContent value="first" className="rounded-lg border border-border p-3 text-ui-sm">
              <div className="space-y-2">
                <Collapsible defaultOpen>
                  <CollapsibleTrigger className="group/c flex items-center gap-1.5 text-ui-sm font-medium">
                    <CaretRight
                      size={12}
                      className="transition-transform group-data-[state=open]/c:rotate-90"
                      aria-hidden="true"
                    />
                    <span>Default Collapsible</span>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="pt-1.5 pl-4 text-ui-xs text-muted-foreground">
                    Accessible disclosure replacing raw details/summary elements.
                  </CollapsibleContent>
                </Collapsible>
                <Separator />
                <Collapsible>
                  <CollapsibleTrigger variant="subtle" className="inline-flex items-center gap-1">
                    <CaretRight size={11} aria-hidden="true" />
                    <span>Subtle variant trigger</span>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="text-ui-xs text-muted-foreground">
                    Secondary disclosure payload body.
                  </CollapsibleContent>
                </Collapsible>
              </div>
            </TabsContent>
            <TabsContent value="second">
              <ScrollArea className="h-28 rounded-lg border border-border p-3">
                <div className="w-115 space-y-1 text-ui-xs text-muted-foreground">
                  {['#1', '#2', '#3', '#4', '#5', '#6', '#7', '#8'].map((rowLabel) => (
                    <div key={rowLabel} className="flex items-center gap-2">
                      <Badge variant="outline" size="sm">
                        {rowLabel}
                      </Badge>
                      <span>Styled horizontal and vertical ScrollArea viewport content.</span>
                    </div>
                  ))}
                </div>
                <ScrollBar orientation="horizontal" />
              </ScrollArea>
            </TabsContent>
            <TabsContent value="third">
              <div className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex items-center gap-3">
                  <Skeleton className="size-8 rounded-full" />
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-3.5 w-1/3" />
                    <Skeleton className="h-3 w-2/3" />
                  </div>
                </div>
                <div className="type-caption flex h-5 items-center gap-2 pt-1 text-muted-foreground">
                  <span>Left item</span>
                  <Separator orientation="vertical" />
                  <span>Right item</span>
                </div>
              </div>
            </TabsContent>
          </Tabs>
        </GallerySection>
      ) : null}

      {matches('dialog sheet popover dropdown menu tooltip toast overlays') ? (
        <GallerySection
          id="overlays"
          title="Dialog, Sheet, Popover, DropdownMenu, Tooltip & Toast"
          description="dialog.tsx, sheet.tsx, popover.tsx, dropdown-menu.tsx, tooltip.tsx, and toast.tsx."
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setDialogSize('default')}>
              Open Dialog
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setDialogSize('wide')}>
              Open Wide Dialog
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setSheetSide('left')}>
              Open Left Sheet
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setSheetSide('right')}>
              Open Right Sheet
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setSheetSide('bottom')}>
              Open Bottom Sheet
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setSheetSide('responsive')}>
              Open Responsive Sheet
            </Button>

            <Popover>
              <PopoverTrigger variant="outline" size="sm" className="gap-1.5">
                <span>Open Popover</span>
                <CaretDown size={12} aria-hidden="true" />
              </PopoverTrigger>
              <PopoverContent variant="compact" className="w-64 space-y-2">
                <div className="text-ui-sm font-medium">Viewport-clamped Popover</div>
                <p className="text-ui-xs text-muted-foreground">
                  Escapes cleanly or closes via PopoverClose.
                </p>
                <div className="flex justify-end">
                  <PopoverClose>Close</PopoverClose>
                </div>
              </PopoverContent>
            </Popover>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="sm" className="gap-1.5">
                  <span>Open Menu</span>
                  <CaretDown size={12} aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuPortal>
                <DropdownMenuContent className="w-48">
                  <DropdownMenuLabel>Actions</DropdownMenuLabel>
                  <DropdownMenuGroup>
                    <DropdownMenuItem onSelect={() => toast.push('Selected Rename', 'info')}>
                      <FolderSimple size={14} aria-hidden="true" />
                      <span>Open folder</span>
                    </DropdownMenuItem>
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger>
                        <span>Export as…</span>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent>
                        <DropdownMenuItem>Markdown</DropdownMenuItem>
                        <DropdownMenuItem>JSON</DropdownMenuItem>
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => toast.push('Triggered Delete', 'warning')}
                  >
                    <Trash size={14} aria-hidden="true" />
                    <span>Delete</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenuPortal>
            </DropdownMenu>

            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="ghost" size="sm">
                    Hover Tooltip
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Tooltip using --z-popover</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {TOAST_VARIANTS.map((variant) => (
                <Button
                  key={variant}
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={() => toast.push(`Triggered ${variant} toast`, variant)}
                >
                  {`Trigger ${variant} toast`}
                </Button>
              ))}
            </div>
            <ToastViewport inline className="grid w-full items-stretch gap-2 sm:grid-cols-2">
              {TOAST_VARIANTS.map((variant) => (
                <Toast
                  key={variant}
                  variant={variant}
                  action={variant === 'info' ? { label: 'Undo', onClick: () => {} } : undefined}
                  onDismiss={() => {}}
                >
                  {`Toast variant="${variant}" preview`}
                </Toast>
              ))}
            </ToastViewport>
          </div>

          <Dialog
            open={dialogSize !== null}
            size={dialogSize ?? 'default'}
            onOpenChange={(open) => {
              if (!open) setDialogSize(null);
            }}
            aria-label="Gallery Dialog Preview"
          >
            <DialogHeader>
              <div className="min-w-0 flex-1">
                <DialogTitle>{dialogSize === 'wide' ? 'Wide Dialog' : 'Default Dialog'}</DialogTitle>
                <DialogDescription>
                  Native top-layer dialog with bottom-sheet adaptation on mobile.
                </DialogDescription>
              </div>
              <DialogClose onClick={() => setDialogSize(null)} />
            </DialogHeader>
            <DialogBody>
              <p className="text-ui-sm text-muted-foreground">
                DialogBody content stays scrollable inside bounds.
              </p>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setDialogSize(null)}>
                Close
              </Button>
            </DialogFooter>
          </Dialog>

          <Sheet
            open={sheetSide !== null}
            side={sheetSide ?? 'right'}
            onOpenChange={(open) => {
              if (!open) setSheetSide(null);
            }}
            aria-label="Gallery Sheet Preview"
          >
            <SheetHeader variant="default">
              <div className="min-w-0 flex-1">
                <SheetTitle>{`Sheet (${sheetSide ?? 'right'})`}</SheetTitle>
                <SheetDescription>Drawer backed by native modal dialog.</SheetDescription>
              </div>
              <SheetClose onClick={() => setSheetSide(null)} />
            </SheetHeader>
            <SheetBody>
              <p className="text-ui-sm text-muted-foreground">SheetBody scrollable region.</p>
            </SheetBody>
            <SheetFooter>
              <Button type="button" variant="outline" onClick={() => setSheetSide(null)}>
                Done
              </Button>
            </SheetFooter>
          </Sheet>
        </GallerySection>
      ) : null}
    </div>
  );
}
