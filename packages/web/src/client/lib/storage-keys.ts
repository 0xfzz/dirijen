/**
 * Client storage keys in one place. New keys use the shared `dirijen-web:`
 * namespace from the client runtime; legacy keys are preserved verbatim so
 * existing stored state is never lost.
 */
import { CLIENT_STORAGE_PREFIX, clientStorageKey } from '@dirijen/web-sdk/client';

export { CLIENT_STORAGE_PREFIX };

export const STORAGE_KEYS = {
  animations: clientStorageKey('animations'),
  theme: clientStorageKey('theme'),
  registeredTheme: clientStorageKey('registered-theme'),
  filesSplit: clientStorageKey('files-split:v1'),
  gitSplit: clientStorageKey('git-split:v1'),
  promptDrafts: 'dirijen:session-drafts',
  agentAvatars: 'dirijen.agent-avatars.v1',
  offlineDb: 'dirijen-offline-cache',
  offlineEpochPrefix: 'dirijen-offline-cache-epoch:',
  crewPreferences: 'dirijen.crew.lifecycle.v1',
  pinnedPanels: 'dirijen.pinnedPanels.v1',
  lastTarget: 'dirijen:last-target',
  paneSwipeMode: 'dirijen.paneSwipeMode.v1',
  sessionTitles: 'dirijen:session-titles:v1',
  collapsedWorkspaces: 'dirijen:collapsed-workspaces:v1',
  attentionNotifications: 'dirijen.attention.notifications.v1',
  reviewDrafts: clientStorageKey('review-drafts:v1'),
} as const;

export const ANIMATIONS_STORAGE_KEY = STORAGE_KEYS.animations;
export const THEME_STORAGE_KEY = STORAGE_KEYS.theme;
export const REGISTERED_THEME_STORAGE_KEY = STORAGE_KEYS.registeredTheme;
export const FILES_SPLIT_STORAGE_KEY = STORAGE_KEYS.filesSplit;
export const GIT_SPLIT_STORAGE_KEY = STORAGE_KEYS.gitSplit;
export const PROMPT_DRAFT_STORAGE_KEY = STORAGE_KEYS.promptDrafts;
export const AGENT_AVATAR_STORAGE_KEY = STORAGE_KEYS.agentAvatars;
export const CREW_PREFERENCES_STORAGE_KEY = STORAGE_KEYS.crewPreferences;
export const PINNED_PANELS_STORAGE_KEY = STORAGE_KEYS.pinnedPanels;
export const LAST_TARGET_STORAGE_KEY = STORAGE_KEYS.lastTarget;
export const PANE_SWIPE_STORAGE_KEY = STORAGE_KEYS.paneSwipeMode;
export const SESSION_TITLE_STORAGE_KEY = STORAGE_KEYS.sessionTitles;
export const COLLAPSED_WORKSPACES_STORAGE_KEY = STORAGE_KEYS.collapsedWorkspaces;
export const ATTENTION_NOTIFICATIONS_STORAGE_KEY = STORAGE_KEYS.attentionNotifications;
export const REVIEW_DRAFTS_STORAGE_KEY = STORAGE_KEYS.reviewDrafts;
