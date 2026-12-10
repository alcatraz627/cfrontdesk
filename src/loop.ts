/**
 * The loop: the part of frontdesk that moves cards along without anyone watching.
 *
 * Each pass retires cards that ran out of time, reads the owner's mailbox for
 * replies, sends cards that now have somewhere to go, and checks whether sent
 * cards were seen or lost. All state is in the card store, so stopping and
 * starting the loop is safe. No model is involved anywhere in this file.
 */

import { basename } from "node:path";
import { canonical } from "./sign.ts";
import type { Clerk } from "./clerk.ts";
import { filesTrailer, type Files } from "./files.ts";
import type { GoalLink } from "./goals.ts";
import type { Bus, Peer } from "./ipc.ts";
import { CardError, type Card, type CardStore, type HoldReason, type Inbound, type Signature, type Verb } from "./cards.ts";

const KIND: Record<Verb, "inform" | "query" | "request"> = {
  note: "inform",
  ask: "query",
  task: "request",
  steer: "request",
  side: "request",
};

/** A card that keeps bouncing is left held for the owner instead of being sent again. */
export const MAX_ATTEMPTS = 4;

export function projectAddress(dir: string): string {
  return `proj:${dir}`;
}

/** True when a session's working folder is the project folder or sits inside it. */
export function within(cwd: string, project: string): boolean {
  return cwd === project || cwd.startsWith(project.endsWith("/") ? project : `${project}/`);
}

/** Where a card should go right now, or why it has to wait. */
export function target(card: Card, peers: Peer[]): { to: string } | { hold: HoldReason } {
  if (card.session) {
    const p = peers.find((x) => x.alias === card.session);
    if (p?.live) return { to: p.alias };
  }
  if (card.project) {
    const project = card.project;
    if (peers.some((p) => p.live && within(p.cwd, project))) return { to: projectAddress(project) };
    return { hold: card.session ? "session-gone" : "no-live-session" };
  }
  return { hold: card.session ? "session-gone" : "no-target" };
}

export function cardBody(card: Card): string {
  const where = card.project ? ` for ${basename(card.project)}` : "";
  // The lane, the receipt rule and the side-task note are shown by claude-ipc from the card's fields, for signed and unsigned cards alike.
  return `Owner card ${card.id} (${card.verb})${where}\n\n${card.text}`;
}

/**
 * Who a signed follow-up on a card is for: the session or project folder the card itself was sent to
 * (`card.scope`, which for a card sent before it was kept is read from the address it went to). It never
 * follows the card's filing, so a card filed elsewhere since keeps its thread where it was delivered, and the
 * page signs the same scope the desk checks. A card never sent has no thread and gets none.
 */
export function replyScope(card: Pick<Card, "scope">): { project: string | null; session: string | null } {
  return card.scope ?? { project: null, session: null };
}

/** A follow-up or answer the owner signed on a paired page: its own id, times, nonce and signature. */
export interface SignedReply {
  id: string;
  created: number;
  expires: number;
  nonce: string;
  sig: Signature;
}

function stamp(card: Card): Record<string, unknown> {
  const base = { id: card.id, verb: card.verb, lane: card.lane, created: card.created, expires: card.expires, nonce: card.nonce, sig: card.sig };
  // A signed card carries everything its signature covers, so the receiving side can check it again.
  // A follow-up is typed later and is not signed, so it goes out with the signature left off.
  return card.sig ? { ...base, project: card.project, session: card.session, text: card.text } : base;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export class Loop {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  /** The last failure to reach the broker, shown on the health endpoint. */
  brokerError: string | null = null;
  /** The last thing that went wrong with a single card, kept for the log. */
  lastError: string | null = null;
  /** When the owner's mailbox was last read without error (ms since epoch), so the question list is known to be current. */
  mailReadAt: number | null = null;
  /** Cards being handed to the broker right now. Their words and lane are what the agent is about to read, so they cannot change. */
  readonly sending = new Set<string>();

  constructor(
    private store: CardStore,
    private bus: Bus,
    private now: () => number = () => Math.floor(Date.now() / 1000),
    private helpers: { clerk?: Clerk; goals?: GoalLink; files?: Files } = {},
  ) {}

  /** The clerk's current look at an unsorted card, if one is running. Tests wait on it. */
  clerking: Promise<void> = Promise.resolve();

  start(everyMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), everyMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Run one pass. Calls that arrive while a pass is running wait for that pass.
   * This never rejects: a broker hiccup is recorded and the next pass tries again.
   */
  tick(): Promise<void> {
    if (!this.running) {
      this.running = this.pass()
        .catch((e: unknown) => {
          this.lastError = message(e);
        })
        .finally(() => {
          this.running = null;
        });
    }
    return this.running;
  }

  private async pass(): Promise<void> {
    this.expire();
    let peers: Peer[];
    try {
      await this.bus.ready();
      peers = await this.bus.peers();
      // Replies are read before anything is sent, so a card answered a moment ago is never sent again.
      await this.readMail(peers);
      this.brokerError = null;
    } catch (e) {
      this.brokerError = message(e);
      for (const c of this.store.list({ state: "captured" })) this.store.move(c.id, "held", { reason: "broker-down" });
      return;
    }
    await this.route(peers);
    await this.follow(peers);
    if (this.helpers.clerk) {
      const all = this.store.list();
      const places = [...new Set([...all.map((c) => c.project), ...peers.filter((p) => p.live).map((p) => p.cwd)].filter((p): p is string => !!p))].sort();
      // Not awaited: a slow model call must never hold up cards.
      const clerk = this.helpers.clerk;
      this.clerking = this.clerking.then(() => clerk.consider(places)).catch((e: unknown) => {
        this.lastError = `clerk: ${message(e)}`;
      });
    }
  }

  /** Tells the agent where on disk the files named in these words are. Empty when none are named. */
  private trailer(text: string): string {
    return this.helpers.files ? filesTrailer(text, this.helpers.files.dir) : "";
  }

  /** An agent took a task card, so the work is filed on the project's goal. Done once per card. */
  private linkGoal(card: Card, peers: Peer[]): void {
    const goals = this.helpers.goals;
    const marker = `goal-${card.id}`;
    // A card sent to one session belongs to the folder that session works in.
    const project = card.project ?? peers.find((p) => p.alias === card.routedTo)?.cwd;
    if (!goals || card.verb !== "task" || !project || this.store.thread(card.id).some((e) => e.msgId === marker)) return;
    const goal = goals.fileRow(project, card.id, card.text);
    if (goal) this.store.addEntry({ cardId: card.id, msgId: marker, kind: "notice", from: "frontdesk", body: `Filed as a row on goal ${goal}.`, ts: this.now() });
  }

  /** Do one card's step, and never let its failure stop the cards after it. */
  private async each(cards: Card[], step: (card: Card) => Promise<void> | void): Promise<void> {
    for (const card of cards) {
      try {
        await step(card);
      } catch (e) {
        this.lastError = `card ${card.id}: ${message(e)}`;
      }
    }
  }

  private expire(): void {
    const t = this.now();
    for (const state of ["captured", "held"] as const) {
      for (const c of this.store.list({ state })) {
        if (c.expires !== null && c.expires <= t) this.store.move(c.id, "expired");
      }
    }
  }

  private async route(peers: Peer[]): Promise<void> {
    const waiting = [...this.store.list({ state: "captured" }), ...this.store.list({ state: "held" })].sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
    await this.each(waiting, async (listed) => {
      // Read again now, not when the list was made: an edit or move made while an earlier card went out
      // decides both where this card goes and what it says. Nothing awaits between here and the send lock.
      const card = this.store.get(listed.id);
      if (card.state !== "captured" && card.state !== "held") return;
      const t = target(card, peers);
      if ("hold" in t) {
        if (card.state !== "held" || card.reason !== t.hold) this.store.move(card.id, "held", { reason: t.hold });
        return;
      }
      if (card.attempts >= MAX_ATTEMPTS) return;
      await this.sendCard(card, t.to);
    });
  }

  /** Note on a card's thread that a signature was left off, and why, so the owner sees it went unsigned. */
  private dropped(cardId: string, why: string): void {
    this.store.addEntry({ cardId, msgId: `unsigned:${cardId}:${crypto.randomUUID()}`, kind: "notice", from: "frontdesk", body: `Unsigned · ${why}`, ts: this.now() });
  }

  private async sendCard(card: Card, to: string): Promise<void> {
    let sent: { msgId: string; conversationId: string | null };
    const fallback = card.sig && card.session && to !== card.session;
    this.sending.add(card.id);
    try {
      sent = await this.bus.send({ to, kind: KIND[card.verb], body: cardBody(card) + this.trailer(card.text), conversationId: card.conversationId, card: stamp(fallback ? { ...card, sig: null } : card) });
    } catch (e) {
      this.brokerError = message(e);
      if (card.state !== "held" || card.reason !== "broker-down") this.store.move(card.id, "held", { reason: "broker-down" });
      return;
    } finally {
      this.sending.delete(card.id);
    }
    if (fallback) {
      this.store.resign(card.id, null);
      this.dropped(card.id, `${card.session} offline`);
    }
    this.store.addEntry({ cardId: card.id, msgId: sent.msgId, kind: "sent", from: "user", body: card.text, ts: this.now() });
    // The owner may have withdrawn the card while it was going out. Then the message is taken back too.
    const fresh = this.store.get(card.id);
    if (fresh.state !== "captured" && fresh.state !== "held") {
      await this.bus.cancel(sent.msgId).catch(() => {});
      return;
    }
    this.store.move(card.id, "routed", { routedTo: to, conversationId: sent.conversationId ?? card.conversationId, attempt: true, sentMsg: sent.msgId });
  }

  /** Take back every message a card sent that nobody has answered, so no agent is chased for it. */
  /** Take back every question on a card. Returns how many the broker could not take back. */
  private async recall(cardId: string): Promise<number> {
    let failed = 0;
    for (const e of this.store.thread(cardId)) {
      if (e.kind === "sent") await this.bus.cancel(e.msgId).catch(() => { failed += 1; });
    }
    return failed;
  }

  /** The owner is done with a card. Its open asks are withdrawn so the agent is not reminded about it. */
  async close(cardId: string): Promise<Card> {
    const card = this.store.get(cardId);
    // Closing twice is not a mistake: a phone that lost the first reply resends it, and the card is already where it asked.
    // Its questions are withdrawn again all the same: a restart may have cut the first close off before it finished.
    if (card.state === "closed") {
      await this.untold(cardId, await this.recall(cardId));
      return card;
    }
    if (card.needsOwner) this.store.setNeedsOwner(cardId, null);
    // Closed first, then every question withdrawn, answered or not. A follow-up that finishes sending
    // in between then finds the card closed and takes itself back.
    const closed = this.store.move(cardId, "closed");
    if (card.state !== "draft") await this.untold(cardId, await this.recall(cardId));
    return closed;
  }

  /**
   * A take-back the broker refused is noted for the log, not raised: a note asks nothing and an
   * answered question is already closed, and the broker refuses both. Closing again retries.
   */
  private async untold(cardId: string, failed: number): Promise<void> {
    if (failed) this.lastError = `card ${cardId}: ${failed} message(s) not taken back on close; closing again retries`;
  }

  /**
   * Send more text on a card that is already with an agent.
   *
   * The broker has no "reply to a reply", so a follow-up is a new question in the
   * same conversation, sent to whoever answered last if they are still around.
   */
  async followUp(cardId: string, text: string, signed?: SignedReply): Promise<Card> {
    // One follow-up at a time per card, so the second joins the conversation the first one opened.
    const before = this.following.get(cardId) ?? Promise.resolve();
    const run = before.catch(() => {}).then(() => this.sendFollowUp(cardId, text, signed));
    this.following.set(cardId, run);
    try {
      return await run;
    } finally {
      if (this.following.get(cardId) === run) this.following.delete(cardId);
    }
  }

  private following = new Map<string, Promise<Card>>();

  /** True while a follow-up on this card is still going out to its agent. */
  followingUp(cardId: string): boolean {
    return this.following.has(cardId);
  }

  /** Recover a legacy thread's address from its first outgoing broker message. */
  async restoreScope(card: Card): Promise<Card> {
    if (card.scope || !card.routedTo || !this.bus.carried) return card;
    const first = this.store.thread(card.id).find(e => e.kind === "sent");
    if (first) {
      const original = await this.bus.carried(first.msgId);
      if (original?.cardId === card.id && original.to) this.store.keepScope(card.id, original.to);
    }
    return this.store.get(card.id);
  }

  /**
   * The one conversation a signed follow-up on this card can join, as claude-ipc binds it: the thread of the messages
   * that carried the card's own id. That is the card's first delivered message, which for a note is the note itself.
   * A card that went out before follow-ups had ids of their own may have several such messages in different threads,
   * and claude-ipc then refuses any signed follow-up on it; null says so.
   */
  private async signedThread(card: Card, thread: { kind: string; msgId: string }[]): Promise<string | null> {
    const sent = thread.filter((e) => e.kind === "sent").map((e) => e.msgId);
    const first = card.routedMsg ?? sent[0] ?? null;
    if (!this.bus.carried) return card.verb === "note" ? first : card.conversationId;
    const threads = new Set<string | null>();
    for (const msgId of sent) {
      const m = await this.bus.carried(msgId);
      if (m?.cardId === card.id) threads.add(m.conversationId ?? (m.kind === "inform" ? msgId : null));
    }
    const [only] = threads;
    return threads.size === 1 && only ? only : null;
  }

  private async sendFollowUp(cardId: string, text: string, signedAsked?: SignedReply): Promise<Card> {
    const card = this.store.get(cardId);
    const withAgent = card.state === "routed" || card.state === "delivered" || card.state === "claimed" || card.state === "answered";
    if (!withAgent || !card.routedTo) throw new CardError("bad_move", `card ${cardId} is ${card.state} and is not with an agent`);
    const thread = this.store.thread(cardId);
    const followups = (await this.bus.signs?.())?.followups === true;
    let signed = followups ? signedAsked : undefined;
    const bound = signed ? await this.signedThread(card, thread) : null;
    // No signed follow-up can pass claude-ipc's check here, so it goes as an ordinary one, as it did before signing.
    const fellBack = !!signed && !bound;
    if (fellBack) signed = undefined;
    const peers = await this.bus.peers();
    const lastAgent = [...thread].reverse().find((e) => e.kind === "reply" || e.kind === "progress")?.from;
    const replyBefore = [...thread].reverse().find((e) => e.kind === "reply")?.msgId;
    const scope = replyScope(card);
    // A signed follow-up names who may read it as the owner's, so it goes only inside that scope: to the session it
    // was signed for, or to the last agent to answer when it works in the signed project, else to the project.
    const inScope = (p: Peer): boolean => (scope.project ? within(p.cwd, scope.project) : false);
    const lastLive = (p: Peer): boolean => p.alias === lastAgent && p.live && (!signed || inScope(p));
    let to = lastAgent && peers.some(lastLive) ? lastAgent : !signed ? card.routedTo : scope.session ?? projectAddress(scope.project as string);
    const id = signed?.id ?? `fu-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    // Where claude-ipc checks signed parents, each follow-up carries its own id, so the card's id names one message
    // only: the card itself, which a signed follow-up names as its parent. An older claude-ipc gets the card's own stamp,
    // as before.
    const own = followups ? { id, verb: "followup", parent: card.id, lane: card.lane } : stamp({ ...card, sig: null });
    const body = signed ? `Owner follow-up ${id} on ${card.id}\n\n${text}${this.trailer(text)}` : `Owner follow-up on card ${card.id}\n\n${text}${this.trailer(text)}`;
    // A signed follow-up joins the one thread claude-ipc binds it to; for a note, which opens none, that is the note's message.
    const conversationId = signed ? bound : card.conversationId;
    const outgoing: Record<string, unknown> = signed ? { ...own, ...scope, text, created: signed.created, expires: signed.expires, nonce: signed.nonce, sig: signed.sig } : own;
    let recovered = null;
    if (signedAsked) {
      const intent = canonical({ ...signedAsked, verb: "followup", parent: cardId, ...scope, text });
      const { attempt, retry } = this.store.beginFollowUp(signedAsked.nonce, signedAsked.id, intent);
      outgoing.deliveryAttempt = attempt;
      if (retry) {
        if (!this.bus.sentFollowUp) throw new Error("the broker cannot confirm the previous follow-up");
        recovered = await this.bus.sentFollowUp(attempt);
      }
    }
    const sent = recovered ?? await this.bus.send({ to, kind: "query", body, conversationId, card: outgoing });
    if (recovered) to = recovered.to;
    const added = this.store.addEntry({ cardId, msgId: sent.msgId, kind: "sent", from: "user", body: text, ts: this.now() });
    if (fellBack && added) this.dropped(cardId, "more than one thread on the broker");
    if (signedAsked) this.store.finishFollowUp(signedAsked.nonce);
    // The card may have moved while the question was going out. Its state now is what counts, not the one read before.
    const now = this.store.get(cardId);
    if (now.state === "closed") {
      await this.bus.cancel(sent.msgId).catch(() => {});
      return now;
    }
    // The owner has acted on the mark they saw; a new one an agent raised during the send stays.
    if (card.needsOwner && now.needsOwner?.since === card.needsOwner.since && now.needsOwner.why === card.needsOwner.why) this.store.setNeedsOwner(cardId, null);
    this.store.keepConversation(cardId, sent.conversationId);

    // Only an answered card goes back to being with the agent. An answer that landed during the send stays the
    // answer, and a card still delivered or being worked on keeps its state, so it is never pulled back and resent.
    const replyNow = [...this.store.thread(cardId)].reverse().find((e) => e.kind === "reply")?.msgId;
    if (now.state !== "answered" || replyNow !== replyBefore) return this.store.get(cardId);
    return this.store.move(cardId, "routed", { routedTo: to, conversationId: sent.conversationId ?? now.conversationId });
  }

  /**
   * Answer something an agent asked the owner, always as the broker's reply to that question, so the
   * question closes and the asker's hooks wake it. Signed on a paired page, the reply carries the owner's
   * card naming the question it answers; unsigned, it is the plain reply it always was.
   */
  async answer(asked: Inbound, text: string, signed?: SignedReply): Promise<void> {
    if (!signed) {
      await this.bus.reply(asked.msgId, text);
      return;
    }
    const body = `Owner answer ${signed.id} on ${asked.msgId}\n\n${text}${this.trailer(text)}`;
    const card = { id: signed.id, verb: "answer", parent: asked.msgId, terminal: true, project: null, session: asked.from, text, created: signed.created, expires: signed.expires, nonce: signed.nonce, sig: signed.sig };
    await this.bus.reply(asked.msgId, body, card);
  }

  private async readMail(peers: Peer[]): Promise<void> {
    const mail = await this.bus.ownerMail();
    // A question the owner dealt with somewhere else has left the mailbox, so it leaves the list too.
    this.store.settleInbound(mail.map((m) => m.id));
    this.mailReadAt = Date.now();
    for (const m of mail) {
      if (m.kind !== "response") {
        // The broker's own notices are housekeeping, not a question from an agent.
        // Only something that asks for an answer is listed; a plain FYI stays in the mailbox.
        if (m.from !== "ipc" && m.kind !== "inform") this.store.addInbound({ msgId: m.id, from: m.from, kind: m.kind, body: m.body, ts: m.ts });
        continue;
      }
      const cardId = m.corrId ? this.store.cardOfMessage(m.corrId) : null;
      if (!cardId) continue;
      const fromBroker = m.from === "ipc";
      const body = m.declined ? `Declined to take this.${m.body ? ` ${m.body}` : ""}` : m.body;
      const fresh = this.store.addEntry({ cardId, msgId: m.id, kind: fromBroker ? "notice" : m.terminal ? "reply" : "progress", from: m.from, body, ts: m.ts });
      if (!fresh || fromBroker) continue;
      const card = this.store.get(cardId);
      // An agent that cannot go on without the owner starts its message with "NEEDS YOU:" and the reason.
      const stuck = /^\s*needs you:\s*(\S.*)$/im.exec(m.body.split("\n", 1)[0] ?? "");
      if (stuck && !m.declined) {
        try {
          this.store.setNeedsOwner(cardId, { why: (stuck[1] as string).trim().slice(0, 300), by: m.from });
        } catch (e) {
          this.lastError = `card ${cardId}: ${message(e)}`;
        }
      }
      // Files the agent named are taken in now, while they are still where the agent left them.
      try {
        this.helpers.files?.collect(m.id, m.body, card.project ?? peers.find((p) => p.alias === m.from)?.cwd ?? null);
      } catch (e) {
        this.lastError = `card ${cardId}: ${message(e)}`;
      }
      const open = card.state === "routed" || card.state === "delivered" || card.state === "claimed";
      if (m.terminal && open) this.store.move(cardId, "answered");
      else if (!m.terminal && (card.state === "routed" || card.state === "delivered")) this.store.move(cardId, "claimed");
      if (!m.declined) this.linkGoal(card, peers);
    }
  }

  /** See whether sent cards were shown to a session, and pull back any that nobody ever saw. */
  private async follow(peers: Peer[]): Promise<void> {
    const inFlight = [...this.store.list({ state: "routed" }), ...this.store.list({ state: "delivered" }), ...this.store.list({ state: "claimed" })];
    await this.each(inFlight, async (card) => {
      // Every message since the card was last sent counts: an agent that saw the task but not a later follow-up has
      // still seen the card. Copies sent before a pull-back are left out, since the broker reports a withdrawn message as consumed.
      const sent = this.store.thread(card.id).filter((e) => e.kind === "sent");
      // Cards sent before the desk recorded its own send fall back to the latest message carrying the card's words.
      const from = card.routedMsg ? sent.findIndex((e) => e.msgId === card.routedMsg) : sent.map((e) => e.body).lastIndexOf(card.text);
      const sentIds = sent.slice(Math.max(0, from)).map((e) => e.msgId);
      if (!sentIds.length) return;
      const each = await Promise.all(sentIds.map((id) => this.bus.deliveries(id).catch(() => [] as string[])));
      const states = each.flat();
      const newest = each.at(-1) ?? [];
      // The card's state follows the newest message, so a follow-up the agent has not opened is not shown as seen.
      // Whether the card may be pulled back looks at all of them: an agent that saw any of them has the card.
      const seen = (list: string[]) => list.some((s) => s === "delivered" || s === "surfaced" || s === "consumed");
      if (newest.includes("accepted") && card.state !== "claimed") {
        this.store.move(card.id, "claimed");
        return;
      }
      if (card.state === "routed" && seen(newest)) {
        this.store.move(card.id, "delivered");
        return;
      }
      if (seen(states) || states.includes("accepted")) return;
      // Only a card no session has seen is pulled back. Once an agent has it, a quiet
      // session is still working, and sending the card again would hand it the task twice.
      // A card an agent has already replied on waits for that agent: pulling it back would send the original task again.
      const direct = card.routedTo && !card.routedTo.startsWith("proj:") ? card.routedTo : null;
      const replied = this.store.thread(card.id).some((e) => e.kind === "reply" || e.kind === "progress");
      if (card.state === "routed" && direct && !replied && !peers.some((p) => p.alias === direct && p.live)) {
        await this.recall(card.id);
        this.store.move(card.id, "held", { reason: "session-gone" });
      }
    });
  }
}
