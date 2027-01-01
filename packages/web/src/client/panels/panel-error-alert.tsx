import { Alert, AlertDescription, AlertTitle, Button, defineSurface } from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, WarningCircle } from '@phosphor-icons/react';

export interface PanelErrorAlertProps {
  readonly title: string;
  readonly description: string;
  readonly onRetry: () => void;
  /** Raw failure text, kept as a hover hint beside the plain-language copy. */
  readonly detail?: string | undefined;
}

export const PanelErrorAlert = defineSurface('inspector.panelError', PanelErrorAlertView);

/**
 * A failed load inside an inspector body. Retry sits under the copy because the
 * panel is too narrow to hold it beside the text.
 */
function PanelErrorAlertView({ title, description, onRetry, detail }: PanelErrorAlertProps) {
  return (
    <Alert variant="destructive" data-ui="panel-state" data-state="error" title={detail}>
      <WarningCircle size={15} aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{description}</AlertDescription>
        <Button
          type="button"
          variant="outline"
          size="xs"
          responsiveTouch
          onClick={onRetry}
          className="gap-1.5"
        >
          <ArrowsClockwise size={12} aria-hidden="true" />
          <span>Retry</span>
        </Button>
      </div>
    </Alert>
  );
}
