/**
 * @file Root barrel for `@adrianhall/cloudflare-toolkit`: re-exports the runtime-agnostic Access
 * config contract, `guards`, `errors`, `problem-details`, and `logging`. Safe to import from any
 * runtime (Worker, Node, browser).
 *
 * Never re-exports anything from a `hono`/`vite`/`testing` subpath, each of which pulls in a
 * `hono`/`vite`/Node-only runtime dependency and stays import-by-subpath-only. That exact set of
 * runtime exports is asserted by `test/package/index.test.ts`.
 */
export {
  InvalidShapeError,
  NullError,
  sqlCount,
  throwIfNull,
  valueOrDefault
} from "./lib/guards/index.js";

export {
  badRequest,
  contentTooLarge,
  forbidden,
  gone,
  internalServerError,
  methodNotAllowed,
  notFound,
  notImplemented,
  serviceUnavailable,
  unauthorized,
  unprocessableContent,
  unsupportedMediaType
} from "./lib/errors/index.js";

export {
  createProblemTypeRegistry,
  problemDetails,
  ProblemDetailsError,
  statusToPhrase,
  statusToSlug
} from "./lib/problem-details/index.js";
export type { ProblemDetails, ProblemDetailsInput } from "./lib/problem-details/index.js";

export {
  combineTransports,
  createBrowserTransport,
  createCaptureTransport,
  createConsoleTransport,
  createLogger,
  createSilentTransport,
  createStructuredTransport,
  resolveLoggerConfig,
  serializeError
} from "./lib/logging/index.js";
export type {
  BrowserTransportOptions,
  CaptureTransport,
  ConsoleTransportOptions,
  CreateLoggerOptions,
  Environment,
  Logger,
  LogContext,
  LogLevel,
  LogRecord,
  ResolvedLoggerConfig,
  Runtime,
  StructuredTransportOptions,
  Transport,
  TransportErrorHandler
} from "./lib/logging/index.js";

export { defineAccessConfig } from "./lib/access-config.js";
export type {
  AccessApplication,
  AccessConfig,
  AccessPolicy,
  AccessRule
} from "./lib/access-config.js";
