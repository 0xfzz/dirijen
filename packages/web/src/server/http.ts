/** The kernel's route modules share the SDK's `HttpError` and wire-error serializer. */
export {
  HttpError,
  statusForErrorCode,
  toWireErrorResponse,
  wireErrorBody,
} from '@dirijen/web-sdk/server';
