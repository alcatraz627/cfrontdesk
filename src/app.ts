/**
 * Puts frontdesk together: the card store, the loop, and the HTTP server.
 *
 * Tests build one of these around a scratch broker; `main.ts` builds one around
 * the real broker.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { CardStore } from "./cards.ts";
import { Clerk } from "./clerk.ts";
import type { Config } from "./config.ts";
import { goalLink } from "./goals.ts";
import { makeHandler, takeCard } from "./http.ts";
import { Puller } from "./pull.ts";
import type { Bus } from "./ipc.ts";
import { liveSources, type JournalSources } from "./journal.ts";
import { Loop } from "./loop.ts";

export interface App {
  store: CardStore;
  loop: Loop;
  puller: Puller;
  url: string;
  stop(): void;
}

export function createApp(cfg: Config, bus: Bus, opts: { autoTick?: boolean; journal?: JournalSources } = {}): App {
  const store = new CardStore(cfg.dbPath);
  const clerk = cfg.clerk.enabled ? new Clerk(store, { ...cfg.clerk, cwd: cfg.home }) : undefined;
  const loop = new Loop(store, bus, undefined, { clerk, goals: cfg.goalLink ? goalLink(cfg.gs) : undefined });
  const web = join(import.meta.dir, "..", "web");
  const hosts = new Set<string>();
  let puller: Puller | undefined;
  const server = Bun.serve({
    hostname: cfg.host,
    port: cfg.port,
    // A card is a few lines of text; nothing legitimate is near this size.
    maxRequestBodySize: 256 * 1024,
    fetch: makeHandler({
      hosts,
      ownerKeys: cfg.ownerKeys,
      pi: () => ({ on: !!cfg.pi.url, error: puller?.lastError ?? null }),
      stopsDir: join(cfg.home, "stops"),
      journal: opts.journal ?? liveSources(cfg.gs),
      store,
      loop,
      bus,
      webDir: existsSync(web) ? web : null,
      kit: { "colors.css": cfg.kit.colors, "kit.css": cfg.kit.css, "kit.js": cfg.kit.js },
    }),
  });
  for (const name of [cfg.host, "localhost", "127.0.0.1"]) hosts.add(`${name}:${server.port}`);
  puller = new Puller(cfg.pi, (raw) => takeCard({ store, loop, ownerKeys: cfg.ownerKeys }, raw));
  if (opts.autoTick !== false) {
    loop.start(cfg.tickMs);
    puller.start(cfg.pi.everyMs);
  }
  return {
    store,
    loop,
    puller,
    url: `http://${cfg.host}:${server.port}`,
    stop() {
      loop.stop();
      puller.stop();
      void server.stop(true);
      store.close();
    },
  };
}
