/**
 * The message bus: how frontdesk hands a card to a Claude Code session and hears back.
 *
 * `Bus` is the small set of things frontdesk needs from a broker. `IpcBus` is the
 * real one, built on claude-ipc's client, and it is the only place in this project
 * that knows claude-ipc exists. Frontdesk speaks as `user`, the owner's own mailbox,
 * because only mail from `user` is chased until someone answers it.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";

export const OWNER = "user";

/** Whether frontdesk can speak as the owner: it holds an owner session, has none yet, or talks to a broker from before owner sessions. */
export type OwnerState = "held" | "missing" | "unsupported";

/** The outcome of opening an owner session with the login password. */
export type Unlock = "unlocked" | "refused" | "unsupported";

/**
 * Which signed messages the claude-ipc in use can check. A follow-up or answer signs the message it is
 * about (its parent); a claude-ipc that leaves the parent out of the bytes it checks would read every such
 * signature as forged, so frontdesk sends them unsigned there. A signed answer also needs a broker reply
 * that carries the owner's card.
 */
export interface Signs {
  /** Signed follow-ups: claude-ipc checks the parent a follow-up signs. */
  followups: boolean;
  /** Signed answers: claude-ipc also takes the owner's card on a reply. */
  answers: boolean;
}

export const NO_SIGNS: Signs = { followups: false, answers: false };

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
  /** Answer something an agent asked the owner. A signed answer carries the owner's card. */
  reply(corrId: string, body: string, card?: Record<string, unknown>): Promise<void>;
  /** Take back a message the owner sent, so nobody is reminded to answer it. */
  cancel(msgId: string): Promise<void>;
  /** Which signed messages the claude-ipc in use can check. Optional; a bus without it checks none. */
  signs?(question?: string): Promise<Signs>;
  /** Find a previously attempted follow-up after its acknowledgement was lost. */
  sentFollowUp?(attempt: string): Promise<{ msgId: string; conversationId: string | null; to: string } | null>;
  /** The card id a message the owner sent carried, its conversation and kind, or null when the broker has no such message. Optional. */
  carried?(msgId: string): Promise<{ cardId: string | null; conversationId: string | null; kind: string; to: string } | null>;
  /** Whether frontdesk holds the owner's session. Optional so a stand-in bus need not have it. */
  owner?(): Promise<OwnerState>;
  /** Open frontdesk's kept owner session with the macOS login password, and keep its token. */
  unlockOwner?(password: string): Promise<Unlock>;
}

/** The parts of claude-ipc's client this file uses. Its results are loosely typed at the source. */
interface IpcClient {
  history(query: { peer: string }, asAlias: string): Promise<{ messages: { id: string; kind: string; fromAlias: string; toAlias: string; conversationId?: string; contextPtr?: { card?: { deliveryAttempt?: string } } }[] }>;
  register(alias: string, info: { sessionId: string; cwd: string; service?: boolean }): Promise<unknown>;
  send(a: Record<string, unknown>): Promise<{ msgId: string; conversationId?: string | null }>;
  check(alias: string, consume?: boolean): Promise<{ messages?: RawMessage[] }>;
  list(): Promise<{ peers?: RawPeer[] }>;
  status(msgId: string, asAlias?: string): Promise<{ deliveries?: { state: string }[]; message?: { fromAlias: string; toAlias: string; kind: string; conversationId?: string | null; contextPtr?: { card?: { id?: unknown } } | null } }>;
  reply(a: { from: string; corrId: string; body?: string; terminal?: boolean; contextPtr?: Record<string, unknown> }): Promise<unknown>;
  count(alias: string): Promise<unknown>;
  cancel(corrId: string, as?: string): Promise<unknown>;
  /** Present on a claude-ipc that knows owner sessions; absent on an older one. */
  unlockOwner?(password: string, opts: { label: string; keep: boolean }): Promise<string>;
  useOwnerToken?(token: string): void;
  readonly isOwner?: boolean;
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
    const client = new mod.Client(this.cfg.ipcSocket ?? ipcConfig.config.socketPath, undefined, this.tokens);
    // The owner token from setup lives only in frontdesk's own folder, and only in this process's memory once read.
    const kept = this.ownerTokenFile();
    if (client.useOwnerToken && existsSync(kept)) client.useOwnerToken(readFileSync(kept, "utf8").trim());
    this.client = client;
    return client;
  }

  private tokens = "";
  private checked = false;

  /** Where frontdesk keeps the owner session it opened once at setup. Readable by the owner only. */
  private ownerTokenFile(): string {
    return join(this.cfg.home, "owner-token");
  }

  /**
   * Whether frontdesk holds a working owner session. A token the broker no longer accepts (its owner
   * sessions were reset, or setup ran again elsewhere) counts as missing, so pairing opens a new one.
   */
  async owner(): Promise<OwnerState> {
    const c = await this.connect();
    if (!c.unlockOwner) return "unsupported";
    if (!c.isOwner) return "missing";
    try {
      await c.count(OWNER);
      return "held";
    } catch (e) {
      if ((e as { code?: string }).code === "unauthorized") return "missing";
      throw e;
    }
  }

  /** Probe with an empty reply body. Even a broker that ignores the card cannot deliver it. */
  async signs(question?: string): Promise<Signs> {
    const c = await this.connect();
    try {
      await c.reply({ from: OWNER, corrId: "frontdesk-signs-probe", body: "", contextPtr: { card: { verb: "probe" } } });
      throw new Error("the broker accepted an empty signing probe");
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "no_origin" || code === "unauthorized") return NO_SIGNS;
      if (code !== "wrong_verb") throw e;
    }
    // With no question in hand, the page asks whether to sign answers at all; the source says. Each answer is
    // then checked against the running broker with its real question before it goes out signed.
    let answers = question ? false : await this.clientSignsTerminal();
    if (question) {
      // A real parent reaches the verifier. Only the terminal-aware verifier rejects this field's type
      // before looking up the key. The expired probe has no usable signature on either broker.
      const card = { id: "probe", verb: "answer", parent: question, terminal: "probe",
        project: null, session: null, text: "", created: 0, expires: 0, nonce: "probe",
        sig: { key_id: "frontdesk-signs-probe", alg: "ES256", value: "" } };
      try {
        await c.reply({ from: OWNER, corrId: question, body: "", terminal: true, contextPtr: { card } });
        throw new Error("the broker accepted an empty signing probe");
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === "incomplete") answers = true;
        else if (code !== "unknown_key" && code !== "bad_signature" && code !== "unreadable") throw e;
      }
    }
    return { followups: await this.clientSignsParents(), answers };
  }

  /** Whether the claude-ipc source in use puts a follow-up's parent in the bytes it signs. */
  private async clientSignsParents(): Promise<boolean> {
    const file = join(this.cfg.ipcSrc, "ownerCard.ts");
    if (!existsSync(file)) return false;
    const mod = (await import(file)) as { cardSignedBytes?: (c: Record<string, unknown>) => string };
    try {
      return !!mod.cardSignedBytes && mod.cardSignedBytes({ id: "probe", verb: "followup", parent: "probe-parent", project: null, session: null, text: "", created: 0, expires: 0, nonce: "n" }).includes('"parent":"probe-parent"');
    } catch {
      return false;
    }
  }

  /** Whether the claude-ipc source in use signs that an answer settles its question. */
  private async clientSignsTerminal(): Promise<boolean> {
    const file = join(this.cfg.ipcSrc, "ownerCard.ts");
    if (!existsSync(file)) return false;
    const mod = (await import(file)) as { cardSignedBytes?: (c: Record<string, unknown>) => string };
    try {
      return !!mod.cardSignedBytes && mod.cardSignedBytes({ id: "probe", verb: "answer", parent: "p", terminal: true, project: null, session: null, text: "", created: 0, expires: 0, nonce: "n" }).includes('"terminal":true');
    } catch {
      return false;
    }
  }

  async carried(msgId: string): Promise<{ cardId: string | null; conversationId: string | null; kind: string; to: string } | null> {
    const c = await this.connect();
    let m;
    try {
      m = (await c.status(msgId, OWNER)).message;
    } catch (e) {
      if ((e as { code?: string }).code === "not_found") return null;
      throw e;
    }
    if (!m || m.fromAlias !== OWNER) return null;
    const id = m.contextPtr?.card?.id;
    return { cardId: typeof id === "string" ? id : null, conversationId: m.conversationId ?? null, kind: m.kind, to: m.toAlias };
  }

  async sentFollowUp(attempt: string) {
    const c = await this.connect();
    const { messages } = await c.history({ peer: OWNER }, OWNER);
    const m = messages.find(m => m.fromAlias === OWNER && m.kind === "query" && m.contextPtr?.card?.deliveryAttempt === attempt);
    return m ? { msgId: m.id, conversationId: m.conversationId ?? null, to: m.toAlias } : null;
  }

  /**
   * Open frontdesk's owner session with the login password. The broker checks the password and
   * hands back a token that does not expire; it is written to frontdesk's folder with owner-only
   * permissions, never to claude-ipc's shared tokens folder. The password is not kept anywhere.
   */
  async unlockOwner(password: string): Promise<Unlock> {
    const c = await this.connect();
    if (!c.unlockOwner) return "unsupported";
    let token: string;
    try {
      token = await c.unlockOwner(password, { label: "frontdesk", keep: true });
    } catch (e) {
      if ((e as { code?: string }).code === "unauthorized") return "refused";
      throw e;
    }
    mkdirSync(this.cfg.home, { recursive: true, mode: 0o700 });
    const file = this.ownerTokenFile();
    writeFileSync(file, `${token}\n`, { mode: 0o600 });
    // A file left from an earlier setup keeps its old permissions through a write, so they are set again.
    chmodSync(file, 0o600);
    this.checked = false;
    return "unlocked";
  }

  /**
   * Make sure frontdesk can speak as the owner.
   *
   * On a claude-ipc with owner sessions, frontdesk's kept owner token claims the `user` mailbox
   * as a service on every start; without that token nothing can be sent as the owner, and the
   * error says how to open one. On an older claude-ipc the mailbox is claimed only when nobody
   * has claimed it on this machine yet; where its token file exists it is left as it is.
   */
  async ready(): Promise<void> {
    if (this.checked) return;
    const c = await this.connect();
    if (c.unlockOwner) {
      if (!c.isOwner) throw new Error("frontdesk holds no owner session yet: pair this desk in Settings, Signing, with the macOS login password");
      await c.register(OWNER, { sessionId: `svc:${OWNER}`, cwd: this.cfg.home, service: true });
    } else if (existsSync(join(this.tokens, encodeURIComponent(OWNER)))) {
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

  async reply(corrId: string, body: string, card?: Record<string, unknown>): Promise<void> {
    const c = await this.connect();
    await c.reply({ from: OWNER, corrId, body, terminal: true, ...(card ? { contextPtr: { card } } : {}) });
  }
}
