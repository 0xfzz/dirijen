import { Button } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { AttentionGates } from '../capabilities.ts';
import { alwaysAllowLabel, canOffer, persistenceExplanation } from '../capabilities.ts';
import type { AttentionOption } from '../contract.ts';
import type { KindCardProps } from './types.ts';

/** Should this option be drawn at all, given persistence? */
export function optionOffered(option: AttentionOption, gates: AttentionGates): boolean {
  // `allow_always` is a promise to remember. If the harness remembers nothing,
  // offering it would be a control that lies — so it is not offered (§9.2.2).
  if (option.kind === 'allow_always' && !gates.canRemember) return false;
  return canOffer(gates, 'selected');
}

/** The label to draw: persistence decides how an "always allow" is worded. */
export function optionControlLabel(option: AttentionOption, gates: AttentionGates): string {
  if (option.kind === 'allow_always' && gates.canRemember) {
    return alwaysAllowLabel(gates.persistence);
  }
  if (option.kind === 'allow_session') return 'Allow for this session';
  return option.label;
}

function isReject(option: AttentionOption): boolean {
  return option.kind === 'reject_once' || option.kind === 'reject_always';
}

/**
 * Only a non-reject option can make a card (or its own button) destructive.
 * A dangerous `Deny` is the *safe* refusal: colouring it solid red would make
 * the refusal shout louder than the approval it protects against.
 */
function isDangerousAffirmative(option: AttentionOption): boolean {
  return option.severity === 'dangerous' && !isReject(option);
}

export function OptionList({
  request,
  gates,
  answer,
  busy,
  showPersistenceCaption = true,
}: KindCardProps & { showPersistenceCaption?: boolean }) {
  const options = request.options ?? [];
  const offered = options.filter((option) => optionOffered(option, gates));
  const remembered = offered.some(
    (option) => option.kind === 'allow_always' || option.kind === 'allow_session',
  );
  const firstPrimaryIndex = offered.findIndex((option) => !isReject(option));
  const rich = offered.length > 4 || offered.some((option) => option.detail !== undefined);

  if (options.length === 0) return null;

  const persistenceCaption = !showPersistenceCaption ? null : remembered ? (
    <p className="text-ui-xs text-muted-foreground">{persistenceExplanation(gates.persistence)}</p>
  ) : !gates.canRemember && options.some((option) => option.kind === 'allow_always') ? (
    <p className="text-ui-xs text-muted-foreground">{persistenceExplanation('none')}</p>
  ) : null;

  if (!rich) {
    return (
      <div className="space-y-1.5 pt-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {offered.map((option, index) => {
            const reject = isReject(option);
            const variant = reject
              ? 'outline'
              : isDangerousAffirmative(option)
                ? 'destructive'
                : index === firstPrimaryIndex
                  ? 'default'
                  : 'outline';
            return (
              <Button
                key={option.id}
                type="button"
                variant={variant}
                size="sm"
                disabled={busy}
                data-severity={option.severity ?? 'normal'}
                className="h-auto max-w-full whitespace-normal text-left touch-or-compact:min-h-10"
                onClick={() => answer({ kind: 'option', optionId: option.id })}
              >
                <span className="font-medium">{optionControlLabel(option, gates)}</span>
              </Button>
            );
          })}
        </div>
        {persistenceCaption}
      </div>
    );
  }

  return (
    <div className="space-y-1.5 pt-1">
      <div className="flex flex-col gap-1.5">
        {offered.map((option) => {
          const reject = isReject(option);
          const variant = reject ? 'outline' : isDangerousAffirmative(option) ? 'destructive' : 'outline';
          const destructive = variant === 'destructive';
          return (
            <Button
              key={option.id}
              type="button"
              variant={variant}
              size="sm"
              disabled={busy}
              data-severity={option.severity ?? 'normal'}
              className={cn(
                'h-auto w-full flex-col items-start justify-start gap-0.5 px-3 py-2 text-left whitespace-normal touch-or-compact:min-h-10',
                destructive ? '' : 'border-control-border bg-control hover:border-control-border-hover',
              )}
              onClick={() => answer({ kind: 'option', optionId: option.id })}
            >
              <span className="w-full text-left font-medium">{optionControlLabel(option, gates)}</span>
              {option.detail === undefined ? null : (
                <span
                  data-untrusted="text"
                  className={cn(
                    'w-full text-left text-ui-xs whitespace-pre-wrap wrap-anywhere',
                    destructive ? 'text-button-destructive-foreground/85' : 'text-muted-foreground',
                  )}
                >
                  {option.detail}
                </span>
              )}
            </Button>
          );
        })}
      </div>
      {persistenceCaption}
    </div>
  );
}
