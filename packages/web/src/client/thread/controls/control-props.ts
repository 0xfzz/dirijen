import type { AdapterInfo, Session } from '../../../shared/api.ts';
import type { WireClient } from '../../lib/api.ts';

/** What every per-session control needs: the client, the session, and its adapter. */
export interface ControlProps {
  client: WireClient;
  session: Session;
  /**
   * The harness declaration. `undefined` while it is being read — a control
   * shows that it is waiting rather than assuming a capability.
   */
  adapter: AdapterInfo | undefined;
}
