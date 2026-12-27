import type { AdapterInfo, AdapterNativeResponse, Session } from '@dirijen/web-sdk';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAdapterApi, useSessionApi } from '../../hooks/app-context.tsx';
import { type Refusal, refusalOf } from '../controls/refusal.tsx';
import { saveLastTarget } from './last-target.ts';

/**
 * Loads, filters, and resumes native past conversations for the selected
 * assistant inside `OnboardingState`.
 */
export function useNativeResume({
  active,
  adapterId,
  adapter,
  cwd,
  validateWorkspace,
  resolveTargetWorkspaceId,
  effort = '',
  onSessionCreated,
  onRefusal,
}: {
  active: boolean;
  adapterId: string;
  adapter: AdapterInfo | undefined;
  cwd: string;
  validateWorkspace: () => boolean;
  resolveTargetWorkspaceId: () => Promise<string>;
  /** Selected onboarding effort, forwarded as a launch fact on resume. */
  effort?: string | undefined;
  onSessionCreated?: ((session: Session) => void) | undefined;
  onRefusal: (refusal: Refusal | null) => void;
}) {
  const adapterApi = useAdapterApi();
  const sessionApi = useSessionApi();

  const [resumeScope, setResumeScope] = useState<'all' | 'folder'>('all');
  const [resumeQuery, setResumeQuery] = useState('');
  const [past, setPast] = useState<AdapterNativeResponse | undefined>(undefined);
  const [pastLoading, setPastLoading] = useState(false);
  const [resumingId, setResumingId] = useState<string | null>(null);

  const canResume = adapter?.session.importable === true;

  useEffect(() => {
    if (!active || adapterId === '' || !canResume) {
      if (!canResume) setPast(undefined);
      return;
    }
    const folder = cwd.trim();
    if (resumeScope === 'folder' && folder === '') {
      setPast([]);
      return;
    }

    let live = true;
    setPastLoading(true);
    void adapterApi
      .adapterNative(adapterId, resumeScope === 'folder' ? { cwd: folder } : {})
      .then((list) => {
        if (live) setPast(list);
      })
      .catch(() => {
        if (live) setPast(undefined);
      })
      .finally(() => {
        if (live) setPastLoading(false);
      });

    return () => {
      live = false;
    };
  }, [active, adapterApi, adapterId, canResume, cwd, resumeScope]);

  const filteredPast = useMemo(() => {
    const list = past ?? [];
    const q = resumeQuery.trim().toLowerCase();
    if (q === '') return list;
    return list.filter(
      (item) =>
        (item.title ?? '').toLowerCase().includes(q) ||
        item.nativeId.toLowerCase().includes(q) ||
        (item.cwd ?? '').toLowerCase().includes(q),
    );
  }, [past, resumeQuery]);

  const resetPast = useCallback(() => setPast(undefined), []);

  const resumeConversation = useCallback(
    (nativeId: string, nativeCwd: string | undefined, nativeTitle: string | undefined): void => {
      const targetCwd = (nativeCwd && nativeCwd.trim() !== '' ? nativeCwd : cwd).trim();
      if (resumingId !== null || targetCwd === '') return;
      if (!validateWorkspace()) return;

      setResumingId(nativeId);
      onRefusal(null);
      void resolveTargetWorkspaceId()
        .then((resolvedWsId) =>
          sessionApi.resumeNative({
            adapterId,
            nativeId,
            cwd: targetCwd,
            workspaceId: resolvedWsId,
            ...(nativeTitle ? { title: nativeTitle } : {}),
            ...(effort !== '' ? { effort } : {}),
          }),
        )
        .then((opened) => {
          saveLastTarget(opened.workspaceId, targetCwd);
          onSessionCreated?.(opened);
        })
        .catch((error: unknown) => onRefusal(refusalOf(error)))
        .finally(() => setResumingId(null));
    },
    [
      adapterId,
      cwd,
      effort,
      onRefusal,
      onSessionCreated,
      resolveTargetWorkspaceId,
      resumingId,
      sessionApi,
      validateWorkspace,
    ],
  );

  return {
    canResume,
    resumeScope,
    setResumeScope,
    resumeQuery,
    setResumeQuery,
    pastLoading,
    filteredPast,
    resumingId,
    resetPast,
    resumeConversation,
  };
}
