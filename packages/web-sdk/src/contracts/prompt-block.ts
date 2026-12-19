/**
 * Browser-safe re-export of the shared Dirijen prompt-block builder so UI
 * previews can render the same structured block model the server injects.
 */
export {
  createDirijenBlockPrompt,
  createDirijenCustomBlock,
  type DirijenBlockAttributes,
  type DirijenBlockAttributeValue,
  type DirijenBlockPrompt,
  type DirijenBlockPromptOptions,
  type DirijenCustomBlock,
  type DirijenCustomBlockData,
  type DirijenCustomBlockOptions,
  type DirijenPromptBlockData,
} from '@dirijen/protocol';
