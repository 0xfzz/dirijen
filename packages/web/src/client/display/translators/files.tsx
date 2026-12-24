/**
 * Built-in file-preview translator (priority 0).
 *
 * Resolves the preview adapter from the registry (the caller's, or the default)
 * and renders it as a `custom` node. A plugin translator for `domain:
 * 'file.preview'` can use this to preview new file kinds in every surface.
 */
import type { DisplayTranslator } from '@dirijen/web-sdk/display';
import { defaultFilePreviewRegistry } from '../../files/previewers/registry.tsx';
import type { FilePreviewAdapterContext, FilePreviewRegistry } from '../../files/previewers/types.tsx';
import { resolveFilePreviewTranslation } from './logic.ts';

export interface FilePreviewDisplayPayload {
  readonly ctx: FilePreviewAdapterContext;
  readonly registry?: FilePreviewRegistry;
}

export const filePreviewTranslator: DisplayTranslator = {
  id: 'builtin:file-preview',
  pluginId: 'builtin',
  priority: 0,
  domains: ['file.preview'],
  translate(input) {
    const resolved = resolveFilePreviewTranslation(input.payload, defaultFilePreviewRegistry);
    if (resolved === null) return null;
    const { ctx, adapter } = resolved;
    return {
      id: input.id,
      sourcePluginId: 'builtin',
      body: { type: 'custom', render: () => adapter.render(ctx) },
    };
  },
};
