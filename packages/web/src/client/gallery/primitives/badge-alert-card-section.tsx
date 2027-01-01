import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  DirijenMark,
  ListFrame,
  PaneHeading,
  SvgCanvas,
} from '@dirijen/web-sdk/ui';
import { WarningCircle } from '@phosphor-icons/react';
import { GallerySection } from './shared.tsx';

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

export function BadgeAlertCardSection() {
  return (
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
        <Alert variant="destructive" size="feedback">
          <AlertDescription>{'Alert size=feedback (FigCraft Feedback / Error Card)'}</AlertDescription>
        </Alert>
        <Alert variant="info" size="feedback">
          <AlertDescription>{'Alert size=feedback variant=info'}</AlertDescription>
        </Alert>
        <Alert variant="success" size="feedback">
          <AlertDescription>{'Alert size=feedback variant=success'}</AlertDescription>
        </Alert>
        <Alert variant="warning" size="feedback">
          <AlertDescription>{'Alert size=feedback variant=warning'}</AlertDescription>
        </Alert>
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
          <div className="min-w-0 flex-1">
            <AlertTitle>Attention needed</AlertTitle>
            <AlertDescription>Strip warning alert.</AlertDescription>
          </div>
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

      <Card variant="responsive-outlined">
        <CardHeader>
          <CardTitle>Responsive outlined card</CardTitle>
          <CardDescription>
            variant=responsive-outlined: outlined from md up, borderless below.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-ui-sm text-muted-foreground">
          Sheets and mobile stacks drop the frame so it does not nest inside another border.
        </CardContent>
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
        <div className="text-ui-xs font-medium text-muted-foreground">SvgCanvas (sparkline primitive)</div>
        <SvgCanvas viewBox="0 0 120 24" className="h-6 w-40 text-info" aria-hidden="true">
          <path d="M 2 18 Q 30 2 58 12 T 118 6" fill="none" stroke="currentColor" strokeWidth="2" />
        </SvgCanvas>
      </div>
    </GallerySection>
  );
}
