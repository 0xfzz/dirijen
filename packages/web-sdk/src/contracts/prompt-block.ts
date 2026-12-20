/**
 * Browser-safe re-export of the Dirijen prompt-block runtime module so UI
 * previews and plugin reference code share the runtime's block model.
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
  type DirijenPromptBlockMatch,
  findDirijenPromptBlocks,
  parseDirijenPromptBlock,
  parseDirijenPromptBlocks,
} from '@dirijen/protocol/prompt-block';
