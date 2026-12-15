import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card } from "../src/cards.ts";
import { BUDGET, LINE_CHARS, buildJournal, liveSources, type JournalSources } from "../src/journal.ts";

const NOW = Math.floor(Date.now() / 1000);
const P = "/work/alpha";

function card(id: string, state: Card["state"], text: string, over: Partial<Card> = {}): Card {
  return { id, verb: "note", text, project: P, session: null, state, reason: null, routedTo: null, conversationId: null, created: NOW - 60, updated: NOW - 60, version: 0, expires: null, nonce: null, sig: null, attempts: 0, ref: 1, needsOwner: null, writtenBy: null, lane: null, backlog: false, routedMsg: null, scope: null, ...over };
}

const fixed: JournalSources = {
  commits: () => [
    { sha: "aaa1111", subject: "Add the export button", ts: NOW - 100 },
    { sha: "bbb2222", subject: "Fix the date column", ts: NOW - 200 },
  ],
  rows: () => [
    { goal: "g1", id: "1", subject: "Wire the importer", state: "doing", gate: null, updated: NOW - 10 },
    { goal: "g1", id: "2", subject: "Write the docs", state: "ready", gate: null, updated: NOW - 20 },
    { goal: "g1", id: "3", subject: "Ship it", state: "owner-gate", gate: "USER: approve the deploy", updated: NOW - 30 },
    { goal: "g1", id: "4", subject: "Old row", state: "done", gate: null, updated: NOW - 30 * 86400 },
  ],
};

describe("project journal", () => {
  test("the four sections come out as expected for a known project", () => {
    const cards = [card("c1", "routed", "is the hub on 3999?"), card("c2", "held", "look at the flaky test"), card("c3", "answered", "which port?"), card("c4", "closed", "rename the tab"), card("other", "routed", "elsewhere", { project: "/work/beta" })];
    const j = buildJournal(P, cards, fixed, NOW);
    const flat = Object.fromEntries(Object.entries(j.sections).map(([k, s]) => [k, s.lines.map((l) => `${l.text} [${l.src}]`)]));
    expect(flat).toEqual({
      now: ["Wire the importer [goal:g1#1]", "Sent: is the hub on 3999? [card:c1]"],
      queued: ["Write the docs [goal:g1#2]", "Held: look at the flaky test [card:c2]"],
      waiting: ["Ship it: approve the deploy [goal:g1#3]", "Answered: which port? [card:c3]"],
      done: ["Closed: rename the tab [card:c4]", "Add the export button [commit:aaa1111]", "Fix the date column [commit:bbb2222]"],
    });
  });

  test("a section never passes its budget and says how many it left out", () => {
    const many = Array.from({ length: 11 }, (_, i) => card(`h${i}`, "held", `thing ${i}`, { updated: NOW - i }));
    const j = buildJournal(P, many, { commits: () => [], rows: () => [] }, NOW);
    expect(j.sections.queued.lines.length).toBe(BUDGET.queued);
    expect(j.sections.queued.more).toBe(11 - BUDGET.queued);
    expect(j.sections.queued.lines[0]!.src).toBe("card:h0");
  });

  test("a long line is cut to one line of bounded length", () => {
    const j = buildJournal(P, [card("long", "held", `first line\n${"x".repeat(400)}`)], { commits: () => [], rows: () => [] }, NOW);
    const text = j.sections.queued.lines[0]!.text;
    expect(text.length).toBeLessThanOrEqual(LINE_CHARS);
    expect(text).not.toContain("\n");
  });

  test("a line with no source fails the build", () => {
    const bad: JournalSources = { commits: () => [{ sha: "", subject: "came from nowhere", ts: NOW }], rows: () => [] };
    expect(() => buildJournal(P, [], bad, NOW)).toThrow(/without a source/);
  });

  test("commits and goal rows are read from a real repository and the goal tool", () => {
    const dir = mkdtempSync(join(tmpdir(), "fd-journal-"));
    const repo = join(dir, "repo");
    mkdirSync(repo);
    const git = (...args: string[]) => Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { stdout: "pipe", stderr: "pipe" });
    git("init", "-q");
    writeFileSync(join(repo, "a.txt"), "one");
    git("add", "a.txt");
    git("commit", "-q", "--no-verify", "-m", "First change");
    writeFileSync(join(repo, "a.txt"), "two");
    git("commit", "-q", "--no-verify", "-am", "Second change");

    const gs = join(dir, "gs");
    const doc = { projects: [repo], tasks: [{ id: "7", subject: "Row from the tool", state: "ready", updated: new Date().toISOString() }, { subject: "A row with no id" }], effective: { "7": "owner-gate" } };
    writeFileSync(gs, `#!/bin/sh\nif [ "$1" = list ]; then echo "abc123def456  live  fresh  rows open 1/1  a goal"; else cat <<'EOF'\n${JSON.stringify(doc)}\nEOF\nfi\n`);
    chmodSync(gs, 0o755);

    const j = buildJournal(repo, [], liveSources(gs), NOW + 5);
    expect(j.sections.done.lines.map((l) => l.text).sort()).toEqual(["First change", "Second change"]);
    expect(j.sections.done.lines.every((l) => /^commit:[0-9a-f]{7,}$/.test(l.src))).toBe(true);
    expect(j.sections.waiting.lines.map((l) => `${l.text} [${l.src}]`)).toEqual(["Row from the tool [goal:abc123def456#7]"]);
    // The goal tool also lists goals of other folders that share a name; those rows must not appear.
    const elsewhere = buildJournal(join(dir, "elsewhere", "repo"), [], liveSources(gs), NOW + 5);
    expect(elsewhere.sections.waiting.lines).toEqual([]);
  });

  test("a folder that is not a repository, with no goal tool, gives an empty journal", () => {
    const j = buildJournal("/nowhere/at/all", [], liveSources("/nowhere/gs"), NOW);
    expect(Object.values(j.sections).every((s) => s.lines.length === 0 && s.more === 0)).toBe(true);
  });
});
