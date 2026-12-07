// Imported first by helpers.ts, so it runs before the server's modules load. Argon2id at Bun's defaults takes
// about 150 ms and 64 MB for every hash and every sign-in, and the tests make hundreds. A test hashes with the
// cheapest settings instead; verifying reads them from the hash, so production code doesn't change.
const hash = Bun.password.hash.bind(Bun.password);
Bun.password.hash = (password, options) =>
  hash(
    password,
    typeof options === "object" && options.algorithm === "argon2id"
      ? { algorithm: "argon2id", memoryCost: 1024, timeCost: 1 }
      : options,
  );
