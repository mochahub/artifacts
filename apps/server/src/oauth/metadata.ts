import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const METADATA_TIMEOUT_MS = 5000;
const METADATA_MAX_BYTES = 64 * 1024;

function isPrivateV4([a = 0, b = 0]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

/** The 16 bytes of an IPv6 address `isIP` accepts: one address can be written many ways. */
function v6Bytes(address: string): number[] {
  const text = (address.split("%")[0] as string).replace(
    /(\d+)\.(\d+)\.(\d+)\.(\d+)$/,
    (_, a, b, c, d) => `${(a * 256 + +b).toString(16)}:${(c * 256 + +d).toString(16)}`,
  );
  const [left = "", right] = text.split("::");
  const groups = (part: string) => (part ? part.split(":").map((group) => Number.parseInt(group, 16)) : []);
  const [start, end] = [groups(left), groups(right ?? "")];
  const zeros = new Array<number>(8 - start.length - end.length).fill(0);
  return [...start, ...zeros, ...end].flatMap((group) => [group >> 8, group & 255]);
}

/** Addresses a metadata URL must never reach: this server, its neighbours and cloud metadata. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPrivateV4(address.split(".").map(Number));
  if (family !== 6) return true;
  const bytes = v6Bytes(address);
  const [a = 0, b = 0] = bytes;
  const starts = (...prefix: number[]) => prefix.every((byte, i) => bytes[i] === byte);
  const zeros = (count: number) => bytes.slice(0, count).every((byte) => byte === 0);
  // An IPv4 address inside: compatible (`::` and `::1` with it), mapped, translated, NAT64 and 6to4.
  if (zeros(12) || (zeros(10) && bytes[10] === 255 && bytes[11] === 255)) return isPrivateV4(bytes.slice(12));
  if (zeros(8) && bytes[8] === 255 && bytes[9] === 255) return isPrivateV4(bytes.slice(12));
  if (starts(0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0)) return isPrivateV4(bytes.slice(12));
  if (starts(0x20, 0x02)) return isPrivateV4(bytes.slice(2, 6));
  return (
    starts(0, 0x64, 0xff, 0x9b, 0, 1) || // NAT64 inside one network
    (a & 0xfe) === 0xfc || // unique local
    (a === 0xfe && b >= 0x80) || // link-local, and the old site-local
    a === 0xff // multicast
  );
}

export type MetadataFetch = (url: URL) => Promise<unknown>;

/**
 * SSRF is the risk here: an unauthenticated caller chooses the URL. So it's https to a public address,
 * no redirects, a short timeout and a small answer. A name could still resolve differently a moment
 * later for the fetch itself, which Bun gives no way to pin; the answer isn't shown to the caller,
 * which is what keeps that from being a way to read internal services.
 */
export async function fetchMetadata(url: URL): Promise<unknown> {
  const addresses = isIP(url.hostname.replace(/^\[|\]$/g, ""))
    ? [{ address: url.hostname.replace(/^\[|\]$/g, "") }]
    : await lookup(url.hostname, { all: true });
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error("private address");
  }
  const response = await fetch(url, {
    redirect: "error",
    credentials: "omit",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  let size = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > METADATA_MAX_BYTES) throw new Error("too big");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
