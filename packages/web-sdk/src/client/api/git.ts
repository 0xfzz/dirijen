import type {
  GitPanelBlobOutcome,
  GitPanelHistoryOutcome,
  GitPanelMode,
  GitPanelPatchesOutcome,
  GitPanelSide,
  GitPanelStatusOutcome,
  SessionGitContext,
} from '../../contracts/index.ts';
import { enc, type HttpTransport } from '../runtime/http-transport.ts';
import {
  gitBlobDecoder,
  gitContextDecoder,
  gitHistoryDecoder,
  gitPatchDecoder,
  gitStatusDecoder,
} from '../runtime/wire-feature-schemas.ts';
import { apiCall } from './call.ts';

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
    gitContext: (id) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/git/context`,
        decode: gitContextDecoder,
      }),
    gitHistory: (id) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/git/history`,
        decode: gitHistoryDecoder,
      }),
    gitStatus: (id, opts) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/git/status`,
        query: {
          mode: opts.mode,
          commit: opts.commit,
        },
        decode: gitStatusDecoder,
      }),
    gitPatch: (id, opts) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/git/patch`,
        query: {
          mode: opts.mode,
          commit: opts.commit,
          path: opts.paths,
        },
        decode: gitPatchDecoder,
      }),
    gitBlob: (id, opts) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/git/blob`,
        query: {
          mode: opts.mode,
          commit: opts.commit,
          side: opts.side,
          path: opts.path,
        },
        decode: gitBlobDecoder,
      }),
  };
}
