/**
 * Declarative MCP tool specifications (params, descriptions, action unions).
 * Imported/re-exported by operations.ts; contains no Node or platform imports.
 */
import type { McpToolSpec, ParamSpec, ParamType, ToolFamily } from './catalog-types.ts';

const p = (
  name: string,
  type: ParamType,
  description: string,
  extra: Omit<ParamSpec, 'name' | 'type' | 'description'> = {},
): ParamSpec => ({ name, type, description, ...extra });

const ROOT = p('rootId', 'string', 'Run/root id to scope this call (defaults to caller root).');
const CWD = p('cwd', 'string', 'Working directory (defaults to the session workspace).');
const STRING_ARRAY = (name: string, description: string): ParamSpec =>
  p(name, 'array', description, { arrayItem: 'string' });

const COST_TIERS = ['free', 'economy', 'standard', 'frontier'] as const;
const MESSAGE_KINDS = [
  'instruction',
  'question',
  'answer',
  'progress',
  'report',
  'escalation',
  'notice',
] as const;
const MESSAGE_STATUSES = ['pending', 'delivered', 'answered', 'expired'] as const;
const PARTICIPANT_STATES = [
  'queued',
  'running',
  'waiting',
  'blocked',
  'completed',
  'failed',
  'cancelled',
] as const;
const RUN_STATES = ['active', 'completed', 'failed', 'cancelled'] as const;

const actionParam = (values: readonly string[], description = 'Action to perform.'): ParamSpec =>
  p('action', 'string', `${description} One of: ${values.join(', ')}.`, { enum: values });

const agentGuide: McpToolSpec = {
  name: 'agent_guide',
  family: 'agent',
  description:
    'Fetch canonical coordination, recipe, or recall guidance from the bundled Dirijen skills ' +
    '(roles: coordinator/participant; sections: coordination, recall, recipe, skills).',
  params: [
    p('section', 'string', 'Guide section to load.', {
      enum: ['coordination', 'recall', 'recipe', 'skills'],
    }),
    p('role', 'string', 'Optional role hint (coordinator or participant).'),
    p('recipe', 'string', 'Recipe id or skill name when loading a recipe skill.'),
  ],
};

const agentCatalog: McpToolSpec = {
  name: 'agent_catalog',
  family: 'agent',
  description:
    'Inspect user-configured catalog profiles: list or get by id. ' +
    'Recommend/discover and profile writes are human CLI-only; coordinators must spawn an explicitly mentioned ready profileId or end their turn and ask the person to fill the agent catalog.',
  actionParam: 'action',
  params: [
    actionParam(['list', 'get', 'recommend', 'discover']),
    p('id', 'string', 'Catalog profile id (get).'),
    CWD,
    p('onlyReady', 'boolean', 'Only return currently ready profiles (list).'),
    p('capability', 'string', 'Single capability filter (list).'),
    p('capabilities', 'array', 'Required capabilities (recommend).', { arrayItem: 'string' }),
    p('maxCostTier', 'string', 'Maximum cost tier.', { enum: COST_TIERS }),
    p('preferredCostTier', 'string', 'Preferred cost tier.', { enum: COST_TIERS }),
    p('adapterId', 'string', 'Restrict recommendation to one adapter.'),
    p('excludeProfiles', 'array', 'Profile ids to exclude from recommendation.', {
      arrayItem: 'string',
    }),
  ],
  required: ['action'],
  actions: [
    {
      action: 'list',
      method: 'catalog.list',
      required: [],
      allowed: ['action', 'cwd', 'onlyReady', 'capability', 'maxCostTier'],
    },
    { action: 'get', method: 'catalog.get', required: ['id'], allowed: ['action', 'id', 'cwd'] },
    {
      action: 'recommend',
      method: 'catalog.recommend',
      required: ['capabilities'],
      allowed: [
        'action',
        'capabilities',
        'maxCostTier',
        'preferredCostTier',
        'adapterId',
        'excludeProfiles',
        'cwd',
      ],
    },
    { action: 'discover', method: 'catalog.discover', required: [], allowed: ['action'] },
  ],
};

const agentCatalogSet: McpToolSpec = {
  name: 'agent_catalog_set',
  family: 'agent',
  description: 'Create or update a catalog profile (requires catalog-write scope).',
  params: [
    p('id', 'string', 'Catalog profile id.'),
    p('adapterId', 'string', 'Adapter id.'),
    p('model', 'string', 'Model id, or null for a fixed-profile adapter.', { nullable: true }),
    p('title', 'string', 'Display title.'),
    p('costTier', 'string', 'Cost tier.', { enum: COST_TIERS }),
    p('capabilities', 'array', 'Capability labels.', { arrayItem: 'string' }),
    p('goodFor', 'string', 'Short strengths description.'),
    p('avoidFor', 'string', 'Short weaknesses description.'),
    p('effort', 'string', 'Default effort level.'),
    p('permissionMode', 'string', 'Default permission mode.'),
    p('priority', 'integer', 'Sort priority (higher first).'),
    p('enabled', 'boolean', 'Whether the profile is enabled.'),
    p('scope', 'string', 'Catalog scope: db, user, or workspace.'),
    CWD,
  ],
  required: ['id', 'adapterId', 'goodFor'],
};

const agentCatalogRemove: McpToolSpec = {
  name: 'agent_catalog_remove',
  family: 'agent',
  description: 'Remove a catalog profile (requires catalog-write scope).',
  params: [
    p('id', 'string', 'Catalog profile id.'),
    p('scope', 'string', 'Catalog scope: db, user, or workspace.'),
    CWD,
  ],
  required: ['id'],
};

const matchObject = p('match', 'object', 'Capability/cost match for catalog routing.', {
  requiredProperties: ['capabilities'],
  properties: {
    capabilities: STRING_ARRAY('capabilities', 'Required capabilities.'),
    maxCostTier: p('maxCostTier', 'string', 'Maximum cost tier.', { enum: COST_TIERS }),
    preferredCostTier: p('preferredCostTier', 'string', 'Preferred cost tier.', {
      enum: COST_TIERS,
    }),
    adapterId: p('adapterId', 'string', 'Restrict to adapter.'),
    excludeProfiles: STRING_ARRAY('excludeProfiles', 'Profiles to exclude.'),
  },
});

const agentSpawn: McpToolSpec = {
  name: 'agent_spawn',
  family: 'agent',
  description:
    'Spawn a participant from an explicitly mentioned, human-configured catalog profileId with a task brief; ' +
    'coordinators cannot choose models by match/adapter/model. Brief is optional when deferPrompt is true.',
  params: [
    p('profileId', 'string', 'Catalog profile id.'),
    matchObject,
    p('adapterId', 'string', 'Verified adapter id.'),
    p('model', 'string', 'Verified model id (null for fixed).', { nullable: true }),
    p('maxCostTier', 'string', 'Maximum cost tier.', { enum: COST_TIERS }),
    p('role', 'string', 'Participant role label.'),
    p('name', 'string', 'Optional participant display name.'),
    CWD,
    p('brief', 'string', 'Self-contained task brief (required unless deferPrompt is true).'),
    p('deferPrompt', 'boolean', 'Create the participant without starting a turn.'),
    ROOT,
    p('parentId', 'string', 'Parent participant id.'),
    p('effort', 'string', 'Effort level.'),
    p('permissionMode', 'string', 'Permission mode.'),
    p('workspaceMode', 'string', 'Workspace mode.', {
      enum: ['shared', 'isolated', 'readonly'],
    }),
    p('includeDirty', 'boolean', 'Include uncommitted changes in an isolated worktree.'),
    p('baseRef', 'string', 'Base git ref for an isolated worktree.'),
    p('fromParticipantId', 'string', 'Stack worktree on another participant.'),
    STRING_ARRAY('dependsOn', 'Dependency participant ids/names.'),
    p('onDepFailure', 'string', 'Dependency failure policy.', {
      enum: ['fail', 'cancel', 'run_anyway'],
    }),
    STRING_ARRAY('inspectParticipantIds', 'Sibling participant ids this participant may inspect.'),
    STRING_ARRAY('scopes', 'Explicitly granted scopes.'),
    p('caps', 'object', 'Bound overrides for child caps.'),
    p('autoSettle', 'string', 'Automatic settlement policy.', {
      enum: ['on_turn_end', 'explicit_only'],
    }),
    p('wakeParentOnEvent', 'boolean', 'Wake parent on child events.'),
    p('idempotencyKey', 'string', 'Idempotency key for safe retries.'),
    p('meta', 'object', 'Metadata JSON object.'),
  ],
  required: ['cwd', 'role'],
  requiredUnless: [{ key: 'brief', unlessTrue: 'deferPrompt' }],
};

const agentAttach: McpToolSpec = {
  name: 'agent_attach',
  family: 'agent',
  description: 'Attach an existing session to a coordination run as a participant (idempotent).',
  params: [
    p('role', 'string', 'Participant role label.'),
    p('sessionId', 'string', 'Session id to attach (defaults to the current session).'),
    CWD,
    p('name', 'string', 'Optional participant display name.'),
    ROOT,
    p('parentId', 'string', 'Parent participant id.'),
    p('autoSettle', 'string', 'Settlement policy.', { enum: ['explicit_only'] }),
  ],
  required: ['role'],
};

const agentCancel: McpToolSpec = {
  name: 'agent_cancel',
  family: 'agent',
  description: 'Cancel a participant by id/name (or self); cascade optionally cancels descendants.',
  params: [
    p('participantId', 'string', 'Participant id or name.'),
    p('reason', 'string', 'Cancellation reason.'),
    p('cascade', 'boolean', 'Cancel descendants recursively.'),
  ],
  required: ['participantId'],
};

const agentProgress: McpToolSpec = {
  name: 'agent_progress',
  family: 'agent',
  description: 'Post a one-line progress milestone to the parent/root coordinator.',
  params: [p('body', 'string', 'One-line progress text.')],
  required: ['body'],
};

const agentReport: McpToolSpec = {
  name: 'agent_report',
  family: 'agent',
  description: 'Report a final participant outcome (succeeded, failed, or blocked) with summary/artifacts.',
  params: [
    p('outcome', 'string', 'Final outcome.', { enum: ['succeeded', 'failed', 'blocked'] }),
    p('summary', 'string', 'Result summary.'),
    p('artifacts', 'array', 'Optional artifacts as { label, path } objects.', {
      arrayItem: 'object',
      properties: {
        label: p('label', 'string', 'Artifact label.'),
        path: p('path', 'string', 'Artifact path.'),
      },
      requiredProperties: ['label', 'path'],
    }),
  ],
  required: ['outcome', 'summary'],
};

const agentDelegate: McpToolSpec = {
  name: 'agent_delegate',
  family: 'agent',
  description:
    'Hand a task to an existing chat the person named in their message. Call it once your own part is done; this never spawns an agent.',
  params: [
    p('to', 'string', 'Session id of the named chat.'),
    p('brief', 'string', 'The full task. The other chat sees only this, so make it self-contained.'),
  ],
  required: ['to', 'brief'],
};

const agentStatus: McpToolSpec = {
  name: 'agent_status',
  family: 'agent',
  description: 'Show run participants, states, reports, head sequence, and pending questions/escalations.',
  params: [
    ROOT,
    p('role', 'string', 'Filter participants by role.'),
    p('state', 'string', 'Filter participants by state.', { enum: PARTICIPANT_STATES }),
  ],
};

const agentSend: McpToolSpec = {
  name: 'agent_send',
  family: 'agent',
  description:
    'Send a coordination message to a participant (id/name/parent) or channel (channel:<name>). ' +
    'Use onBusy steer only as coordinator/parent to a descendant.',
  params: [
    p('to', 'string', 'Recipient address, participant id/name, parent, or channel:<name>.'),
    p('body', 'string', 'Message body.'),
    p('kind', 'string', 'Message kind.', { enum: MESSAGE_KINDS }),
    p('threadId', 'string', 'Thread id.'),
    p('replyToId', 'string', 'Message id being replied to.'),
    STRING_ARRAY('options', 'Answer option ids for a question.'),
    p('wake', 'boolean', 'Wake the target session (default true).'),
    p('onBusy', 'string', 'Queue or steer a busy target.', { enum: ['queue', 'steer'] }),
    p('idempotencyKey', 'string', 'Idempotency key.'),
    p('meta', 'object', 'Metadata JSON object.'),
    ROOT,
  ],
  required: ['to', 'body'],
};

const askParams: readonly ParamSpec[] = [
  p('kind', 'string', 'Question or escalation.', { enum: ['question', 'escalation'] }),
  p('to', 'string', 'Recipient address/name (defaults to parent).'),
  p('body', 'string', 'Question or escalation text.'),
  STRING_ARRAY('options', 'Opaque option ids offered to the answerer.'),
  p('threadId', 'string', 'Thread id.'),
  p('noWait', 'boolean', 'Return after sending without waiting for an answer.'),
  p('timeoutMs', 'integer', 'Bounded wait timeout in ms (default 25000, max 60000).'),
];

const agentAsk: McpToolSpec = {
  name: 'agent_ask',
  family: 'agent',
  description:
    'Ask the coordinator/parent a question or escalation, then boundedly wait for an answer ' +
    '(unless noWait is true). On timeout returns a structured timed_out error.',
  actionParam: 'kind',
  defaultAction: 'question',
  params: askParams,
  actions: [
    {
      action: 'question',
      method: 'messages.send',
      required: ['body'],
      allowed: ['kind', 'to', 'body', 'options', 'threadId', 'noWait', 'timeoutMs'],
    },
    {
      action: 'escalation',
      method: 'messages.send',
      required: ['body'],
      allowed: ['kind', 'to', 'body', 'options', 'threadId', 'noWait', 'timeoutMs'],
    },
  ],
};

const agentReply: McpToolSpec = {
  name: 'agent_reply',
  family: 'agent',
  description: 'Answer a pending question or escalation by message id (first answer wins; answer or option).',
  params: [
    p('messageId', 'string', 'Question/escalation message id.'),
    p('answer', 'string', 'Free-form answer text.'),
    p('option', 'string', 'Selected option id.'),
    p('detail', 'string', 'Optional answer detail.'),
  ],
  required: ['messageId'],
  oneOfRequired: [['answer', 'option']],
};

const agentInbox: McpToolSpec = {
  name: 'agent_inbox',
  family: 'agent',
  description:
    'List inbound messages for the caller (or channel) or perform one bounded wait when wait is true.',
  params: [
    p('to', 'string', 'Inbox target (defaults to self; channels use channel:<name>).'),
    ROOT,
    p('afterSeq', 'integer', 'Return messages after this sequence number.'),
    p('status', 'array', 'Filter by message status.', {
      arrayItem: 'string',
      itemEnum: MESSAGE_STATUSES,
    }),
    p('kind', 'array', 'Filter by message kind.', { arrayItem: 'string', itemEnum: MESSAGE_KINDS }),
    p('threadId', 'string', 'Filter by thread id.'),
    p('replyToId', 'string', 'Filter replies to this message id.'),
    p('limit', 'integer', 'Maximum messages to return.'),
    p('markDelivered', 'boolean', 'Acknowledge listed messages as delivered.'),
    p('wait', 'boolean', 'Perform one bounded wait instead of listing.'),
    p('timeoutMs', 'integer', 'Bounded wait timeout in ms (default 25000, max 60000).'),
  ],
};

const agentChannel: McpToolSpec = {
  name: 'agent_channel',
  family: 'agent',
  description:
    'Post to or read from a shared run channel (maps to channel:<name> via messages.send/inbox/wait).',
  actionParam: 'action',
  params: [
    actionParam(['post', 'read']),
    p('channel', 'string', 'Channel name (without or with the channel: prefix).'),
    p('body', 'string', 'Message body (post).'),
    p('kind', 'string', 'Message kind (post; defaults to notice).', { enum: MESSAGE_KINDS }),
    p('threadId', 'string', 'Thread id.'),
    p('meta', 'object', 'Metadata JSON object (post).'),
    p('afterSeq', 'integer', 'Return messages after this sequence number (read).'),
    p('limit', 'integer', 'Maximum messages to return (read).'),
    p('wait', 'boolean', 'Perform one bounded wait for a channel message (read).'),
    p('timeoutMs', 'integer', 'Bounded wait timeout in ms (default 25000, max 60000).'),
  ],
  required: ['action', 'channel'],
  actions: [
    {
      action: 'post',
      method: 'messages.send',
      required: ['channel', 'body'],
      allowed: ['action', 'channel', 'body', 'kind', 'threadId', 'meta'],
    },
    {
      action: 'read',
      method: 'messages.inbox',
      required: ['channel'],
      allowed: ['action', 'channel', 'afterSeq', 'limit', 'threadId', 'wait', 'timeoutMs'],
    },
  ],
};

const agentDiff: McpToolSpec = {
  name: 'agent_diff',
  family: 'agent',
  description: 'Show the stat and/or patch/untracked files of a participant workspace lease.',
  params: [
    p('participantId', 'string', 'Participant id or name.'),
    p('stat', 'boolean', 'Return diff stat only.'),
  ],
  required: ['participantId'],
};

const agentIntegrate: McpToolSpec = {
  name: 'agent_integrate',
  family: 'agent',
  description: 'Pre-check, integrate, or discard a participant worktree with a strategy.',
  params: [
    p('participantId', 'string', 'Participant id or name.'),
    p('strategy', 'string', 'Integration strategy.', {
      enum: ['merge', 'patch', 'cherry-pick', 'discard'],
    }),
    p('dryRun', 'boolean', 'Plan without applying.'),
    p('keepConflict', 'boolean', 'Keep worktree on conflict.'),
    p('keepWorktree', 'boolean', 'Keep worktree after integration.'),
  ],
  required: ['participantId', 'strategy'],
};

const agentWait: McpToolSpec = {
  name: 'agent_wait',
  family: 'agent',
  description:
    'One bounded journal/event wait (interrupts immediately on questions/escalations). ' +
    'Returns events or a structured timed_out error; never loops unprompted.',
  params: [
    p('afterSeq', 'integer', 'Wait after this event sequence number (default 0).'),
    ROOT,
    STRING_ARRAY('types', 'Event types to wait for.'),
    p('subjectId', 'string', 'Subject participant/event id filter.'),
    STRING_ARRAY('subjectIds', 'Subject ids filter.'),
    p('mode', 'string', 'Wait mode (any, all, or quorum:N).'),
    p('timeoutMs', 'integer', 'Bounded wait timeout in ms (default 25000, max 60000).'),
  ],
};

const agentEvents: McpToolSpec = {
  name: 'agent_events',
  family: 'agent',
  description: 'Read/replay coordination journal events after a sequence number.',
  params: [
    p('afterSeq', 'integer', 'Return events after this sequence number.'),
    ROOT,
    STRING_ARRAY('types', 'Event type filters.'),
    p('subjectId', 'string', 'Subject id filter.'),
    p('limit', 'integer', 'Maximum events to return.'),
  ],
};

const agentEventEmit: McpToolSpec = {
  name: 'agent_event_emit',
  family: 'agent',
  description: 'Append a registered namespaced coordination event (e.g. recipe.<name>.<event>).',
  params: [
    p('type', 'string', 'Registered namespace event type.'),
    ROOT,
    p('subjectId', 'string', 'Subject id.'),
    p('data', 'object', 'Event data JSON object.'),
  ],
  required: ['type'],
};

const agentState: McpToolSpec = {
  name: 'agent_state',
  family: 'agent',
  description: 'Read/write durable P10 run state with optimistic CAS (expectedVersion: 0 means create-only).',
  actionParam: 'action',
  params: [
    actionParam(['get', 'put', 'list', 'delete']),
    p('key', 'string', 'State key.'),
    p('value', 'json', 'JSON value to store (put).'),
    p('expectedVersion', 'integer', 'Expected current version for CAS (0 = create-only).'),
    p('prefix', 'string', 'Key prefix filter (list).'),
    p('limit', 'integer', 'Maximum entries to return (list).'),
    ROOT,
  ],
  required: ['action'],
  actions: [
    { action: 'get', method: 'state.get', required: ['key'], allowed: ['action', 'key', 'rootId'] },
    {
      action: 'put',
      method: 'state.put',
      required: ['key', 'value'],
      allowed: ['action', 'key', 'value', 'expectedVersion', 'rootId'],
    },
    {
      action: 'list',
      method: 'state.list',
      required: [],
      allowed: ['action', 'prefix', 'limit', 'rootId'],
    },
    {
      action: 'delete',
      method: 'state.delete',
      required: ['key'],
      allowed: ['action', 'key', 'expectedVersion', 'rootId'],
    },
  ],
};

const agentRun: McpToolSpec = {
  name: 'agent_run',
  family: 'agent',
  description: 'Manage run envelopes: create, get, list, update, or close a run.',
  actionParam: 'action',
  params: [
    actionParam(['create', 'get', 'list', 'update', 'close']),
    p('id', 'string', 'Run id (defaults to caller root where allowed).'),
    CWD,
    p('kind', 'string', 'Run kind (e.g. council recipe name).'),
    p('title', 'string', 'Run title.'),
    p('state', 'string', 'Run state.', { enum: RUN_STATES }),
    p('meta', 'object', 'Run metadata JSON object.'),
    p('deadlineAt', 'integer', 'Deadline epoch milliseconds.'),
    p('limit', 'integer', 'Maximum runs to return.'),
  ],
  required: ['action'],
  actions: [
    {
      action: 'create',
      method: 'runs.create',
      required: ['cwd'],
      allowed: ['action', 'cwd', 'id', 'kind', 'title', 'meta', 'deadlineAt'],
    },
    { action: 'get', method: 'runs.get', required: [], allowed: ['action', 'id'] },
    {
      action: 'list',
      method: 'runs.list',
      required: [],
      allowed: ['action', 'cwd', 'kind', 'state', 'limit'],
    },
    {
      action: 'update',
      method: 'runs.update',
      required: [],
      allowed: ['action', 'id', 'kind', 'title', 'state', 'meta', 'deadlineAt'],
    },
    {
      action: 'close',
      method: 'runs.close',
      required: [],
      allowed: ['action', 'id', 'state'],
    },
  ],
};

const recallTools: readonly McpToolSpec[] = [
  {
    name: 'recall_search',
    family: 'recall',
    description:
      'Search past sessions (keyword FTS or safe regex grep) and return hits with roles, block ranges, and full-view pointers. Follow the VCC workflow: verify matched details in the authoritative lossless full view with recall_view and cite exact sessionId:line ranges.',
    params: [
      p('query', 'string', 'Keyword query.'),
      p('pattern', 'string', 'Safe regex pattern (regex mode).'),
      p('mode', 'string', 'Search mode.', { enum: ['keyword', 'regex'] }),
      p('scope', 'string', 'Search scope.', { enum: ['cwd', 'workspace', 'repo', 'all'] }),
      p('cwd', 'string', 'Filter/reference working directory.'),
      p('adapterId', 'string', 'Filter by adapter id.'),
      p('limit', 'integer', 'Maximum hits.'),
    ],
  },
  {
    name: 'recall_view',
    family: 'recall',
    description:
      'Read a session with the VCC recovery workflow: the lossless full view is authoritative; brief/adaptive/transposed views are scoped selections and compact summaries are lossy. ' +
      'Use query/grep for matches with block ranges, lines + contextLines to jump to exact full-view ranges, cursor/nextCursor to page chunks, and maxTokens to bound output; verify referenced workspace files fresh and cite exact sessionId:Lstart-Lend ranges.',
    params: [
      p('sessionId', 'string', 'Session id.'),
      p('view', 'string', 'View kind.', { enum: ['full', 'brief', 'adaptive', 'transposed'] }),
      p('grep', 'string', 'Safe regex match filter.'),
      p('query', 'string', 'Keyword match filter.'),
      p('lines', 'string', 'Line or range jump like "120-148" or "120".'),
      p('contextLines', 'integer', 'Context lines to add around a lines jump.'),
      p('cursor', 'string', 'Opaque chunk cursor from a previous view.'),
      p('maxTokens', 'integer', 'Token budget.'),
    ],
    required: ['sessionId'],
  },
  {
    name: 'recall_sessions',
    family: 'recall',
    description:
      'List past sessions or search session metadata (cwd/adapter/query) to locate a session id before recall_search/recall_view; views remain authoritative over summaries.',
    params: [
      p('cwd', 'string', 'Filter by working directory.'),
      p('adapterId', 'string', 'Filter by adapter id.'),
      p('query', 'string', 'Search sessions by query.'),
    ],
  },
];

const pluginTools: readonly McpToolSpec[] = [
  {
    name: 'plugin_guide',
    family: 'plugin',
    description:
      'Discover active plugin agent tools: with no plugin lists plugins/tools; with plugin returns its guide and tool schemas.',
    params: [p('plugin', 'string', 'Active plugin id (omit to list plugins).')],
  },
  {
    name: 'plugin_execute',
    family: 'plugin',
    description:
      'Execute an active plugin agent tool by plugin id + tool name (or canonical <pluginId>.<toolName>) with JSON args.',
    params: [
      p('plugin', 'string', 'Active plugin id (optional for canonical tool id).'),
      p('tool', 'string', 'Tool name or canonical <pluginId>.<toolName>.'),
      p('args', 'object', 'Tool arguments JSON object.'),
    ],
    required: ['tool'],
  },
];

const skillLoad: McpToolSpec = {
  name: 'skill_load',
  family: 'skills',
  description:
    'Load a builtin or rendered recipe skill by name (for tool-only harnesses without MCP Skills resources).',
  params: [p('name', 'string', 'Skill name (e.g. dirijen-agent, dirijen-recipe-council).')],
  required: ['name'],
};

export const MCP_TOOL_SPECS: readonly McpToolSpec[] = [
  agentGuide,
  agentCatalog,
  agentCatalogSet,
  agentCatalogRemove,
  agentSpawn,
  agentAttach,
  agentCancel,
  agentProgress,
  agentReport,
  agentDelegate,
  agentStatus,
  agentSend,
  agentAsk,
  agentReply,
  agentInbox,
  agentChannel,
  agentDiff,
  agentIntegrate,
  agentWait,
  agentEvents,
  agentEventEmit,
  agentState,
  agentRun,
  ...recallTools,
  ...pluginTools,
  skillLoad,
];

export const RECALL_TOOL_NAMES = recallTools.map((tool) => tool.name);
export const PLUGIN_TOOL_NAMES = pluginTools.map((tool) => tool.name);
export const AGENT_TOOL_NAMES = MCP_TOOL_SPECS.filter((tool) => tool.family === 'agent').map(
  (tool) => tool.name,
);

const TOOL_BY_NAME = new Map(MCP_TOOL_SPECS.map((tool) => [tool.name, tool]));

export function toolSpecFor(name: string): McpToolSpec | undefined {
  return TOOL_BY_NAME.get(name);
}

export function toolsForFamily(family: ToolFamily): readonly McpToolSpec[] {
  return MCP_TOOL_SPECS.filter((tool) => tool.family === family);
}
