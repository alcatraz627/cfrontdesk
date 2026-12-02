/**
 * A short, always-current account of one project: what is being worked on, what is
 * queued, what waits on the owner, and what finished lately.
 *
 * Nobody writes it. Every line is derived from a commit, a goal row or a card, and
 * carries a reference to that source. A line with no source is a bug and throws.
 */

import { existsSync } from "node:fs";
import type { Card } from "./cards.ts";

export type SectionName = "now" | "queued" | "waiting" | "done";

export interface JournalLine {
  text: string;
  /** Where the line came from: `commit:<sha>`, `goal:<id>#<row>` or `card:<id>`. */
  src: string;
  ts: number;
}

export interface Section {
  lines: JournalLine[];
  /** Lines left out to stay inside the budget. */
  more: number;
}

export interface Journal {
  project: string;
  built: number;
  sections: Record<SectionName, Section>;
}

export interface Commit {
  sha: string;
  subject: string;
  ts: number;
}

export interface GoalRow {
  goal: string;
  id: string;
  subject: string;
  state: string;
  gate: string | null;
  updated: number;
}

/** Where the journal reads commits and goal rows from. Tests pass a fixed one. */
export interface JournalSources {
  commits(project: string, sinceTs: number): Commit[];
  rows(project: string): GoalRow[];
}

/** The most lines each section may hold. The whole journal never passes their sum. */
export const BUDGET: Record<SectionName, number> = { now: 4, queued: 4, waiting: 4, done: 6 };
export const LINE_CHARS = 96;
const DONE_WINDOW_S = 7 * 86400;

function clip(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > LINE_CHARS ? `${one.slice(0, LINE_CHARS - 1).trimEnd()}…` : one;
}

function section(name: SectionName, lines: JournalLine[]): Section {
  for (const l of lines) if (!/^(commit|goal|card):\S+$/.test(l.src)) throw new Error(`journal line without a source in ${name}: ${l.text}`);
  const newest = [...lines].sort((a, b) => b.ts - a.ts);
  const kept = newest.slice(0, BUDGET[name]).map((l) => ({ ...l, text: clip(l.text) }));
  return { lines: kept, more: newest.length - kept.length };
}

const cardLine = (c: Card, lead: string): JournalLine => ({ text: `${lead}: ${c.text}`, src: `card:${c.id}`, ts: c.updated });
const rowLine = (r: GoalRow, text = r.subject): JournalLine => ({ text, src: `goal:${r.goal}#${r.id}`, ts: r.updated });

export function buildJournal(project: string, cards: Card[], sources: JournalSources, now: number): Journal {
  const mine = cards.filter((c) => c.project === project);
  const rows = sources.rows(project);
  const since = now - DONE_WINDOW_S;

  const nowLines = [
    ...rows.filter((r) => r.state === "doing" || r.state === "review").map((r) => rowLine(r)),
    ...mine.filter((c) => c.state === "routed" || c.state === "delivered" || c.state === "claimed").map((c) => cardLine(c, c.state === "claimed" ? "Taken" : "Sent")),
  ];
  const queued = [
    ...rows.filter((r) => r.state === "ready" || r.state === "deferred").map((r) => rowLine(r)),
    ...mine.filter((c) => c.state === "captured" || c.state === "held").map((c) => cardLine(c, "Held")),
  ];
  const waiting = [
    ...rows.filter((r) => r.state === "owner-gate").map((r) => rowLine(r, r.gate ? `${r.subject}: ${r.gate.replace(/^USER:\s*/, "")}` : r.subject)),
    ...mine.filter((c) => c.state === "answered").map((c) => cardLine(c, "Answered")),
  ];
  const done = [
    ...sources.commits(project, since).map((c) => ({ text: c.subject, src: `commit:${c.sha}`, ts: c.ts })),
    ...rows.filter((r) => r.state === "done" && r.updated >= since).map((r) => rowLine(r)),
    ...mine.filter((c) => c.state === "closed" && c.updated >= since).map((c) => cardLine(c, "Closed")),
  ];

  return {
    project,
    built: now,
    sections: { now: section("now", nowLines), queued: section("queued", queued), waiting: section("waiting", waiting), done: section("done", done) },
  };
}

function run(cmd: string[]): string {
  try {
    const p = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "ignore", timeout: 5000 });
    return p.exitCode === 0 ? p.stdout.toString() : "";
  } catch {
    return "";
  }
}

const seconds = (iso: unknown): number => (typeof iso === "string" ? Math.floor(Date.parse(iso) / 1000) || 0 : 0);

/** Reads commits with git and goal rows with the goal tool. A project that has neither yields nothing. */
export function liveSources(gsPath: string): JournalSources {
  return {
    commits(project, sinceTs) {
      if (!existsSync(project)) return [];
      const out = run(["git", "-C", project, "log", `--since=${sinceTs}`, "-n", "30", "--no-merges", "--pretty=%h%x09%ct%x09%s"]);
      return out.split("\n").filter(Boolean).map((line) => {
        const [sha = "", ts = "0", ...rest] = line.split("\t");
        return { sha, ts: Number(ts), subject: rest.join("\t") };
      });
    },
    rows(project) {
      if (!existsSync(gsPath)) return [];
      const ids = run([gsPath, "list", "--project", project]).split("\n").map((l) => l.trim().split(/\s+/)[0]).filter((id): id is string => !!id && /^[0-9a-f]{6,}$/.test(id));
      const rows: GoalRow[] = [];
      for (const goal of ids) {
        let doc: any;
        try {
          doc = JSON.parse(run([gsPath, "show", goal, "--json"]) || "null");
        } catch {
          doc = null;
        }
        for (const t of doc?.tasks ?? []) {
          rows.push({ goal, id: String(t.id), subject: String(t.subject ?? ""), state: String(doc.effective?.[t.id] ?? t.state ?? ""), gate: t.gate?.text ?? null, updated: seconds(t.updated) });
        }
      }
      return rows;
    },
  };
}
