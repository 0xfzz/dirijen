/**
 * Pre-scan enabled `harness:provider` plugins before `createDirijen` starts.
 */

import { errorMessage } from '@dirijen/protocol';
import type { SqlDatabase } from '@dirijen/web-sdk/server';
import { grantedCapabilities, resolvePluginOrder } from '@dirijen/web-sdk/server';
import type { CodeTrust } from '../../code-trust.ts';
import type { HarnessProvider } from '../../harness-registry.ts';
import type { LogBuffer } from '../../log-buffer.ts';
import { discoverPlugins, type PluginSource } from '../discovery.ts';
import { importPluginEntryModule } from '../server-entry.ts';
import { createSqlitePluginLifecycleStore } from '../store.ts';

export async function discoverPluginHarnessProviders(options: {
  readonly db: SqlDatabase;
  readonly sources: readonly PluginSource[];
  readonly safeMode?: boolean;
  readonly trust?: CodeTrust;
  readonly logBuffer?: LogBuffer;
}): Promise<HarnessProvider[]> {
  const discovered = await discoverPlugins(options.sources);
  const store = createSqlitePluginLifecycleStore(options.db);
  const resolved = resolvePluginOrder(discovered);
  const out: HarnessProvider[] = [];

  for (const plugin of resolved.order) {
    // Source tiers derive layer; bundled builtin plugins have layer `builtin`,
    // while workspace/user manifests cannot promote themselves into safe mode.
    if (options.safeMode === true && plugin.layer !== 'builtin') continue;
    const persisted = store.load(plugin.id);
    if (persisted?.enabled === false) continue;
    const caps = grantedCapabilities(plugin);
    if (!caps.includes('harness:provider')) continue;

    try {
      if (!plugin.manifest.server) continue;
      await options.trust?.assertTrusted(plugin.root);
      const mod = await importPluginEntryModule(plugin);
      if (mod === null) continue;
      const typed = mod as {
        harnessProvider?: HarnessProvider;
        harnessProviders?: readonly HarnessProvider[];
        default?: { harnessProvider?: HarnessProvider; harnessProviders?: readonly HarnessProvider[] };
      };
      const single = typed.harnessProvider ?? typed.default?.harnessProvider;
      const multi = typed.harnessProviders ?? typed.default?.harnessProviders;
      if (single) out.push(single);
      if (multi) out.push(...multi);
    } catch (error) {
      // Malformed provider plugins are isolated later during full plugin boot.
      options.logBuffer?.push({
        level: 'warn',
        source: 'web',
        message: `failed to pre-load harness provider plugin '${plugin.id}'`,
        data: { error: errorMessage(error) },
      });
    }
  }
  return out;
}
