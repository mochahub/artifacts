/**
 * A made-up share link, sealed by the code as it was before the envelope moved to `auth/envelope.ts`,
 * under the test server's own SESSION_SECRET. Never regenerate it: it stands for every link already stored.
 */
export const SEALED_LINK = {
  sessionSecret: "x".repeat(64),
  orgId: "0193f000-0000-7000-8000-000000000001",
  id: "0193f000-0000-7000-8000-000000000002",
  secret: "synthetic-link-sealed-before-the-move",
  envelope: {
    ciphertext: "+HNATbwS14HMhr7uRi7vTwYQn3CJnKhAzO0ZTqU9jWHQM4uVgg==",
    nonce: "j/Bk77pigfitQaXr",
    tag: "VXGoOsO0X6a3aw1COnkWIw==",
    kekId: "share-v1",
    wrappedKey: "WHfpZM6MMcikEt2f4uv8Rhswq/EpNDBgUs+N5ImqBQI=",
    wrapNonce: "pcMQ0h9P1ujNuE5f",
    wrapTag: "d6i8Kb0p9vU72WzcAit+lQ==",
  },
};
