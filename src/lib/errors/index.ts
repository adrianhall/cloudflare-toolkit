/**
 * @file Public entry point for the `errors` subpath: HTTP error generators.
 *
 * Depends only on `problem-details` — never the reverse.
 */
export {
  badRequest,
  contentTooLarge,
  forbidden,
  gone,
  internalServerError,
  methodNotAllowed,
  notFound,
  notImplemented,
  preconditionFailed,
  preconditionRequired,
  serviceUnavailable,
  unauthorized,
  unprocessableContent,
  unsupportedMediaType
} from "./generators.js";
export type { HttpErrorInput } from "./generators.js";
