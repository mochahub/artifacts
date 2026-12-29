import { expect, test } from "bun:test";
import { hkdfSync, randomBytes } from "node:crypto";
import { openEnvelope, sealEnvelope } from "../src/auth/envelope.ts";
import { SEALED_LINK } from "./fixtures/sealed-link.ts";

const ring = {
  active: "share-v1",
  keys: new Map([
    ["share-v1", Buffer.from(hkdfSync("sha256", SEALED_LINK.sessionSecret, "", "share-link", 32))],
  ]),
};
const context = `share-link:${SEALED_LINK.orgId}:${SEALED_LINK.id}`;

test("a link sealed before the librarian went still opens", () => {
  expect(openEnvelope(SEALED_LINK.envelope, context, 1, ring).toString()).toBe(SEALED_LINK.secret);
});

test("an envelope opens only for its own row, generation, bytes and key", () => {
  const sealed = sealEnvelope(Buffer.from("secret"), context, 1, ring);
  expect(openEnvelope(sealed, context, 1, ring).toString()).toBe("secret");
  const unavailable = "Stored secret unavailable";
  expect(() => openEnvelope(sealed, `${context}x`, 1, ring)).toThrow(unavailable);
  expect(() => openEnvelope(sealed, context, 2, ring)).toThrow(unavailable);
  const ciphertext = Buffer.from(sealed.ciphertext, "base64");
  ciphertext.writeUInt8(ciphertext.readUInt8(0) ^ 1, 0);
  expect(() =>
    openEnvelope({ ...sealed, ciphertext: ciphertext.toString("base64") }, context, 1, ring),
  ).toThrow(unavailable);
  expect(() => openEnvelope({ ...sealed, kekId: "other" }, context, 1, ring)).toThrow(unavailable);
  const wrong = { active: "share-v1", keys: new Map([["share-v1", randomBytes(32)]]) };
  expect(() => openEnvelope(sealed, context, 1, wrong)).toThrow(unavailable);
});
