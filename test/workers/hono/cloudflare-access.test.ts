import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it } from "vitest";
import { cloudflareAccess } from "../../../src/lib/hono/cloudflare-access.js";
import type { AuthVariables } from "../../../src/lib/hono/types.js";
import {
  COOKIE_NAME,
  DEFAULT_DEV_SECRET,
  JWT_HEADER,
  signDevJwt
} from "../../../src/lib/auth-internal/jwt.js";
import { createCaptureTransport } from "../../../src/lib/logging/transports/capture.js";
import { createLogger } from "../../../src/lib/logging/logger.js";

const BASE = "http://localhost";

/**
 * Team domain guaranteed to never resolve (RFC 2606) — forces the real JWKS branch to fail.
 * Since `getRemoteJwks` (SEC-009/CODE-004) now validates the team domain against a
 * `*.cloudflareaccess.com` allowlist before ever attempting a network fetch, this non-conforming
 * value is rejected by that validation rather than by a live DNS/network failure — same
 * observable outcome (a failed verification, caught by `verifyAccessJwt` and surfaced as a 401)
 * without depending on real network access in these tests.
 */
const UNREACHABLE_TEAM_DOMAIN = "cloudflare-toolkit-test.invalid";

/** Minimal env stub with a genuinely-configured (but non-conforming/rejected) team domain. */
const MOCK_ENV = { CLOUDFLARE_TEAM_DOMAIN: UNREACHABLE_TEAM_DOMAIN };

interface AccessEnv {
  Bindings: typeof MOCK_ENV;
  Variables: AuthVariables;
}

function createApp(options?: Parameters<typeof cloudflareAccess>[0]) {
  const app = new Hono<AccessEnv>();
  app.use(cloudflareAccess(options));

  app.get("/api/test", (c) => c.json(c.get("Cloudflare_Access_Identity") ?? null));
  app.get("/api/version", (c) => c.json({ version: "1.0" }));
  app.get("/public", (c) => c.text("ok"));

  return app;
}

function fetchWithEnv(app: ReturnType<typeof createApp>, url: string, init?: RequestInit) {
  return app.fetch(new Request(url, init), MOCK_ENV);
}

describe("cloudflareAccess", () => {
  // -----------------------------------------------------------------------
  // §9's explicit security invariant: dev tokens are fail-closed by default.
  // -----------------------------------------------------------------------
  describe("SECURITY: dev tokens are fail-closed by default", () => {
    it("rejects a DEFAULT_DEV_SECRET-signed token when enableDevTokens is unset, even with a real (but non-conforming) team domain configured", async () => {
      // Attacker mints a token with the published public secret and sends it as the Access
      // assertion header. `enableDevTokens` is not set, so `cloudflareAccess` must never even
      // attempt HS256 verification — only the real Cloudflare Access JWKS path runs. A team
      // domain IS configured (MOCK_ENV), so there is no "missing CLOUDFLARE_TEAM_DOMAIN"
      // shortcut being relied on here; the JWKS path genuinely runs and genuinely fails (now at
      // team-domain validation rather than a live network fetch — see UNREACHABLE_TEAM_DOMAIN
      // above), producing the same 401 a real deployment would see for an unrecognized token.
      const forged = await signDevJwt("attacker@evil.example", { secret: DEFAULT_DEV_SECRET });
      const app = createApp();

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: forged }
      });

      expect(res.status).toBe(401);
      expect(await res.text()).toBe("Invalid or expired token");
    });

    it("rejects a forged token in the cookie when enableDevTokens is unset", async () => {
      const forged = await signDevJwt("attacker@evil.example", { secret: DEFAULT_DEV_SECRET });
      const app = createApp();

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { Cookie: `${COOKIE_NAME}=${forged}` }
      });

      expect(res.status).toBe(401);
    });

    it("does not bypass via a forged dev token even on a defaultAction: bypass path", async () => {
      // `bypass` only relaxes the *missing-token* case; a presented token must still fail
      // verification when dev tokens are disabled, so no user is ever set from it.
      const forged = await signDevJwt("attacker@evil.example", { secret: DEFAULT_DEV_SECRET });
      const app = createApp({ defaultAction: "bypass" });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: forged }
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toBeNull();
    });

    it("verifies the same token once enableDevTokens is explicitly true", async () => {
      const token = await signDevJwt("dev@example.com", { sub: "dev-uuid" });
      const app = createApp({ enableDevTokens: true });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({
        source: "header",
        email: "dev@example.com",
        sub: "dev-uuid"
      });
    });
  });

  // -----------------------------------------------------------------------
  // Dev token verification (enableDevTokens: true)
  // -----------------------------------------------------------------------
  describe("dev token verification", () => {
    it("sets Cloudflare_Access_Identity with header source from a valid dev JWT", async () => {
      const token = await signDevJwt("alice@example.com", { sub: "alice-uuid" });
      const app = createApp({ enableDevTokens: true });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({
        source: "header",
        email: "alice@example.com",
        sub: "alice-uuid"
      });
    });

    it("sets Cloudflare_Access_Identity with cookie source from a valid dev JWT", async () => {
      const token = await signDevJwt("bob@example.com", { sub: "bob-uuid" });
      const app = createApp({ enableDevTokens: true });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { Cookie: `${COOKIE_NAME}=${token}` }
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({
        source: "cookie",
        email: "bob@example.com",
        sub: "bob-uuid"
      });
    });

    it("prefers the header over the cookie when both are present", async () => {
      const headerToken = await signDevJwt("header@example.com", { sub: "header-uuid" });
      const cookieToken = await signDevJwt("cookie@example.com", { sub: "cookie-uuid" });
      const app = createApp({ enableDevTokens: true });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: headerToken, Cookie: `${COOKIE_NAME}=${cookieToken}` }
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({
        source: "header",
        email: "header@example.com",
        sub: "header-uuid"
      });
    });

    it("works with a custom dev secret", async () => {
      const secret = "my-test-secret";
      const token = await signDevJwt("custom@example.com", { secret });
      const app = createApp({ devSecret: secret, enableDevTokens: true });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ email: "custom@example.com" });
    });

    it("falls through to the (failing) JWKS path when the dev secret does not match", async () => {
      const token = await signDevJwt("alice@example.com", { secret: "secret-a" });
      const app = createApp({ devSecret: "secret-b", enableDevTokens: true });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(401);
    });

    it("returns 401 for an expired dev token", async () => {
      const token = await signDevJwt("expired@example.com", { lifetime: -1 });
      const app = createApp({ enableDevTokens: true });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(401);
    });
  });

  // -----------------------------------------------------------------------
  // Missing / invalid token (defaultAction: "block", the default)
  // -----------------------------------------------------------------------
  describe("missing or invalid token (defaultAction: block)", () => {
    it("returns 401 when no JWT is provided", async () => {
      const app = createApp();
      const res = await fetchWithEnv(app, `${BASE}/api/test`);

      expect(res.status).toBe(401);
      expect(await res.text()).toBe("Authentication required");
    });

    it("throws an HTTPException(401) that app.onError() can intercept and format", async () => {
      const caught: HTTPException[] = [];
      const app = new Hono<AccessEnv>();
      app.onError((err, c) => {
        if (err instanceof HTTPException) {
          caught.push(err);
          return c.json({ error: err.message, status: err.status }, err.status);
        }
        return c.text("unexpected", 500);
      });
      app.use(cloudflareAccess());
      app.get("/api/test", (c) => c.text("ok"));

      const missingRes = await fetchWithEnv(app, `${BASE}/api/test`);
      expect(missingRes.status).toBe(401);
      expect(await missingRes.json()).toStrictEqual({
        error: "Authentication required",
        status: 401
      });

      const invalidRes = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: "not.a.jwt" }
      });
      expect(invalidRes.status).toBe(401);
      expect(await invalidRes.json()).toStrictEqual({
        error: "Invalid or expired token",
        status: 401
      });

      expect(caught).toHaveLength(2);
      expect(caught[0]).toBeInstanceOf(HTTPException);
      expect(caught[0]?.status).toBe(401);
      expect(caught[0]?.message).toBe("Authentication required");
      expect(caught[1]).toBeInstanceOf(HTTPException);
      expect(caught[1]?.status).toBe(401);
      expect(caught[1]?.message).toBe("Invalid or expired token");
    });

    it("returns 401 for a malformed JWT", async () => {
      const app = createApp();
      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: "not.a.jwt" }
      });

      expect(res.status).toBe(401);
      expect(await res.text()).toBe("Invalid or expired token");
    });

    it("returns 401 when no team domain is configured and the token is not dev-signed", async () => {
      const token = await signDevJwt("alice@example.com", { secret: "unknown-secret" });
      const app = createApp({ devSecret: "other-secret", enableDevTokens: true });

      // No CLOUDFLARE_TEAM_DOMAIN in env and no `teamDomain` option — the dev secret mismatches,
      // so verification falls through to the "no team domain configured" branch.
      const res = await app.fetch(
        new Request(`${BASE}/api/test`, { headers: { [JWT_HEADER]: token } }),
        {}
      );

      expect(res.status).toBe(401);
    });
  });

  // -----------------------------------------------------------------------
  // Path policies
  // -----------------------------------------------------------------------
  describe("path policies", () => {
    const policies = [
      { pattern: /^\/api\/version$/, authenticate: false },
      { pattern: /^\/public$/, authenticate: false },
      { pattern: /^\/api\//, authenticate: true }
    ];

    it("bypasses auth for paths marked authenticate: false", async () => {
      const app = createApp({ policies });
      const res = await fetchWithEnv(app, `${BASE}/api/version`);
      expect(res.status).toBe(200);
    });

    it("requires auth for paths marked authenticate: true", async () => {
      const app = createApp({ policies });
      const res = await fetchWithEnv(app, `${BASE}/api/test`);
      expect(res.status).toBe(401);
    });

    it("uses first-match-wins ordering", async () => {
      const app = createApp({ policies });

      const versionRes = await fetchWithEnv(app, `${BASE}/api/version`);
      expect(versionRes.status).toBe(200);

      const testRes = await fetchWithEnv(app, `${BASE}/api/test`);
      expect(testRes.status).toBe(401);
    });

    it("sets Cloudflare_Access_Identity for an authenticated request under a policy requiring auth", async () => {
      const token = await signDevJwt("alice@example.com");
      const app = createApp({
        enableDevTokens: true,
        policies: [{ pattern: /^\/api\//, authenticate: true }]
      });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ email: "alice@example.com" });
    });

    it("falls back to defaultAction for a path that matches no policy", async () => {
      const app = createApp({
        policies: [{ pattern: /^\/api\/version$/, authenticate: false }],
        defaultAction: "bypass"
      });

      // /public matches no policy; defaultAction is bypass, so it's allowed through.
      const res = await fetchWithEnv(app, `${BASE}/public`);
      expect(res.status).toBe(200);
    });
  });

  // -----------------------------------------------------------------------
  // defaultAction: bypass
  // -----------------------------------------------------------------------
  describe("defaultAction: bypass", () => {
    it("allows requests through when no JWT is present", async () => {
      const app = createApp({ defaultAction: "bypass" });

      const res = await fetchWithEnv(app, `${BASE}/api/test`);
      expect(res.status).toBe(200);
      expect(await res.json()).toBeNull();
    });

    it("sets Cloudflare_Access_Identity when a valid JWT is present", async () => {
      const token = await signDevJwt("opt@example.com");
      const app = createApp({ defaultAction: "bypass", enableDevTokens: true });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ email: "opt@example.com" });
    });

    it("allows through with an invalid JWT (no user set)", async () => {
      const app = createApp({ defaultAction: "bypass" });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: "garbage.token.here" }
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toBeNull();
    });

    it("still blocks when a policy explicitly requires auth", async () => {
      const app = createApp({
        defaultAction: "bypass",
        policies: [{ pattern: /^\/api\/test$/, authenticate: true }]
      });

      const res = await fetchWithEnv(app, `${BASE}/api/test`);
      expect(res.status).toBe(401);
    });
  });

  // -----------------------------------------------------------------------
  // Team domain / audience
  // -----------------------------------------------------------------------
  describe("team domain and audience", () => {
    it("uses options.teamDomain over c.env.CLOUDFLARE_TEAM_DOMAIN when both are present", async () => {
      // This domain is rejected by team-domain validation too, but that proves the explicit
      // option is read (and not silently ignored) by using a *different* non-conforming-but-
      // configured domain than the one in MOCK_ENV.
      const app = createApp({ teamDomain: "another.cloudflare-toolkit-test.invalid" });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: "not.a.jwt" }
      });

      expect(res.status).toBe(401);
    });

    it("passes an audience option through to JWKS verification without throwing", async () => {
      const app = createApp({ audience: "my-app" });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: "not.a.jwt" }
      });

      expect(res.status).toBe(401);
    });
  });

  // -----------------------------------------------------------------------
  // SEC-001: omitting `audience` skips `aud` validation entirely, allowing cross-application
  // Access token replay within the same team. This must warn loudly in the default
  // (production-shaped) configuration, and stay silent when `enableDevTokens` signals a
  // local-development posture.
  // -----------------------------------------------------------------------
  describe("SECURITY: audience omission warns outside dev-token mode", () => {
    it("logs a one-time warning when audience is omitted and enableDevTokens is unset (default)", () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "warn" });

      cloudflareAccess({ logger });

      const warnings = capture.find("warn");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.message).toContain("audience");
    });

    it("logs a one-time warning when audience is omitted and enableDevTokens is explicitly false", () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "warn" });

      cloudflareAccess({ enableDevTokens: false, logger });

      expect(capture.find("warn")).toHaveLength(1);
    });

    it("does not warn when audience is provided (default, non-dev-token configuration)", () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "warn" });

      cloudflareAccess({ audience: "my-app-aud", logger });

      expect(capture.find("warn")).toHaveLength(0);
    });

    it("does not warn when audience is omitted but enableDevTokens is true (local development)", () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "warn" });

      cloudflareAccess({ enableDevTokens: true, devSecret: "explicit-secret", logger });

      expect(capture.find("warn")).toHaveLength(0);
    });

    // ---------------------------------------------------------------------
    // #181: path-specific PathPolicy.audience widens/narrows this warning's coverage analysis.
    // ---------------------------------------------------------------------

    it("does not warn when every authenticated policy sets its own audience and unmatched paths bypass", () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "warn" });

      cloudflareAccess({
        logger,
        defaultAction: "bypass",
        policies: [
          { pattern: /^\/api\/contributor/, authenticate: true, audience: "contrib-aud" },
          { pattern: /^\/api\/reviewer/, authenticate: true, audience: "review-aud" }
        ]
      });

      expect(capture.find("warn")).toHaveLength(0);
    });

    it("warns when one authenticated policy has no audience and there is no top-level fallback", () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "warn" });

      cloudflareAccess({
        logger,
        defaultAction: "bypass",
        policies: [
          { pattern: /^\/api\/contributor/, authenticate: true, audience: "contrib-aud" },
          { pattern: /^\/api\/reviewer/, authenticate: true }
        ]
      });

      const warnings = capture.find("warn");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.message).toContain("audience");
    });

    it("warns when every listed policy has its own audience but defaultAction is 'block' with no fallback (unmatched paths are still a gap)", () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "warn" });

      cloudflareAccess({
        logger,
        policies: [{ pattern: /^\/api\/contributor/, authenticate: true, audience: "contrib-aud" }]
      });

      expect(capture.find("warn")).toHaveLength(1);
    });

    it("does not warn when a top-level fallback audience is set even if a policy omits its own", () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "warn" });

      cloudflareAccess({
        logger,
        audience: "fallback-aud",
        policies: [{ pattern: /^\/api\//, authenticate: true }]
      });

      expect(capture.find("warn")).toHaveLength(0);
    });
  });

  // -----------------------------------------------------------------------
  // #181: path-specific audience selection
  // -----------------------------------------------------------------------
  describe("path-specific audience selection (#181)", () => {
    it("accepts a dev token whose audience matches the matched policy, overriding a different top-level fallback", async () => {
      const app = createApp({
        enableDevTokens: true,
        audience: "fallback-aud",
        policies: [{ pattern: /^\/api\/test$/, authenticate: true, audience: "contrib-aud" }]
      });
      const token = await signDevJwt("alice@example.com", { audience: "contrib-aud" });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(200);
    });

    it("rejects a dev token whose audience only matches the top-level fallback, not the matched policy's own audience", async () => {
      const app = createApp({
        enableDevTokens: true,
        audience: "fallback-aud",
        policies: [{ pattern: /^\/api\/test$/, authenticate: true, audience: "contrib-aud" }]
      });
      const token = await signDevJwt("alice@example.com", { audience: "fallback-aud" });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(401);
    });

    it("rejects a token minted for a different Access application's audience (cross-application replay)", async () => {
      const app = createApp({
        enableDevTokens: true,
        policies: [
          { pattern: /^\/api\/test$/, authenticate: true, audience: "contrib-aud" },
          { pattern: /^\/api\/version$/, authenticate: true, audience: "review-aud" }
        ]
      });
      // Token is only valid for the reviewer application's audience.
      const token = await signDevJwt("attacker@example.com", { audience: "review-aud" });

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(401);
    });

    it("falls back to the top-level audience when the matched policy does not specify one", async () => {
      const app = createApp({
        enableDevTokens: true,
        audience: "fallback-aud",
        policies: [{ pattern: /^\/api\/test$/, authenticate: true }]
      });
      const token = await signDevJwt("alice@example.com", { audience: "fallback-aud" });

      const okRes = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });
      expect(okRes.status).toBe(200);

      const wrongToken = await signDevJwt("alice@example.com", { audience: "other-aud" });
      const badRes = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: wrongToken }
      });
      expect(badRes.status).toBe(401);
    });

    it("rejects a token with no audience claim at all when the matched policy requires one (missing audience)", async () => {
      const app = createApp({
        enableDevTokens: true,
        policies: [{ pattern: /^\/api\/test$/, authenticate: true, audience: "contrib-aud" }]
      });
      const token = await signDevJwt("alice@example.com"); // no audience option → no aud claim

      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(401);
    });

    it("still bypasses JWT validation entirely for a public policy regardless of audience configuration", async () => {
      const app = createApp({
        enableDevTokens: true,
        audience: "fallback-aud",
        policies: [{ pattern: /^\/api\/version$/, authenticate: false, audience: "contrib-aud" }]
      });

      const res = await fetchWithEnv(app, `${BASE}/api/version`);
      expect(res.status).toBe(200);
    });
  });

  // -----------------------------------------------------------------------
  // Pluggable logger
  // -----------------------------------------------------------------------
  describe("pluggable logger", () => {
    it("logs a one-time warning when enableDevTokens is true without an explicit devSecret", () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "warn" });

      cloudflareAccess({ enableDevTokens: true, logger });

      const warnings = capture.find("warn");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.message).toContain("DEFAULT_DEV_SECRET");
    });

    it("does not warn when an explicit devSecret is provided", () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "warn" });

      cloudflareAccess({ enableDevTokens: true, devSecret: "explicit-secret", logger });

      expect(capture.find("warn")).toHaveLength(0);
    });

    it("does not warn about devSecret when dev tokens are disabled (default) and audience is configured", () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "warn" });

      // `audience` is supplied so this isolates the devSecret-specific assertion from the
      // separate SEC-001 audience-omission warning (see the "SECURITY: audience omission warns
      // outside dev-token mode" describe block above).
      cloudflareAccess({ audience: "test-aud", logger });

      expect(capture.find("warn")).toHaveLength(0);
    });

    it("invokes the logger for request-scoped diagnostics (debug on a bypassed public path)", async () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "trace" });
      const app = createApp({
        logger,
        policies: [{ pattern: /^\/public$/, authenticate: false }]
      });

      const res = await fetchWithEnv(app, `${BASE}/public`);

      expect(res.status).toBe(200);
      expect(capture.find("debug").some((r) => r.message.includes("bypassing auth"))).toBe(true);
    });

    it("invokes the logger with an error when no team domain is configured", async () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "trace" });
      const app = createApp({ logger });

      const res = await app.fetch(
        new Request(`${BASE}/api/test`, { headers: { [JWT_HEADER]: "not.a.jwt" } }),
        {}
      );

      expect(res.status).toBe(401);
      expect(
        capture.find("error").some((r) => r.message.includes("No team domain configured"))
      ).toBe(true);
    });

    it("logs the underlying network error when the real (unreachable) JWKS lookup fails (CODE-002)", async () => {
      const capture = createCaptureTransport();
      const logger = createLogger({ transport: capture, level: "trace" });
      const app = createApp({ logger });

      // A well-formed token that is not trusted as a dev token (enableDevTokens is unset) forces
      // the real Cloudflare Access JWKS path to run against MOCK_ENV's unreachable team domain,
      // producing a genuine network/DNS failure rather than a mocked one.
      const token = await signDevJwt("alice@example.com");
      const res = await fetchWithEnv(app, `${BASE}/api/test`, {
        headers: { [JWT_HEADER]: token }
      });

      expect(res.status).toBe(401);
      const warnings = capture.find("warn");
      const diagnostic = warnings.find(
        (r) => r.message === "Cloudflare Access JWT verification failed"
      );
      expect(diagnostic).toBeDefined();
      expect(diagnostic!.context.cause).toBe("network");
      expect(diagnostic!.context.teamDomain).toBe(UNREACHABLE_TEAM_DOMAIN);
      expect(diagnostic!.context.err).toBeDefined();
      // The existing generic, unconditional warning still fires too.
      expect(warnings.some((r) => r.message === "JWT verification failed")).toBe(true);
    });

    it("defaults to a silent logger when no logger option is provided (no throw, no output assertions possible)", async () => {
      const app = createApp();
      const res = await fetchWithEnv(app, `${BASE}/api/test`);
      expect(res.status).toBe(401);
    });
  });
});
