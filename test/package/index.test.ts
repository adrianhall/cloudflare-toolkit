import { describe, expect, it } from "vitest";
import * as root from "@adrianhall/cloudflare-toolkit";
import * as guards from "@adrianhall/cloudflare-toolkit/guards";
import * as errors from "@adrianhall/cloudflare-toolkit/errors";
import * as problemDetails from "@adrianhall/cloudflare-toolkit/problem-details";
import * as logging from "@adrianhall/cloudflare-toolkit/logging";
import type {
  AccessApplication,
  AccessConfig,
  AccessPolicy,
  AccessRule
} from "@adrianhall/cloudflare-toolkit";

const accessRule: AccessRule = { everyone: {} };
const accessPolicy: AccessPolicy = {
  name: "all",
  decision: "allow",
  include: [accessRule]
};
const accessApplication: AccessApplication = {
  name: "app",
  domain: "app.example.com",
  policies: [{ name: accessPolicy.name, precedence: 1 }]
};
const accessConfig: AccessConfig = {
  policies: [accessPolicy],
  applications: [accessApplication]
};

const EXPECTED_RUNTIME_EXPORTS = [
  // access config
  "defineAccessConfig",
  // guards
  "InvalidShapeError",
  "NullError",
  "sqlCount",
  "throwIfNull",
  "valueOrDefault",
  // errors
  "badRequest",
  "unauthorized",
  "forbidden",
  "notFound",
  "methodNotAllowed",
  "gone",
  "contentTooLarge",
  "unsupportedMediaType",
  "unprocessableContent",
  "internalServerError",
  "notImplemented",
  "serviceUnavailable",
  // problem-details
  "ProblemDetailsError",
  "problemDetails",
  "createProblemTypeRegistry",
  "statusToPhrase",
  "statusToSlug",
  // logging
  "createLogger",
  "resolveLoggerConfig",
  "serializeError",
  "createBrowserTransport",
  "createCaptureTransport",
  "combineTransports",
  "createConsoleTransport",
  "createSilentTransport",
  "createStructuredTransport"
] as const;

describe("dist/index.js — root barrel exports", () => {
  it.each(EXPECTED_RUNTIME_EXPORTS)("exports %s as a function", (name) => {
    expect(typeof root[name]).toBe("function");
  });

  it("exports exactly the 32 documented runtime symbols", () => {
    expect(Object.keys(root).sort()).toStrictEqual([...EXPECTED_RUNTIME_EXPORTS].sort());
    expect(Object.keys(root)).toHaveLength(32);
  });

  it("exports the public Access config types alongside defineAccessConfig", () => {
    expect(root.defineAccessConfig(accessConfig)).toBe(accessConfig);
  });

  it("does not leak hono/vite/testing symbols", () => {
    const keys = Object.keys(root);
    // Fails loudly if any of the `hono`/`vite`/`testing` subpaths are ever (incorrectly)
    // re-exported through the root barrel.
    for (const forbidden of [
      "cloudflareAccess",
      "cloudflareLogger",
      "problemDetailsErrorHandler",
      "notFoundHandler",
      "AuthVariables",
      "LoggerVariables",
      "CloudflareToolkitVariables",
      "cloudflareAccessPlugin",
      "signDevJwt",
      "buildCookieHeader",
      "clearCookieHeader",
      "JWT_HEADER",
      "COOKIE_NAME"
    ]) {
      expect(keys).not.toContain(forbidden);
    }
  });
});

describe("dist/index.js — cross-entry identity (chunk-splitting sanity check)", () => {
  // Every symbol below is re-exported by the root barrel from a source module that its own
  // dedicated subpath entry (e.g. `./errors`) also exports. tsdown's default ESM code-splitting
  // extracts that shared source into one common chunk that both the root and the subpath entry
  // import (see tsdown.config.ts), so the exact same class/function reference must come back from
  // both import paths — not two independently-bundled duplicates.
  it("guards re-exports are reference-identical to the ./guards entry", () => {
    expect(root.sqlCount).toBe(guards.sqlCount);
    expect(root.throwIfNull).toBe(guards.throwIfNull);
    expect(root.valueOrDefault).toBe(guards.valueOrDefault);
    expect(root.NullError).toBe(guards.NullError);
    expect(root.InvalidShapeError).toBe(guards.InvalidShapeError);
  });

  it("errors re-exports are reference-identical to the ./errors entry", () => {
    expect(root.badRequest).toBe(errors.badRequest);
  });

  it("problem-details re-exports are reference-identical to the ./problem-details entry", () => {
    expect(root.ProblemDetailsError).toBe(problemDetails.ProblemDetailsError);
    expect(root.problemDetails).toBe(problemDetails.problemDetails);
  });

  it("logging re-exports are reference-identical to the ./logging entry", () => {
    expect(root.createLogger).toBe(logging.createLogger);
    expect(root.createCaptureTransport).toBe(logging.createCaptureTransport);
  });

  it("a NullError thrown via ./guards is instanceof both ./guards and root NullError (plain Error, not ProblemDetailsError)", () => {
    let caught: unknown;
    try {
      guards.throwIfNull(null, "unexpectedly null");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(guards.NullError);
    expect(caught).toBeInstanceOf(root.NullError);
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(problemDetails.ProblemDetailsError);
  });

  it("an InvalidShapeError thrown via ./guards is instanceof both ./guards and root InvalidShapeError (plain Error, not ProblemDetailsError)", () => {
    let caught: unknown;
    try {
      guards.sqlCount({ count: "not-a-number" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(guards.InvalidShapeError);
    expect(caught).toBeInstanceOf(root.InvalidShapeError);
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(problemDetails.ProblemDetailsError);
  });
});
