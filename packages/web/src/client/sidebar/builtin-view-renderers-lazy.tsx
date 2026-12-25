import { lazy, Suspense } from 'react';
import type { BuiltinSidebarViewRenderers, SidebarViewHostRenderContext } from './builtin-views.ts';

type BuiltinViewComponents = typeof import('./builtin-view-components.tsx');

let cachedComponents: BuiltinViewComponents | null = null;

// Warm the code-split sidebar chunk as soon as the shell module loads, and keep
// the resolved module so subsequent renders (including returning from an
// overlay route) mount the built-in views synchronously.
void import('./builtin-view-components.tsx').then((mod) => {
  cachedComponents = mod;
});

const LazyWorkspacesView = lazy(() =>
  import('./builtin-view-components.tsx').then((mod) => ({ default: mod.WorkspacesView })),
);
const LazyPanesView = lazy(() =>
  import('./builtin-view-components.tsx').then((mod) => ({ default: mod.PanesView })),
);
const LazyWorkspacesToolbar = lazy(() =>
  import('./builtin-view-components.tsx').then((mod) => ({ default: mod.WorkspacesToolbar })),
);

function WorkspacesViewHost({ model }: { readonly model: SidebarViewHostRenderContext['model'] }) {
  const cached = cachedComponents;
  if (cached !== null) {
    const View = cached.WorkspacesView;
    return <View model={model} />;
  }
  return (
    <Suspense fallback={<nav aria-label="Conversation history" className="px-2 pt-0.5 pb-3" />}>
      <LazyWorkspacesView model={model} />
    </Suspense>
  );
}

function PanesViewHost({ model }: { readonly model: SidebarViewHostRenderContext['model'] }) {
  const cached = cachedComponents;
  if (cached !== null) {
    const View = cached.PanesView;
    return <View model={model} />;
  }
  return (
    <Suspense fallback={null}>
      <LazyPanesView model={model} />
    </Suspense>
  );
}

function WorkspacesToolbarHost({ model }: { readonly model: SidebarViewHostRenderContext['model'] }) {
  const cached = cachedComponents;
  if (cached !== null) {
    const Toolbar = cached.WorkspacesToolbar;
    return <Toolbar model={model} />;
  }
  return (
    <Suspense fallback={null}>
      <LazyWorkspacesToolbar model={model} />
    </Suspense>
  );
}

/** Code-split built-in sidebar renderers for the app composition root. */
export const lazyBuiltinSidebarViewRenderers: BuiltinSidebarViewRenderers = {
  workspaces: {
    render: ({ model }: SidebarViewHostRenderContext) => <WorkspacesViewHost model={model} />,
    toolbar: ({ model }: SidebarViewHostRenderContext) => <WorkspacesToolbarHost model={model} />,
  },
  panes: {
    render: ({ model }: SidebarViewHostRenderContext) => <PanesViewHost model={model} />,
  },
};
