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
import { Files, MAX_FILE_BYTES } from "./files.ts";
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
  const files = new Files(store, join(cfg.home, "files"));
  const loop = new Loop(store, bus, undefined, { clerk, goals: cfg.goalLink ? goalLink(cfg.gs) : undefined, files });
  const web = join(import.meta.dir, "..", "web");
  const hosts = new Set<string>();
  let puller: Puller | undefined;
  const server = Bun.serve({
    hostname: cfg.host,
    port: cfg.port,
    // Room for one attached file. Anything read as JSON is held to 256 KB by the handler.
    maxRequestBodySize: MAX_FILE_BYTES + 1024,
    fetch: makeHandler({
      hosts,
      ownerKeys: cfg.ownerKeys,
      files,
      pi: () => ({ on: !!cfg.pi.url, error: puller?.lastError ?? null }),
      clerk: () => (clerk ? { state: clerk.state(), spentTodayUsd: clerk.spentToday(), dailyUsd: cfg.clerk.dailyUsd, note: clerk.lastNote } : { state: "off", spentTodayUsd: 0, dailyUsd: cfg.clerk.dailyUsd, note: null }),
      stopsDir: join(cfg.home, "stops"),
      journal: opts.journal ?? liveSources(cfg.gs),
      store,
      loop,
      bus,
      webDir: existsSync(web) ? web : null,
      kit: { "colors.css": cfg.kit.colors, "kit.css": cfg.kit.css, "kit.js": cfg.kit.js },
      proposals: { bin: cfg.clerk.bin, usageGate: cfg.clerk.usageGate, cwd: cfg.home, ...cfg.proposals },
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
