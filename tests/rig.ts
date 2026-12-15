/**
 * A disposable broker and a frontdesk wired to it, for tests.
 *
 * Nothing here can reach the live broker: the socket, database and token folder
 * all sit in a fresh temp folder, and `makeRig` refuses to continue otherwise.
 */

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { IpcBus, type Bus } from "../src/ipc.ts";

const IPC = loadConfig().ipcSrc;

/* eslint-disable @typescript-eslint/no-explicit-any */
const { Registry } = (await import(join(IPC, "broker/registry.ts"))) as any;
const { Router } = (await import(join(IPC, "broker/router.ts"))) as any;
const { startBroker } = (await import(join(IPC, "broker/server.ts"))) as any;
const { Client } = (await import(join(IPC, "client.ts"))) as any;
const { SqliteBackend } = (await import(join(IPC, "storage/sqliteBackend.ts"))) as any;

/** claude-ipc's own client, for a test that needs a second connection to the scratch broker. */
export const IpcClient = Client;

/** True when the claude-ipc under test has owner sessions: `user` speaks only with the owner token. */
export const OWNER_SESSIONS = typeof Client.prototype.unlockOwner === "function";

/** The stand-in login password the scratch broker and desk accept. Never a real one. */
export const TEST_PASSWORD = `fixture-${crypto.randomUUID()}`;

export interface Rig {
  home: string;
  app: App;
  /** A raw broker client, used to play the part of agent sessions. */
  peer: any;
  /** A raw broker client that speaks as the owner, as frontdesk does, for looking into the owner's mailbox. */
  owner: any;
  /** The scratch broker's socket, for a second raw client. */
  sock: string;
  post(path: string, body: unknown, headers?: Record<string, string>): Promise<{ status: number; json: any }>;
  get(path: string): Promise<{ status: number; json: any }>;
  /** Register a pretend Claude Code session working in `cwd`. */
  session(alias: string, cwd: string): Promise<void>;
  stop(): void;
}

let seq = 0;

/**
 * `extra` adds settings for one test; it is handed the rig's scratch folder to build paths in.
 * On a claude-ipc with owner sessions the broker requires identity tokens, as the live one will,
 * and the desk starts set up with its owner token unless `owner` is false.
 */
export function makeRig(
  extra: (home: string) => Record<string, string> = () => ({}),
  opts: { owner?: boolean; checkPassword?: (p: string) => Promise<boolean>; bus?: (real: IpcBus) => Bus } = {},
): Rig {
  const home = mkdtempSync(join(tmpdir(), "frontdesk-rig-"));
  if (!home.startsWith(tmpdir())) throw new Error("rig home is not under the temp folder");
  mkdirSync(join(home, "run"), { recursive: true });
  mkdirSync(join(home, "data"), { recursive: true });
  const sock = join(home, "run", "t.sock");
  const tokens = join(home, "tokens");

  const backend = new SqliteBackend(join(home, "data", "t.sqlite"));
  const now = (): number => Math.floor(Date.now() / 1000);
  const registry = new Registry(backend, now, { idleS: 300, offlineS: 1800 });
  const trust = { tokensRequired: true, checkPassword: async (p: string) => p === TEST_PASSWORD };
  const router = new Router(backend, registry, now, () => `msg-t${++seq}`, null, () => {}, {}, false, null, 600, trust);
  const broker = startBroker({ router, socketPath: sock });

  const cfg = loadConfig({
    FRONTDESK_HOME: join(home, "frontdesk"),
    FRONTDESK_IPC_SRC: IPC,
    FRONTDESK_PAGES: "http://desk.test:5127, not-an-address",
    // Never the owner's real goal records: a path with nothing at it reads as no rows.
    FRONTDESK_GS: join(home, "no-goal-tool"),
    FRONTDESK_IPC_SOCKET: sock,
    FRONTDESK_IPC_TOKENS: tokens,
    // Never the owner's real usage gate or model command either.
    FRONTDESK_USAGE_GATE: "",
    FRONTDESK_CLERK_BIN: join(home, "no-model"),
    // Nor the owner's real proposal backlog.
    FRONTDESK_PROPOSE: join(home, "no-propose"),
    ...extra(home),
  });
  if (OWNER_SESSIONS && opts.owner !== false) {
    // What setup leaves behind: frontdesk's kept owner session, its token in frontdesk's own folder.
    mkdirSync(cfg.home, { recursive: true, mode: 0o700 });
    writeFileSync(join(cfg.home, "owner-token"), registry.openOwnerSession("frontdesk", true, 3600), { mode: 0o600 });
  }
  const real = new IpcBus(cfg);
  const app = createApp(cfg, opts.bus ? opts.bus(real) : real, { autoTick: false, checkPassword: opts.checkPassword ?? (async (p: string) => p === TEST_PASSWORD) });
  const peer = new Client(sock, undefined, tokens);
  // Where owner sessions exist, `user` answers only to the owner token, so the owner's mailbox is read with frontdesk's.
  let owner = peer;
  if (OWNER_SESSIONS && opts.owner !== false) {
    owner = new Client(sock, undefined, tokens);
    owner.useOwnerToken(readFileSync(join(cfg.home, "owner-token"), "utf8").trim());
  }

  const call = async (path: string, init: RequestInit): Promise<{ status: number; json: any }> => {
    const r = await fetch(app.url + path, init);
    return { status: r.status, json: await r.json() };
  };

  return {
    home,
    app,
    peer,
    owner,
    sock,
    post: (path, body, headers = { "x-frontdesk": "1" }) =>
      call(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
    get: (path) => call(path, { method: "GET" }),
    session: async (alias, cwd) => {
      await peer.register(alias, { sessionId: `sid-${alias}`, cwd, pid: process.pid });
    },
    stop() {
      app.stop();
      broker.stop?.();
      broker.close?.();
    },
  };
}
