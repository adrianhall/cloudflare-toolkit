import { describe, it, expect, vi } from "vitest";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  cloudflareAccessPlugin,
  createAccessDevMiddleware,
  type CloudflareAccessPluginOptions
} from "../../../src/lib/vite/plugin.js";
import {
  signDevJwt,
  COOKIE_NAME,
  JWT_HEADER,
  EMAIL_HEADER
} from "../../../src/lib/auth-internal/jwt.js";
import type { PathPolicy } from "../../../src/lib/auth-internal/types.js";

// ---------------------------------------------------------------------------
// Mock req/res helpers
// ---------------------------------------------------------------------------

interface MockRes extends ServerResponse {
  _body?: string;
  _headers: Record<string, string>;
}

function makeReq(opts: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  errorOnRead?: boolean;
}): IncomingMessage {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.headers ?? {})) {
    headers[k.toLowerCase()] = v;
  }
  const rawHeaders: string[] = [];
  for (const [k, v] of Object.entries(opts.headers ?? {})) {
    rawHeaders.push(k, v);
  }

  let stream: Readable;
  if (opts.errorOnRead) {
    stream = new Readable({
      read() {
        this.destroy(new Error("stream boom"));
      }
    });
  } else {
    stream = Readable.from(opts.body ? [Buffer.from(opts.body)] : []);
  }

  const req = stream as unknown as IncomingMessage;
  req.url = opts.url;
  req.method = opts.method ?? "GET";
  req.headers = headers;
  req.rawHeaders = rawHeaders;
  return req;
}

function makeRes(): MockRes {
  const headers: Record<string, string> = {};
  const res = {
    statusCode: 200,
    _headers: headers,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
    },
    end(body?: string) {
      (this as MockRes)._body = body;
    }
  } as unknown as MockRes;
  return res;
}

/** Run the middleware and resolve once it either calls `next` or ends the response. */
function invoke(
  options: CloudflareAccessPluginOptions,
  req: IncomingMessage,
  res: MockRes
): Promise<{ nextCalled: boolean; nextErr?: unknown }> {
  const mw = createAccessDevMiddleware(options);
  return new Promise((resolve) => {
    const originalEnd = res.end.bind(res);
    res.end = ((body?: string) => {
      originalEnd(body);
      resolve({ nextCalled: false });
      return res;
    }) as unknown as typeof res.end;
    mw(req, res, (err?: unknown) => resolve({ nextCalled: true, nextErr: err }));
  });
}

const COOKIE = (token: string) => `${COOKIE_NAME}=${token}`;

// ---------------------------------------------------------------------------
// Plugin shape
// ---------------------------------------------------------------------------

describe("cloudflareAccessPlugin", () => {
  it("returns a dev-only pre-enforced plugin", () => {
    const plugin = cloudflareAccessPlugin();
    expect(plugin.name).toBe("cloudflare-access-dev");
    expect(plugin.apply).toBe("serve");
    expect(plugin.enforce).toBe("pre");
  });

  it("registers the connect middleware synchronously in configureServer", () => {
    const plugin = cloudflareAccessPlugin();
    const use = vi.fn();
    const server = { middlewares: { use } };
    // configureServer is a function on the plugin object.
    (plugin.configureServer as unknown as (s: typeof server) => void)(server);
    expect(use).toHaveBeenCalledTimes(1);
    expect(typeof use.mock.calls[0][0]).toBe("function");
  });

  it("defaults options to {} when called with no arguments", async () => {
    const mw = createAccessDevMiddleware(); // exercises the `options = {}` default
    const req = makeReq({ url: "/@vite/client" }); // Vite-internal → immediate next()
    const res = makeRes();

    const nextCalled = await new Promise<boolean>((resolve) => {
      mw(req, res, () => resolve(true));
    });

    expect(nextCalled).toBe(true);
    expect(req.headers[JWT_HEADER]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Vite internals passthrough
// ---------------------------------------------------------------------------

describe("vite internals passthrough", () => {
  it.each([
    "/@vite/client",
    "/@fs/Users/x/proj/file.ts",
    "/@id/foo",
    "/@react-refresh",
    "/node_modules/.vite/deps/react.js",
    "/__vite_ping",
    "/src/main.tsx"
  ])("passes %s through untouched", async (url) => {
    const req = makeReq({ url });
    const res = makeRes();
    const result = await invoke({}, req, res);
    expect(result.nextCalled).toBe(true);
    expect(req.headers[JWT_HEADER]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Login form
// ---------------------------------------------------------------------------

describe("login form", () => {
  it("serves the login form on GET and reflects the redirect param", async () => {
    const req = makeReq({ url: "/cdn-cgi/access/login?redirect=%2Fdashboard" });
    const res = makeRes();
    const result = await invoke({}, req, res);

    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(200);
    expect(res._headers["content-type"]).toContain("text/html");
    expect(res._body).toContain("Developer Login");
    expect(res._body).toContain('value="/dashboard"');
  });

  it("renders selectable users when configured", async () => {
    const users = [{ email: "alice@example.com", name: "Alice" }, { email: "bob@example.com" }];
    const req = makeReq({ url: "/cdn-cgi/access/login" });
    const res = makeRes();
    await invoke({ users }, req, res);

    expect(res._body).toContain("alice@example.com");
    expect(res._body).toContain("Alice");
    expect(res._body).toContain("bob@example.com");
    expect(res._body).toContain("custom-email");
  });

  // SEC-005 (https://github.com/adrianhall/cloudflare-toolkit/issues/50): an unsafe `redirect`
  // query param must never reach the rendered hidden field verbatim.
  it.each([
    ["https://evil.com", "an absolute URL"],
    ["//evil.com", "a protocol-relative URL"],
    ["/\\evil.com", "a backslash-variant scheme-relative URL"]
  ])("falls back to / when the redirect param is %s (%s)", async (redirect) => {
    const req = makeReq({
      url: `/cdn-cgi/access/login?redirect=${encodeURIComponent(redirect)}`
    });
    const res = makeRes();
    await invoke({}, req, res);

    expect(res._body).toContain('value="/"');
    expect(res._body).not.toContain(redirect);
  });

  it("keeps a safe root-relative redirect param unchanged", async () => {
    const req = makeReq({ url: "/cdn-cgi/access/login?redirect=%2Fdashboard" });
    const res = makeRes();
    await invoke({}, req, res);

    expect(res._body).toContain('value="/dashboard"');
  });
});

// ---------------------------------------------------------------------------
// Login submit
// ---------------------------------------------------------------------------

describe("login submit", () => {
  it("signs a dev JWT and sets an HttpOnly cookie, then redirects", async () => {
    const body = new URLSearchParams({ email: "alice@example.com", redirect: "/home" }).toString();
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const res = makeRes();
    const result = await invoke({}, req, res);

    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(302);
    expect(res._headers.location).toBe("/home");
    const cookie = res._headers["set-cookie"];
    expect(cookie).toContain(`${COOKIE_NAME}=`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).not.toContain("Secure");
  });

  it("prefers a custom email over the selected radio value", async () => {
    const body = new URLSearchParams({
      "email": "alice@example.com",
      "custom-email": "custom@example.com",
      "redirect": "/"
    }).toString();
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const res = makeRes();
    await invoke({}, req, res);

    // Decode the signed cookie to confirm the email used.
    const cookie = res._headers["set-cookie"];
    const token = cookie.split(";")[0].split("=").slice(1).join("=");
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64").toString("utf8"));
    expect(payload.email).toBe("custom@example.com");
  });

  it("pins a configured user's sub verbatim in the signed JWT", async () => {
    const users = [{ email: "alice@example.com", name: "Alice", sub: "alice-fixed-uuid" }];
    const body = new URLSearchParams({ email: "alice@example.com", redirect: "/" }).toString();
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const res = makeRes();
    await invoke({ users }, req, res);

    const cookie = res._headers["set-cookie"];
    const token = cookie.split(";")[0].split("=").slice(1).join("=");
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64").toString("utf8"));
    expect(payload.sub).toBe("alice-fixed-uuid");
  });

  it("generates a UUID sub for a custom email not in the users list", async () => {
    const users = [{ email: "alice@example.com", name: "Alice", sub: "alice-fixed-uuid" }];
    const body = new URLSearchParams({
      "email": "alice@example.com",
      "custom-email": "stranger@example.com",
      "redirect": "/"
    }).toString();
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const res = makeRes();
    await invoke({ users }, req, res);

    const cookie = res._headers["set-cookie"];
    const token = cookie.split(";")[0].split("=").slice(1).join("=");
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64").toString("utf8"));
    expect(payload.email).toBe("stranger@example.com");
    expect(payload.sub).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(payload.sub).not.toBe("alice-fixed-uuid");
  });

  it("sets the Secure flag when forwarded over https", async () => {
    const body = new URLSearchParams({ email: "alice@example.com" }).toString();
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-forwarded-proto": "https"
      },
      body
    });
    const res = makeRes();
    await invoke({}, req, res);
    expect(res._headers["set-cookie"]).toContain("Secure");
  });

  it("re-renders the form with a 400 when no email is provided", async () => {
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ redirect: "/" }).toString()
    });
    const res = makeRes();
    await invoke({}, req, res);

    expect(res.statusCode).toBe(400);
    expect(res._body).toContain("valid email address is required");
  });

  it("defaults the redirect target to / when absent", async () => {
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "alice@example.com" }).toString()
    });
    const res = makeRes();
    await invoke({}, req, res);
    expect(res._headers.location).toBe("/");
  });

  // SEC-005 (https://github.com/adrianhall/cloudflare-toolkit/issues/50): an unsafe `redirect`
  // form field must never become the actual redirect Location header.
  it.each([
    ["https://evil.com", "an absolute URL"],
    ["//evil.com", "a protocol-relative URL"],
    ["/\\evil.com", "a backslash-variant scheme-relative URL"]
  ])("redirects to / instead of %s (%s) after a successful login", async (redirect) => {
    const body = new URLSearchParams({ email: "alice@example.com", redirect }).toString();
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const res = makeRes();
    await invoke({}, req, res);

    expect(res.statusCode).toBe(302);
    expect(res._headers.location).toBe("/");
  });

  it("falls back to / and does not echo an unsafe redirect when re-rendering the form on a validation error", async () => {
    const body = new URLSearchParams({ redirect: "https://evil.com" }).toString();
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const res = makeRes();
    await invoke({}, req, res);

    expect(res.statusCode).toBe(400);
    expect(res._body).toContain('value="/"');
    expect(res._body).not.toContain("https://evil.com");
  });

  it("propagates body-read errors to next(err)", async () => {
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      errorOnRead: true
    });
    const res = makeRes();
    const result = await invoke({}, req, res);
    expect(result.nextCalled).toBe(true);
    expect(result.nextErr).toBeInstanceOf(Error);
  });

  it("returns a 413 problem+json response when the body exceeds the size cap (CODE-008)", async () => {
    const big = "a".repeat(70 * 1024); // exceeds the 64 KiB cap in a single chunk
    const body = new URLSearchParams({ "custom-email": big }).toString();
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const res = makeRes();
    const result = await invoke({}, req, res);

    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(413);
    expect(res._headers["content-type"]).toBe("application/problem+json; charset=utf-8");
    expect(JSON.parse(res._body ?? "{}")).toStrictEqual({
      type: "about:blank",
      status: 413,
      title: "Content Too Large",
      detail: "The request body exceeded the maximum allowed size of 65536 bytes."
    });
  });
});

// ---------------------------------------------------------------------------
// Path-specific audiences (#181)
// ---------------------------------------------------------------------------

describe("login submit — path-specific audiences (#181)", () => {
  /** Decode a signed JWT's payload without verifying it, for assertions on its raw claims. */
  function decodePayload(token: string): Record<string, unknown> {
    return JSON.parse(Buffer.from(token.split(".")[1], "base64").toString("utf8")) as Record<
      string,
      unknown
    >;
  }

  const audiencePolicies: PathPolicy[] = [
    { pattern: /^\/api\/contributor/, authenticate: true, audience: "contrib-aud" },
    { pattern: /^\/api\/reviewer/, authenticate: true, audience: "review-aud" },
    { pattern: /^\/api\/reviewer/, authenticate: true, audience: "review-aud" }, // duplicate on purpose
    { pattern: /^\/api\//, authenticate: true }
  ];

  it("issues a session token whose aud claim covers every distinct audience referenced by the policies", async () => {
    const body = new URLSearchParams({ email: "alice@example.com", redirect: "/" }).toString();
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const res = makeRes();
    await invoke({ policies: audiencePolicies }, req, res);

    const cookie = res._headers["set-cookie"];
    const token = cookie.split(";")[0].split("=").slice(1).join("=");
    const payload = decodePayload(token);

    // Duplicate policy audiences are collapsed to a single entry.
    expect(payload.aud).toEqual(["contrib-aud", "review-aud"]);
  });

  it("omits the aud claim entirely when no policy specifies an audience", async () => {
    const body = new URLSearchParams({ email: "alice@example.com", redirect: "/" }).toString();
    const req = makeReq({
      url: "/cdn-cgi/access/login",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const res = makeRes();
    await invoke({}, req, res);

    const cookie = res._headers["set-cookie"];
    const token = cookie.split(";")[0].split("=").slice(1).join("=");
    expect(decodePayload(token).aud).toBeUndefined();
  });
});

describe("authenticated request — path-specific audiences (#181)", () => {
  const audiencePolicies: PathPolicy[] = [
    { pattern: /^\/api\/contributor/, authenticate: true, audience: "contrib-aud" },
    { pattern: /^\/api\/reviewer/, authenticate: true, audience: "review-aud" }
  ];

  it("injects Access headers when the session token carries the matched path's audience", async () => {
    const token = await signDevJwt("alice@example.com", { audience: "contrib-aud" });
    const req = makeReq({
      url: "/api/contributor/docs",
      headers: { cookie: COOKIE(token), accept: "application/json" }
    });
    const res = makeRes();
    const result = await invoke({ policies: audiencePolicies }, req, res);

    expect(result.nextCalled).toBe(true);
    expect(req.headers[JWT_HEADER]).toBe(token);
  });

  it("treats a session token missing the matched path's audience as unauthenticated (401 for a redirect:false route)", async () => {
    const token = await signDevJwt("alice@example.com", { audience: "review-aud" });
    const req = makeReq({
      url: "/api/contributor/docs",
      headers: { cookie: COOKIE(token), accept: "application/json" }
    });
    const res = makeRes();
    const result = await invoke(
      {
        policies: [
          {
            pattern: /^\/api\/contributor/,
            authenticate: true,
            redirect: false,
            audience: "contrib-aud"
          },
          { pattern: /^\/api\/reviewer/, authenticate: true, audience: "review-aud" }
        ]
      },
      req,
      res
    );

    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(req.headers[JWT_HEADER]).toBeUndefined();
  });

  it("accepts a multi-audience session token on every role-specific path it was issued for", async () => {
    const token = await signDevJwt("alice@example.com", {
      audience: ["contrib-aud", "review-aud"]
    });

    const contributorReq = makeReq({
      url: "/api/contributor/docs",
      headers: { cookie: COOKIE(token), accept: "application/json" }
    });
    const contributorRes = makeRes();
    const contributorResult = await invoke(
      { policies: audiencePolicies },
      contributorReq,
      contributorRes
    );
    expect(contributorResult.nextCalled).toBe(true);

    const reviewerReq = makeReq({
      url: "/api/reviewer/docs",
      headers: { cookie: COOKIE(token), accept: "application/json" }
    });
    const reviewerRes = makeRes();
    const reviewerResult = await invoke({ policies: audiencePolicies }, reviewerReq, reviewerRes);
    expect(reviewerResult.nextCalled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Logout
// ---------------------------------------------------------------------------

describe("logout", () => {
  it("clears the cookie and redirects to /", async () => {
    const req = makeReq({ url: "/cdn-cgi/access/logout" });
    const res = makeRes();
    const result = await invoke({}, req, res);

    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(302);
    expect(res._headers.location).toBe("/");
    expect(res._headers["set-cookie"]).toContain("Max-Age=0");
  });
});

// ---------------------------------------------------------------------------
// get-identity
// ---------------------------------------------------------------------------

describe("get-identity", () => {
  it("returns an Access-shaped identity for a valid session", async () => {
    const token = await signDevJwt("alice@example.com", { sub: "alice-uuid" });
    const req = makeReq({
      url: "/cdn-cgi/access/get-identity",
      headers: { cookie: COOKIE(token) }
    });
    const res = makeRes();
    await invoke({ users: [{ email: "alice@example.com", name: "Alice" }] }, req, res);

    expect(res.statusCode).toBe(200);
    expect(res._headers["content-type"]).toContain("application/json");
    const body = JSON.parse(res._body!);
    expect(body.email).toBe("alice@example.com");
    expect(body.name).toBe("Alice");
    expect(body.sub ?? body.user_uuid).toBe("alice-uuid");
    expect(Array.isArray(body.groups)).toBe(true);
    expect(body.idp).toBeTruthy();
    expect(body.geo).toBeTruthy();
  });

  it("falls back to the email as the display name when no user matches", async () => {
    const token = await signDevJwt("nobody@example.com");
    const req = makeReq({
      url: "/cdn-cgi/access/get-identity",
      headers: { cookie: COOKIE(token) }
    });
    const res = makeRes();
    await invoke({}, req, res);
    const body = JSON.parse(res._body!);
    expect(body.name).toBe("nobody@example.com");
  });

  it("returns a problem+json 401 when there is no session", async () => {
    const req = makeReq({ url: "/cdn-cgi/access/get-identity" });
    const res = makeRes();
    await invoke({}, req, res);
    expect(res.statusCode).toBe(401);
    expect(res._headers["content-type"]).toBe("application/problem+json; charset=utf-8");
    expect(JSON.parse(res._body!)).toStrictEqual({
      type: "about:blank",
      status: 401,
      title: "Unauthorized",
      detail: "Authentication required"
    });
  });
});

// ---------------------------------------------------------------------------
// Authenticated header injection
// ---------------------------------------------------------------------------

describe("authenticated request", () => {
  it("injects Access headers onto rawHeaders AND headers, then hands off", async () => {
    const token = await signDevJwt("alice@example.com");
    const req = makeReq({
      url: "/api/me",
      headers: { cookie: COOKIE(token), accept: "application/json" }
    });
    const res = makeRes();
    const result = await invoke({}, req, res);

    expect(result.nextCalled).toBe(true);

    // rawHeaders is what @cloudflare/vite-plugin reads.
    const rawIdx = req.rawHeaders.indexOf(JWT_HEADER);
    expect(rawIdx).toBeGreaterThanOrEqual(0);
    expect(req.rawHeaders[rawIdx + 1]).toBe(token);
    expect(req.rawHeaders).toContain(EMAIL_HEADER);

    // Parsed view kept consistent.
    expect(req.headers[JWT_HEADER]).toBe(token);
    expect(req.headers[EMAIL_HEADER]).toBe("alice@example.com");
  });

  it("treats an invalid cookie token as unauthenticated", async () => {
    const req = makeReq({
      url: "/",
      headers: { "cookie": COOKIE("not-a-jwt"), "sec-fetch-mode": "navigate" }
    });
    const res = makeRes();
    const result = await invoke({}, req, res);
    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(302);
    expect(res._headers.location).toContain("/cdn-cgi/access/login");
  });
});

// ---------------------------------------------------------------------------
// Gating (unauthenticated)
// ---------------------------------------------------------------------------

describe("gating unauthenticated requests", () => {
  const policies: PathPolicy[] = [
    { pattern: /^\/api\/public/, authenticate: false },
    { pattern: /^\/api\//, authenticate: true, redirect: false },
    { pattern: /^\/dashboard/, authenticate: true }
  ];

  it("passes through explicitly public paths without injecting headers", async () => {
    const req = makeReq({ url: "/api/public/info", headers: { accept: "text/html" } });
    const res = makeRes();
    const result = await invoke({ policies }, req, res);
    expect(result.nextCalled).toBe(true);
    expect(req.headers[JWT_HEADER]).toBeUndefined();
  });

  it("passes through an explicitly public non-navigation request", async () => {
    // A public API route reached by fetch() must stay reachable — the protected branch below
    // must never swallow an `authenticate: false` match.
    const req = makeReq({
      url: "/api/public/info",
      headers: { "accept": "application/json", "sec-fetch-mode": "cors" }
    });
    const res = makeRes();
    const result = await invoke({ policies }, req, res);
    expect(result.nextCalled).toBe(true);
    expect(req.headers[JWT_HEADER]).toBeUndefined();
  });

  it("returns a problem+json 401 for protected API routes (redirect: false)", async () => {
    const req = makeReq({ url: "/api/me", headers: { accept: "application/json" } });
    const res = makeRes();
    const result = await invoke({ policies }, req, res);
    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(res._headers["content-type"]).toBe("application/problem+json; charset=utf-8");
    expect(JSON.parse(res._body!)).toStrictEqual({
      type: "about:blank",
      status: 401,
      title: "Unauthorized",
      detail: "Authentication required"
    });
  });

  it("returns 401 for a navigation to a redirect:false protected route", async () => {
    // `redirect: false` opts out of the login form entirely, so even a browser navigation gets
    // a 401 rather than a 302.
    const req = makeReq({
      url: "/api/me",
      headers: { "accept": "text/html", "sec-fetch-mode": "navigate" }
    });
    const res = makeRes();
    const result = await invoke({ policies }, req, res);
    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it("redirects protected navigations to the login form (Sec-Fetch-Mode)", async () => {
    const req = makeReq({ url: "/dashboard", headers: { "sec-fetch-mode": "navigate" } });
    const res = makeRes();
    await invoke({ policies }, req, res);
    expect(res.statusCode).toBe(302);
    expect(res._headers.location).toBe("/cdn-cgi/access/login?redirect=%2Fdashboard");
  });

  it("redirects protected navigations detected via Accept: text/html", async () => {
    const req = makeReq({ url: "/dashboard", headers: { accept: "text/html,*/*" } });
    const res = makeRes();
    await invoke({ policies }, req, res);
    expect(res.statusCode).toBe(302);
  });

  it("returns 401 for a non-navigation request to a redirect:true protected path (#203)", async () => {
    // /dashboard is protected with redirect defaulting to true; an RSC/fetch-shaped request
    // (no navigate, no text/html) has no browser to hand a login form to, so it must be 401'd
    // here rather than forwarded to the Worker unauthenticated.
    const req = makeReq({
      url: "/dashboard",
      headers: { "accept": "text/x-component", "sec-fetch-mode": "cors" }
    });
    const res = makeRes();
    const result = await invoke({ policies }, req, res);
    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(res._headers["content-type"]).toContain("application/problem+json");
    expect(JSON.parse(res._body!).detail).toBe("Authentication required");
  });

  it("returns 401 for an OPTIONS preflight to a protected path", async () => {
    const req = makeReq({
      url: "/dashboard",
      method: "OPTIONS",
      headers: { "sec-fetch-mode": "cors" }
    });
    const res = makeRes();
    const result = await invoke({ policies }, req, res);
    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it("redirects a HEAD navigation but 401s a HEAD fetch to a protected path", async () => {
    // isNavigation() deliberately admits HEAD alongside GET.
    const navReq = makeReq({
      url: "/dashboard",
      method: "HEAD",
      headers: { "sec-fetch-mode": "navigate" }
    });
    const navRes = makeRes();
    await invoke({ policies }, navReq, navRes);
    expect(navRes.statusCode).toBe(302);

    const fetchReq = makeReq({
      url: "/dashboard",
      method: "HEAD",
      headers: { "sec-fetch-mode": "cors" }
    });
    const fetchRes = makeRes();
    await invoke({ policies }, fetchReq, fetchRes);
    expect(fetchRes.statusCode).toBe(401);
  });

  it("treats all paths as protected when no policies are given (#203)", async () => {
    // With `policies` omitted every non-internal path is protected, and — like a matched
    // `authenticate: true` policy — an unmatched path is answered here rather than forwarded to
    // the Worker: navigation → login form, anything else → 401.
    const navReq = makeReq({ url: "/anything", headers: { "sec-fetch-mode": "navigate" } });
    const navRes = makeRes();
    await invoke({}, navReq, navRes);
    expect(navRes.statusCode).toBe(302);

    const fetchReq = makeReq({ url: "/anything", headers: { "sec-fetch-mode": "cors" } });
    const fetchRes = makeRes();
    const result = await invoke({}, fetchReq, fetchRes);
    expect(result.nextCalled).toBe(false);
    expect(fetchRes.statusCode).toBe(401);
  });

  it("gates a path matching no policy at all (no defaultAction bypass)", async () => {
    // /unlisted matches none of `policies`. Unlike cloudflareAccess's `defaultAction`, this
    // plugin has no bypass option — an unmatched path is protected.
    const req = makeReq({ url: "/unlisted", headers: { "sec-fetch-mode": "cors" } });
    const res = makeRes();
    const result = await invoke({ policies }, req, res);
    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it("gates an unauthenticated asset-shaped request under a protected prefix", async () => {
    // Documents the blast radius of a broad protected pattern: a subresource Vite would
    // otherwise serve is gated too, matching deployed Access. Vite's own internals stay exempt.
    const assetReq = makeReq({
      url: "/favicon.ico",
      headers: { "accept": "image/avif,*/*", "sec-fetch-mode": "no-cors" }
    });
    const assetRes = makeRes();
    const assetResult = await invoke({}, assetReq, assetRes);
    expect(assetResult.nextCalled).toBe(false);
    expect(assetRes.statusCode).toBe(401);

    // An `authenticate: false` policy is how a consumer opts such a path back out.
    const publicReq = makeReq({
      url: "/favicon.ico",
      headers: { "accept": "image/avif,*/*", "sec-fetch-mode": "no-cors" }
    });
    const publicRes = makeRes();
    const publicResult = await invoke(
      { policies: [{ pattern: /^\/favicon\.ico$/, authenticate: false }] },
      publicReq,
      publicRes
    );
    expect(publicResult.nextCalled).toBe(true);
  });

  it("returns 401 for an unauthenticated POST to a protected path (not a navigation)", async () => {
    const req = makeReq({
      url: "/dashboard",
      method: "POST",
      headers: { accept: "text/html" }
    });
    const res = makeRes();
    const result = await invoke({ policies }, req, res);
    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it("handles array-valued request headers", async () => {
    const req = makeReq({ url: "/dashboard" });
    // Simulate Node delivering a repeated header as an array.
    (req.headers as Record<string, unknown>)["sec-fetch-mode"] = ["navigate"];
    const res = makeRes();
    await invoke({ policies }, req, res);
    expect(res.statusCode).toBe(302);
  });

  it("respects a custom loginPath", async () => {
    const req = makeReq({ url: "/secret", headers: { "sec-fetch-mode": "navigate" } });
    const res = makeRes();
    await invoke({ loginPath: "/login" }, req, res);
    expect(res._headers.location).toBe("/login?redirect=%2Fsecret");
  });

  it("does not treat a protected GET as a navigation when neither Sec-Fetch-Mode nor Accept is present", async () => {
    // No Sec-Fetch-Mode and no Accept header at all — isNavigation() must fall through its
    // `accept?.includes(...) ?? false` default without throwing, and treat the request as a
    // non-navigation (401 rather than a redirect to the login form).
    const req = makeReq({ url: "/dashboard" });
    const res = makeRes();
    const result = await invoke({ policies }, req, res);
    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Defensive fallback: a missing req.url
// ---------------------------------------------------------------------------

describe("defensive fallback for a missing req.url", () => {
  it("treats a missing req.url as the root pathname", async () => {
    // Node's IncomingMessage.url is typed `string | undefined`; a real connect middleware
    // stack should never see this in practice, but getPathname()/getQueryParam() defensively
    // fall back to "/" rather than throwing on `undefined.indexOf(...)`.
    const req = Readable.from([]) as unknown as IncomingMessage;
    req.url = undefined;
    req.method = "GET";
    req.headers = {};
    req.rawHeaders = [];
    const res = makeRes();

    // loginPath: "/" makes the missing-url fallback ("/") match the login route, so both
    // getPathname()'s and getQueryParam()'s `req.url ?? "/"` fallbacks are exercised in one
    // request.
    const result = await invoke({ loginPath: "/" }, req, res);

    expect(result.nextCalled).toBe(false);
    expect(res.statusCode).toBe(200);
    expect(res._body).toContain("Developer Login");
  });
});
