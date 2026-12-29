/**
 * A made-up share link, sealed by the code as it was before the envelope moved to `auth/envelope.ts`,
 * under the test server's own SESSION_SECRET. Never regenerate it: it stands for every link already stored.
 */
export const SEALED_LINK = {
  sessionSecret: "x".repeat(64),
  /** Sorts last, so it can be a second organization beside the test server's: findOrg takes the first. */
  orgId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
  id: "0193f000-0000-7000-8000-000000000002",
  secret: "synthetic-link-sealed-before-the-move",
  envelope: {
  "ciphertext": "eNDJ8xx0XcorCaCSfRu73cZcCvykJ3yaEOpoQNxm0TpBlpI7Ow==",
  "nonce": "jrKxgqvyM6xNtecU",
  "tag": "TtCi2pTCkZ5Tvuqrmnw10Q==",
  "kekId": "share-v1",
  "wrappedKey": "BEg7g4h9qzDImOaoO9kP70jeaET5ytWHK5Q3QBSzUTg=",
  "wrapNonce": "RLY6X56CQMaS1Kj4",
  "wrapTag": "SO+y543Cps4u+cE+eA1sfQ=="
},
};
