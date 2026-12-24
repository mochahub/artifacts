/** Least recently used, by bytes. A blob's content never changes, so entries never go stale. */
export class BlobCache {
  private readonly entries = new Map<string, Uint8Array>();
  private bytes = 0;

  constructor(private readonly limit: number) {}

  get(hash: string) {
    const body = this.entries.get(hash);
    if (body) {
      this.entries.delete(hash);
      this.entries.set(hash, body);
    }
    return body;
  }

  set(hash: string, body: Uint8Array) {
    // Requests that missed together each bring the file: its bytes count once.
    if (body.length > this.limit || this.entries.has(hash)) return;
    this.entries.set(hash, body);
    this.bytes += body.length;
    for (const [oldest, value] of this.entries) {
      if (this.bytes <= this.limit) break;
      this.entries.delete(oldest);
      this.bytes -= value.length;
    }
  }
}
