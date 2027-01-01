import type { PromptAttachmentInput, PromptReference, Session } from '@dirijen/web-sdk';
import { deriveTitleFromText } from '@dirijen/web-sdk/ui/format';
import type { useSessionApi } from '../../hooks/app-context.tsx';
import type { useOnboardingTarget } from './use-onboarding-target.ts';

export type OnboardingTargetModel = ReturnType<typeof useOnboardingTarget>;
export type SessionApiModel = ReturnType<typeof useSessionApi>;

export function sessionTitleFor(trimmedTitle: string, trimmedPrompt: string): string | null {
  if (trimmedTitle !== '') return trimmedTitle;
  return trimmedPrompt === '' ? null : deriveTitleFromText(trimmedPrompt, 72);
}

/** Only the target's chosen overrides are sent; empty strings mean "harness default". */
export function createSessionPayload(
  target: OnboardingTargetModel,
  placement: { readonly workspaceId: string; readonly cwd: string; readonly title: string | null },
) {
  return {
    adapterId: target.adapterId,
    cwd: placement.cwd,
    workspaceId: placement.workspaceId,
    ...(placement.title !== null ? { title: placement.title } : {}),
    ...(target.chosenModel !== '' ? { model: target.chosenModel } : {}),
    ...(target.chosenMode !== '' ? { permissionMode: target.chosenMode } : {}),
    ...(target.chosenEffort !== '' ? { effort: target.chosenEffort } : {}),
  };
}

/**
 * Prompt BEFORE handing the session over, then hand over a FRESH snapshot:
 * `created` predates the prompt, so its `idle` state would overwrite the live
 * `working` patch and the first turn would never show as running until a refresh.
 */
export async function sendFirstPrompt(
  sessionApi: SessionApiModel,
  created: Session,
  text: string,
  extra?: {
    readonly attachments?: PromptAttachmentInput[] | undefined;
    readonly references?: PromptReference[] | undefined;
  },
): Promise<Session> {
  const accepted = await sessionApi.prompt(created.id, {
    ...(text !== '' ? { text } : {}),
    ...(extra?.attachments !== undefined && extra.attachments.length > 0
      ? { attachments: extra.attachments }
      : {}),
    ...(extra?.references !== undefined && extra.references.length > 0
      ? { references: extra.references }
      : {}),
  });
  const fresh = await sessionApi.session(created.id).catch(() => undefined);
  return fresh ?? { ...created, state: accepted.state };
}
