/**
 * Starts frontdesk against the real broker. Run with `bun run src/main.ts`.
 *
 * A port must be given: frontdesk never picks one for itself outside tests.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { IpcBus } from "./ipc.ts";

const cfg = loadConfig();
if (!cfg.port) {
  console.error("frontdesk: set FRONTDESK_PORT to the port claimed for it");
  process.exit(2);
}
// A stray failure is written down and the service carries on; it must not take the page down with it.
process.on("unhandledRejection", (e) => console.error("frontdesk: unhandled failure:", e));

const app = createApp(cfg, new IpcBus(cfg));
// Other tools find frontdesk by reading this file instead of guessing its port.
mkdirSync(cfg.home, { recursive: true, mode: 0o700 });
writeFileSync(join(cfg.home, "port"), `${cfg.port}\n`);
console.log(`frontdesk listening on ${app.url}`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    app.stop();
    process.exit(0);
  });
}
