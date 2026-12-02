/**
 * Puts frontdesk together: the card store, the loop, and the HTTP server.
 *
 * Tests build one of these around a scratch broker; `main.ts` builds one around
 * the real broker.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { CardStore } from "./cards.ts";
import type { Config } from "./config.ts";
import { makeHandler } from "./http.ts";
import type { Bus } from "./ipc.ts";
import { Loop } from "./loop.ts";

export interface App {
  store: CardStore;
  loop: Loop;
  url: string;
  stop(): void;
}

export function createApp(cfg: Config, bus: Bus, opts: { autoTick?: boolean } = {}): App {
  const store = new CardStore(cfg.dbPath);
  const loop = new Loop(store, bus);
  const web = join(import.meta.dir, "..", "web");
  const server = Bun.serve({
    hostname: cfg.host,
    port: cfg.port,
    fetch: makeHandler({
      store,
      loop,
      bus,
      webDir: existsSync(web) ? web : null,
      kit: { "colors.css": cfg.kit.colors, "kit.css": cfg.kit.css, "kit.js": cfg.kit.js },
    }),
  });
  if (opts.autoTick !== false) loop.start(cfg.tickMs);
  return {
    store,
    loop,
    url: `http://${cfg.host}:${server.port}`,
    stop() {
      loop.stop();
      void server.stop(true);
      store.close();
    },
  };
}
