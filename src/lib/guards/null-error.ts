/**
 * @file A named {@link Error} subclass for an unexpected `null`/`undefined` value.
 */

/**
 * A named {@link Error} subclass thrown by guard functions ({@link throwIfNull}, {@link sqlCount})
 * when a value is unexpectedly `null` or `undefined`. Kept completely framework-agnostic (a plain
 * `Error` subclass) so `@adrianhall/cloudflare-toolkit/guards` stays safe for any runtime and so a
 * consumer's Hono `app.onError()` treats guard failures as unexpected `500` errors.
 */
export class NullError extends Error {
  /**
   * Create a new {@link NullError}.
   *
   * @param message - Human-readable explanation of what was unexpectedly null/undefined.
   */
  constructor(message: string) {
    super(message);
    this.name = "NullError";
  }
}
