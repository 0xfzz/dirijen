import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import {
  DEFAULT_QUICK_PROMPTS,
  PLUGIN_ID,
  type QuickPromptItem,
  type QuickPromptListResponse,
} from './shared.ts';

let hostSdk: ClientPluginSdk | null = null;

export function configureQuickPromptHost(sdk: ClientPluginSdk): () => void {
  hostSdk = sdk;
  return () => {
    if (hostSdk === sdk) hostSdk = null;
  };
}

export function getQuickPromptHost(): ClientPluginSdk | null {
  return hostSdk;
}

export async function fetchQuickPrompts(): Promise<QuickPromptListResponse> {
  if (!hostSdk?.api) {
    return { items: [...DEFAULT_QUICK_PROMPTS], customized: false };
  }
  return await hostSdk.api.call<QuickPromptListResponse>('GET', `/api/plugins/${PLUGIN_ID}/prompts`);
}

export async function saveQuickPrompts(items: readonly QuickPromptItem[]): Promise<QuickPromptListResponse> {
  if (!hostSdk?.api) {
    return { items: [...items], customized: true };
  }
  return await hostSdk.api.call<QuickPromptListResponse>('PUT', `/api/plugins/${PLUGIN_ID}/prompts`, {
    items,
  });
}

export async function resetQuickPrompts(): Promise<QuickPromptListResponse> {
  if (!hostSdk?.api) {
    return { items: [...DEFAULT_QUICK_PROMPTS], customized: false };
  }
  return await hostSdk.api.call<QuickPromptListResponse>('POST', `/api/plugins/${PLUGIN_ID}/prompts/reset`);
}
