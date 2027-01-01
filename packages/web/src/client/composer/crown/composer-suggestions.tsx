import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  defineSurface,
} from '@dirijen/web-sdk/ui';
import { CaretDown } from '@phosphor-icons/react';
import { loadPromptInComposer } from '../../lib/prompt-drafts.ts';

export const ComposerSuggestionCrown = defineSurface('composer.suggestions', ComposerSuggestionCrownView);

/**
 * Follow-up prompts the harness proposed after its last reply (`Session.suggestions`).
 * Rendered as a centred tab above the composer; picking one fills the draft so the
 * user can edit it before sending. Renders nothing when the harness proposed none.
 */
function ComposerSuggestionCrownView({
  suggestions,
}: {
  readonly suggestions: readonly string[] | undefined;
}) {
  if (suggestions === undefined || suggestions.length === 0) return null;
  return (
    <div className="mb-2 flex justify-center">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="chip"
            size="chip"
            shape="pill"
            aria-label="Suggested follow-ups"
            data-ui="composer-suggestions"
            className="h-6.75 max-w-full gap-1 px-3.5 text-subtle-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/15 focus-visible:outline-none"
          >
            <span className="min-w-0 truncate">{suggestions.join(' · ')}</span>
            <CaretDown size={12} className="shrink-0" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent side="top" align="center" className="w-78">
            {suggestions.map((suggestion) => (
              <DropdownMenuItem key={suggestion} onSelect={() => loadPromptInComposer(suggestion)}>
                {suggestion}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>
    </div>
  );
}
