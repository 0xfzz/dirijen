/** Phone widths, where the app navigates list → conversation like a native app. */
import { useMediaQuery } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';

/** Matches the `max-md` width at which the sessions sheet covers the screen. */
const PHONE_QUERY = '(max-width: 767px)';

export function usePhoneViewport(): boolean {
  return useMediaQuery(PHONE_QUERY);
}
