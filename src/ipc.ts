/**
 * The message bus: how frontdesk hands a card to a Claude Code session and hears back.
 *
 * `Bus` is the small set of things frontdesk needs from a broker. `IpcBus` is the
 * real one, built on claude-ipc's client, and it is the only place in this project
 * that knows claude-ipc exists. Frontdesk speaks as `user`, the owner's own mailbox,
 * because only mail from `user` is chased until someone answers it.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";

export const OWNER = "user";

export interface Peer {
  alias: string;
  sessionId: string;
  cwd: string;
  /** True for a real Claude Code session that is not offline. Services never count. */
  live: boolean;
  status: string;
}

export interface BusMessage {
  id: string;
  kind: "inform" | "query" | "request" | "response";
  from: string;
  body: string;
  /** For a response: the message it answers. */
  corrId: string | null;
  /** For a response: false means "working on it", true means the final answer. */
  terminal: boolean;
  /** For a response: the agent turned the card down instead of answering it. */
  declined: boolean;
  ts: number;
}

export interface Outgoing {
  to: string;
  kind: "inform" | "query" | "request";
  body: string;
  conversationId?: string | null;
  /** Card fields the receiving side can read, and later verify. */
  card: Record<string, unknown>;
}

/** The things the read-only view of the broker can show. */
export type Look = "peers" | "asks" | "projects" | "history" | "message" | "inbox";

export interface Bus {
  /** Read from the broker for the owner's phone view. Optional so a stand-in bus need not have it. */
  look?(what: Look, arg?: Record<string, string | undefined>): Promise<unknown>;
  /** Make sure frontdesk can speak as the owner. Safe to call repeatedly. */
  ready(): Promise<void>;
  send(m: Outgoing): Promise<{ msgId: string; conversationId: string | null }>;
  /** Everything waiting in the owner's mailbox, without consuming any of it. */
  ownerMail(): Promise<BusMessage[]>;
  peers(): Promise<Peer[]>;
  /** Per-recipient delivery states of one sent message. */
  deliveries(msgId: string): Promise<string[]>;
  /** Answer something an agent asked the owner. */
  reply(corrId: string, body: string): Promise<void>;
  /** Take back a message the owner sent, so nobody is reminded to answer it. */
  cancel(msgId: string): Promise<void>;
}

/** The parts of claude-ipc's client this file uses. Its results are loosely typed at the source. */
interface IpcClient {
  register(alias: string, info: { sessionId: string; cwd: string; service?: boolean }): Promise<unknown>;
  send(a: Record<string, unknown>): Promise<{ msgId: string; conversationId?: string | null }>;
  check(alias: string, consume?: boolean): Promise<{ messages?: RawMessage[] }>;
  list(): Promise<{ peers?: RawPeer[] }>;
  status(msgId: string, asAlias?: string): Promise<{ deliveries?: { state: string }[] }>;
  reply(a: { from: string; corrId: string; body?: string; terminal?: boolean }): Promise<unknown>;
  count(alias: string): Promise<unknown>;
  cancel(corrId: string, as?: string): Promise<unknown>;
}

interface RawMessage {
  id: string;
  kind: BusMessage["kind"];
  fromAlias: string;
  body: string;
  corrId: string | null;
  terminal: boolean;
  errorCode: string | null;
  ts: number;
}

interface RawPeer {
  alias: string;
  sessionId: string;
  cwd: string;
  status: string;
}

/** Drop anything that identifies or unlocks a session's connection, wherever it sits in a broker answer. */
function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (!/^(token|pid|tty)$/i.test(k)) out[k] = scrub(v);
  return out;
}

export class IpcBus implements Bus {
  private client: IpcClient | null = null;

  constructor(private cfg: Pick<Config, "ipcSrc" | "ipcSocket" | "ipcTokens" | "home">) {}

  private async connect(): Promise<IpcClient> {
    if (this.client) return this.client;
    const clientPath = join(this.cfg.ipcSrc, "client.ts");
    if (!existsSync(clientPath)) throw new Error(`claude-ipc client not found at ${clientPath}`);
    const mod = (await import(clientPath)) as { Client: new (sock: string, fallback?: undefined, tokens?: string) => IpcClient };
    const ipcConfig = (await import(join(this.cfg.ipcSrc, "config.ts"))) as { config: { socketPath: string; tokensDir: string } };
    this.tokens = this.cfg.ipcTokens ?? ipcConfig.config.tokensDir;
    this.client = new mod.Client(this.cfg.ipcSocket ?? ipcConfig.config.socketPath, undefined, this.tokens);
    return this.client;
  }

  private tokens = "";
  private checked = false;

  /**
   * The owner mailbox is claimed only when nobody has claimed it on this machine yet.
   * Where a token for it already exists, the mailbox is the owner's own and is left as
   * it is; a failure to reach it then means the broker is down, not that it needs claiming.
   */
  async ready(): Promise<void> {
    if (this.checked) return;
    const c = await this.connect();
    if (existsSync(join(this.tokens, encodeURIComponent(OWNER)))) {
      await c.count(OWNER);
    } else {
      await c.register(OWNER, { sessionId: `svc:${OWNER}`, cwd: this.cfg.home, service: true });
    }
    this.checked = true;
  }

  async cancel(msgId: string): Promise<void> {
    const c = await this.connect();
    await c.cancel(msgId, OWNER);
  }

  async send(m: Outgoing): Promise<{ msgId: string; conversationId: string | null }> {
    const c = await this.connect();
    const r = await c.send({
      from: OWNER,
      to: m.to,
      kind: m.kind,
      body: m.body,
      ...(m.conversationId ? { conversationId: m.conversationId } : {}),
      // A note asks for nothing back, so it must never be chased.
      ...(m.kind === "inform" ? { replyByS: null } : {}),
      contextPtr: { card: m.card },
    });
    return { msgId: r.msgId, conversationId: r.conversationId ?? null };
  }

  async ownerMail(): Promise<BusMessage[]> {
    const c = await this.connect();
    const r = await c.check(OWNER, false);
    return (r.messages ?? []).map((m) => ({
      id: m.id,
      kind: m.kind,
      from: m.fromAlias,
      body: m.body,
      corrId: m.corrId,
      terminal: m.terminal,
      declined: m.errorCode === "declined",
      ts: m.ts,
    }));
  }

  async peers(): Promise<Peer[]> {
    const c = await this.connect();
    const r = await c.list();
    return (r.peers ?? []).map((p) => ({
      alias: p.alias,
      sessionId: p.sessionId,
      cwd: p.cwd,
      status: p.status,
      live: !p.sessionId.startsWith("svc:") && p.status !== "offline",
    }));
  }

  /**
   * Look at the broker without changing anything: who is around, what is being asked,
   * what was said. Every call here only reads, and a mailbox is peeked, never emptied.
   */
  async look(what: Look, arg: Record<string, string | undefined> = {}): Promise<unknown> {
    const c = (await this.connect()) as any;
    if (what === "peers") {
      // Only what a person needs to see. A peer row also holds that session's broker token, which must never leave this machine.
      const rows = ((await c.list()) as { peers?: Record<string, unknown>[] }).peers ?? [];
      return rows.map((p) => ({ alias: p.alias, cwd: p.cwd, status: p.status, lastSeen: p.lastSeen, sinceSeenS: p.sinceSeenS, service: p.service === true, aliases: p.sessionAliases ?? [] }));
    }
    if (what === "asks") return scrub(await c.asksAll());
    if (what === "projects") return scrub(await c.projects());
    if (what === "history") return scrub(await c.history({ peer: arg.peer || undefined, since: arg.since ? Number(arg.since) : undefined, conversationId: arg.conversation || undefined }, OWNER, true));
    if (what === "message") return scrub(await c.status(arg.id, OWNER, true));
    return scrub(await c.check(arg.alias, false));
  }

  async deliveries(msgId: string): Promise<string[]> {
    const c = await this.connect();
    const r = await c.status(msgId, OWNER);
    return (r.deliveries ?? []).map((d) => d.state);
  }

  async reply(corrId: string, body: string): Promise<void> {
    const c = await this.connect();
    await c.reply({ from: OWNER, corrId, body, terminal: true });
  }
}
