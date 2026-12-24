/**
 * DIRECT — exercises `packages/web-sdk/src/contracts/file-kind.ts`
 * (`classifyFile`, `isVisualSourceFilename`, `mimeTypeFor`, `assetMimeTypeFor`,
 * `extensionForMimeType`, `resolveAttachmentMediaType`, `languageFromPath`, and
 * preview/search constants), `packages/web-sdk/src/contracts/attachments.ts`
 * (`normalizeWorkspaceAttachmentPath`, `isWorkspaceAttachmentPath`),
 * `packages/web-sdk/src/contracts/git-types.ts` (`isRepoPath`, `isCommitSha`),
 * `packages/web-sdk/src/contracts/coordination.ts` (`isChannelAddress`,
 * `channelSlug`, `channelAddress`, address/recipe prefixes),
 * `packages/web-sdk/src/contracts/coordination-mentions.ts`
 * (`create/renderCoordinationMentionBlock`, `coordinationMentionTemplateEntryOfReference`),
 * `packages/web-sdk/src/contracts/api.ts` (`asWorkspaceId`, `asPaneId`,
 * `isWorkspaceId`, `isPaneId`, pane templates/limits), and `packages/web-sdk/src/contracts/prompt-block.ts`
 * (re-exported prompt-block parser used to inspect rendered mention markup).
 * `packages/web-sdk/src/contracts/adapters.ts` is a types-only DTO contract:
 * its type vocabulary is imported and compile-checked; it has no runtime logic.
 *
 * State: `lastCase` selects one of 34 fixture scenarios; `caseHolds` records
 * the evaluated result (one-time evaluation from the initial state).
 * Bounds: fixed literal fixtures.
 * Properties: file classification precedence and case-insensitive extension
 * matching; MIME/extension/attachment-type resolution; attachment path
 * containment; repo-path/commit-sha validation; channel address helpers;
 * mention-block rendering and reference-to-template mapping; branded id
 * guards; prompt-block parse of rendered mentions.
 * Exclusions: filesystem size limits enforcement (constants modeled only),
 * actual file content, mention skill markup consumers.
 */
import type { AdapterIconUrls } from '../src/contracts/adapters.ts';
import {
  asPaneId,
  asWorkspaceId,
  isPaneId,
  isWorkspaceId,
  MAX_WORKSPACE_PANE_SESSIONS,
  PANE_GRID_TEMPLATES,
} from '../src/contracts/api.ts';
import {
  ATTACHMENT_WORKSPACE_DIR,
  isWorkspaceAttachmentPath,
  normalizeWorkspaceAttachmentPath,
} from '../src/contracts/attachments.ts';
import {
  CHANNEL_ADDRESS_PREFIX,
  channelAddress,
  channelSlug,
  isChannelAddress,
  RECIPE_EVENT_PREFIX,
} from '../src/contracts/coordination.ts';
import {
  COORDINATION_MENTIONS_TAG,
  coordinationMentionTemplateEntryOfReference,
  createCoordinationMentionBlock,
  renderCoordinationMentionBlock,
} from '../src/contracts/coordination-mentions.ts';
import {
  assetMimeTypeFor,
  classifyFile,
  DOCUMENT_PREVIEW_MAX_BYTES,
  extensionForMimeType,
  IMAGE_PREVIEW_MAX_BYTES,
  isVisualSourceFilename,
  languageFromPath,
  MAX_DIR_ENTRIES,
  MAX_SEARCH_RESULTS,
  mimeTypeFor,
  resolveAttachmentMediaType,
  TEXT_PREVIEW_MAX_BYTES,
} from '../src/contracts/file-kind.ts';
import { isCommitSha, isRepoPath } from '../src/contracts/git-types.ts';
import { type DirijenPromptBlockData, parseDirijenPromptBlock } from '../src/contracts/prompt-block.ts';

type CaseId =
  | 'classify_formats'
  | 'classify_basenames'
  | 'classify_visual_source'
  | 'preview_constants'
  | 'asset_mime'
  | 'extension_for_mime'
  | 'mime_for_name'
  | 'resolve_attachment_media_type'
  | 'language_from_path'
  | 'attachment_paths'
  | 'attachment_rejections'
  | 'repo_paths'
  | 'commit_shas'
  | 'channel_helpers'
  | 'channel_prefixes'
  | 'mention_empty'
  | 'mention_attach_render'
  | 'mention_spawn_render'
  | 'mention_attr_cleanup'
  | 'mention_reference_attach'
  | 'mention_reference_spawn'
  | 'mention_reference_rejected'
  | 'branded_ids'
  | 'pane_templates';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const parseBlock = (rendered: string): DirijenPromptBlockData | null => parseDirijenPromptBlock(rendered);

const sampleIcons = (): AdapterIconUrls => ({ light: './assets/light.svg', dark: './assets/dark.svg' });

const evaluate = (id: CaseId): boolean => {
  if (id === 'classify_formats') {
    return (
      classifyFile('README.md') === 'markdown' &&
      classifyFile('photo.PNG') === 'image' &&
      classifyFile('paper.pdf') === 'pdf' &&
      classifyFile('song.MP3') === 'audio' &&
      classifyFile('clip.mov') === 'video' &&
      classifyFile('bundle.tar.gz') === 'archive' &&
      classifyFile('report.docx') === 'document' &&
      classifyFile('sheet.xlsx') === 'spreadsheet' &&
      classifyFile('slides.pptx') === 'presentation' &&
      classifyFile('data.csv') === 'csv' &&
      classifyFile('app.ts') === 'text' &&
      classifyFile('mystery.bin') === 'binary'
    );
  }
  if (id === 'classify_basenames') {
    return (
      classifyFile('Dockerfile') === 'text' &&
      classifyFile('.env.local') === 'text' &&
      classifyFile('.gitignore') === 'text' &&
      classifyFile('LICENSE') === 'text' &&
      classifyFile('tool.unknown') === 'binary' &&
      classifyFile('') === 'binary'
    );
  }
  if (id === 'classify_visual_source') {
    return (
      isVisualSourceFilename('diagram.svg') &&
      isVisualSourceFilename('page.HTML') &&
      isVisualSourceFilename('notebook.ipynb') &&
      !isVisualSourceFilename('app.ts') &&
      !isVisualSourceFilename('photo.png')
    );
  }
  if (id === 'preview_constants') {
    return (
      TEXT_PREVIEW_MAX_BYTES === 2 * 1024 * 1024 &&
      IMAGE_PREVIEW_MAX_BYTES === 20 * 1024 * 1024 &&
      DOCUMENT_PREVIEW_MAX_BYTES === 50 * 1024 * 1024 &&
      MAX_DIR_ENTRIES === 500 &&
      MAX_SEARCH_RESULTS === 200
    );
  }
  if (id === 'asset_mime') {
    return (
      assetMimeTypeFor('icon.svg') === 'image/svg+xml' &&
      assetMimeTypeFor('notes.txt') === 'text/plain; charset=utf-8' &&
      assetMimeTypeFor('mod.wasm') === 'application/wasm' &&
      assetMimeTypeFor('app.json') === 'application/json; charset=utf-8' &&
      assetMimeTypeFor('blob.bin') === 'application/octet-stream' &&
      assetMimeTypeFor('unknown.zzz') === 'application/octet-stream'
    );
  }
  if (id === 'extension_for_mime') {
    return (
      extensionForMimeType('image/png') === '.png' &&
      extensionForMimeType('IMAGE/JPG; q=1') === '.jpg' &&
      extensionForMimeType('text/markdown') === '.md' &&
      extensionForMimeType('application/json') === '.json' &&
      extensionForMimeType('application/x-unknown') === '' &&
      extensionForMimeType('') === ''
    );
  }
  if (id === 'mime_for_name') {
    return (
      mimeTypeFor('icon.svg') === 'image/svg+xml' &&
      mimeTypeFor('notes.md') === 'text/plain; charset=utf-8' &&
      mimeTypeFor('app.ts') === 'text/plain; charset=utf-8' &&
      mimeTypeFor('data.csv') === 'text/csv; charset=utf-8' &&
      mimeTypeFor('report.docx') ===
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document' &&
      mimeTypeFor('mystery.zzz') === null
    );
  }
  if (id === 'resolve_attachment_media_type') {
    return (
      resolveAttachmentMediaType('Image/PNG; charset=x') === 'image/png' &&
      resolveAttachmentMediaType('application/octet-stream', 'photo.png') === 'image/png' &&
      resolveAttachmentMediaType(undefined, 'notes.txt') === 'text/plain' &&
      resolveAttachmentMediaType('bad type', 'notes.md') === 'text/plain' &&
      resolveAttachmentMediaType('application/octet-stream', 'mystery.zzz') === 'application/octet-stream' &&
      resolveAttachmentMediaType(undefined) === 'application/octet-stream'
    );
  }
  if (id === 'language_from_path') {
    return (
      languageFromPath('src/app.ts?raw=1') === 'ts' &&
      languageFromPath('styles.scss') === 'css' &&
      languageFromPath('index.htm') === 'html' &&
      languageFromPath('Dockerfile') === 'sh' &&
      languageFromPath('Makefile?x') === 'sh' &&
      languageFromPath('README') === 'text' &&
      languageFromPath('file.unknownext') === 'unknownext'
    );
  }
  if (id === 'attachment_paths') {
    const path = `${ATTACHMENT_WORKSPACE_DIR}/session/shot.png`;
    return (
      ATTACHMENT_WORKSPACE_DIR === '.ansambel/attachments' &&
      normalizeWorkspaceAttachmentPath(path) === path &&
      normalizeWorkspaceAttachmentPath(' .ansambel\\attachments\\a.txt ') === '.ansambel/attachments/a.txt' &&
      isWorkspaceAttachmentPath(path) &&
      isWorkspaceAttachmentPath('.ansambel/attachments/a/b/c.png')
    );
  }
  if (id === 'attachment_rejections') {
    return (
      normalizeWorkspaceAttachmentPath('other/a.txt') === null &&
      normalizeWorkspaceAttachmentPath('.ansambel/attachments/') === null &&
      normalizeWorkspaceAttachmentPath('.ansambel/attachments/../etc') === null &&
      normalizeWorkspaceAttachmentPath('.ansambel/attachments/./a') === null &&
      normalizeWorkspaceAttachmentPath('.ansambel/attachments/a//b') === null &&
      normalizeWorkspaceAttachmentPath('/.ansambel/attachments/a') === null &&
      !isWorkspaceAttachmentPath('../escape')
    );
  }
  if (id === 'repo_paths') {
    return (
      isRepoPath('src/a.ts') &&
      isRepoPath('a') &&
      !isRepoPath('') &&
      !isRepoPath('.') &&
      !isRepoPath('../x') &&
      !isRepoPath('a/../b') &&
      !isRepoPath('a//b') &&
      !isRepoPath('/abs/path') &&
      !isRepoPath('a\\b') &&
      !isRepoPath('C:/x') &&
      !isRepoPath('a\u0000b') &&
      !isRepoPath('a/./b') &&
      !isRepoPath('a/b/')
    );
  }
  if (id === 'commit_shas') {
    return (
      isCommitSha('abcdef1') &&
      isCommitSha('ABCDEF1234') &&
      isCommitSha('a'.repeat(64)) &&
      !isCommitSha('abcdef') &&
      !isCommitSha('a'.repeat(65)) &&
      !isCommitSha('ghijklm') &&
      !isCommitSha(' abcdef1')
    );
  }
  if (id === 'channel_helpers') {
    return (
      isChannelAddress('channel:dev') &&
      !isChannelAddress('channel:') &&
      !isChannelAddress('dev') &&
      !isChannelAddress(undefined) &&
      !isChannelAddress(null) &&
      channelSlug('channel:dev') === 'dev' &&
      channelSlug('dev') === 'dev' &&
      channelAddress(' Dev ') === 'channel:dev' &&
      channelAddress('channel:foo') === 'channel:foo' &&
      channelAddress('') === 'channel:general'
    );
  }
  if (id === 'channel_prefixes') {
    return (
      CHANNEL_ADDRESS_PREFIX === 'channel:' &&
      RECIPE_EVENT_PREFIX === 'recipe.' &&
      COORDINATION_MENTIONS_TAG === 'dirijen_coordination_mentions'
    );
  }
  if (id === 'mention_empty') {
    return createCoordinationMentionBlock([]) === undefined && renderCoordinationMentionBlock([]) === '';
  }
  if (id === 'mention_attach_render') {
    const rendered = renderCoordinationMentionBlock([
      {
        kind: 'attach',
        ref: 'ref-1',
        session: 's1',
        adapter: 'a1',
        role: 'worker',
        name: 'Worker',
        autoSettle: 'on_turn_end',
      },
    ]);
    const block = parseBlock(rendered);
    const first = block?.children[0];
    const attrs = first?.attributes ?? {};
    return (
      block?.slug === 'coordination_mentions' &&
      block.children.length === 1 &&
      first?.tag === 'mention' &&
      attrs['kind'] === 'attach' &&
      attrs['ref'] === 'ref-1' &&
      attrs['session'] === 's1' &&
      attrs['adapter'] === 'a1' &&
      attrs['role'] === 'worker' &&
      attrs['name'] === 'Worker' &&
      attrs['auto-settle'] === 'on_turn_end'
    );
  }
  if (id === 'mention_spawn_render') {
    const rendered = renderCoordinationMentionBlock([
      {
        kind: 'spawn',
        ref: 'ref-2',
        profile: 'prof',
        adapter: 'a1',
        model: null,
        cost: 'standard',
        role: 'coder',
        name: 'Coder',
        workspace: 'isolated',
        baseRef: 'main',
        fromParticipantId: 'p0',
        dependsOn: ['p1', 'p2'],
        includeDirty: true,
        effort: 'high',
        permission: 'plan',
        maxCost: 'frontier',
        autoSettle: 'explicit_only',
      },
    ]);
    const block = parseBlock(rendered);
    const attrs = block?.children[0]?.attributes ?? {};
    return (
      attrs['kind'] === 'spawn' &&
      attrs['ref'] === 'ref-2' &&
      attrs['profile'] === 'prof' &&
      attrs['adapter'] === 'a1' &&
      attrs['cost'] === 'standard' &&
      attrs['role'] === 'coder' &&
      attrs['name'] === 'Coder' &&
      attrs['workspace'] === 'isolated' &&
      attrs['base-ref'] === 'main' &&
      attrs['from-participant'] === 'p0' &&
      attrs['depends-on'] === 'p1,p2' &&
      attrs['include-dirty'] === 'true' &&
      attrs['effort'] === 'high' &&
      attrs['permission'] === 'plan' &&
      attrs['max-cost'] === 'frontier' &&
      attrs['auto-settle'] === 'explicit_only' &&
      attrs['model'] === undefined
    );
  }
  if (id === 'mention_attr_cleanup') {
    const rendered = renderCoordinationMentionBlock([
      { kind: 'attach', ref: '  ', session: ' s1 ', role: '', name: '   ', adapter: '' },
    ]);
    const block = parseBlock(rendered);
    const attrs = block?.children[0]?.attributes ?? {};
    return (
      attrs['ref'] === undefined &&
      attrs['session'] === 's1' &&
      attrs['role'] === undefined &&
      attrs['name'] === undefined &&
      attrs['adapter'] === undefined
    );
  }
  if (id === 'mention_reference_attach') {
    const entry = coordinationMentionTemplateEntryOfReference({
      id: 'ref-1',
      kind: 'agent-session',
      name: 'Session Name',
      sessionId: ' s1 ',
      adapterId: ' a1 ',
      agentOptions: { name: '  Custom ', role: ' reviewer ', autoSettle: 'on_turn_end' },
    });
    return (
      entry !== null &&
      entry.kind === 'attach' &&
      entry.ref === 'ref-1' &&
      entry.session === 's1' &&
      entry.adapter === 'a1' &&
      entry.name === 'Custom' &&
      entry.role === 'reviewer' &&
      entry.autoSettle === 'on_turn_end'
    );
  }
  if (id === 'mention_reference_spawn') {
    const entry = coordinationMentionTemplateEntryOfReference({
      id: 'ref-2',
      kind: 'agent-profile',
      name: 'Profile Name',
      profileId: ' prof ',
      adapterId: ' a1 ',
      model: ' model-a ',
      costTier: 'frontier',
      agentOptions: {
        name: '  Spawner ',
        role: ' coder ',
        workspaceMode: 'readonly',
        baseRef: ' main ',
        fromParticipantId: ' p0 ',
        dependsOn: ['p1'],
        includeDirty: false,
        effort: ' high ',
        permissionMode: ' plan ',
        maxCostTier: 'standard',
        autoSettle: 'explicit_only',
      },
    });
    return (
      entry !== null &&
      entry.kind === 'spawn' &&
      entry.ref === 'ref-2' &&
      entry.profile === 'prof' &&
      entry.adapter === 'a1' &&
      entry.model === 'model-a' &&
      entry.cost === 'frontier' &&
      entry.name === 'Spawner' &&
      entry.role === 'coder' &&
      entry.workspace === 'readonly' &&
      entry.baseRef === 'main' &&
      entry.fromParticipantId === 'p0' &&
      JSON.stringify(entry.dependsOn) === JSON.stringify(['p1']) &&
      entry.includeDirty === false &&
      entry.effort === 'high' &&
      entry.permission === 'plan' &&
      entry.maxCost === 'standard' &&
      entry.autoSettle === 'explicit_only'
    );
  }
  if (id === 'mention_reference_rejected') {
    return (
      coordinationMentionTemplateEntryOfReference({
        id: 'r',
        kind: 'agent-session',
        name: 'n',
        sessionId: '  ',
      }) === null &&
      coordinationMentionTemplateEntryOfReference({
        id: 'r',
        kind: 'agent-profile',
        name: 'n',
        profileId: '',
      }) === null &&
      coordinationMentionTemplateEntryOfReference({ id: 'r', kind: 'file', name: 'n' }) === null
    );
  }
  if (id === 'branded_ids') {
    return (
      asWorkspaceId('w1') === ('w1' as ReturnType<typeof asWorkspaceId>) &&
      asPaneId('p1') === ('p1' as ReturnType<typeof asPaneId>) &&
      isWorkspaceId('w1') &&
      !isWorkspaceId('') &&
      !isWorkspaceId(1) &&
      !isWorkspaceId(null) &&
      isPaneId('p1') &&
      !isPaneId('') &&
      !isPaneId(undefined) &&
      sampleIcons().light === './assets/light.svg'
    );
  }
  return (
    MAX_WORKSPACE_PANE_SESSIONS === 4 &&
    PANE_GRID_TEMPLATES.length === 9 &&
    PANE_GRID_TEMPLATES[0] === 'single' &&
    PANE_GRID_TEMPLATES[8] === 'grid-2x2'
  );
};

export const checkContractCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const fileContractCasesHold = () => lastCase === 'none' || caseHolds;
