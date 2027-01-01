/**
 * On a phone the session list is a full page, and it is where the app starts:
 * opening the home route with existing conversations lands on the picker.
 */
import { useEffect, useRef } from 'react';
import { usePhoneViewport } from './use-phone-viewport.ts';

export function usePhoneSessionStart({
  loading,
  atHome,
  hasSessions,
  openSessions,
}: {
  readonly loading: boolean;
  readonly atHome: boolean;
  readonly hasSessions: boolean;
  readonly openSessions: () => void;
}): void {
  const phone = usePhoneViewport();
  const decided = useRef(false);

  // Decided once, after the first load: a deep link, a later "new chat", or a
  // rotation must never be interrupted by the list reopening.
  useEffect(() => {
    if (decided.current || loading) return;
    decided.current = true;
    if (phone && atHome && hasSessions) openSessions();
  }, [atHome, hasSessions, loading, openSessions, phone]);
}
