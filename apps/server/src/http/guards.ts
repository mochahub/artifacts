import type { MiddlewareHandler } from "hono";
import { resolveCaller } from "../auth/resolve.ts";
import { GUEST_COOKIE, SESSION_COOKIE } from "../auth/sessions.ts";
import { findOrg } from "../db/index.ts";
import type { Deps } from "../deps.ts";
import { MIN_CLI_VERSION } from "../version.ts";
import { boardlessClient, olderClient, rewriteBoardAnchors, rewriteForOlderClient } from "./compat.ts";
import { ApiError } from "./errors.ts";
import type { ApiVars } from "./routes.ts";

const SETUP_ROUTES = new Set(["/api/health", "/api/meta", "/api/setup"]);

/** What an HTML form can send. The API takes JSON, and files by PUT, which no form can make. */
const FORM_TYPES = new Set(["application/x-www-form-urlencoded", "multipart/form-data", "text/plain"]);
/** Only this route accepts a browser multipart POST, and only with Origin plus X-Artifacts-Request: 1 (17). */
const SOURCE_POST = /^\/api\/wikis\/[^/]+\/sources$/;

const newerThan = (a: string, b: string) => {
  const parts = (v: string) => v.split("-")[0]?.split(".").map(Number) ?? [];
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
};

/**
 * Runs before every /api route: setup mode (04), the CLI's minimum version, CSRF, then the caller.
 */
export function apiGuards(deps: Deps): MiddlewareHandler<ApiVars> {
  return async (c, next) => {
    const path = c.req.path;
    if (!path.startsWith("/api/")) return next();
    const older = olderClient(c);
    const boardless = boardlessClient(c);
    if (older || boardless) {
      await guard(c, next);
      if (older) await rewriteForOlderClient(c);
      if (boardless) await rewriteBoardAnchors(c);
      return;
    }
    return guard(c, next);
  };

  async function guard(c: Parameters<MiddlewareHandler<ApiVars>>[0], next: () => Promise<void>) {
    const path = c.req.path;

    const cli = c.req.header("artifacts-cli");
    if (cli && newerThan(MIN_CLI_VERSION, cli)) {
      throw new ApiError("cli_outdated", "This CLI is too old. Run artifacts upgrade.", {
        minVersion: MIN_CLI_VERSION,
      });
    }

    const org = await findOrg(deps.db);
    if (!org) {
      if (!SETUP_ROUTES.has(path)) throw new ApiError("setup_mode", "This deployment isn't set up yet.");
      return next();
    }
    if (path === "/api/health" || path === "/api/meta") return next();

    // These URLs identify immutable images. A public cache must never see a session cookie on them.
    if ((c.req.method === "GET" || c.req.method === "HEAD") && path.startsWith("/api/images/")) {
      c.set("org", org);
      c.set("caller", { kind: "anonymous" });
      return next();
    }

    // Only a Bearer token skips this, since it is the only header resolveCaller uses in place of cookies.
    const bearer = c.req.header("authorization")?.startsWith("Bearer ");
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && !bearer) {
      const origin = c.req.header("origin");
      const cookies = c.req.header("cookie") ?? "";
      const hasCookie = cookies.includes(`${SESSION_COOKIE}=`) || cookies.includes(`${GUEST_COOKIE}=`);
      // A cookie needs a good Origin. So does anything a browser sends, which stops forged sign-ins too.
      if ((hasCookie && !origin) || (origin && !(await deps.origins()).includes(origin))) {
        throw new ApiError("csrf", "This request came from another site.");
      }
      // Our own pages show what people publish, so a form in one of them has the right Origin.
      const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      const sourcePost = c.req.method === "POST" && SOURCE_POST.test(path);
      const hasArtifactsHeader = c.req.header("x-artifacts-request") === "1";
      if (hasCookie && sourcePost && !hasArtifactsHeader) {
        throw new ApiError("csrf", "This request needs the X-Artifacts-Request header.");
      }
      const allowSourceMultipart = sourcePost && type === "multipart/form-data" && hasArtifactsHeader;
      if (hasCookie && c.req.method === "POST" && FORM_TYPES.has(type) && !allowSourceMultipart) {
        throw new ApiError("csrf", "Send this as JSON, not as a form.");
      }
    }

    c.set("org", org);
    c.set("caller", await resolveCaller(c, deps, org));
    return next();
  }
}
