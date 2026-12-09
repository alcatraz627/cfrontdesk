/**
 * Puts what still needs the owner, hours later, into the inbox every new terminal tab shows.
 *
 * Only a card an agent marked as waiting on the owner, or a question an agent asked, still
 * open after a delay, qualifies; when it is dealt with, the reminder is marked done. The
 * inbox itself is the record: each wait's key carries when it began, so a reminder the owner
 * marked done is never raised again for the same wait. See docs/spec-zdesk.md part 2.
 */

import { spawn } from "node:child_process";
import type { CardStore } from "./cards.ts";

/** Runs one `zterminal inbox` command with these arguments; `stopAll` ends any still running. */
export type InboxRunner = ((args: string[]) => Promise<{ ok: boolean; out: string }>) & { stopAll?: () => void };

export interface BridgeConfig {
  /** How long something must stay open before it reaches the inbox, in seconds. */
  afterS: number;
  /** Where the owner opens the desk, used in a question's reminder. */
  deskUrl: string;
  /** Whether the question list is current: false until the owner's mailbox has been read since start. */
  ready?: () => boolean;
}

/** Reminder keys this desk writes start with this; anything else in the inbox is not ours. */
const PREFIX = "fd-";

/** Something waiting on the owner: due once it has waited long enough. */
interface Waiting {
  key: string;
  since: number;
  subject: string;
  body: string;
  /** False for a gated card that is unsorted for now: its reminder is neither raised nor taken back. */
  raise: boolean;
}

const SUBJECT_MAX = 90;
const RUN_TIMEOUT_MS = 15000;

/** One line of plain text: control characters (terminal escapes, NUL) become spaces. */
function short(text: string, max: number): string {
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

/** The real inbox: the zterminal command on PATH, or null when it is not installed. */
export function zterminalRunner(bin: string | null = Bun.which("zterminal")): InboxRunner | null {
  if (!bin) return null;
  const live = new Set<number>();
  const end = (pid: number) => {
    live.delete(pid);
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  };
  const run: InboxRunner = (args) =>
    new Promise((resolve) => {
      // Its own process group, so a stuck call is stopped whole: zterminal is a wrapper, and a child
      // left behind could still write to the inbox after this pass, or the desk, has moved on.
      const p = spawn(bin, ["inbox", ...args], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
      if (p.pid) live.add(p.pid);
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      const timer = setTimeout(() => {
        if (p.pid) end(p.pid);
        resolve({ ok: false, out: `zterminal inbox ${args[0]} did not finish in ${RUN_TIMEOUT_MS / 1000}s` });
      }, RUN_TIMEOUT_MS);
      p.on("error", (e) => {
        clearTimeout(timer);
        resolve({ ok: false, out: e.message });
      });
      p.on("close", (code) => {
        clearTimeout(timer);
        if (p.pid) live.delete(p.pid);
        resolve({ ok: code === 0, out: out || err });
      });
    });
  run.stopAll = () => {
    for (const pid of [...live]) end(pid);
  };
  return run;
}

export class Bridge {
  /** Why the last pass failed, or null when it worked. */
  lastError: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private first: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private stopped = false;

  constructor(
    private store: CardStore,
    private run: InboxRunner,
    private cfg: BridgeConfig,
    private now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  /** The first pass waits a minute, so questions answered while the desk was down are settled first. */
  start(everyMs: number, firstMs = Math.min(everyMs, 60000)): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => void this.syncOnce(), everyMs);
    this.first = setTimeout(() => void this.syncOnce(), firstMs);
  }

  /** Stop passing, and end any inbox call still running so nothing is written after the desk stops. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = null;
    this.first = null;
    this.stopped = true;
    this.run.stopAll?.();
  }

  /** Everything waiting on the owner right now, whether or not it has waited long enough. */
  waiting(questionsKnown = !this.cfg.ready || this.cfg.ready()): Waiting[] {
    const out: Waiting[] = [];
    for (const c of this.store.list({ open: true })) {
      if (!c.needsOwner) continue;
      const why = c.needsOwner.why || c.text;
      // An unsorted card (held with nowhere to go) is the owner's own note: never raised, but a reminder already
      // out for it stays as it is. A card still with an agent is raised whatever its place label says.
      const unsorted = c.state === "held" && c.reason === "no-target";
      out.push({ key: `${PREFIX}${c.ref}-${c.needsOwner.since.toString(36)}`, since: c.needsOwner.since, subject: short(`FD-${c.ref} needs you: ${why}`, SUBJECT_MAX), body: `zdesk show FD-${c.ref}`, raise: !unsorted });
    }
    // Until the mailbox has been read, a question answered while the desk was down still looks open.
    if (!questionsKnown) return out;
    for (const q of this.store.inbound(true)) {
      if (q.kind === "inform") continue;
      out.push({ key: `${PREFIX}q-${q.msgId}`, since: q.ts, raise: true, subject: short(`${q.from} asks: ${q.body}`, SUBJECT_MAX), body: `open ${this.cfg.deskUrl}` });
    }
    return out;
  }

  /** One pass: raise each due wait the inbox does not hold, mark done each open reminder whose wait ended. Never throws. */
  async syncOnce(): Promise<{ raised: number; cleared: number }> {
    const tally = { raised: 0, cleared: 0 };
    if (this.running || this.stopped) return tally;
    this.running = true;
    const problems: string[] = [];
    const fail = (what: string, e: unknown) => problems.push(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    try {
      const listed = await this.run(["list", "--all", "--json"]);
      if (!listed.ok) throw new Error(`could not read the inbox: ${listed.out.trim()}`);
      const ours = (JSON.parse(listed.out) as { key?: string | null; subject?: string; done_at?: string | null }[]).filter((m) => m.key?.startsWith(PREFIX));
      const held = new Map(ours.map((m) => [m.key as string, m]));
      // The desk is read after the inbox, and the mailbox check before the desk, so the three agree for this pass.
      // Until the mailbox has been read, an open question cannot be told from an answered one, so its reminder is left alone.
      const questionsKnown = !this.cfg.ready || this.cfg.ready();
      const cutoff = this.now() - this.cfg.afterS;
      const waiting = this.waiting(questionsKnown);
      const live = new Set(waiting.map((w) => w.key));

      for (const m of ours) {
        const key = m.key as string;
        if (this.stopped) break;
        if (m.done_at || live.has(key) || (!questionsKnown && key.startsWith(`${PREFIX}q-`))) continue;
        try {
          const done = await this.run(["done", key]);
          if (!done.ok) throw new Error(done.out.trim());
          tally.cleared += 1;
        } catch (e) {
          fail(`could not clear ${key}`, e);
        }
      }

      for (const w of waiting) {
        if (this.stopped) break;
        const m = held.get(w.key);
        // An open reminder whose reason the agent reworded is updated in place; a done one is left done.
        if (m && !m.done_at && m.subject !== w.subject) {
          try {
            const edit = await this.run(["edit", w.key, `--subject=${w.subject}`]);
            if (!edit.ok) throw new Error(edit.out.trim());
          } catch (e) {
            fail(`could not update ${w.key}`, e);
          }
        }
        if (!w.raise || w.since > cutoff || m) continue;
        try {
          // `--body=` and the `--` before the subject keep text that starts with a dash from being read as an option.
          const add = await this.run(["add", `--body=${w.body}`, "--key", w.key, "--source", "frontdesk", "--", w.subject]);
          if (!add.ok) throw new Error(add.out.trim());
          tally.raised += 1;
        } catch (e) {
          // An add that saved and then failed is found by the next pass's list, so nothing is raised twice.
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
