/**
 * Puts what still needs the owner, hours later, into the inbox every new terminal tab shows.
 *
 * Only a card an agent marked as waiting on the owner, or a question an agent asked, still
 * open after a delay, qualifies. When it is dealt with, the reminder is marked done.
 *
 * Each reminder is raised once: raising a key again reopens a message the owner already
 * marked done, so the desk remembers what it raised. See docs/spec-zdesk.md part 2.
 */

import type { CardStore } from "./cards.ts";

/** Runs one `zterminal inbox` command with these arguments. */
export type InboxRunner = (args: string[]) => Promise<{ ok: boolean; out: string }>;

export interface BridgeConfig {
  /** How long something must stay open before it reaches the inbox, in seconds. */
  afterS: number;
  /** Where the owner opens the desk, used in a question's reminder. */
  deskUrl: string;
}

interface Due {
  key: string;
  subject: string;
  body: string;
}

const SUBJECT_MAX = 90;

function short(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

/** The real inbox: the zterminal command on PATH, or null when it is not installed. */
export function zterminalRunner(): InboxRunner | null {
  const bin = Bun.which("zterminal");
  if (!bin) return null;
  return async (args) => {
    const p = Bun.spawn([bin, "inbox", ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { ok: (await p.exited) === 0, out: out || err };
  };
}

export class Bridge {
  /** Why the last pass failed, or null when it worked. */
  lastError: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private store: CardStore,
    private run: InboxRunner,
    private cfg: BridgeConfig,
    private now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  start(everyMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.syncOnce(), everyMs);
    void this.syncOnce();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** What should be in the inbox right now. */
  due(): Due[] {
    const cutoff = this.now() - this.cfg.afterS;
    const out: Due[] = [];
    for (const c of this.store.list({ open: true })) {
      if (!c.needsOwner || c.needsOwner.since > cutoff) continue;
      const why = c.needsOwner.why || c.text;
      out.push({ key: `fd-${c.ref}`, subject: short(`FD-${c.ref} needs you: ${why}`, SUBJECT_MAX), body: `zdesk show FD-${c.ref}` });
    }
    for (const q of this.store.inbound(true)) {
      if (q.kind === "inform" || q.ts > cutoff) continue;
      out.push({ key: `fd-q-${q.msgId}`, subject: short(`${q.from} asks: ${q.body}`, SUBJECT_MAX), body: `open ${this.cfg.deskUrl}` });
    }
    return out;
  }

  /** One pass: raise what newly qualifies, mark done what no longer does. Never throws. */
  async syncOnce(): Promise<{ raised: number; cleared: number }> {
    const tally = { raised: 0, cleared: 0 };
    if (this.running) return tally;
    this.running = true;
    const problems: string[] = [];
    try {
      const due = this.due();
      const dueKeys = new Set(due.map((d) => d.key));
      const raised = this.store.raisedKeys();
      for (const d of due) {
        if (raised.has(d.key)) continue;
        // `--body=` keeps a body that starts with a dash from being read as an option.
        const r = await this.run(["add", d.subject, `--body=${d.body}`, "--key", d.key, "--source", "frontdesk"]);
        if (r.ok) {
          this.store.markRaised(d.key);
          tally.raised += 1;
        } else problems.push(`could not raise ${d.key}: ${r.out.trim()}`);
      }
      const stale = [...raised].filter((k) => !dueKeys.has(k));
      if (stale.length) {
        // A reminder the owner deleted from the inbox is simply forgotten; one still there is marked done.
        const listed = await this.run(["list", "--all", "--json"]);
        if (!listed.ok) throw new Error(`could not read the inbox: ${listed.out.trim()}`);
        const present = new Set((JSON.parse(listed.out) as { key?: string | null }[]).map((m) => m.key).filter(Boolean));
        for (const key of stale) {
          if (present.has(key)) {
            const r = await this.run(["done", key]);
            if (!r.ok) {
              problems.push(`could not clear ${key}: ${r.out.trim()}`);
              continue;
            }
          }
          this.store.forgetRaised(key);
          tally.cleared += 1;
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
