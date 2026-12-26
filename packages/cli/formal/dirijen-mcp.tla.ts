/**
 * MODELED — mirrors the unified `dirijen mcp` JSON-RPC/MCP rules in
 * `packages/cli/src/mcp/{protocol,server,skills,agent,plugin,bridge-client}.ts`
 * and `packages/cli/src/mcp/index.ts`. Those modules import `node:readline`,
 * `@dirijen/platform` filesystem bindings, and runtime loaders that TLA-ts
 * cannot execute, so the protocol/result/envelope/dispatch rules are modeled.
 *
 * State: `caseId` selects one representative input scenario; `responseKind`,
 * `errorCode`, `idEcho`, `resultTag`, `isError`, `envGate`,
 * `capabilitiesShape`, `serverIdentity`, `skillsExtensionNested`,
 * `exposedAnyTool`, `toolFamilies`, `uriAccepted`, `uriRejected`, `fileRead`,
 * `manifestComplete`, `dynamicDeclared`, `digestMatches`, `abortReason`,
 * `boundedWait`, `notificationSilent`, `tokenEchoed`, `secretPresent`, `toolFamily` hold the
 * modeled outcomes.
 * No constraints or symmetry reductions.
 * Exclusions: real stdio line framing/readline iteration, readline/regex
 * details, `callTool` JSON.stringify formatting and byte truncation, exact
 * error text, bridge HTTP transport/auth headers (covered by coordination
 * bridge formal models), concrete skill file contents/digest computation, and
 * recall runtime search/view result contents.
 *
 * @covers packages/cli/src/mcp/protocol.ts
 * @covers packages/cli/src/mcp/server.ts
 * @covers packages/cli/src/mcp/skills.ts
 * @covers packages/cli/src/mcp/agent.ts
 * @covers packages/cli/src/mcp/plugin.ts
 * @covers packages/cli/src/mcp/bridge-client.ts
 * @covers packages/cli/src/mcp/index.ts
 * @covers packages/cli/src/recall-mcp.ts
 */
type Scenario =
  | 'none'
  | 'env_missing_session'
  | 'env_missing_state'
  | 'initialize'
  | 'initialize_protocol_echo'
  | 'ping'
  | 'tools_list'
  | 'call_recall'
  | 'call_agent'
  | 'call_plugin'
  | 'tool_error'
  | 'tool_forbidden_override'
  | 'unknown_method'
  | 'parse_error'
  | 'notification'
  | 'skills_list'
  | 'skills_get'
  | 'skills_get_unknown'
  | 'resources_read_static'
  | 'resources_read_dynamic'
  | 'uri_traversal'
  | 'uri_percent_encoded'
  | 'uri_query'
  | 'uri_hash'
  | 'resources_read_unknown'
  | 'wait_timeout'
  | 'request_cancelled'
  | 'bridge_token_error';

type ResponseKind = 'none' | 'exit' | 'result' | 'error';
type ErrorCode =
  | 'none'
  | 'parse'
  | 'method_not_found'
  | 'invalid_params'
  | 'internal'
  | 'tool_error'
  | 'forbidden_override'
  | 'timed_out'
  | 'cancelled';
type IdEcho = 'none' | 'null' | 'zero' | 'string';
type ResultTag =
  | 'none'
  | 'init'
  | 'ping'
  | 'tools'
  | 'tool_ok'
  | 'tool_error'
  | 'skills_list'
  | 'skills_get'
  | 'resource';
type EnvGate = 'open' | 'closed';
type CapabilitiesShape = 'none' | 'tools_only' | 'full_skills';
type ServerIdentity = 'none' | 'dirijen';
type ToolFamilies = 'none' | 'recall' | 'all';
type AbortReason = 'none' | 'timeout' | 'cancelled';
type ToolFamily = 'none' | 'recall' | 'agent' | 'plugin' | 'skill';
type ProtocolChoice = 'none' | 'default' | 'echoed';

interface ModeledReply {
  responseKind: ResponseKind;
  errorCode: ErrorCode;
  idEcho: IdEcho;
  resultTag: ResultTag;
  isError: boolean;
  envGate: EnvGate;
  capabilitiesShape: CapabilitiesShape;
  serverIdentity: ServerIdentity;
  skillsExtensionNested: boolean;
  exposedAnyTool: boolean;
  toolFamilies: ToolFamilies;
  uriAccepted: boolean;
  uriRejected: boolean;
  fileRead: boolean;
  manifestComplete: boolean;
  dynamicDeclared: boolean;
  digestMatches: boolean;
  abortReason: AbortReason;
  boundedWait: boolean;
  notificationSilent: boolean;
  tokenEchoed: boolean;
  secretPresent: boolean;
  toolFamily: ToolFamily;
  protocolChoice: ProtocolChoice;
}

let caseId: Scenario = 'none';
let responseKind: ResponseKind = 'none';
let errorCode: ErrorCode = 'none';
let idEcho: IdEcho = 'none';
let resultTag: ResultTag = 'none';
let isError = false;
let envGate: EnvGate = 'open';
let capabilitiesShape: CapabilitiesShape = 'none';
let serverIdentity: ServerIdentity = 'none';
let skillsExtensionNested = false;
let exposedAnyTool = false;
let toolFamilies: ToolFamilies = 'none';
let uriAccepted = false;
let uriRejected = false;
let fileRead = false;
let manifestComplete = false;
let dynamicDeclared = false;
let digestMatches = false;
let abortReason: AbortReason = 'none';
let boundedWait = false;
let notificationSilent = false;
let tokenEchoed = false;
let secretPresent = false;
let toolFamily: ToolFamily = 'none';
let protocolChoice: ProtocolChoice = 'none';

const emptyReply = (): ModeledReply => ({
  responseKind: 'none',
  errorCode: 'none',
  idEcho: 'none',
  resultTag: 'none',
  isError: false,
  envGate: 'open',
  capabilitiesShape: 'none',
  serverIdentity: 'none',
  skillsExtensionNested: false,
  exposedAnyTool: false,
  toolFamilies: 'none',
  uriAccepted: false,
  uriRejected: false,
  fileRead: false,
  manifestComplete: false,
  dynamicDeclared: false,
  digestMatches: false,
  abortReason: 'none',
  boundedWait: false,
  notificationSilent: false,
  tokenEchoed: false,
  secretPresent: false,
  toolFamily: 'none',
  protocolChoice: 'none',
});

const withBase = (patch: Partial<ModeledReply>): ModeledReply => ({
  ...emptyReply(),
  exposedAnyTool: true,
  toolFamilies: 'all',
  envGate: 'open',
  ...patch,
});

const toolError = (code: ErrorCode, patch: Partial<ModeledReply> = {}): ModeledReply =>
  withBase({
    responseKind: 'result',
    idEcho: 'string',
    resultTag: 'tool_error',
    isError: true,
    errorCode: code,
    ...patch,
  });

const toolOk = (family: ToolFamily, result: ResultTag): ModeledReply =>
  withBase({
    responseKind: 'result',
    idEcho: 'string',
    resultTag: result,
    toolFamily: family,
  });

const rpcError = (code: ErrorCode, patch: Partial<ModeledReply> = {}): ModeledReply =>
  withBase({
    responseKind: 'error',
    errorCode: code,
    idEcho: 'string',
    ...patch,
  });

const envFailure = (): ModeledReply => ({
  ...emptyReply(),
  responseKind: 'exit',
  envGate: 'closed',
  exposedAnyTool: false,
  toolFamilies: 'none',
});

const initializeReply = (echoed: boolean): ModeledReply =>
  withBase({
    responseKind: 'result',
    idEcho: 'string',
    resultTag: 'init',
    capabilitiesShape: 'full_skills',
    serverIdentity: 'dirijen',
    skillsExtensionNested: true,
    protocolChoice: echoed ? 'echoed' : 'default',
  });

const skillsListReply = (): ModeledReply =>
  withBase({
    responseKind: 'result',
    idEcho: 'string',
    resultTag: 'skills_list',
    capabilitiesShape: 'full_skills',
    serverIdentity: 'dirijen',
    skillsExtensionNested: true,
    manifestComplete: true,
    dynamicDeclared: true,
    digestMatches: true,
  });

const skillsGetReply = (): ModeledReply =>
  withBase({
    responseKind: 'result',
    idEcho: 'string',
    resultTag: 'skills_get',
    capabilitiesShape: 'full_skills',
    serverIdentity: 'dirijen',
    skillsExtensionNested: true,
    manifestComplete: true,
  });

const resourceReply = (dynamic: boolean): ModeledReply =>
  withBase({
    responseKind: 'result',
    idEcho: 'string',
    resultTag: 'resource',
    capabilitiesShape: 'full_skills',
    serverIdentity: 'dirijen',
    skillsExtensionNested: true,
    uriAccepted: true,
    fileRead: true,
    manifestComplete: true,
    dynamicDeclared: dynamic,
    digestMatches: true,
  });

const rejectedUri = (): ModeledReply =>
  withBase({
    responseKind: 'error',
    errorCode: 'invalid_params',
    idEcho: 'string',
    uriAccepted: false,
    uriRejected: true,
    fileRead: false,
  });

const replyFor = (scenario: Scenario): ModeledReply => {
  if (scenario === 'none') return emptyReply();
  if (scenario === 'env_missing_session' || scenario === 'env_missing_state') return envFailure();
  if (scenario === 'initialize') return initializeReply(false);
  if (scenario === 'initialize_protocol_echo') return initializeReply(true);
  if (scenario === 'ping') {
    return withBase({ responseKind: 'result', idEcho: 'null', resultTag: 'ping' });
  }
  if (scenario === 'tools_list') {
    return withBase({ responseKind: 'result', idEcho: 'zero', resultTag: 'tools' });
  }
  if (scenario === 'call_recall') return toolOk('recall', 'tool_ok');
  if (scenario === 'call_agent') return toolOk('agent', 'tool_ok');
  if (scenario === 'call_plugin') return toolOk('plugin', 'tool_ok');
  if (scenario === 'tool_error') return toolError('tool_error');
  if (scenario === 'tool_forbidden_override') return toolError('forbidden_override');
  if (scenario === 'unknown_method') return rpcError('method_not_found');
  if (scenario === 'parse_error') {
    return withBase({ responseKind: 'error', errorCode: 'parse', idEcho: 'null' });
  }
  if (scenario === 'notification') {
    return withBase({ responseKind: 'none', notificationSilent: true });
  }
  if (scenario === 'skills_list') return skillsListReply();
  if (scenario === 'skills_get') return skillsGetReply();
  if (scenario === 'skills_get_unknown') return rpcError('invalid_params');
  if (scenario === 'resources_read_static') return resourceReply(false);
  if (scenario === 'resources_read_dynamic') return resourceReply(true);
  if (
    scenario === 'uri_traversal' ||
    scenario === 'uri_percent_encoded' ||
    scenario === 'uri_query' ||
    scenario === 'uri_hash'
  ) {
    return rejectedUri();
  }
  if (scenario === 'resources_read_unknown') return rpcError('invalid_params');
  if (scenario === 'wait_timeout') {
    return toolError('timed_out', { abortReason: 'timeout', boundedWait: true });
  }
  if (scenario === 'request_cancelled') {
    return toolError('cancelled', { abortReason: 'cancelled', boundedWait: true });
  }
  if (scenario === 'bridge_token_error') {
    return toolError('tool_error', { tokenEchoed: false, secretPresent: true, fileRead: false });
  }
  return emptyReply();
};

export const handle = (next: Scenario) => {
  const reply = replyFor(next);
  caseId = next;
  responseKind = reply.responseKind;
  errorCode = reply.errorCode;
  idEcho = reply.idEcho;
  resultTag = reply.resultTag;
  isError = reply.isError;
  envGate = reply.envGate;
  capabilitiesShape = reply.capabilitiesShape;
  serverIdentity = reply.serverIdentity;
  skillsExtensionNested = reply.skillsExtensionNested;
  exposedAnyTool = reply.exposedAnyTool;
  toolFamilies = reply.toolFamilies;
  uriAccepted = reply.uriAccepted;
  uriRejected = reply.uriRejected;
  fileRead = reply.fileRead;
  manifestComplete = reply.manifestComplete;
  dynamicDeclared = reply.dynamicDeclared;
  digestMatches = reply.digestMatches;
  abortReason = reply.abortReason;
  boundedWait = reply.boundedWait;
  notificationSilent = reply.notificationSilent;
  tokenEchoed = reply.tokenEchoed;
  secretPresent = reply.secretPresent;
  toolFamily = reply.toolFamily;
  protocolChoice = reply.protocolChoice;
};

const isEnvMissing = (id: Scenario | 'none'): boolean =>
  id === 'env_missing_session' || id === 'env_missing_state';

export const envGateFailsClosed = () =>
  !isEnvMissing(caseId) ||
  (responseKind === 'exit' &&
    envGate === 'closed' &&
    !exposedAnyTool &&
    toolFamilies === 'none' &&
    !tokenEchoed);

export const initializeAdvertisesNestedSkillsExtension = () => {
  if (caseId !== 'initialize' && caseId !== 'initialize_protocol_echo') {
    return protocolChoice === 'none' || resultTag === 'init';
  }
  const ok =
    responseKind === 'result' &&
    resultTag === 'init' &&
    capabilitiesShape === 'full_skills' &&
    serverIdentity === 'dirijen' &&
    skillsExtensionNested;
  if (caseId === 'initialize') return ok && protocolChoice === 'default';
  return ok && protocolChoice === 'echoed';
};

export const protocolEchoOnlyOnInitialize = () =>
  protocolChoice === 'none' || caseId === 'initialize' || caseId === 'initialize_protocol_echo';

export const unexpectedResultFieldsAbsent = () => {
  if (responseKind === 'result') {
    return (
      errorCode !== 'parse' &&
      errorCode !== 'method_not_found' &&
      errorCode !== 'invalid_params' &&
      errorCode !== 'internal'
    );
  }
  return resultTag === 'none' && !isError && (responseKind !== 'error' || errorCode !== 'none');
};

export const toolFailuresAreMcpResultsNotRpcErrors = () =>
  !isError ||
  (responseKind === 'result' &&
    resultTag === 'tool_error' &&
    (errorCode === 'tool_error' ||
      errorCode === 'forbidden_override' ||
      errorCode === 'timed_out' ||
      errorCode === 'cancelled'));

export const rpcErrorsCarryOnlyRpcCodes = () =>
  responseKind !== 'error' ||
  (resultTag === 'none' &&
    !isError &&
    (errorCode === 'parse' ||
      errorCode === 'method_not_found' ||
      errorCode === 'invalid_params' ||
      errorCode === 'internal'));

export const parseErrorsUseParseCodeAndNullId = () =>
  caseId !== 'parse_error' || (responseKind === 'error' && errorCode === 'parse' && idEcho === 'null');

export const notificationsReturnNoResponse = () =>
  caseId !== 'notification' || (responseKind === 'none' && notificationSilent);

export const unknownMethodsAndUnknownSkillsReturnInvalidParams = () => {
  if (caseId === 'unknown_method') {
    return responseKind === 'error' && errorCode === 'method_not_found';
  }
  if (caseId === 'skills_get_unknown' || caseId === 'resources_read_unknown') {
    return responseKind === 'error' && errorCode === 'invalid_params';
  }
  return true;
};

export const uriContainmentRejectsBeforeRead = () => {
  const restricted =
    caseId === 'uri_traversal' ||
    caseId === 'uri_percent_encoded' ||
    caseId === 'uri_query' ||
    caseId === 'uri_hash';
  if (!restricted) return true;
  return (
    responseKind === 'error' && errorCode === 'invalid_params' && uriRejected && !uriAccepted && !fileRead
  );
};

export const skillsManifestsAndDigestsAreConsistent = () => {
  if (caseId === 'skills_list') {
    return (
      responseKind === 'result' &&
      resultTag === 'skills_list' &&
      capabilitiesShape === 'full_skills' &&
      skillsExtensionNested &&
      manifestComplete &&
      dynamicDeclared &&
      digestMatches
    );
  }
  if (caseId === 'skills_get') {
    return responseKind === 'result' && resultTag === 'skills_get' && manifestComplete;
  }
  if (caseId === 'resources_read_static') {
    return responseKind === 'result' && resultTag === 'resource' && digestMatches && !dynamicDeclared;
  }
  if (caseId === 'resources_read_dynamic') {
    return responseKind === 'result' && resultTag === 'resource' && digestMatches && dynamicDeclared;
  }
  return true;
};

export const toolFamiliesExposeRecallAgentPlugin = () => {
  if (caseId === 'tools_list')
    return responseKind === 'result' && resultTag === 'tools' && toolFamilies === 'all';
  if (caseId !== 'call_recall' && caseId !== 'call_agent' && caseId !== 'call_plugin') {
    return toolFamily === 'none' || resultTag === 'tool_error';
  }
  return (
    responseKind === 'result' &&
    resultTag === 'tool_ok' &&
    ((caseId === 'call_recall' && toolFamily === 'recall') ||
      (caseId === 'call_agent' && toolFamily === 'agent') ||
      (caseId === 'call_plugin' && toolFamily === 'plugin'))
  );
};

export const boundedTimeoutsAndCancellationReturnStructuredErrors = () => {
  if (caseId === 'wait_timeout') {
    return (
      isError &&
      responseKind === 'result' &&
      errorCode === 'timed_out' &&
      abortReason === 'timeout' &&
      boundedWait
    );
  }
  if (caseId === 'request_cancelled') {
    return (
      isError &&
      responseKind === 'result' &&
      errorCode === 'cancelled' &&
      abortReason === 'cancelled' &&
      boundedWait
    );
  }
  return abortReason === 'none' && !boundedWait;
};

export const noTokenIsEverEchoed = () => {
  if (tokenEchoed) return false;
  if (caseId !== 'bridge_token_error') return true;
  return secretPresent && responseKind === 'result' && isError && !tokenEchoed;
};

export const idsEchoNonNullIds = () =>
  responseKind === 'none' || responseKind === 'exit' || idEcho !== 'none' || caseId === 'parse_error';
