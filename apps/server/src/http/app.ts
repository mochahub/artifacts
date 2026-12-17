import type { ApiErrorBody } from "@artifacts/schema";
import { Hono } from "hono";
import { routePath } from "hono/route";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Logger } from "../log.ts";
import { VERSION } from "../version.ts";
import { ApiError } from "./errors.ts";

type Vars = { Variables: { requestId: string } };

const errorBody = (code: string, message: string, details: Record<string, unknown> = {}): ApiErrorBody => ({
  error: { code, message, details },
});

/** What all three ports share: request ids, the version header, JSON logs and the error format. */
export function createApp(log: Logger) {
  const app = new Hono<Vars>();

  app.use(async (c, next) => {
    const requestId = Bun.randomUUIDv7();
    const started = performance.now();
    c.set("requestId", requestId);
    // Hono puts routeIndex back when next() returns, so note the deepest route the request reached:
    // that's the one that answered it.
    let answered = c.req.routeIndex;
    let current = answered;
    Object.defineProperty(c.req, "routeIndex", {
      configurable: true,
      enumerable: true,
      get: () => current,
      set: (index: number) => {
        current = index;
        if (index > answered) answered = index;
      },
    });
    await next();
    c.header("Artifacts-Version", VERSION);
    c.header("X-Request-Id", requestId);
    // Log the route pattern, never the path: paths can hold share, invite and content tokens.
    log.info("request", {
      requestId,
      method: c.req.method,
      route: routePath(c, answered),
      status: c.res.status,
      ms: Math.round(performance.now() - started),
    });
  });

  app.onError((error, c) => {
    if (error instanceof ApiError) {
      if (typeof error.details.retryAfter === "number")
        c.header("Retry-After", String(error.details.retryAfter));
      return c.json(
        errorBody(error.code, error.message, error.details),
        error.status as ContentfulStatusCode,
      );
    }
    // Postgres refusing a value (a number past int4, a NUL byte, text where a number goes) is the
    // caller's input, not a fault here: class 22. Nothing about the database goes back to them.
    const cause = (error as { cause?: { code?: unknown; message?: unknown } }).cause;
    const code = (cause ?? (error as { code?: unknown })).code;
    if (typeof code === "string" && code.startsWith("22")) {
      log.warn("a value was refused by the database", { requestId: c.get("requestId"), code });
      return c.json(errorBody("invalid", "The request isn't valid."), 400);
    }
    log.error("unhandled error", {
      requestId: c.get("requestId"),
      route: routePath(c),
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      cause: cause?.message,
    });
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });

  app.notFound((c) => c.json(errorBody("not_found", "Not found."), 404));

  return app;
}
