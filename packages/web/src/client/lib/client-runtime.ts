/**
 * Host client-runtime composition root.
 *
 * Creates the single runtime for this browser host (or adopts the lazily created
 * default if module-init built-in registrations already touched it), installs
 * the host display adapter/enhancers, and makes it the legacy default shared by
 * not-yet-migrated modules and the app tree's `<ClientRuntimeProvider>`.
 */
import {
  type ClientRuntime,
  createClientRuntime,
  createIndexedDbArtifactStore,
  getDefaultClientRuntime,
  hasDefaultClientRuntime,
  installDefaultClientRuntime,
} from '@dirijen/web-sdk/client';
import { defaultDisplayAdapter } from '../display/adapter.tsx';
import { hostDisplayRenderEnhancers } from '../display/renderer.tsx';

export const hostClientRuntime: ClientRuntime = hasDefaultClientRuntime()
  ? getDefaultClientRuntime()
  : createClientRuntime({
      artifactStore: createIndexedDbArtifactStore(),
      displayAdapter: defaultDisplayAdapter,
      displayEnhancers: hostDisplayRenderEnhancers,
    });

hostClientRuntime.display.setAdapter(defaultDisplayAdapter);
hostClientRuntime.display.setEnhancers(hostDisplayRenderEnhancers);
hostClientRuntime.composer.setArtifactStore(createIndexedDbArtifactStore());
installDefaultClientRuntime(hostClientRuntime);
