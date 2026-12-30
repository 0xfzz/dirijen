import { isRecord } from '@dirijen/web-sdk';
import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { PullRequestButton } from './pull-request-button.tsx';
import { PLUGIN_ID } from './shared.ts';

export function activate(sdk: ClientPluginSdk): () => void {
  const call = sdk.api?.call;
  if (call === undefined) throw new Error('the pull-request plugin needs the host API port');
  return sdk.ui.slot('git.panel.actions', {
    id: `${PLUGIN_ID}:open`,
    render: (context) => {
      const sessionId = isRecord(context) ? context['sessionId'] : undefined;
      return typeof sessionId === 'string' ? (
        <PullRequestButton key={sessionId} call={call} sessionId={sessionId} />
      ) : null;
    },
  });
}

export default { activate };
