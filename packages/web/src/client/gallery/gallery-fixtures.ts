/**
 * Deterministic, zero-network fixtures for the component gallery.
 *
 * Everything here is synthetic and neutral (`/workspace/...`, `example.com`)
 * so the gallery never exposes local machine paths from AGENTS.md §1. The same
 * mock client is injected behind `AppProvider`, `PaneActionsProvider` and
 * `SidebarActionsProvider`, letting the gallery mount production components
 * instead of maintaining copy-pasted mock markup.
 *
 * Data lives in `./fixtures/data.ts`, coordination tables in
 * `./fixtures/coordination.ts`, and the in-memory WireClient/EventHub in
 * `./fixtures/mock-client.ts`.
 */

export {
  GALLERY_COORDINATION_CATALOG,
  GALLERY_COORDINATION_EVENTS,
  GALLERY_COORDINATION_MESSAGES,
  GALLERY_COORDINATION_PARTICIPANTS,
} from './fixtures/coordination.ts';
export {
  GALLERY_ADAPTER_INFO,
  GALLERY_ADAPTERS,
  GALLERY_ATTENTION_REQUESTS,
  GALLERY_CWD,
  GALLERY_FILE_ENTRIES,
  GALLERY_GIT_CONTEXT,
  GALLERY_MANAGED_ADAPTER,
  GALLERY_MESSAGES,
  GALLERY_SESSION,
  GALLERY_SESSION_ID,
  GALLERY_SESSIONS,
  GALLERY_WORKSPACE,
  GALLERY_WORKSPACE_ID,
  GALLERY_WORKSPACES,
} from './fixtures/data.ts';
export { createGalleryEventHub, createGalleryMockClient } from './fixtures/mock-client.ts';
