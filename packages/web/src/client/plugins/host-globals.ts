/**
 * Lazy-loaded host SDK globals registered on `window.__DIRIJEN_HOST__` when at
 * least one browser plugin bundle (`plugin.clientUrl`) needs to resolve shared
 * host modules at runtime. Keeping this out of `main.tsx` lets `app.js`
 * tree-shake unused SDK/UI primitives when no client plugins are installed.
 */

import * as WebSdk from '@dirijen/web-sdk';
import * as WebSdkClient from '@dirijen/web-sdk/client';
import * as WebSdkDisplay from '@dirijen/web-sdk/display';
import * as WebSdkUi from '@dirijen/web-sdk/ui';
import * as WebSdkUiFormat from '@dirijen/web-sdk/ui/format';
import * as WebSdkUiUtils from '@dirijen/web-sdk/ui/utils';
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
    '@dirijen/web-sdk': WebSdk,
    '@dirijen/web-sdk/display': WebSdkDisplay,
    '@dirijen/web-sdk/ui': WebSdkUi,
    '@dirijen/web-sdk/ui/utils': WebSdkUiUtils,
    '@dirijen/web-sdk/ui/format': WebSdkUiFormat,
    '@dirijen/web-sdk/client': WebSdkClient,
  };

  (window as unknown as { __DIRIJEN_HOST__?: unknown }).__DIRIJEN_HOST__ = {
    version: '0.1.0',
    modules: hostModules,
    resolve(specifier: string) {
      return hostModules[specifier] ?? null;
    },
  };
}
