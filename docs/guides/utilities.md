# Utilities

While building the toolkit, we noticed a small number of situations where helper methods would be useful. These are useful when attempting to get full coverage of a function or when working with D1.

Getting to 100% coverage is useful when coding with LLMs as regressions become very obvious.

## `throwIfNull(value, message)`

Use when a value must not be `null`/`undefined` and you want TypeScript narrowing for free. This is a genuine [assertion function](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-3-7.html#assertion-functions). After it returns without throwing, `value` is narrowed to `NonNullable<T>` for the rest of the
scope.

```ts
import { throwIfNull } from "@adrianhall/cloudflare-toolkit/guards";

const row = await db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
throwIfNull(row, `User ${id} not found in a context where it must exist`);
row.email; // narrowed — no longer `T | null`
```

This is the right tool specifically for the **"this should never happen"** case — a D1 query you expect to always return a row given the caller's contract, not a legitimate "not found" the user triggered (for that, throw Hono's `HTTPException(404)` or a `404` problem via [`hono-problem-details`](https://www.npmjs.com/package/hono-problem-details)).

This method throws [`NullError`](/reference/lib/guards/index.md#nullerror) when `value` is `null`/`undefined`.

## `valueOrDefault(value, defaultValue)`

Literally `value ?? defaultValue`. It exists purely so a lint rule can allowlist this **one** helper while flagging other defensive `??` fallbacks in application code as something to review:

```ts
import { valueOrDefault } from "@adrianhall/cloudflare-toolkit/guards";

const level = valueOrDefault(options.level, "info");
```

In many cases, the right-hand side of `??` can never happen - you include it to narrow the scope and avoid a nullable or optional value. Since the right-hand side can never occur, you will suffer a branch coverage issue. This function avoids that situation.

## `sqlCount(row, countProperty?)`

Use for the common D1 `SELECT COUNT(*) AS count FROM t` → `.first<{ count: number }>()` pattern, where a missing or malformed row means a bug in the query or schema — not a legitimate `0`:

```ts
import { sqlCount } from "@adrianhall/cloudflare-toolkit/guards";

const row = await db
  .prepare("SELECT COUNT(*) AS count FROM orders WHERE user_id = ?")
  .bind(userId)
  .first();
const total = sqlCount(row); // number — throws otherwise, never silently returns 0
```

Pass a second argument for a differently-named count column:

```ts
const row2 = await db.prepare("SELECT COUNT(*) AS n FROM orders").first();
const total2 = sqlCount(row2, "n");
```

[`sqlCount`](/reference/lib/guards/index.md#sqlcount) throws two different, distinctly-named errors depending on exactly what went wrong — useful when you're debugging _why_ a count query failed, rather than just that it did:

- **[`NullError`](/reference/lib/guards/index.md#nullerror)** — `row` itself is `null`/`undefined` (D1's `.first()` returned no rows at all).
- **[`InvalidShapeError`](/reference/lib/guards/index.md#invalidshapeerror)** — `row` is non-null but doesn't have the expected shape: it isn't an object, or `countProperty` on it is missing or not a number.

Both classes are plain `Error` subclasses exported from `@adrianhall/cloudflare-toolkit/guards` (and re-exported from the root entry point). Because they are not HTTP error types, a consumer's Hono `app.onError()` handler (such as [`hono-problem-details`](https://www.npmjs.com/package/hono-problem-details) or a custom handler) treats guard failures as unexpected `500` errors.

## See also

- [`/guards` API reference](/reference/lib/guards/) — complete signatures for [`throwIfNull`](/reference/lib/guards/index.md#throwifnull), [`valueOrDefault`](/reference/lib/guards/index.md#valueordefault), [`sqlCount`](/reference/lib/guards/index.md#sqlcount), [`NullError`](/reference/lib/guards/index.md#nullerror), and [`InvalidShapeError`](/reference/lib/guards/index.md#invalidshapeerror).
- [Getting Started](/getting-started) — wiring `app.onError()` in a Hono Worker.
