import type { Session, SessionGitContext } from '@dirijen/web-sdk';
import { Button, defineSurface } from '@dirijen/web-sdk/ui';
import { HeaderFolderBranch } from '../transcript/header-folder-branch.tsx';

export const PhoneSessionTitle = defineSurface('shell.phoneTitle', PhoneSessionTitleView);

/** Phone title block: the name over the folder and branch, kept to a short bar. */
function PhoneSessionTitleView({
  session,
  title,
  onRenameOpenChange,
  gitContext,
}: {
  readonly session: Session;
  readonly title: string;
  readonly onRenameOpenChange: (open: boolean) => void;
  readonly gitContext: SessionGitContext | null | undefined;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-start justify-center">
      <h1 className="m-0 flex max-w-full min-w-0 overflow-hidden">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => onRenameOpenChange(true)}
          title="Rename conversation"
          className="h-6 min-h-0 min-w-0 max-w-full shrink justify-start overflow-hidden px-0 py-0 text-left text-ui-md font-semibold text-foreground"
        >
          <span className="truncate">{title}</span>
        </Button>
      </h1>
      <HeaderFolderBranch session={session} gitContext={gitContext} plain />
    </div>
  );
}
