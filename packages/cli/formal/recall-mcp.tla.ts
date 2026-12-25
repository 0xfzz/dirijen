/**
 * MODELED — mirrors the JSON-RPC request/error/notification/tool-result
 * contract in `packages/cli/src/recall-mcp.ts` (`handleMcpMessage`, `callTool`,
 * `stringArg`/`numberArg` argument coercion; shared `parseJson`/`parseViewRequest`
 * details covered in `pkgcore-cli-rules.tla.ts`). The production module
 * statically imports `node:readline`, which TLA-ts cannot load, so the
 * dispatch and result-shaping rules are reproduced here.
 *
 * State: `caseId` selects one representative raw message; `responseKind`,
 * `errorCode`, `idEcho`, `resultTag`, `isError`, `dirijenCalled`,
 * `protocolChoice` hold the modeled response.
 * Bounds: 28 representative messages covering parse errors, notifications,
 * id echo edge cases, initialize/ping/tools/list, successful/throwing tool
 * calls, unknown/missing method and a synthetic outer-handler fault.
 * No constraints or symmetry reductions.
 * Exclusions: `runRecallMcpServer` line loop/blank-line skip/output writes,
 * shared `parseLineRange`/`parseViewRequest` and `parseJson` details,
 * `stringArg` trim details, `numberArg`, `recall_sessions` filtering/mapping
 * and `JSON.stringify` formatting, Dirijen search/view result contents, and
 * real tool-error messages.
 */
type ResponseKind = 'unset' | 'none' | 'result' | 'error';
type ErrorCode = 'none' | 'parse' | 'method_not_found' | 'internal';
type IdEcho = 'unset' | 'none' | 'null' | 'zero' | 'empty' | 'one' | 'r1';
type ResultTag = 'none' | 'init' | 'ping' | 'tools' | 'tool_ok' | 'tool_error';
type ProtocolChoice = 'none' | 'default' | 'echoed';
type IdKind = 'missing' | 'null' | 'zero' | 'empty' | 'one' | 'r1';
type Method = 'initialize' | 'ping' | 'tools/list' | 'tools/call' | 'unknown' | 'missing';
type ParamsShape = 'none' | 'object' | 'array' | 'string' | 'null';
type ToolName = 'recall_search' | 'recall_view' | 'recall_sessions' | 'unknown' | 'empty';
type ToolArgs =
  | 'none'
  | 'search_hits'
  | 'search_throws'
  | 'view_ok'
  | 'view_throws'
  | 'view_no_session'
  | 'sessions_ok'
  | 'not_object';

type MessageCase =
  | 'parse_bad_json'
  | 'parse_null'
  | 'parse_number'
  | 'parse_string'
  | 'array_no_id'
  | 'notification_initialized'
  | 'notification_unknown_method'
  | 'notification_tools_call'
  | 'id_null_ping'
  | 'id_zero_ping'
  | 'id_empty_ping'
  | 'initialize_default'
  | 'initialize_echo'
  | 'initialize_number_version'
  | 'ping'
  | 'tools_list'
  | 'search_ok'
  | 'view_ok'
  | 'sessions_ok'
  | 'search_throws'
  | 'view_throws'
  | 'view_missing_session'
  | 'unknown_tool'
  | 'missing_params'
  | 'args_not_object_search'
  | 'unknown_method'
  | 'missing_method'
  | 'outer_internal_fault';

interface ModeledRequest {
  parse: 'ok' | 'fail' | 'non_object';
  id: IdKind;
  method: Method;
  paramsShape: ParamsShape;
  protocolVersion: 'absent' | 'string' | 'number';
  toolName: ToolName;
  toolArgs: ToolArgs;
  outerFault: boolean;
}

interface ModeledReply {
  kind: ResponseKind;
  code: ErrorCode;
  id: IdEcho;
  tag: ResultTag;
  isError: boolean;
  dirijenCalled: boolean;
  protocol: ProtocolChoice;
}

let caseId: MessageCase | 'unset' = 'unset';
let responseKind: ResponseKind = 'unset';
let errorCode: ErrorCode = 'none';
let idEcho: IdEcho = 'unset';
let resultTag: ResultTag = 'none';
let isError = false;
let dirijenCalled = false;
let protocolChoice: ProtocolChoice = 'none';

const echoFor = (id: IdKind): IdEcho => {
  if (id === 'missing') return 'none';
  if (id === 'null') return 'null';
  if (id === 'zero') return 'zero';
  if (id === 'empty') return 'empty';
  if (id === 'one') return 'one';
  return 'r1';
};

const replyNone = (): ModeledReply => ({
  kind: 'none',
  code: 'none',
  id: 'none',
  tag: 'none',
  isError: false,
  dirijenCalled: false,
  protocol: 'none',
});

const replyParseError = (): ModeledReply => ({
  kind: 'error',
  code: 'parse',
  id: 'null',
  tag: 'none',
  isError: false,
  dirijenCalled: false,
  protocol: 'none',
});

const replyResult = (
  id: IdEcho,
  tag: ResultTag,
  flagIsError: boolean,
  calledDirijen: boolean,
  protocol: ProtocolChoice,
): ModeledReply => ({
  kind: 'result',
  code: 'none',
  id,
  tag,
  isError: flagIsError,
  dirijenCalled: calledDirijen,
  protocol,
});

const replyRpcError = (id: IdEcho, code: ErrorCode): ModeledReply => ({
  kind: 'error',
  code,
  id,
  tag: 'none',
  isError: false,
  dirijenCalled: false,
  protocol: 'none',
});

const toolError = (id: IdEcho, calledDirijen: boolean): ModeledReply =>
  replyResult(id, 'tool_error', true, calledDirijen, 'none');

const toolOk = (id: IdEcho): ModeledReply => replyResult(id, 'tool_ok', false, true, 'none');

/** `handleMcpMessage`: parse -> notification check -> dispatch -> tool catch. */
const handleModel = (request: ModeledRequest): ModeledReply => {
  if (request.parse !== 'ok') return replyParseError();
  if (request.id === 'missing') return replyNone();
  const replyId = echoFor(request.id);
  if (request.outerFault) return replyRpcError(replyId, 'internal');
  if (request.method === 'initialize') {
    const protocol: ProtocolChoice =
      request.paramsShape === 'object' && request.protocolVersion === 'string' ? 'echoed' : 'default';
    return replyResult(replyId, 'init', false, false, protocol);
  }
  if (request.method === 'ping') return replyResult(replyId, 'ping', false, false, 'none');
  if (request.method === 'tools/list') return replyResult(replyId, 'tools', false, false, 'none');
  if (request.method === 'tools/call') {
    const name: ToolName = request.paramsShape === 'object' ? request.toolName : 'empty';
    if (name === 'empty' || name === 'unknown') return toolError(replyId, false);
    if (name === 'recall_search') {
      if (request.toolArgs === 'search_throws') return toolError(replyId, true);
      return toolOk(replyId);
    }
    if (name === 'recall_view') {
      if (request.toolArgs === 'view_no_session') return toolError(replyId, false);
      if (request.toolArgs === 'view_throws') return toolError(replyId, true);
      if (request.toolArgs === 'view_ok') return toolOk(replyId);
      return toolError(replyId, false);
    }
    if (name === 'recall_sessions') return toolOk(replyId);
    return toolError(replyId, false);
  }
  return replyRpcError(replyId, 'method_not_found');
};

const baseRequest = (): ModeledRequest => ({
  parse: 'ok',
  id: 'one',
  method: 'ping',
  paramsShape: 'none',
  protocolVersion: 'absent',
  toolName: 'empty',
  toolArgs: 'none',
  outerFault: false,
});

const requestFor = (id: MessageCase): ModeledRequest => {
  const request = baseRequest();
  if (id === 'parse_bad_json') {
    request.parse = 'fail';
    return request;
  }
  if (id === 'parse_null' || id === 'parse_number' || id === 'parse_string') {
    request.parse = 'non_object';
    return request;
  }
  if (id === 'array_no_id') {
    request.id = 'missing';
    request.method = 'missing';
    return request;
  }
  if (id === 'notification_initialized') {
    request.id = 'missing';
    request.method = 'initialize';
    return request;
  }
  if (id === 'notification_unknown_method') {
    request.id = 'missing';
    request.method = 'unknown';
    return request;
  }
  if (id === 'notification_tools_call') {
    request.id = 'missing';
    request.method = 'tools/call';
    request.paramsShape = 'object';
    request.toolName = 'recall_search';
    request.toolArgs = 'search_hits';
    return request;
  }
  if (id === 'id_null_ping') {
    request.id = 'null';
    return request;
  }
  if (id === 'id_zero_ping') {
    request.id = 'zero';
    return request;
  }
  if (id === 'id_empty_ping') {
    request.id = 'empty';
    return request;
  }
  if (id === 'initialize_default') {
    request.method = 'initialize';
    request.paramsShape = 'object';
    return request;
  }
  if (id === 'initialize_echo') {
    request.id = 'r1';
    request.method = 'initialize';
    request.paramsShape = 'object';
    request.protocolVersion = 'string';
    return request;
  }
  if (id === 'initialize_number_version') {
    request.method = 'initialize';
    request.paramsShape = 'object';
    request.protocolVersion = 'number';
    return request;
  }
  if (id === 'tools_list') {
    request.method = 'tools/list';
    return request;
  }
  if (id === 'search_ok') {
    request.method = 'tools/call';
    request.paramsShape = 'object';
    request.toolName = 'recall_search';
    request.toolArgs = 'search_hits';
    return request;
  }
  if (id === 'view_ok') {
    request.method = 'tools/call';
    request.paramsShape = 'object';
    request.toolName = 'recall_view';
    request.toolArgs = 'view_ok';
    return request;
  }
  if (id === 'sessions_ok') {
    request.method = 'tools/call';
    request.paramsShape = 'object';
    request.toolName = 'recall_sessions';
    request.toolArgs = 'sessions_ok';
    return request;
  }
  if (id === 'search_throws') {
    request.method = 'tools/call';
    request.paramsShape = 'object';
    request.toolName = 'recall_search';
    request.toolArgs = 'search_throws';
    return request;
  }
  if (id === 'view_throws') {
    request.method = 'tools/call';
    request.paramsShape = 'object';
    request.toolName = 'recall_view';
    request.toolArgs = 'view_throws';
    return request;
  }
  if (id === 'view_missing_session') {
    request.method = 'tools/call';
    request.paramsShape = 'object';
    request.toolName = 'recall_view';
    request.toolArgs = 'view_no_session';
    return request;
  }
  if (id === 'unknown_tool') {
    request.method = 'tools/call';
    request.paramsShape = 'object';
    request.toolName = 'unknown';
    return request;
  }
  if (id === 'missing_params') {
    request.method = 'tools/call';
    request.paramsShape = 'none';
    return request;
  }
  if (id === 'args_not_object_search') {
    request.method = 'tools/call';
    request.paramsShape = 'object';
    request.toolName = 'recall_search';
    request.toolArgs = 'not_object';
    return request;
  }
  if (id === 'unknown_method') {
    request.method = 'unknown';
    return request;
  }
  if (id === 'missing_method') {
    request.method = 'missing';
    return request;
  }
  if (id === 'outer_internal_fault') {
    request.outerFault = true;
    return request;
  }
  return request;
};

export const handle = (next: MessageCase) => {
  const reply = handleModel(requestFor(next));
  caseId = next;
  responseKind = reply.kind;
  errorCode = reply.code;
  idEcho = reply.id;
  resultTag = reply.tag;
  isError = reply.isError;
  dirijenCalled = reply.dirijenCalled;
  protocolChoice = reply.protocol;
};

const isParseErrorCase = (id: MessageCase | 'unset'): boolean =>
  id === 'parse_bad_json' || id === 'parse_null' || id === 'parse_number' || id === 'parse_string';

const isNotificationCase = (id: MessageCase | 'unset'): boolean =>
  id === 'array_no_id' ||
  id === 'notification_initialized' ||
  id === 'notification_unknown_method' ||
  id === 'notification_tools_call';

export const errorResponsesCarryCode = () => responseKind !== 'error' || errorCode !== 'none';

export const nonErrorResponsesCarryNoCode = () => responseKind === 'error' || errorCode === 'none';

export const nullResponseHasNoIdOrSideEffects = () =>
  responseKind !== 'none' ||
  (idEcho === 'none' &&
    resultTag === 'none' &&
    errorCode === 'none' &&
    !isError &&
    !dirijenCalled &&
    protocolChoice === 'none');

export const parseErrorsUseParseCodeAndNullId = () => {
  if (!isParseErrorCase(caseId)) return true;
  return responseKind === 'error' && errorCode === 'parse' && idEcho === 'null' && !dirijenCalled;
};

export const notificationsReturnNullAndNeverInvokeTools = () => {
  if (!isNotificationCase(caseId)) return true;
  return responseKind === 'none' && !dirijenCalled && !isError;
};

export const idEchoPreservesNonNullIds = () => {
  if (caseId === 'id_null_ping') return responseKind === 'result' && idEcho === 'null';
  if (caseId === 'id_zero_ping') return responseKind === 'result' && idEcho === 'zero';
  if (caseId === 'id_empty_ping') return responseKind === 'result' && idEcho === 'empty';
  if (caseId === 'initialize_echo') return responseKind === 'result' && idEcho === 'r1';
  return true;
};

export const initializeProtocolVersionFallback = () => {
  if (caseId === 'initialize_default' || caseId === 'initialize_number_version') {
    return responseKind === 'result' && resultTag === 'init' && protocolChoice === 'default';
  }
  if (caseId === 'initialize_echo') {
    return responseKind === 'result' && resultTag === 'init' && protocolChoice === 'echoed';
  }
  return true;
};

export const protocolChoiceOnlyOnInitialize = () =>
  protocolChoice === 'none' || (responseKind === 'result' && resultTag === 'init');

export const pingAndToolsListReturnResults = () => {
  if (
    caseId === 'ping' ||
    caseId === 'id_null_ping' ||
    caseId === 'id_zero_ping' ||
    caseId === 'id_empty_ping'
  ) {
    return responseKind === 'result' && resultTag === 'ping' && !isError;
  }
  if (caseId === 'tools_list') {
    return responseKind === 'result' && resultTag === 'tools' && !isError;
  }
  return true;
};

export const unknownOrMissingMethodIsRpcError = () => {
  if (caseId !== 'unknown_method' && caseId !== 'missing_method') return true;
  return responseKind === 'error' && errorCode === 'method_not_found' && idEcho === 'one';
};

export const outerFaultBecomesInternalRpcError = () => {
  if (caseId !== 'outer_internal_fault') return true;
  return responseKind === 'error' && errorCode === 'internal' && idEcho === 'one';
};

export const toolErrorsAreResultsNotRpcErrors = () =>
  resultTag !== 'tool_error' || (responseKind === 'result' && isError && errorCode === 'none');

export const toolSuccessesAreCleanResults = () =>
  resultTag !== 'tool_ok' || (responseKind === 'result' && !isError && errorCode === 'none' && dirijenCalled);

export const isErrorOnlyOnToolErrorResults = () =>
  !isError || (resultTag === 'tool_error' && responseKind === 'result');

export const toolCallCasesMatchContract = () => {
  if (caseId === 'search_ok' || caseId === 'view_ok' || caseId === 'sessions_ok') {
    return resultTag === 'tool_ok' && !isError && dirijenCalled && idEcho === 'one';
  }
  if (caseId === 'args_not_object_search') {
    return resultTag === 'tool_ok' && !isError && dirijenCalled && idEcho === 'one';
  }
  if (caseId === 'search_throws' || caseId === 'view_throws') {
    return resultTag === 'tool_error' && isError && dirijenCalled && idEcho === 'one';
  }
  if (caseId === 'view_missing_session' || caseId === 'unknown_tool' || caseId === 'missing_params') {
    return resultTag === 'tool_error' && isError && !dirijenCalled && idEcho === 'one';
  }
  return true;
};

export const dirijenOnlyCalledWithRequestId = () => !dirijenCalled || responseKind === 'result';

export const resultTagsOnlyOnResults = () => resultTag === 'none' || responseKind === 'result';

export const rpcErrorsHaveNoResultTag = () => responseKind !== 'error' || resultTag === 'none';

export const responsesEchoNonNullId = () =>
  responseKind === 'none' || idEcho === 'unset' || idEcho !== 'none';
