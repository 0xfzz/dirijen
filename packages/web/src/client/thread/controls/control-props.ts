import type { AdapterInfo, Session } from '@dirijen/web-sdk';
import type { AdapterApi, SessionApi } from '@dirijen/web-sdk/client';

export type SessionControlClient = Pick<
  SessionApi,
  'setModel' | 'setMode' | 'setConfig' | 'shell' | 'stopTask' | 'messages' | 'rollback' | 'exportSession'
> &
  Pick<AdapterApi, 'adapterModels'>;

/** What every per-session control needs: its client port, the session, and its adapter. */
export interface ControlProps<TClient = SessionControlClient> {
  client: TClient;
  session: Session;
  /**
   * The harness declaration. `undefined` while it is being read — a control
   * shows that it is waiting rather than assuming a capability.
   */
  adapter: AdapterInfo | undefined;
}
