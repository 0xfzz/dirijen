/** Error→status mapping is a behavior of the public `/server` entrypoint. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DirijenErrorCode } from '@dirijen/protocol/adapter';
import { statusForErrorCode } from '@dirijen/web-sdk/server';

const CORE_STATUSES: Record<DirijenErrorCode, number> = {
  CONTRACT_MISMATCH: 500,
  ADAPTER_NOT_FOUND: 404,
  ADAPTER_INVALID: 500,
  SESSION_NOT_FOUND: 404,
  INVALID_STATE: 409,
  POLICY_REQUIRED: 400,
  ATTENTION_INVALID: 400,
  ADAPTER_FAILED: 502,
  STATE_LOCKED: 409,
  MODEL_UNSUPPORTED: 400,
  MODEL_UNKNOWN: 400,
  MODEL_REJECTED: 400,
};

const WIRE_STATUSES = {
  INVALID_JSON: 400,
  INVALID_BODY: 400,
  INVALID_QUERY: 400,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  CSRF_REJECTED: 403,
  OUTSIDE_ROOT: 403,
  NOT_FOUND: 404,
  PANE_NOT_FOUND: 404,
  WORKSPACE_NOT_FOUND: 404,
  CONFLICT: 409,
  BODY_TOO_LARGE: 413,
  TIMEOUT: 504,
} as const satisfies Record<string, number>;

test('every core error code maps to its intended HTTP status', () => {
  for (const [code, status] of Object.entries(CORE_STATUSES)) {
    assert.equal(statusForErrorCode(code), status, code);
  }
});

test('wire-level error codes map to their intended HTTP status', () => {
  for (const [code, status] of Object.entries(WIRE_STATUSES)) {
    assert.equal(statusForErrorCode(code), status, code);
  }
});

test('an unknown error code is an honest 500', () => {
  assert.equal(statusForErrorCode('SOMETHING_UNEXPECTED'), 500);
  assert.equal(statusForErrorCode(''), 500);
});
