import type {
  GitPanelBlobOutcome,
  GitPanelHistoryOutcome,
  GitPanelMode,
  GitPanelPatchesOutcome,
  GitPanelSide,
  GitPanelStatusOutcome,
  SessionGitContext,
} from '../../contracts/index.ts';
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';

export interface GitApi {
  gitContext(id: string): Promise<SessionGitContext>;
  gitHistory(id: string): Promise<GitPanelHistoryOutcome>;
  gitStatus(id: string, opts: { mode: GitPanelMode; commit?: string }): Promise<GitPanelStatusOutcome>;
  gitPatch(
    id: string,
    opts: { mode: GitPanelMode; commit?: string; paths: readonly string[] },
  ): Promise<GitPanelPatchesOutcome>;
  gitBlob(
    id: string,
    opts: { mode: GitPanelMode; commit?: string; side: GitPanelSide; path: string },
  ): Promise<GitPanelBlobOutcome>;
}

export function createGitApi(transport: HttpTransport): GitApi {
  return {
    gitContext: (id) => transport.call('GET', `/api/sessions/${enc(id)}/git/context`),
    gitHistory: (id) => transport.call('GET', `/api/sessions/${enc(id)}/git/history`),
    gitStatus: (id, opts) =>
      transport.call(
        'GET',
        `/api/sessions/${enc(id)}/git/status${query({
          mode: opts.mode,
          commit: opts.commit,
        })}`,
      ),
    gitPatch: (id, opts) => {
      const search = new URLSearchParams();
      search.set('mode', opts.mode);
      if (opts.commit !== undefined) search.set('commit', opts.commit);
      for (const p of opts.paths) search.append('path', p);
      return transport.call('GET', `/api/sessions/${enc(id)}/git/patch?${search.toString()}`);
    },
    gitBlob: (id, opts) =>
      transport.call(
        'GET',
        `/api/sessions/${enc(id)}/git/blob${query({
          mode: opts.mode,
          commit: opts.commit,
          side: opts.side,
          path: opts.path,
        })}`,
      ),
  };
}
