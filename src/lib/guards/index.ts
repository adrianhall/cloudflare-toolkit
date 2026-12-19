/**
 * @file Public entry point for the `guards` subpath: `throwIfNull`, `valueOrDefault`, `sqlCount`,
 * `NullError`, and `InvalidShapeError`.
 *
 * Self-contained and framework-agnostic — safe to import from any runtime.
 */
export { sqlCount, throwIfNull, valueOrDefault } from "./guards.js";
export { InvalidShapeError } from "./invalid-shape-error.js";
export { NullError } from "./null-error.js";
