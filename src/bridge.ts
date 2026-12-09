/**
 * Puts what still needs the owner, hours later, into the inbox every new terminal tab shows.
 *
 * Only a card an agent marked as waiting on the owner, or a question an agent asked, still
 * open after a delay, qualifies; when it is dealt with, the reminder is marked done. Each
 * wait is raised once, because raising a key again reopens a message the owner already
 * marked done. See docs/spec-zdesk.md part 2.
 */

import type { CardStore } from "./cards.ts";

/** Runs one `zterminal inbox` command with these arguments. */
export type InboxRunner = (args: string[]) => Promise<{ ok: boolean; out: string }>;

export interface BridgeConfig {
  /** How long something must stay open before it reaches the inbox, in seconds. */
  afterS: number;
  /** Where the owner opens the desk, used in a question's reminder. */
  deskUrl: string;
  /** Whether the question list is current: false until the owner's mailbox has been read since start. */
  ready?: () => boolean;
}

/** What the inbox holds under one key. */
interface InboxMessage {
  subject: string;
  updated: number;
  done: boolean;
}

/** Something waiting on the owner: due once it has waited long enough. */
interface Waiting {
  key: string;
  since: number;
  subject: string;
  body: string;
}

const SUBJECT_MAX = 90;
const RUN_TIMEOUT_MS = 15000;

/** One line of plain text: control characters (terminal escapes, NUL) become spaces. */
function short(text: string, max: number): string {
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

/** The real inbox: the zterminal command on PATH, or null when it is not installed. */
export function zterminalRunner(): InboxRunner | null {
  const bin = Bun.which("zterminal");
  if (!bin) return null;
  return async (args) => {
    const p = Bun.spawn([bin, "inbox", ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const work = (async () => {
      const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
      return { ok: (await p.exited) === 0, out: out || err };
    })();
    // A command stuck on the inbox's lock would otherwise stop every later pass. The pass gives up on it
    // without waiting for its pipes, which a child of the wrapper may still hold open.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ ok: boolean; out: string }>((resolve) => {
      timer = setTimeout(() => {
        p.kill();
        resolve({ ok: false, out: `zterminal inbox ${args[0]} did not finish in ${RUN_TIMEOUT_MS / 1000}s` });
      }, RUN_TIMEOUT_MS);
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
    }
  };
}

export class Bridge {
  /** Why the last pass failed, or null when it worked. */
  lastError: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private first: ReturnType<typeof setTimeout> | null = null;
  private running = false;

  constructor(
    private store: CardStore,
    private run: InboxRunner,
    private cfg: BridgeConfig,
    private now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  /** The first pass waits a minute, so questions answered while the desk was down are settled first. */
  start(everyMs: number, firstMs = Math.min(everyMs, 60000)): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.syncOnce(), everyMs);
    this.first = setTimeout(() => void this.syncOnce(), firstMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = null;
    this.first = null;
  }

  /** Everything waiting on the owner right now, whether or not it has waited long enough. */
  waiting(): Waiting[] {
    const out: Waiting[] = [];
    for (const c of this.store.list({ open: true })) {
      // A card with no place is the owner's own note, never a reminder.
      if (!c.needsOwner || (!c.project && !c.session)) continue;
      const why = c.needsOwner.why || c.text;
      out.push({ key: `fd-${c.ref}`, since: c.needsOwner.since, subject: short(`FD-${c.ref} needs you: ${why}`, SUBJECT_MAX), body: `zdesk show FD-${c.ref}` });
    }
    // Until the mailbox has been read, a question answered while the desk was down still looks open.
    if (this.cfg.ready && !this.cfg.ready()) return out;
    for (const q of this.store.inbound(true)) {
      if (q.kind === "inform") continue;
      out.push({ key: `fd-q-${q.msgId}`, since: q.ts, subject: short(`${q.from} asks: ${q.body}`, SUBJECT_MAX), body: `open ${this.cfg.deskUrl}` });
    }
    return out;
  }

  /** One pass: raise each wait that is newly due, mark done each reminder whose wait ended. Never throws. */
  async syncOnce(): Promise<{ raised: number; cleared: number }> {
    const tally = { raised: 0, cleared: 0 };
    if (this.running) return tally;
    this.running = true;
    const problems: string[] = [];
    const fail = (what: string, e: unknown) => problems.push(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    try {
      const passStart = this.now();
      const cutoff = passStart - this.cfg.afterS;
      const waiting = new Map(this.waiting().map((w) => [w.key, w]));
      let inbox: Map<string, InboxMessage> | null = null;
      const readInbox = async (fresh = false): Promise<Map<string, InboxMessage>> => {
        if (inbox && !fresh) return inbox;
        const listed = await this.run(["list", "--all", "--json"]);
        if (!listed.ok) throw new Error(`could not read the inbox: ${listed.out.trim()}`);
        const rows = JSON.parse(listed.out) as { key?: string | null; subject?: string; updated?: string; done_at?: string | null }[];
        inbox = new Map(rows.filter((m) => m.key).map((m) => [m.key as string, { subject: m.subject ?? "", updated: Math.floor(Date.parse(m.updated ?? "") / 1000) || 0, done: !!m.done_at }]));
        return inbox;
      };
      /** Our reminder for this wait is in the inbox and open: it landed, even if the command then failed. */
      const holds = (m: InboxMessage | undefined, w: Waiting, since = 0) => !!m && !m.done && m.subject === w.subject && m.updated >= since;

      // A reminder whose wait ended (answered, unmarked, closed, or ended and begun again) is taken back.
      for (const [key, r] of this.store.raised()) {
        if (waiting.get(key)?.since === r.since) continue;
        try {
          const m = (await readInbox()).get(key);
          if (m && !m.done) {
            const done = await this.run(["done", key]);
            if (!done.ok) throw new Error(done.out.trim());
          }
          this.store.forgetRaised(key);
          tally.cleared += 1;
        } catch (e) {
          fail(`could not clear ${key}`, e);
        }
      }

      for (const w of waiting.values()) {
        const r = this.store.raised().get(w.key);
        if (w.since > cutoff || (r && r.since === w.since && !r.pending)) continue;
        try {
          // Written before the add, so a desk that stops mid-add still knows to look for this reminder.
          if (r?.pending && holds((await readInbox()).get(w.key), w)) {
            this.store.markRaised(w.key, w.since);
            continue;
          }
          this.store.markRaised(w.key, w.since, true);
          // `--body=` keeps a body that starts with a dash from being read as an option.
          const add = await this.run(["add", w.subject, `--body=${w.body}`, "--key", w.key, "--source", "frontdesk"]);
          if (add.ok || holds((await readInbox(true)).get(w.key), w, passStart)) {
            this.store.markRaised(w.key, w.since);
            tally.raised += 1;
          } else {
            this.store.forgetRaised(w.key);
            problems.push(`could not raise ${w.key}: ${add.out.trim()}`);
          }
        } catch (e) {
          fail(`could not raise ${w.key}`, e);
        }
      }
      this.lastError = problems.length ? problems.join("; ") : null;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    } finally {
      this.running = false;
    }
    return tally;
  }
}
