export const anchorTag = '<script src="/_a/anchor.js" defer></script>';
export const isHtml = (contentType: string | null) => /^text\/html\s*(?:;|$)/i.test(contentType ?? "");

export async function injectAnchors(response: Response): Promise<Response> {
  let inserted = false;
  const html = await new HTMLRewriter()
    .on("head", {
      element(head) {
        if (!inserted) head.append(anchorTag, { html: true });
        inserted = true;
      },
    })
    .on("body", {
      element(body) {
        if (!inserted) body.prepend(anchorTag, { html: true });
        inserted = true;
      },
    })
    .transform(response)
    .arrayBuffer();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  // Fragments also parse as documents in the browser. Keep their doctype, if supplied, first.
  const body = inserted
    ? html
    : new TextDecoder().decode(html).replace(/^(?:\s*<!doctype[^>]*>)?/i, (doctype) => doctype + anchorTag);
  return new Response(body, { status: response.status, headers });
}
