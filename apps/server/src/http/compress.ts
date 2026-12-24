import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Context, MiddlewareHandler } from "hono";

/** Off the main thread, both of them. */
const gzipped = promisify(gzip);
const brotlied = promisify(brotliCompress);

/** Smaller than this, an answer fits in one packet either way. */
const MIN_BYTES = 1024;
/** What the built viewer has that compresses. Its pictures and fonts already are. */
const TEXT = /\.(?:js|css|svg|json|map|wasm)$/;

type Coding = "br" | "gzip";

/** The first of `codings` that the client takes, or null to send the bytes as they are. */
export function accepted<C extends Coding>(header: string | undefined, codings: readonly C[]): C | null {
  const taken = new Set(
    (header ?? "").split(",").flatMap((entry) => {
      const [name = "", ...params] = entry.split(";").map((part) => part.trim().toLowerCase());
      const refused = params.some((param) => /^q=0(?:\.0*)?$/.test(param));
      return refused ? [] : [name];
    }),
  );
  return codings.find((coding) => taken.has(coding)) ?? null;
}

/**
 * Compresses the JSON of routes whose guard says `compress` (03, "Conventions"). A route has to ask: the
 * size of a compressed answer can give away a token or a signed address beside text someone else chose. It
 * goes round everything that may rewrite an answer, and a proxy that compresses leaves an encoded one alone.
 */
export const compressJson: MiddlewareHandler<{ Variables: { compress?: boolean } }> = async (c, next) => {
  await next();
  const { status, headers } = c.res;
  if (!c.get("compress") || (status !== 200 && status !== 304)) return;
  c.header("Vary", "Accept-Encoding", { append: true });
  if (
    status === 304 ||
    c.req.method !== "GET" ||
    c.req.header("range") ||
    headers.has("Content-Encoding") ||
    !headers.get("Content-Type")?.startsWith("application/json") ||
    !accepted(c.req.header("accept-encoding"), ["gzip"])
  )
    return;
  const body = new Uint8Array(await c.res.arrayBuffer());
  const small = body.length < MIN_BYTES;
  c.res = new Response(small ? body : new Uint8Array(await gzipped(body, { level: 6 })), c.res);
  if (small) return;
  c.header("Content-Encoding", "gzip");
  // The same answer in other bytes, which is what a weak tag says.
  const etag = headers.get("ETag");
  if (etag && !etag.startsWith("W/")) c.header("ETag", `W/${etag}`);
};

const pack = {
  br: (body: Uint8Array) =>
    brotlied(body, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 9,
        [constants.BROTLI_PARAM_SIZE_HINT]: body.length,
      },
    }),
  gzip: (body: Uint8Array) => gzipped(body, { level: 9 }),
};

/**
 * The built viewer's hashed files as each client takes them. They're compressed once and kept: a name never
 * changes what it holds, and all of them together come to under a megabyte.
 */
export function compressedAssets() {
  const kept = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
  type Sent = { body: Blob | Uint8Array<ArrayBuffer>; headers: Record<string, string> };
  return async (c: Context, path: string): Promise<Sent> => {
    const file = Bun.file(path);
    if (!TEXT.test(path) || file.size < MIN_BYTES) return { body: file, headers: {} };
    const headers = { Vary: "Accept-Encoding" };
    const coding = accepted(c.req.header("accept-encoding"), ["br", "gzip"]);
    if (!coding || c.req.header("range")) return { body: file, headers };
    const key = `${coding} ${path}`;
    let packed = kept.get(key);
    if (!packed) {
      packed = file.bytes().then(async (bytes) => new Uint8Array(await pack[coding](bytes)));
      kept.set(key, packed);
      packed.catch(() => kept.delete(key));
    }
    // Bytes have no name to take a type from, and nothing may guess one (nosniff).
    return {
      body: await packed,
      headers: { ...headers, "Content-Encoding": coding, "Content-Type": file.type },
    };
  };
}
