/**
 * The card store: every card the owner has sent, where it is, and its thread.
 *
 * A card moves through a small set of states, and only the moves listed in
 * MOVES are allowed. This module is the only writer of the database, so the
 * loop can be restarted at any point without losing track of a card.
 */

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { basename, dirname } from "node:path";

export const VERBS = ["note", "ask", "task", "steer", "side"] as const;
export type Verb = (typeof VERBS)[number];

export const STATES = [
  "draft", // being written; goes nowhere until the owner sends it
  "captured", // stored, not yet looked at by the loop
  "held", // nowhere to send it yet; `reason` says why
  "routed", // sent to the broker, not yet shown to a session
  "delivered", // a session has been shown it
  "claimed", // a session accepted it and is working
  "answered", // a final reply came back
  "closed", // the owner is done with it
  "expired", // its expiry passed before anyone took it
] as const;
export type State = (typeof STATES)[number];

/** Why a held card is waiting. The dashboard turns these into plain words. */
export type HoldReason = "no-target" | "no-live-session" | "session-gone" | "broker-down";

const MOVES: Record<State, readonly State[]> = {
  draft: ["captured", "closed"],
  captured: ["held", "routed", "closed", "expired", "draft"],
  held: ["routed", "held", "closed", "expired", "draft"],
  routed: ["delivered", "claimed", "answered", "held", "closed", "expired"],
  delivered: ["claimed", "answered", "held", "routed", "closed"],
  claimed: ["answered", "held", "routed", "closed"],
  answered: ["routed", "claimed", "closed"],
  closed: [],
  expired: ["closed"],
};

export interface Signature {
  key_id: string;
  alg: "ES256";
  value: string;
}

export interface Card {
  id: string;
  verb: Verb;
  text: string;
  project: string | null;
  session: string | null;
  state: State;
  reason: HoldReason | null;
  routedTo: string | null;
  conversationId: string | null;
  created: number;
  updated: number;
  /** Goes up by one on every change to the card or its thread, so a screen can tell the card it drew is still current. */
  version: number;
  expires: number | null;
  nonce: string | null;
  sig: Signature | null;
  attempts: number;
  /** The short number shown as FD-12: unique, never reused, easy to say and paste. */
  ref: number;
  /** Set when an agent has said this card cannot move until the owner acts. */
  needsOwner: { why: string; by: string; since: number } | null;
  /** Who last wrote a draft's words, so a draft the owner did not write is never sent as theirs unread. */
  writtenBy: (Writer & { ts: number }) | null;
  /** Which kind of model the owner wants on it, such as opus or fable. Null on cards from before lanes existed. */
  lane: string | null;
  /**
   * The owner parked it for later. It is a draft in every other way: it goes nowhere, never expires and is
   * signed when it is sent. Sending it is how it leaves the backlog.
   */
  backlog: boolean;
  /** The message that last sent the card itself, as against a follow-up. */
  routedMsg: string | null;
  /**
   * Who the card's thread belongs to: the session or project folder the card itself was last sent to.
   * A signed follow-up is signed for this, so moving the card's filing later does not move the thread.
   * On a card sent before this was kept, it is read from where the card was sent. Null on a card never sent.
   */
  scope: { project: string | null; session: string | null } | null;
}

/**
 * Where a draft's words came from. Read from the request, not proven: the dashboard
 * page, the phone through the csync agent, or anything else that called the API, which
 * may name itself in `by`. A local process can fake the headers, so this warns honest
 * mistakes; it is not a signature.
 */
export interface Writer {
  via: "dashboard" | "phone" | "api";
  by: string | null;
}

/** A file kept by frontdesk, named by the SHA-256 of its bytes. */
export interface FileInfo {
  sha: string;
  name: string;
  type: string;
  size: number;
  ts: number;
}

/** Where the clerk would put a card the owner left unsorted. Never applied without the owner. */
export interface Hint {
  ts: number;
  project: string | null;
  why: string;
  /** Which model answered, at what effort, and what the call cost in US dollars. Null until it has answered. */
  model: string | null;
  effort: string | null;
  costUsd: number | null;
}

export type EntryKind ="sent" | "reply" | "progress" | "notice";

/** One line of a card's thread: something the owner sent, or something that came back. */
export interface Entry {
  cardId: string;
  msgId: string;
  kind: EntryKind;
  from: string;
  body: string;
  ts: number;
}

/** Mail an agent sent to the owner that is not a reply to any card. */
export interface Inbound {
  msgId: string;
  from: string;
  kind: "inform" | "query" | "request";
  body: string;
  ts: number;
  answered: boolean;
}

export interface NewCard {
  id: string;
  verb: Verb;
  text: string;
  project?: string | null;
  session?: string | null;
  created?: number;
  expires?: number | null;
  nonce?: string | null;
  sig?: Signature | null;
  /** Keep it as a draft instead of sending it. */
  draft?: boolean;
  /** Keep it in the backlog instead of sending it. */
  backlog?: boolean;
  /** Who wrote it; kept only for a draft. */
  writer?: Writer;
  lane?: string | null;
}

/** One thing that happened to a card, for the "recent" view. */
export interface Happening {
  card: Card;
  kind: EntryKind | "created";
  from: string;
  body: string;
  ts: number;
  /** For a note frontdesk wrote itself: whether it filed a goal row or a gcc proposal. */
  about: "goal" | "proposal" | null;
}

export class CardError extends Error {
  constructor(
    public readonly code: "bad_move" | "not_found" | "nonce_reused" | "already_queued" | "bad_card",
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "CardError";
  }
}

interface CardRow {
  id: string;
  verb: string;
  text: string;
  project: string | null;
  session: string | null;
  state: string;
  reason: string | null;
  routed_to: string | null;
  conversation_id: string | null;
  created: number;
  updated: number;
  expires: number | null;
  nonce: string | null;
  sig: string | null;
  attempts: number;
  ref: number;
  needs_why: string | null;
  needs_by: string | null;
  needs_since: number | null;
  written_via: string | null;
  written_by: string | null;
  written_ts: number | null;
  lane: string | null;
  backlog: number | null;
  routed_msg: string | null;
  version: number | null;
  scope_project: string | null;
  scope_session: string | null;
}

function toCard(r: CardRow): Card {
  return {
    id: r.id,
    verb: r.verb as Verb,
    text: r.text,
    project: r.project,
    session: r.session,
    state: r.state as State,
    reason: r.reason as HoldReason | null,
    routedTo: r.routed_to,
    conversationId: r.conversation_id,
    created: r.created,
    updated: r.updated,
    version: r.version ?? 0,
    expires: r.expires,
    nonce: r.nonce,
    sig: r.sig ? (JSON.parse(r.sig) as Signature) : null,
    attempts: r.attempts,
    ref: r.ref,
    needsOwner: r.needs_since ? { why: r.needs_why ?? "", by: r.needs_by ?? "", since: r.needs_since } : null,
    writtenBy: r.written_ts ? { via: r.written_via as Writer["via"], by: r.written_by, ts: r.written_ts } : null,
    lane: r.lane ?? null,
    backlog: r.state === "draft" && !!r.backlog,
    routedMsg: r.routed_msg ?? null,
    scope: r.scope_project || r.scope_session ? { project: r.scope_project ?? null, session: r.scope_session ?? null } : null,
  };
}

export class CardStore {
  private db: Database;

  constructor(
    dbPath: string,
    private now: () => number = () => Math.floor(Date.now() / 1000),
  ) {
    if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new Database(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cards (
        id TEXT PRIMARY KEY, verb TEXT NOT NULL, text TEXT NOT NULL,
        project TEXT, session TEXT, state TEXT NOT NULL, reason TEXT,
        routed_to TEXT, conversation_id TEXT,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, expires INTEGER,
        nonce TEXT UNIQUE, sig TEXT, attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS entries (
        msg_id TEXT PRIMARY KEY, card_id TEXT NOT NULL, kind TEXT NOT NULL,
        from_alias TEXT NOT NULL, body TEXT NOT NULL, ts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS entries_card ON entries (card_id, ts);
      CREATE TABLE IF NOT EXISTS inbound (
        msg_id TEXT PRIMARY KEY, from_alias TEXT NOT NULL, kind TEXT NOT NULL,
        body TEXT NOT NULL, ts INTEGER NOT NULL, answered INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS hints (
        card_id TEXT PRIMARY KEY, ts INTEGER NOT NULL, project TEXT, why TEXT NOT NULL
      );
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS files (
        sha TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, ts INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS entry_files (
        msg_id TEXT NOT NULL, sha TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (msg_id, sha)
      );
      CREATE TABLE IF NOT EXISTS places (
        path TEXT PRIMARY KEY, name TEXT, created INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reads (
        mark TEXT PRIMARY KEY, ts INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reply_nonces (
        nonce TEXT PRIMARY KEY, id TEXT NOT NULL, ts INTEGER NOT NULL
      );
    `);
    const nonceCols = this.db.query("PRAGMA table_info(reply_nonces)").all() as { name: string }[];
    if (!nonceCols.some(c => c.name === "pending")) this.db.exec("ALTER TABLE reply_nonces ADD COLUMN pending TEXT");
    if (!nonceCols.some(c => c.name === "attempt")) this.db.exec("ALTER TABLE reply_nonces ADD COLUMN attempt TEXT");
    // Each card gets a short number people can say, type and paste: FD-12. Older cards are numbered by age.
    const cols = this.db.query("PRAGMA table_info(cards)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "ref")) this.db.exec("ALTER TABLE cards ADD COLUMN ref INTEGER");
    // An agent can mark a card as waiting on the owner: why, who said so, and since when.
    if (!cols.some((c) => c.name === "needs_why")) this.db.exec("ALTER TABLE cards ADD COLUMN needs_why TEXT; ALTER TABLE cards ADD COLUMN needs_by TEXT; ALTER TABLE cards ADD COLUMN needs_since INTEGER");
    if (!cols.some((c) => c.name === "written_via")) this.db.exec("ALTER TABLE cards ADD COLUMN written_via TEXT; ALTER TABLE cards ADD COLUMN written_by TEXT; ALTER TABLE cards ADD COLUMN written_ts INTEGER");
    if (!cols.some((c) => c.name === "lane")) this.db.exec("ALTER TABLE cards ADD COLUMN lane TEXT");
    if (!cols.some((c) => c.name === "backlog")) this.db.exec("ALTER TABLE cards ADD COLUMN backlog INTEGER NOT NULL DEFAULT 0");
    if (!cols.some((c) => c.name === "routed_msg")) this.db.exec("ALTER TABLE cards ADD COLUMN routed_msg TEXT");
    if (!cols.some((c) => c.name === "version")) this.db.exec("ALTER TABLE cards ADD COLUMN version INTEGER NOT NULL DEFAULT 0");
    if (!cols.some((c) => c.name === "scope_project")) this.db.exec("ALTER TABLE cards ADD COLUMN scope_project TEXT; ALTER TABLE cards ADD COLUMN scope_session TEXT");
    // The database keeps the version, so no writer can change a card or its thread without moving it.
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS card_version_card AFTER UPDATE ON cards WHEN NEW.version = OLD.version
        BEGIN UPDATE cards SET version = version + 1 WHERE id = NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS card_version_entry_add AFTER INSERT ON entries
        BEGIN UPDATE cards SET version = version + 1 WHERE id = NEW.card_id; END;
      CREATE TRIGGER IF NOT EXISTS card_version_entry_change AFTER UPDATE ON entries
        BEGIN UPDATE cards SET version = version + 1 WHERE id = NEW.card_id; END;
      CREATE TRIGGER IF NOT EXISTS card_version_entry_drop AFTER DELETE ON entries
        BEGIN UPDATE cards SET version = version + 1 WHERE id = OLD.card_id; END;
      CREATE TRIGGER IF NOT EXISTS card_version_hint_add AFTER INSERT ON hints
        BEGIN UPDATE cards SET version = version + 1 WHERE id = NEW.card_id; END;
      CREATE TRIGGER IF NOT EXISTS card_version_hint_change AFTER UPDATE ON hints
        BEGIN UPDATE cards SET version = version + 1 WHERE id = NEW.card_id; END;
    `);
    const hintCols = this.db.query("PRAGMA table_info(hints)").all() as { name: string }[];
    // Each column is added on its own, so a restart partway through still ends with all three.
    for (const [name, type] of [["model", "TEXT"], ["effort", "TEXT"], ["cost_usd", "REAL"]]) {
      if (!hintCols.some((c) => c.name === name)) this.db.exec(`ALTER TABLE hints ADD COLUMN ${name} ${type}`);
    }
    const unnumbered = this.db.query("SELECT id FROM cards WHERE ref IS NULL ORDER BY created, id").all() as { id: string }[];
    for (const row of unnumbered) this.db.query("UPDATE cards SET ref = (SELECT COALESCE(MAX(ref), 0) + 1 FROM cards) WHERE id = ?").run(row.id);
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS cards_ref ON cards (ref)");
  }

  /** Remember a stored file by the hash of its bytes. The same bytes are one file, whatever they were called. */
  addFile(f: FileInfo): void {
    this.db.query("INSERT OR IGNORE INTO files (sha, name, type, size, ts) VALUES (?, ?, ?, ?, ?)").run(f.sha, f.name, f.type, f.size, f.ts);
  }

  file(sha: string): FileInfo | null {
    return (this.db.query("SELECT sha, name, type, size, ts FROM files WHERE sha = ?").get(sha) as FileInfo | null) ?? null;
  }

  /** Note that a message on a thread came with this file. */
  attach(msgId: string, sha: string, name: string): void {
    this.db.query("INSERT OR IGNORE INTO entry_files (msg_id, sha, name) VALUES (?, ?, ?)").run(msgId, sha, name);
  }

  /** The files that came with each message of a card's thread, by message id. */
  attachments(cardId: string): Record<string, { sha: string; name: string; type: string; size: number }[]> {
    const rows = this.db
      .query(
        `SELECT ef.msg_id AS msg, ef.sha AS sha, ef.name AS name, f.type AS type, f.size AS size
           FROM entry_files ef JOIN files f ON f.sha = ef.sha JOIN entries e ON e.msg_id = ef.msg_id
          WHERE e.card_id = ? ORDER BY ef.rowid`,
      )
      .all(cardId) as { msg: string; sha: string; name: string; type: string; size: number }[];
    const out: Record<string, { sha: string; name: string; type: string; size: number }[]> = {};
    for (const r of rows) (out[r.msg] ??= []).push({ sha: r.sha, name: r.name, type: r.type, size: r.size });
    return out;
  }

  /**
   * Mark a card as waiting on the owner, or pass null to clear the mark. A closed card cannot be marked.
   * Restating the reason on a card already marked keeps the time the wait began.
   */
  setNeedsOwner(id: string, mark: { why: string; by: string } | null): Card {
    const card = this.get(id);
    if (mark && (card.state === "closed" || card.state === "expired" || card.state === "draft")) throw new CardError("bad_move", `cannot mark card ${id} as needing you: it is ${card.state}`);
    const since = mark ? (card.needsOwner?.since ?? this.now()) : null;
    this.db.query("UPDATE cards SET needs_why = ?, needs_by = ?, needs_since = ?, updated = ? WHERE id = ?").run(mark?.why ?? null, mark?.by ?? null, since, mark || card.needsOwner ? this.now() : card.updated, id);
    return this.get(id);
  }

  /** The card with this short number, or null. */
  byRef(ref: number): Card | null {
    const r = this.db.query("SELECT * FROM cards WHERE ref = ?").get(ref) as CardRow | null;
    return r ? toCard(r) : null;
  }

  /**
   * Cards whose own words, or any message on their thread, contain the given text.
   * Newest first. The match is plain text, with no wildcards of the caller's.
   */
  search(text: string, limit = 50): Card[] {
    const like = `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const rows = this.db
      .query(
        `SELECT * FROM cards WHERE text LIKE ?1 ESCAPE '\\'
            OR id IN (SELECT card_id FROM entries WHERE body LIKE ?1 ESCAPE '\\')
         ORDER BY updated DESC, id LIMIT ?2`,
      )
      .all(like, limit) as CardRow[];
    return rows.map(toCard);
  }

  /** Every card whose words or thread name the given card by its short number. */
  mentioning(ref: number): Card[] {
    const named = new RegExp(`\\bFD-${ref}\\b`, "i");
    return this.search(`FD-${ref}`, 200).filter((c) => c.ref !== ref && (named.test(c.text) || this.thread(c.id).some((e) => named.test(e.body))));
  }

  /**
   * Record that the clerk looked at a card, and what place it would put it in.
   * One row per card, so a card is only ever looked at once. Returns false if it already was.
   */
  addHint(cardId: string, ts: number, project: string | null, why: string): boolean {
    return this.db.query("INSERT OR IGNORE INTO hints (card_id, ts, project, why) VALUES (?, ?, ?, ?)").run(cardId, ts, project, why).changes > 0;
  }

  setHint(cardId: string, project: string | null, why: string, run?: { model: string; effort: string; costUsd: number | null }): void {
    this.db.query("UPDATE hints SET project = ?, why = ?, model = ?, effort = ?, cost_usd = ? WHERE card_id = ?").run(project, why, run?.model ?? null, run?.effort ?? null, run?.costUsd ?? null, cardId);
  }

  hints(): Map<string, Hint> {
    const rows = this.db.query("SELECT card_id, ts, project, why, model, effort, cost_usd FROM hints").all() as { card_id: string; ts: number; project: string | null; why: string; model: string | null; effort: string | null; cost_usd: number | null }[];
    return new Map(rows.map((r) => [r.card_id, { ts: r.ts, project: r.project, why: r.why, model: r.model, effort: r.effort, costUsd: r.cost_usd }]));
  }

  /** What the clerk has spent since a moment, in US dollars, counting only calls that said what they cost. */
  clerkSpentSince(ts: number): number {
    const r = this.db.query("SELECT COALESCE(SUM(cost_usd), 0) AS spent FROM hints WHERE ts >= ?").get(ts) as { spent: number };
    return r.spent;
  }

  close(): void {
    this.db.close();
  }

  /**
   * Store a new card, or hand back the existing one when the id was seen before.
   *
   * A phone on a bad connection will post the same card twice; the second post
   * must not create a second message to an agent.
   */
  add(c: NewCard): { card: Card; created: boolean } {
    const project = c.project;
    const marker = "Queued for a later session by ";
    if (c.draft && project && c.text.includes(marker)) {
      // Older CLI versions identify queued work by its text. Keep their open cards in the same check.
      return this.db.transaction(() => {
        const existing = this.find(c.id);
        if (existing) return { card: existing, created: false };
        const rows = this.db.query("SELECT ref, text FROM cards WHERE project = ? AND state NOT IN ('closed', 'expired') AND instr(text, ?) > 0")
          .all(project, marker) as { ref: number; text: string }[];
        // Lower then upper folds sharp S and final sigma. Dotless i stays distinct in the CLI's casefold.
        const goal = (text: string) => text.split("\n", 1)[0]!.trim().replace(/\s+/gu, " ")
          .split("ı").map(part => part.toLowerCase().toUpperCase()).join("ı");
        const wanted = goal(c.text);
        const other = rows.find(row => goal(row.text) === wanted);
        if (other) throw new CardError("already_queued", `that goal is already queued for ${basename(project) || "/"} as FD-${other.ref}. Nothing was saved.`);
        return this.insertCard(c);
      }).immediate();
    }
    return this.insertCard(c);
  }

  private insertCard(c: NewCard): { card: Card; created: boolean } {
    const existing = this.find(c.id);
    if (existing) return { card: existing, created: false };
    if (c.nonce) this.nonceFree(c.nonce);
    const t = this.now();
    const unsent = c.draft || c.backlog;
    const w = unsent && c.writer ? c.writer : null;
    this.db
      .query(
        `INSERT INTO cards (id, verb, text, project, session, state, created, updated, expires, nonce, sig, written_via, written_by, written_ts, lane, backlog, ref)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(ref), 0) + 1 FROM cards))`,
      )
      .run(
        c.id,
        c.verb,
        c.text,
        c.project ?? null,
        c.session ?? null,
        unsent ? "draft" : "captured",
        c.created ?? t,
        t,
        c.expires ?? null,
        c.nonce ?? null,
        c.sig ? JSON.stringify(c.sig) : null,
        w?.via ?? null,
        w?.by ?? null,
        w ? t : null,
        c.lane ?? null,
        c.backlog ? 1 : 0,
      );
    this.touchNamed(c.text, c.id);
    return { card: this.get(c.id), created: true };
  }

  /** Refuse a nonce any signed card, follow-up or answer has used, so a signed message cannot be replayed through the desk. */
  nonceFree(nonce: string): void {
    const clash = (this.db.query("SELECT id FROM cards WHERE nonce = ?").get(nonce) ?? this.db.query("SELECT id FROM reply_nonces WHERE nonce = ?").get(nonce)) as { id: string } | null;
    if (clash) throw new CardError("nonce_reused", `nonce already used by ${clash.id}`);
  }

  /** Spend the nonce of a signed follow-up or answer. Refused when anything signed has used it before. */
  useNonce(nonce: string, id: string): void {
    this.nonceFree(nonce);
    this.db.query("INSERT INTO reply_nonces (nonce, id, ts) VALUES (?, ?, ?)").run(nonce, id, this.now());
  }

  /** Reserve a follow-up nonce before delivery. Only the same signed intent may resume it. */
  beginFollowUp(nonce: string, id: string, intent: string): { attempt: string; retry: boolean } {
    const row = this.db.query("SELECT pending, attempt FROM reply_nonces WHERE nonce = ?").get(nonce) as { pending: string | null; attempt: string } | null;
    if (row?.pending === intent) return { attempt: row.attempt, retry: true };
    this.nonceFree(nonce);
    const attempt = crypto.randomUUID();
    this.db.query("INSERT INTO reply_nonces (nonce, id, ts, pending, attempt) VALUES (?, ?, ?, ?, ?)").run(nonce, id, this.now(), intent, attempt);
    return { attempt, retry: false };
  }

  finishFollowUp(nonce: string): void {
    this.db.query("UPDATE reply_nonces SET pending = NULL, attempt = NULL WHERE nonce = ?").run(nonce);
  }

  keepScope(id: string, to: string): void {
    const project = to.startsWith("proj:") ? to.slice(5) : null;
    this.db.query("UPDATE cards SET scope_project = ?, scope_session = ? WHERE id = ? AND scope_project IS NULL AND scope_session IS NULL")
      .run(project, project ? null : to, id);
  }

  /**
   * Give a card a fresh signature over its words and place as they are now, or take its signature
   * away. A card whose signed fields changed without a new signature keeps none: an old signature
   * over other words would only read as a forgery to the agent.
   */
  resign(id: string, signed: { expires: number; nonce: string; sig: Signature } | null): Card {
    const card = this.get(id);
    if (signed && signed.nonce !== card.nonce) {
      this.nonceFree(signed.nonce);
      // The nonce being replaced stays spent: nothing signed may use it again.
      if (card.nonce) this.db.query("INSERT OR IGNORE INTO reply_nonces (nonce, id, ts) VALUES (?, ?, ?)").run(card.nonce, card.id, this.now());
    }
    this.db
      .query("UPDATE cards SET expires = ?, nonce = ?, sig = ?, updated = ? WHERE id = ?")
      .run(signed ? signed.expires : card.expires, signed ? signed.nonce : card.nonce, signed ? JSON.stringify(signed.sig) : null, this.now(), id);
    return this.get(id);
  }

  find(id: string): Card | null {
    const r = this.db.query("SELECT * FROM cards WHERE id = ?").get(id) as CardRow | null;
    return r ? toCard(r) : null;
  }

  get(id: string): Card {
    const c = this.find(id);
    if (!c) throw new CardError("not_found", `no card ${id}`);
    return c;
  }

  list(filter: { state?: State; project?: string; open?: boolean } = {}): Card[] {
    const where: string[] = [];
    const args: string[] = [];
    if (filter.state) {
      where.push("state = ?");
      args.push(filter.state);
    }
    if (filter.project) {
      where.push("project = ?");
      args.push(filter.project);
    }
    if (filter.open) where.push("state NOT IN ('closed', 'expired')");
    const sql = `SELECT * FROM cards ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated DESC, id`;
    return (this.db.query(sql).all(...args) as CardRow[]).map(toCard);
  }

  /**
   * Put a card in the backlog, where it waits until the owner sends it. Only a card no agent holds can go there.
   * A signature covers one send by a set time, so a parked card drops its own and is signed again when it goes.
   */
  park(id: string): Card {
    const card = this.get(id);
    if (card.state !== "draft") {
      if (card.sig) this.resign(id, null);
      this.move(id, "draft");
    }
    this.db.query("UPDATE cards SET backlog = 1, expires = NULL, updated = ? WHERE id = ?").run(this.now(), id);
    return this.get(id);
  }

  /** Move a card to a new state, refusing any move the state machine does not list. */
  move(id: string, to: State, patch: { reason?: HoldReason | null; routedTo?: string | null; conversationId?: string | null; attempt?: boolean; sentMsg?: string } = {}): Card {
    const card = this.get(id);
    if (!MOVES[card.state].includes(to)) {
      throw new CardError("bad_move", `card ${id} cannot go from ${card.state} to ${to}`);
    }
    this.db
      .query(
        `UPDATE cards SET state = ?, reason = ?, routed_to = ?, conversation_id = ?, attempts = attempts + ?, updated = ?
         WHERE id = ?`,
      )
      .run(
        to,
        to === "held" ? (patch.reason ?? card.reason) : null,
        patch.routedTo === undefined ? card.routedTo : patch.routedTo,
        patch.conversationId === undefined ? card.conversationId : patch.conversationId,
        patch.attempt ? 1 : 0,
        this.now(),
        id,
      );
    if (patch.sentMsg) {
      // The card itself went out: its thread now belongs to where it went.
      const to = patch.routedTo ?? card.routedTo ?? "";
      const scope: [string | null, string | null] = to.startsWith("proj:") ? [to.slice("proj:".length), null] : [null, to || null];
      this.db.query("UPDATE cards SET routed_msg = ?, scope_project = ?, scope_session = ? WHERE id = ?").run(patch.sentMsg, scope[0], scope[1], id);
    }
    return this.get(id);
  }

  /**
   * Give a card that has not gone anywhere yet a new project or session.
   *
   * Only a waiting card can be re-aimed: once an agent has it, changing where it
   * points would leave the thread disagreeing with the card.
   */
  /** Remember the broker's conversation for a card that has none yet, so later messages join it. */
  keepConversation(id: string, conversationId: string | null): void {
    if (conversationId) this.db.query("UPDATE cards SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL").run(conversationId, id);
  }

  retarget(id: string, to: { project?: string | null; session?: string | null }): Card {
    const card = this.get(id);
    if (card.state !== "captured" && card.state !== "held") {
      throw new CardError("bad_move", `card ${id} is already ${card.state} and cannot be re-aimed`);
    }
    this.db
      .query("UPDATE cards SET project = ?, session = ?, updated = ? WHERE id = ?")
      .run(to.project === undefined ? card.project : to.project, to.session === undefined ? card.session : to.session, this.now(), id);
    return this.get(id);
  }

  /** The places the owner has named, whether or not any agent works there yet. */
  places(): { path: string; name: string | null }[] {
    return this.db.query("SELECT path, name FROM places ORDER BY path").all() as { path: string; name: string | null }[];
  }

  /** Remember a place, or rename one. A null name keeps the folder's own name. */
  namePlace(path: string, name: string | null): void {
    this.db.query("INSERT INTO places (path, name, created) VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET name = excluded.name").run(path, name, this.now());
  }

  /**
   * File a card under another place.
   *
   * A card that has not gone out yet is re-aimed, so it goes to the new place. A card
   * already with an agent only changes where it is filed: the agent keeps it, and the
   * thread stays true.
   */
  refile(id: string, project: string | null): Card {
    const card = this.get(id);
    if (card.state === "captured" || card.state === "held" || card.state === "draft") return card.state === "draft" ? this.relabel(id, project) : this.retarget(id, { project, session: null });
    return this.relabel(id, project);
  }

  private relabel(id: string, project: string | null): Card {
    this.db.query("UPDATE cards SET project = ?, updated = ? WHERE id = ?").run(project, this.now(), id);
    return this.get(id);
  }

  /**
   * Fold one place into another: every card filed under `from` moves to `into`, and `from`
   * is forgotten. Returns how many cards moved. Cards not yet sent go to the new place.
   */
  mergePlaces(from: string, into: string): number {
    // Counted first: the version triggers add their own writes to the update's change count.
    const moved = (this.db.query("SELECT COUNT(*) AS n FROM cards WHERE project = ?").get(from) as { n: number }).n;
    // A waiting signed card was signed for the place it leaves. It goes to the new place as an ordinary unsigned card,
    // as it did before signing, rather than carry a signature over another place that its agent would read as forged.
    const signed = this.db.query("SELECT id FROM cards WHERE project = ? AND sig IS NOT NULL AND state IN ('captured', 'held')").all(from) as { id: string }[];
    this.db.query("UPDATE cards SET project = ?, updated = ? WHERE project = ?").run(into, this.now(), from);
    for (const { id } of signed) {
      this.resign(id, null);
      this.addEntry({ cardId: id, msgId: `unsigned:${id}:${crypto.randomUUID()}`, kind: "notice", from: "frontdesk", body: `Unsigned · place merged into ${into}`, ts: this.now() });
    }
    this.db.query("UPDATE hints SET project = ? WHERE project = ?").run(into, from);
    const named = this.db.query("SELECT name FROM places WHERE path = ?").get(from) as { name: string | null } | null;
    if (named && !this.db.query("SELECT 1 FROM places WHERE path = ?").get(into)) this.namePlace(into, null);
    this.db.query("DELETE FROM places WHERE path = ?").run(from);
    return moved;
  }

  /**
   * Change the words, kind or place of a card that no agent has been sent yet.
   *
   * A draft can always be edited. So can a card that is still waiting to go out
   * for the first time. Once a card has been sent, its words are what the agent
   * read, and changing them here would make the thread untrue.
   */
  edit(id: string, to: { text?: string; verb?: Verb; project?: string | null; session?: string | null; lane?: string }, writer?: Writer): Card {
    const card = this.get(id);
    const unsent = card.state === "draft" || ((card.state === "captured" || card.state === "held") && card.attempts === 0);
    if (!unsent) throw new CardError("bad_move", `card ${id} has already gone out and cannot be edited`);
    // Whoever changes a draft's words last is who wrote what will be sent.
    if (card.state === "draft" && writer && to.text !== undefined && to.text !== card.text) {
      this.db.query("UPDATE cards SET written_via = ?, written_by = ?, written_ts = ? WHERE id = ?").run(writer.via, writer.by, this.now(), id);
    }
    this.db
      .query("UPDATE cards SET text = ?, verb = ?, project = ?, session = ?, lane = ?, updated = ? WHERE id = ?")
      .run(
        to.text ?? card.text,
        to.verb ?? card.verb,
        to.project === undefined ? card.project : to.project,
        to.session === undefined ? card.session : to.session,
        to.lane ?? card.lane,
        this.now(),
        id,
      );
    // Both the old and new words count: a reference removed changes that card's links as much as one added.
    this.touchNamed(card.text + "\n" + (to.text ?? ""), id);
    return this.get(id);
  }

  /** The agent's newest reply on a card, or null when it has not replied. */
  newestReply(id: string): { msg_id: string } | null {
    return this.db.query("SELECT msg_id FROM entries WHERE card_id = ? AND kind = 'reply' ORDER BY ts DESC, rowid DESC LIMIT 1").get(id) as { msg_id: string } | null;
  }

  /**
   * The owner says the agent's last reply was only a receipt ("on it"), not the answer.
   *
   * That reply is kept in the thread as progress, and the card goes back to being with the
   * agent, so the next real reply answers it.
   */
  notAnswer(id: string, seen: string): Card {
    const card = this.get(id);
    if (card.state !== "answered") throw new CardError("bad_move", `card ${id} is ${card.state}, not answered`);
    const last = this.newestReply(id);
    // Only the reply the owner was looking at is set aside; a newer one may be the real answer.
    if (!last || last.msg_id !== seen) throw new CardError("bad_move", `card ${id} has a newer reply than the one you read`);
    this.db.transaction(() => {
      this.db.query("UPDATE entries SET kind = 'progress' WHERE msg_id = ?").run(last.msg_id);
      this.move(id, "claimed");
    })();
    return this.get(id);
  }

  /** The latest things that happened across all cards, newest first. */
  recent(limit = 60): Happening[] {
    const rows = this.db
      .query(
        `SELECT card_id, kind, from_alias, body, ts, msg_id FROM entries
         UNION ALL SELECT id, 'created', 'user', text, created, NULL FROM cards
         ORDER BY ts DESC LIMIT ?`,
      )
      .all(limit) as { card_id: string; kind: string; from_alias: string; body: string; ts: number; msg_id: string | null }[];
    // Frontdesk names its own notes by what they record: goal-<card> for a goal row, proposal:<id>:<time> for a filed proposal.
    const about = (r: { kind: string; from_alias: string; msg_id: string | null }): Happening["about"] =>
      r.kind !== "notice" || r.from_alias !== "frontdesk" || !r.msg_id ? null : r.msg_id.startsWith("goal-") ? "goal" : r.msg_id.startsWith("proposal:") ? "proposal" : null;
    return rows.flatMap((r) => {
      const card = this.find(r.card_id);
      return card ? [{ card, kind: r.kind as Happening["kind"], from: r.from_alias, body: r.body, ts: r.ts, about: about(r) }] : [];
    });
  }

  /** Add a thread line. Returns false when that message was already recorded. */
  addEntry(e: Entry): boolean {
    const r = this.db
      .query("INSERT OR IGNORE INTO entries (msg_id, card_id, kind, from_alias, body, ts) VALUES (?, ?, ?, ?, ?, ?)")
      .run(e.msgId, e.cardId, e.kind, e.from, e.body, e.ts);
    if (r.changes > 0) this.touchNamed(e.body, e.cardId);
    return r.changes > 0;
  }

  /** Words that name other cards (FD-12) change those cards' Linked cards, so their versions move too. */
  private touchNamed(words: string, self: string): void {
    const refs = [...new Set([...words.matchAll(/\bFD-(\d{1,9})\b/gi)].map((m) => Number(m[1])))];
    if (!refs.length) return;
    this.db.query(`UPDATE cards SET version = version + 1 WHERE id != ? AND ref IN (${refs.map(() => "?").join(", ")})`).run(self, ...refs);
  }

  thread(cardId: string): Entry[] {
    const rows = this.db
      .query("SELECT msg_id, card_id, kind, from_alias, body, ts FROM entries WHERE card_id = ? ORDER BY ts, rowid")
      .all(cardId) as { msg_id: string; card_id: string; kind: string; from_alias: string; body: string; ts: number }[];
    return rows.map((r) => ({ cardId: r.card_id, msgId: r.msg_id, kind: r.kind as EntryKind, from: r.from_alias, body: r.body, ts: r.ts }));
  }

  /** Which card a broker message belongs to, if any. */
  cardOfMessage(msgId: string): string | null {
    const r = this.db.query("SELECT card_id FROM entries WHERE msg_id = ?").get(msgId) as { card_id: string } | null;
    return r?.card_id ?? null;
  }

  addInbound(i: Omit<Inbound, "answered">): boolean {
    const r = this.db
      .query("INSERT OR IGNORE INTO inbound (msg_id, from_alias, kind, body, ts) VALUES (?, ?, ?, ?, ?)")
      .run(i.msgId, i.from, i.kind, i.body, i.ts);
    return r.changes > 0;
  }

  inbound(onlyOpen = true): Inbound[] {
    const rows = this.db
      .query(`SELECT * FROM inbound ${onlyOpen ? "WHERE answered = 0" : ""} ORDER BY ts DESC`)
      .all() as { msg_id: string; from_alias: string; kind: string; body: string; ts: number; answered: number }[];
    return rows.map((r) => ({ msgId: r.msg_id, from: r.from_alias, kind: r.kind as Inbound["kind"], body: r.body, ts: r.ts, answered: r.answered === 1 }));
  }

  findInbound(msgId: string): Inbound | null {
    return this.inbound(false).find((i) => i.msgId === msgId) ?? null;
  }

  /** Mark as dealt with every open question that is no longer in the owner's mailbox. */
  settleInbound(stillInBox: string[]): void {
    const keep = new Set(stillInBox);
    for (const i of this.inbound(true)) {
      if (!keep.has(i.msgId)) this.db.query("UPDATE inbound SET answered = 1 WHERE msg_id = ?").run(i.msgId);
    }
  }

  /**
   * What the owner has read, on any device: one mark per answer or question they opened.
   * A mark names the card and its newest reply, so a newer reply is unread again.
   */
  reads(): string[] {
    return (this.db.query("SELECT mark FROM reads ORDER BY ts, mark").all() as { mark: string }[]).map((r) => r.mark);
  }

  markRead(marks: string[]): void {
    const add = this.db.query("INSERT OR IGNORE INTO reads (mark, ts) VALUES (?, ?)");
    this.db.transaction(() => {
      for (const m of marks) add.run(m, this.now());
    })();
  }

  markInboundAnswered(msgId: string): void {
    const r = this.db.query("UPDATE inbound SET answered = 1 WHERE msg_id = ?").run(msgId);
    if (r.changes === 0) throw new CardError("not_found", `no inbound message ${msgId}`);
  }
}
