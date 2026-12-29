import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** A secret under its own random key, and that key under one from the ring (AES-256-GCM). */
export type Envelope = {
  kekId: string;
  ciphertext: string;
  nonce: string;
  tag: string;
  wrappedKey: string;
  wrapNonce: string;
  wrapTag: string;
};
export type Keyring = { active: string; keys: ReadonlyMap<string, Buffer> };

const fail = () => new Error("Stored secret unavailable");

/** Never change these bytes, the old name in them included: every stored envelope is bound to them. */
const aad = (context: string, generation: number, purpose: string) =>
  Buffer.from(JSON.stringify([context, "librarian-provider", generation, purpose]));

function seal(value: Buffer, key: Buffer, context: Buffer) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(context);
  const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    nonce: nonce.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
}

function open(value: { ciphertext: string; nonce: string; tag: string }, key: Buffer, context: Buffer) {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(value.nonce, "base64"));
  decipher.setAAD(context);
  decipher.setAuthTag(Buffer.from(value.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(value.ciphertext, "base64")), decipher.final()]);
}

/** `context` names what the secret belongs to, so an envelope copied to another row doesn't open. */
export function sealEnvelope(value: Buffer, context: string, generation: number, ring: Keyring): Envelope {
  const data = randomBytes(32);
  try {
    const encrypted = seal(value, data, aad(context, generation, "credential"));
    const kek = ring.keys.get(ring.active);
    if (!kek) throw fail();
    const wrap = seal(data, kek, aad(context, generation, "data-key"));
    return {
      ...encrypted,
      kekId: ring.active,
      wrappedKey: wrap.ciphertext,
      wrapNonce: wrap.nonce,
      wrapTag: wrap.tag,
    };
  } finally {
    data.fill(0);
  }
}

/** The caller clears the buffer once it's done with it. */
export function openEnvelope(envelope: Envelope, context: string, generation: number, ring: Keyring): Buffer {
  let data: Buffer | undefined;
  try {
    const kek = ring.keys.get(envelope.kekId);
    if (!kek) throw fail();
    data = open(
      { ciphertext: envelope.wrappedKey, nonce: envelope.wrapNonce, tag: envelope.wrapTag },
      kek,
      aad(context, generation, "data-key"),
    );
    return open(envelope, data, aad(context, generation, "credential"));
  } catch {
    throw fail();
  } finally {
    data?.fill(0);
  }
}
