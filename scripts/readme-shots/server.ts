import { parseEnv } from "../../apps/server/src/env.ts";
import { createLogger } from "../../apps/server/src/log.ts";
import { startServer } from "../../apps/server/src/server.ts";

const { env } = parseEnv(process.env);
const server = await startServer(env, {
  log: createLogger(env.logLevel),
  hostname: "127.0.0.1",
});
process.once("SIGTERM", async () => {
  await server.stop();
  process.exit(0);
});
