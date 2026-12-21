# Getting Started

The Cloudflare Toolkit is a set of utilities that speed up development of multi-tier apps written for [Cloudflare Workers], using a combination of [Vite] plugins, [Hono] utilities, and [CLI tools]. It is a complement to the official [Cloudflare tooling], including [Wrangler] and the [vite plugin].

All apps start life as a [vite-based hono app]:

```bash
npm create cloudflare@latest -- tutorial --template=cloudflare/templates/vite-react-template
```

## Install the toolkit and set up environments

```bash
npm install @adrianhall/cloudflare-toolkit hono
```

Once installed, set up your environments. There are three known environment names (`production`, `development`, and `test`). Edit your `wrangler.jsonc` and add an environment variable:

```json
"vars": {
  "ENVIRONMENT": "production"
}
```

Create a `.dev.vars` file to override when developing locally:

```json
ENVIRONMENT=development
```

Finally, edit the `worker/index.ts` to include a real Web API:

```ts
import { Hono } from "hono";

interface AppVariables {
  // Custom variables go here
}

const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

app.get("/api/me", (c) => {
  return c.json({ email: "not-known" });
});

export default app;
```

This code is your basic "worker" pattern for an API. You can request `/api/me` in your browser or a tool like [Insomnia] or [Postman] and see the JSON block. We'll augment this code during this short tutorial.

## Handle HTTP errors

Use Hono's built-in [`HTTPException`](https://hono.dev/docs/api/exception) for expected HTTP errors. Hono handles it by default; use `app.onError()` if you want to customize error handling:

```ts{2,10-15,21-23}
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";

interface AppVariables {
  // Custom variables go here
}

const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return err.getResponse();
  }
  return c.text("Internal Server Error", 500);
});

app.get("/api/me", (c) => {
  return c.json({ email: "not-known" });
});

app.get("/api/error", () => {
  throw new HTTPException(400, { message: "This is a custom error" });
});

export default app;
```

If you want [RFC 9457] Problem Details (`application/problem+json`) responses, install [`hono-problem-details`](https://www.npmjs.com/package/hono-problem-details) and use its handler instead of the `app.onError()` callback above. Register `app.notFound()` separately if unmatched routes should also return Problem Details:

```ts
import { problemDetails, problemDetailsHandler } from "hono-problem-details";

app.onError(problemDetailsHandler());
app.notFound(() => problemDetails({ status: 404 }).getResponse());
```

The error handler formats thrown `HTTPException` instances, including the `401` errors thrown by `cloudflareAccess()` below.

## Add structured logging

Cloudflare Workers includes a mechanism for [recording structured logging]. Cloudflare Toolkit provides [an injectable logger](/guides/logging.md) that configures itself based on your environment - structured logging in production that Cloudflare Observability can understand, and pretty console logs in development.

Let's augment the example with logging:

```ts{3-6,8,14,20,25,29-30}
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  cloudflareLogger,
  type CloudflareToolkitVariables
} from "@adrianhall/cloudflare-toolkit/hono";

interface AppVariables extends CloudflareToolkitVariables {
  // Custom variables go here
}

const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

app.use(cloudflareLogger());

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return err.getResponse();
  }
  c.var.LOGGER?.error("Unhandled request error", { err });
  return c.text("Internal Server Error", 500);
});

app.get("/api/me", (c) => {
  c.var.LOGGER.info("Received /api/me request");
  return c.json({ email: "not-known" });
});

app.get("/api/error", (c) => {
  c.var.LOGGER.warn("Received /api/error request", { url: c.req.url });
  throw new HTTPException(400, { message: "This is a custom error" });
});

export default app;
```

The `CloudflareToolkitVariables` contains the variable definitions for the Cloudflare Toolkit. The `cloudflareLogger()` method injects a logger into the Hono context so it is available everywhere.

## Add Cloudflare Access

Enterprise apps need authentication. [Cloudflare Access] is a great way to provide a common authentication layer for all your apps. However, it's not included in [Miniflare], so you have to emulate it. Our [middleware and vite plugin](/guides/authentication.md) allow you to use Cloudflare Access in production, but simulate it in local development.

In production, `cloudflareAccess` verifies each request's JWT against your team's public keys, so it needs your Cloudflare Access team domain. Add it to the `vars` block in `wrangler.jsonc` alongside `ENVIRONMENT` (the vite plugin emulates Access locally, so this isn't needed while developing):

```json
"vars": {
  "ENVIRONMENT": "production",
  "CLOUDFLARE_TEAM_DOMAIN": "my-team.cloudflareaccess.com"
}
```

The middleware reads `CLOUDFLARE_TEAM_DOMAIN` from the environment automatically. Then wire it up in three
steps:

### 1. Set up your path policy

The path policy is an array of `PathPolicy` objects that define how you want the application to act. This is best done in a separate file because both the vite plugin and your code need it:

```ts
/** @file auth-policies.ts */
import { type PathPolicy } from "@adrianhall/cloudflare-toolkit/hono";

export const authPolicies: PathPolicy[] = [{ pattern: /^\/api\/version$/, authenticate: false }];
```

### 2. Set up vite

Edit your `vite.config.ts`:

```ts{4-5,9}
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { cloudflare } from "@cloudflare/vite-plugin";
import { cloudflareAccessPlugin } from "@adrianhall/cloudflare-toolkit/vite";
import { authPolicies } from "./worker/auth-policies";

export default defineConfig({
  plugins: [
    cloudflareAccessPlugin({ policies: authPolicies }),
    cloudflare(),
    react()
  ],
})
```

### 3. Inject the cloudflareAccess middleware

Finally, in your app, you need to add the `cloudflareAccess` middleware:

```ts{4,8,17,28-30}
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  cloudflareAccess,
  cloudflareLogger,
  type CloudflareToolkitVariables
} from "@adrianhall/cloudflare-toolkit/hono";
import { authPolicies } from "./auth-policies";

interface AppVariables extends CloudflareToolkitVariables {
  // Custom variables go here
}

const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

app.use(cloudflareLogger());
app.use(cloudflareAccess({ policies: authPolicies, enableDevTokens: import.meta.env.DEV }));

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return err.getResponse();
  }
  c.var.LOGGER?.error("Unhandled request error", { err });
  return c.text("Internal Server Error", 500);
});

app.get("/api/me", (c) => {
  const identity = c.get("Cloudflare_Access_Identity");
  c.var.LOGGER.info("Received /api/me request", { user: identity.sub });
  return c.json({ email: identity.email });
});

app.get("/api/error", (c) => {
  c.var.LOGGER.warn("Received /api/error request", { url: c.req.url });
  throw new HTTPException(400, { message: "This is a custom error" });
});

export default app;
```

The `CloudflareToolkitVariables` contains `Cloudflare_Access_Identity`, which holds the JWT
`email` and `sub` claims plus the selected credential `source` (`"header"` or `"cookie"`) for
authorization requests.

## Automate type generation

Whenever you add or change a binding within `wrangler.jsonc`, you must re-generate the `worker-configuration.d.ts` file by using `wrangler types`. This is a common friction point since you don't want the file updated all the time. We wrote [a small CLI tool](/guides/cli.md) that only runs `wrangler types` when the `wrangler.jsonc` file actually changes. This allows you to wire the script into a "prebuild" or "prestart" script in `package.json`:

```json{2,4,6,10}
  "scripts": {
    "predev": "generate-wrangler-types",
    "dev": "vite",
    "prebuild": "generate-wrangler-types",
    "build": "tsc -b && vite build",
    "prelint": "generate-wrangler-types",
    "lint": "eslint .",
    "preview": "npm run build && vite preview",
    "deploy": "npm run build && wrangler deploy",
    "cf-typegen": "generate-wrangler-types"
  },
```

## Next steps

Review our in-depth guides on each function area:

- [Logging](./guides/logging.md)
- [Authentication & Authorization](./guides/authentication.md)
- [Command line tools](./guides/cli.md)
- [Testing](./guides/testing.md)
- [Utilities](./guides/utilities.md)

<!-- Links -->

[Cloudflare Access]: https://developers.cloudflare.com/cloudflare-one/access-controls/
[Cloudflare Workers]: https://developers.cloudflare.com/workers/
[Cloudflare tooling]: https://developers.cloudflare.com/workers/local-development/
[CLI tools]: ./guides/cli.md
[Hono]: https://hono.dev/docs/
[Miniflare]: https://developers.cloudflare.com/workers/testing/miniflare/
[Vite]: https://vite.dev/guide/
[vite plugin]: https://developers.cloudflare.com/workers/vite-plugin/
[vite-based hono app]: https://developers.cloudflare.com/workers/framework-guides/web-apps/more-web-frameworks/hono/
[Wrangler]: https://developers.cloudflare.com/workers/wrangler/
[recording structured logging]: https://developers.cloudflare.com/workers/observability/logs/
[Insomnia]: https://insomnia.rest/
[Postman]: https://www.postman.com/
[RFC 9457]: https://www.rfc-editor.org/info/rfc9457/
