/**
 * @file A named {@link Error} subclass for a non-null value that does not have the shape it was
 * expected to have.
 */

/**
 * A named {@link Error} subclass thrown by guard functions ({@link sqlCount}) when a non-null
 * value does not have the expected shape (e.g. not an object, or a property that is missing or the
 * wrong type). Kept completely framework-agnostic (a plain `Error` subclass) so
 * `@adrianhall/cloudflare-toolkit/guards` stays safe for any runtime and so a consumer's Hono
 * `app.onError()` treats guard failures as unexpected `500` errors.
 */
export class InvalidShapeError extends Error {
  /**
   * Create a new {@link InvalidShapeError}.
   *
   * @param message - Human-readable explanation of what had an unexpected shape or type.
   */
  constructor(message: string) {
    super(message);
    this.name = "InvalidShapeError";
  }
}
