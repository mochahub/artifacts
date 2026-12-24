import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { type Clock, systemClock } from "./clock.ts";
import type { Env } from "./env.ts";

const GET_EXPIRY_SECONDS = 26 * 3600; // 24 hours plus a margin (05)
const PUT_EXPIRY_SECONDS = 15 * 60;
/** How much of a big object is in memory at a time. */
export const PIECE_BYTES = 8 * 1024 * 1024;

export class PreconditionFailed extends Error {
  override name = "PreconditionFailed";
}

export type ObjectInfo = { key: string; etag: string; size: number; updatedAt: Date };
export type ObjectHead = ObjectInfo & { contentType: string | undefined; cacheControl: string | undefined };

type PutOptions = {
  contentType?: string;
  cacheControl?: string;
  /** Replace only this version of the object. */
  ifMatch?: string;
  /** Create only; fails if the key exists. */
  ifNoneMatch?: "*";
};

const statusOf = (error: unknown) =>
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;

/** Bare, so one store's GET and HEAD compare equal however each writes it. */
const cleanEtag = (etag: string | undefined) => (etag ?? "").replace(/^W\//, "").replaceAll('"', "");

function client(config: Env["s3"], endpoint: string) {
  return new S3Client({
    endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // The default puts a checksum of an empty body into presigned PUTs, which SeaweedFS rejects (spike S3).
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

/** The one way into the bucket. Keys and prefixes are owned by 02. */
export class Bucket {
  private readonly s3: S3Client;
  private readonly signer: S3Client;
  private readonly name: string;

  constructor(
    config: Env["s3"],
    private readonly clock: Clock = systemClock,
  ) {
    this.s3 = client(config, config.endpoint);
    this.signer = client(config, config.publicEndpoint);
    this.name = config.bucket;
  }

  /** Creates the bucket if it's missing (Compose). Railway's already exists. */
  async ensure(): Promise<"exists" | "created"> {
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: this.name }));
      return "exists";
    } catch (error) {
      if (statusOf(error) !== 404) throw error;
    }
    await this.s3.send(new CreateBucketCommand({ Bucket: this.name }));
    return "created";
  }

  async put(key: string, body: Uint8Array | string, options: PutOptions = {}): Promise<{ etag: string }> {
    return this.conditional(async () => {
      const result = await this.s3.send(
        new PutObjectCommand({
          Bucket: this.name,
          Key: key,
          Body: body,
          ContentType: options.contentType,
          CacheControl: options.cacheControl,
          IfMatch: options.ifMatch,
          IfNoneMatch: options.ifNoneMatch,
        }),
      );
      return { etag: cleanEtag(result.ETag) };
    }, options.ifMatch !== undefined);
  }

  async get(
    key: string,
  ): Promise<{ body: Uint8Array; etag: string; contentType: string | undefined } | null> {
    try {
      const result = await this.s3.send(new GetObjectCommand({ Bucket: this.name, Key: key }));
      const body = await result.Body?.transformToByteArray();
      return {
        body: body ?? new Uint8Array(),
        etag: cleanEtag(result.ETag),
        contentType: result.ContentType,
      };
    } catch (error) {
      if (statusOf(error) === 404) return null;
      throw error;
    }
  }

  /**
   * An object whose type and size `wanted` accepts, in one request. The body of one it refuses isn't read:
   * null then, as for a missing object.
   */
  async getIf(
    key: string,
    wanted: (head: { contentType: string | undefined; size: number }) => boolean,
  ): Promise<{ body: Uint8Array; contentType: string | undefined } | null> {
    const stop = new AbortController();
    try {
      const {
        Body,
        ContentType: contentType,
        ContentLength: size = 0,
      } = await this.s3.send(new GetObjectCommand({ Bucket: this.name, Key: key }), {
        abortSignal: stop.signal,
      });
      if (wanted({ contentType, size }))
        return { body: (await Body?.transformToByteArray()) ?? new Uint8Array(), contentType };
      (Body as { destroy?(): void } | undefined)?.destroy?.();
      return null;
    } catch (error) {
      if (statusOf(error) === 404) return null;
      throw error;
    }
  }

  /** Part of an object, both ends included, so media can be read in pieces rather than whole. */
  async getRange(key: string, start: number, end: number): Promise<Uint8Array | null> {
    try {
      const result = await this.s3.send(
        new GetObjectCommand({ Bucket: this.name, Key: key, Range: `bytes=${start}-${end}` }),
      );
      return (await result.Body?.transformToByteArray()) ?? new Uint8Array();
    } catch (error) {
      if (statusOf(error) === 404) return null;
      throw error;
    }
  }

  /**
   * An object of any size, a piece at a time, so a few big ones can't fill the server's memory. The next
   * piece is read when it's asked for. All are of one upload: it throws if the object changes on the way.
   */
  async open(key: string): Promise<{ etag: string; pieces: AsyncGenerator<Uint8Array> } | null> {
    const read = async (start: number) => {
      const result = await this.s3.send(
        new GetObjectCommand({
          Bucket: this.name,
          Key: key,
          Range: `bytes=${start}-${start + PIECE_BYTES - 1}`,
        }),
      );
      return {
        body: (await result.Body?.transformToByteArray()) ?? new Uint8Array(),
        etag: cleanEtag(result.ETag),
        range: result.ContentRange,
      };
    };
    let piece: Awaited<ReturnType<typeof read>>;
    try {
      piece = await read(0);
    } catch (error) {
      if (statusOf(error) === 404) return null;
      if (statusOf(error) !== 416) throw error;
      // An empty object has no first byte to ask for.
      const empty = await this.head(key);
      if (!empty) return null;
      if (empty.size > 0) throw new PreconditionFailed("The object changed.");
      piece = { body: new Uint8Array(), etag: empty.etag, range: undefined };
    }
    const { etag, range } = piece;
    // A server may answer a small object whole, with no range.
    const size = range ? Number(range.split("/")[1]) : piece.body.length;
    async function* pieces() {
      let at = 0;
      for (;;) {
        at += piece.body.length;
        yield piece.body;
        if (at >= size) return;
        piece = await read(at);
        if (piece.etag !== etag || piece.body.length === 0)
          throw new PreconditionFailed("The object changed.");
      }
    }
    return { etag, pieces: pieces() };
  }

  async head(key: string, options: { signal?: AbortSignal } = {}): Promise<ObjectHead | null> {
    try {
      const result = await this.s3.send(new HeadObjectCommand({ Bucket: this.name, Key: key }), {
        abortSignal: options.signal,
      });
      return {
        key,
        etag: cleanEtag(result.ETag),
        size: result.ContentLength ?? 0,
        updatedAt: result.LastModified ?? new Date(0),
        contentType: result.ContentType,
        cacheControl: result.CacheControl,
      };
    } catch (error) {
      if (statusOf(error) === 404) return null;
      throw error;
    }
  }

  async list(
    prefix: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<{ objects: ObjectInfo[]; nextCursor: string | null }> {
    const result = await this.s3.send(
      new ListObjectsV2Command({
        Bucket: this.name,
        Prefix: prefix,
        ContinuationToken: options.cursor,
        MaxKeys: options.limit ?? 1000,
      }),
    );
    return {
      objects: (result.Contents ?? []).map((object) => ({
        key: object.Key ?? "",
        etag: cleanEtag(object.ETag),
        size: object.Size ?? 0,
        updatedAt: object.LastModified ?? new Date(0),
      })),
      nextCursor: result.NextContinuationToken ?? null,
    };
  }

  async *listAll(prefix: string): AsyncGenerator<ObjectInfo[]> {
    let cursor: string | undefined;
    do {
      const page = await this.list(prefix, { cursor });
      yield page.objects;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }

  async deletePrefix(prefix: string): Promise<void> {
    for await (const objects of this.listAll(prefix)) {
      await Promise.all(objects.map((object) => this.delete(object.key)));
    }
  }

  async delete(key: string, options: { ifMatch?: string; signal?: AbortSignal } = {}): Promise<void> {
    await this.conditional(async () => {
      await this.s3.send(new DeleteObjectCommand({ Bucket: this.name, Key: key, IfMatch: options.ifMatch }), {
        abortSignal: options.signal,
      });
    }, options.ifMatch !== undefined);
  }

  /**
   * Signed with the time rounded down to the UTC day, so one object has one URL all day and
   * phones keep their cached copy (03).
   */
  presignGet(
    key: string,
    options: { responseContentType?: string; responseContentDisposition?: string } = {},
  ): Promise<string> {
    const signingDate = new Date(this.clock.now());
    signingDate.setUTCHours(0, 0, 0, 0);
    return getSignedUrl(
      this.signer,
      new GetObjectCommand({
        Bucket: this.name,
        Key: key,
        ResponseContentType: options.responseContentType,
        ResponseContentDisposition: options.responseContentDisposition,
      }),
      { expiresIn: GET_EXPIRY_SECONDS, signingDate },
    );
  }

  /** The uploader must send `headers` exactly: they're part of the signature (05). */
  async presignPut(
    key: string,
    options: { contentType: string; contentLength: number; cacheControl: string },
  ): Promise<{ url: string; headers: Record<string, string> }> {
    const url = await getSignedUrl(
      this.signer,
      new PutObjectCommand({
        Bucket: this.name,
        Key: key,
        ContentType: options.contentType,
        ContentLength: options.contentLength,
        CacheControl: options.cacheControl,
        IfNoneMatch: "*",
      }),
      {
        expiresIn: PUT_EXPIRY_SECONDS,
        signingDate: this.clock.now(),
        signableHeaders: new Set(["content-type", "content-length", "cache-control", "if-none-match"]),
        unhoistableHeaders: new Set(["if-none-match"]),
      },
    );
    return {
      url,
      headers: {
        "Content-Type": options.contentType,
        "Cache-Control": options.cacheControl,
        "If-None-Match": "*",
      },
    };
  }

  private async conditional<T>(write: () => Promise<T>, ifMatch: boolean): Promise<T> {
    try {
      return await write();
    } catch (error) {
      const status = statusOf(error);
      // A bucket may answer 404 for If-Match on a missing key; to the caller that's a failed condition (08).
      if (status === 412 || (ifMatch && status === 404)) throw new PreconditionFailed("The object changed.");
      throw error;
    }
  }
}

/** The origin presigned URLs point at, for the viewer's and the content host's CSP. */
export function bucketOrigin(config: Env["s3"]): string {
  const url = new URL(config.publicEndpoint);
  if (!config.forcePathStyle) url.hostname = `${config.bucket}.${url.hostname}`;
  return url.origin;
}
