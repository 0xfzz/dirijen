import type {
  CreatePaneBody,
  PaneResponse,
  PanesListResponse,
  UpdatePaneBody,
} from '../../contracts/index.ts';
import { enc, type HttpTransport } from '../runtime/http-transport.ts';

export interface PaneApi {
  panes(): Promise<PanesListResponse>;
  pane(id: string): Promise<PaneResponse>;
  createPane(body: CreatePaneBody): Promise<PaneResponse>;
  updatePane(id: string, body: UpdatePaneBody): Promise<PaneResponse>;
  deletePane(id: string): Promise<void>;
}

export function createPaneApi(transport: HttpTransport): PaneApi {
  return {
    panes: () => transport.call('GET', '/api/panes'),
    pane: (id) => transport.call('GET', `/api/panes/${enc(id)}`),
    createPane: (body) => transport.call('POST', '/api/panes', body),
    updatePane: (id, body) => transport.call('PATCH', `/api/panes/${enc(id)}`, body),
    deletePane: (id) => transport.call('DELETE', `/api/panes/${enc(id)}`),
  };
}
