import { describe, expect, it } from "vitest";
import { Hono } from "hono";
// Deliberately imported from a plain `hono/http-exception` path, NOT through this package — this
// is what actually proves `hono` is external in the built `dist/hono/index.js` (tsdown.config.ts).
// If `hono` were bundled instead, this `HTTPException` (the consumer's own copy) would fail an
// `instanceof` check against the one baked into our bundle, and this test would fail.
import { HTTPException } from "hono/http-exception";
import * as hono from "@adrianhall/cloudflare-toolkit/hono";
import { createCaptureTransport } from "@adrianhall/cloudflare-toolkit/logging";

describe("dist hono/index.js — exports", () => {
  it("exports cloudflareLogger as a function", () => {
    expect(typeof hono.cloudflareLogger).toBe("function");
  });

  it("exports cloudflareAccess as a function", () => {
    expect(typeof hono.cloudflareAccess).toBe("function");
  });

  it("exports exactly the documented runtime symbols", () => {
    expect(Object.keys(hono).sort()).toStrictEqual(["cloudflareLogger", "cloudflareAccess"].sort());
  });
});

describe("hono smoke test against the built dist/", () => {
  it("cloudflareLogger sets c.get('LOGGER') and downstream handlers can log through it", async () => {
    const capture = createCaptureTransport();
    const app = new Hono();
    app.use(hono.cloudflareLogger({ transport: capture, level: "info" }));
    app.get("/", (c) => {
      const logger = c.get("LOGGER") as { info: (message: string) => void };
      logger.info("hello from dist");
      return c.text("ok");
    });

    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(capture.records).toHaveLength(1);
    expect(capture.records[0]?.message).toBe("hello from dist");
  });

  it("cloudflareAccess blocks a request with no token by throwing a plain-hono HTTPException (proves hono is external in dist/)", async () => {
    const app = new Hono();
    let caught: unknown;
    app.onError((err, c) => {
      caught = err;
      if (err instanceof HTTPException) {
        return err.getResponse();
      }
      return c.text("unexpected", 500);
    });
    app.use(hono.cloudflareAccess());
    app.get("/", (c) => c.json(c.get("Cloudflare_Access_Identity") ?? null));

    // No JWT provided at all — defaultAction defaults to "block", so cloudflareAccess throws
    // HTTPException(401). Checking `instanceof HTTPException` against the consumer's plain
    // `hono/http-exception` import proves `hono` stays external in `dist/hono/index.js`.
    const res = await app.request("/");
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Authentication required");
    expect(caught).toBeInstanceOf(HTTPException);
    expect((caught as HTTPException).status).toBe(401);
    expect((caught as HTTPException).message).toBe("Authentication required");
  });

  it("cloudflareAccess bypasses a public path via policies without requiring a token", async () => {
    const app = new Hono();
    app.use(hono.cloudflareAccess({ policies: [{ pattern: /^\/public$/, authenticate: false }] }));
    app.get("/public", (c) => c.text("ok"));

    const res = await app.request("/public");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });
});
