// Error helpers shared by endpoints, handlers and library modules.
//
// EndpointError is the only way an endpoint may refuse a Mini App call. The
// platform always answers HTTP 400 for it; the caller reads `parameters.status`
// for the legacy HTTP-ish status (401/403/404/422/...) and `err.type ===
// 'UNAUTHORIZED'` for the session-expired flow.

import { EndpointError } from 'sdk';

export function apiError(message, status = 400, code) {
  const parameters = { status };
  if (code) parameters.code = code;
  return new EndpointError(String(message), parameters);
}

// Alias kept for call sites that prefer the explicit name.
export function endpointError(message, status = 400, code) {
  return apiError(message, status, code);
}

export function fail(message, status = 400, code) {
  throw apiError(message, status, code);
}

export function validationError(message) {
  return apiError(message, 422);
}

export function failValidation(message) {
  throw apiError(message, 422);
}

export function unauthorizedError(message = 'Invalid Telegram auth data') {
  return apiError(message, 401, 'UNAUTHORIZED');
}

export function forbiddenError(message) {
  return apiError(message, 403);
}

export function notFoundError(message) {
  return apiError(message, 404);
}

// Safe upload-validation failure. It is converted to an EndpointError with
// status 400 by uploadAsset; the bot handler turns it into a chat reply instead.
export class UploadValidationError extends Error {
  constructor(message) {
    super(String(message));
    this.name = 'UploadValidationError';
    this.message = String(message);
  }
}

// Wrap an endpoint body so unexpected exceptions are logged with console.error
// before the platform turns them into its generic 500 response.
export function endpoint(handler) {
  return async function runEndpoint(input, ctx) {
    try {
      return await handler(input, ctx);
    } catch (error) {
      if (!(error instanceof EndpointError)) {
        console.error('Unexpected endpoint error', error);
      }
      throw error;
    }
  };
}

// Safe only for logs: never expose raw Telegram/DB error text to users.
export function describeError(error) {
  if (!error) return 'unknown error';
  if (typeof error === 'string') return error;
  const code = error.code ?? error.status;
  const description = error.description ?? error.message;
  if (code !== undefined && description) return `[${code}] ${description}`;
  return String(description ?? error);
}
