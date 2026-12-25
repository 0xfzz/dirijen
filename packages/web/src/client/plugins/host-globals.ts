/**
 * Lazy-loaded host SDK globals registered on `window.__DIRIJEN_HOST__` when at
 * least one browser plugin bundle (`plugin.clientUrl`) needs to resolve shared
 * host modules at runtime. Keeping this out of `main.tsx` lets `app.js`
 * tree-shake unused SDK/UI primitives when no client plugins are installed.
 *
 * For `@phosphor-icons/react`, we intentionally expose ONLY its tiny `IconContext`
 * carrier (`@phosphor-icons/react/lib/context`) so plugins keep tree-shaking
 * icons individually while inheriting the host's `<IconContext.Provider>`.
 */

import * as WebSdk from '@dirijen/web-sdk';
import { APP_VERSION } from '@dirijen/web-sdk';
import * as WebSdkAdapters from '@dirijen/web-sdk/adapters';
import * as WebSdkClient from '@dirijen/web-sdk/client';
import * as WebSdkClientHooks from '@dirijen/web-sdk/client/hooks';
import * as WebSdkHookCompactViewport from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import * as WebSdkHookContainerSplit from '@dirijen/web-sdk/client/hooks/use-container-split';
import * as WebSdkHookKeyboardCollapse from '@dirijen/web-sdk/client/hooks/use-keyboard-collapse-viewport';
import * as WebSdkHookShellLayout from '@dirijen/web-sdk/client/hooks/use-shell-layout';
import * as WebSdkHookVisualViewport from '@dirijen/web-sdk/client/hooks/use-visual-viewport';
import * as WebSdkClientPluginsReact from '@dirijen/web-sdk/client/plugins/react';
import * as WebSdkClientResponsive from '@dirijen/web-sdk/client/runtime/responsive';
import * as WebSdkContracts from '@dirijen/web-sdk/contracts';
import * as WebSdkDisplay from '@dirijen/web-sdk/display';
import * as WebSdkPlugins from '@dirijen/web-sdk/plugins';
import * as WebSdkUi from '@dirijen/web-sdk/ui';
import * as WebSdkUiFormat from '@dirijen/web-sdk/ui/format';
import * as WebSdkUiUtils from '@dirijen/web-sdk/ui/utils';
import { IconContext } from '@phosphor-icons/react';
import * as React from 'react';
import * as ReactJsxRuntime from 'react/jsx-runtime';
import * as ReactDOM from 'react-dom';
import * as ReactDomClient from 'react-dom/client';

let installed = false;

export function ensureHostGlobals(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  const hostModules: Record<string, unknown> = {
    react: React,
    'react-dom': ReactDOM,
    'react-dom/client': ReactDomClient,
    'react/jsx-runtime': ReactJsxRuntime,
    'react/jsx-dev-runtime': {
      Fragment: ReactJsxRuntime.Fragment,
      jsxDEV: (type: unknown, props: unknown, key: unknown, isStaticChildren?: boolean) =>
        (isStaticChildren ? ReactJsxRuntime.jsxs : ReactJsxRuntime.jsx)(
          type as never,
          props as never,
          key as never,
        ),
    },
    '@phosphor-icons/react/lib/context': { IconContext },
    '@dirijen/web-sdk': WebSdk,
    '@dirijen/web-sdk/adapters': WebSdkAdapters,
    '@dirijen/web-sdk/contracts': WebSdkContracts,
    '@dirijen/web-sdk/plugins': WebSdkPlugins,
    '@dirijen/web-sdk/display': WebSdkDisplay,
    '@dirijen/web-sdk/ui': WebSdkUi,
    '@dirijen/web-sdk/ui/utils': WebSdkUiUtils,
    '@dirijen/web-sdk/ui/format': WebSdkUiFormat,
    '@dirijen/web-sdk/client': WebSdkClient,
    '@dirijen/web-sdk/client/hooks': WebSdkClientHooks,
    '@dirijen/web-sdk/client/hooks/use-compact-viewport': WebSdkHookCompactViewport,
    '@dirijen/web-sdk/client/hooks/use-container-split': WebSdkHookContainerSplit,
    '@dirijen/web-sdk/client/hooks/use-keyboard-collapse-viewport': WebSdkHookKeyboardCollapse,
    '@dirijen/web-sdk/client/hooks/use-shell-layout': WebSdkHookShellLayout,
    '@dirijen/web-sdk/client/hooks/use-visual-viewport': WebSdkHookVisualViewport,
    '@dirijen/web-sdk/client/runtime/responsive': WebSdkClientResponsive,
    '@dirijen/web-sdk/client/plugins/react': WebSdkClientPluginsReact,
  };

  Reflect.set(window, '__DIRIJEN_HOST__', {
    version: APP_VERSION,
    modules: hostModules,
    resolve(specifier: string) {
      return hostModules[specifier] ?? null;
    },
  });
}
