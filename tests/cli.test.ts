/**
 * What the `desk` terminal tool promises. Every run talks to a scratch frontdesk from
 * the test rig; nothing here can reach the owner's real desk.
 *
 * The tool runs as a separate process, so each call is awaited: a blocking spawn would
 * freeze the in-process server it is talking to.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeRig, type Rig } from "./rig.ts";

const DESK = join(import.meta.dir, "..", "bin", "desk");
let rig: Rig;
const feeders: Array<{ kill(): void }> = [];
beforeEach(() => {
  rig = makeRig();
});
afterEach(() => {
  rig.stop();
  for (const f of feeders.splice(0)) f.kill();
});

interface Ran {
  code: number;
  out: string;
  err: string;
}

/** Run desk against the rig with no terminal to ask on, unless the test hands it an answers file. */
async function desk(args: string[], opts: { stdin?: string; tty?: string; url?: string; bin?: string; env?: Record<string, string> } = {}): Promise<Ran> {
  const env = { ...process.env };
  delete env.CLAUDECODE;
  delete env.CODEX_THREAD_ID;
  const proc = Bun.spawn([opts.bin ?? DESK, ...args], {
    env: { ...env, FRONTDESK_URL: opts.url ?? rig.app.url, DESK_TTY: opts.tty ?? "/nonexistent", NO_COLOR: "1", ...opts.env },
    stdin: opts.stdin === undefined ? "ignore" : new TextEncoder().encode(opts.stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err };
}

const cards = async (): Promise<any[]> => JSON.parse((await desk(["list", "--all", "--json"])).out);
/** A shell command that rewrites a card the way another client would, through the desk's own API. */
const rewrite = (id: string, text: string): string =>
  `curl -s -X POST -H 'x-frontdesk: 1' -H 'content-type: application/json' -d '${JSON.stringify({ text, by: "someone" })}' '${rig.app.url}/api/cards/${id}/edit' >/dev/null`;

/**
 * A terminal to answer questions on: a FIFO that gets `word` once desk is reading it. `during` runs after
 * desk has asked and before the answer arrives, which is how another client changes a card while the owner
 * is still deciding.
 */
const answers = (word: string, during = "true"): string => {
  const fifo = join(mkdtempSync(join(tmpdir(), "desk-tty-")), "answers");
  Bun.spawnSync(["mkfifo", fifo]);
  feeders.push(Bun.spawn(["sh", "-c", `exec 3>'${fifo}'; ${during}; printf '%s\n' '${word}' >&3`]));
  return fifo;
};

describe("writing and reading cards", () => {
  test("a card added from the terminal is on the desk, and a draft stays back", async () => {
    const sent = await desk(["add", "--verb", "task", "--project", "/work/alpha", "fix", "the", "importer"]);
    expect(sent.code).toBe(0);
    const draft = await desk(["add", "--draft", "think about it"]);
    expect(draft.out).toContain("Draft");
    const all = await cards();
    expect(all.map((c) => [c.verb, c.state === "draft", c.text])).toEqual(expect.arrayContaining([["task", false, "fix the importer"], ["note", true, "think about it"]]));
    expect(all.find((c) => c.text === "fix the importer").project).toBe("/work/alpha");
  });

  test("words can be piped in, and an empty card is refused", async () => {
    expect((await desk(["add", "-"], { stdin: "from a pipe\n" })).code).toBe(0);
    expect((await cards())[0].text).toBe("from a pipe");
    const none = await desk(["add", "-"], { stdin: "  \n" });
    expect([none.code, none.err]).toEqual([1, expect.stringContaining("nothing written")]);
  });

  test("a project can be named by its board name, and an unknown one says what is known", async () => {
    await rig.session("worker", "/work/alpha");
    expect((await desk(["add", "--project", "alpha", "by name"])).code).toBe(0);
    expect((await cards())[0].project).toBe("/work/alpha");
    const bad = await desk(["list", "--project", "nowhere"]);
    expect([bad.code, bad.err]).toEqual([1, expect.stringMatching(/no project called nowhere.*alpha/)]);
  });

  test("what needs the owner comes first, and finished cards are left out until asked for", async () => {
    await desk(["add", "plain note"]);
    await desk(["add", "--draft", "a draft"]);
    const gated = (await cards()).find((c) => c.text === "plain note");
    await rig.post("/api/cards", { id: "g1", verb: "task", text: "blocked on you", project: "/work/alpha" });
    await rig.post("/api/cards/g1/gate", { why: "needs a key", by: "worker" });
    await rig.post(`/api/cards/${gated.id}/close`, {});
    const open = (await desk(["list"])).out.trim().split("\n");
    expect(open[0]).toMatch(/^FD-\d+\s+Waiting on you/);
    expect(open[1]).toMatch(/Draft/);
    expect(open.some((l) => l.includes("plain note"))).toBe(false);
    expect((await desk(["list", "--all"])).out).toContain("plain note");
  });

  test("show prints the thread, and 12, FD-12 and --json all find the card", async () => {
    await rig.post("/api/cards", { id: "s1", verb: "note", text: "read me" });
    const ref = (await cards())[0].ref;
    for (const word of [`FD-${ref}`, String(ref)]) expect((await desk(["show", word])).out).toContain("read me");
    expect(JSON.parse((await desk(["show", `FD-${ref}`, "--json"])).out).card.id).toBe("s1");
    expect((await desk(["show", "FD-9999"])).code).toBe(1);
  });

  test("show leaves broker reminders and goal filings out of the thread, and --json keeps them", async () => {
    await rig.post("/api/cards", { id: "n1", verb: "note", text: "quiet thread" });
    rig.app.store.addEntry({ cardId: "n1", msgId: "goal-n1", kind: "notice", from: "frontdesk", body: "Filed as a row on goal ca34a3fee86e.", ts: Date.now() / 1000 });
    const ref = (await cards()).find((c) => c.id === "n1").ref;
    const shown = (await desk(["show", `FD-${ref}`])).out;
    expect(shown).toContain("quiet thread");
    expect(shown).not.toContain("ca34a3fee86e");
    expect(JSON.parse((await desk(["show", `FD-${ref}`, "--json"])).out).thread.some((e: any) => e.kind === "notice")).toBe(true);
  });
});

describe("changing cards", () => {
  test("agents write attributed drafts and can edit only their own", async () => {
    const env = { CLAUDECODE: "" };
    await desk(["add", "--draft", "owner words"]);
    const owner = (await cards())[0];
    for (const [flags, by] of [[[], "agent"], [["--as", "worker", "--draft"], "worker"]] as const) {
      const r = await desk(["add", ...flags, "--json", "agent words"], { env });
      expect([r.code, r.err.trim().split("\n")]).toEqual([0, [expect.stringContaining("draft")]]);
      const draft = JSON.parse(r.out);
      expect(draft).toMatchObject({ state: "draft", writtenBy: { by } });
      expect(Object.keys(draft).sort()).toEqual(Object.keys(owner).filter(k => k !== "stage").sort());
    }
    const rows = await cards();
    expect(rows).toHaveLength(3);
    const own = rows.find(c => c.writtenBy.by === "worker");
    for (const foreign of rows.filter(c => c.id !== own.id)) {
      const r = await desk(["--as", "worker", "edit", String(foreign.ref), "changed"]);
      expect([r.code, r.err.trim().split("\n").length]).toEqual([1, 1]);
      expect((await cards()).find(c => c.id === foreign.id)).toEqual(foreign);
    }
    expect((await desk(["edit", "--as", "worker", String(own.ref), "revised"])).code).toBe(0);
    expect((await cards()).find(c => c.id === own.id)).toMatchObject({ text: "revised", writtenBy: { by: "worker" } });
    expect((await desk(["send", String(own.ref), "-y"])).code).toBe(0);
    expect((await desk(["--as", "worker", "edit", String(own.ref), "too late"])).code).toBe(1);
    for (const args of [["list", "--json"], ["show", String(own.ref), "--json"]]) {
      expect(await desk(args, { env })).toEqual(await desk(args));
    }
  });

  test("agent write refusals leave the card and thread unchanged, including send -y", async () => {
    const env = { CODEX_THREAD_ID: "" };
    const draft = JSON.parse((await desk(["add", "--json", "held"], { env })).out);
    const ref = String(draft.ref);
    const before = await desk(["show", ref, "--json"]);
    for (const args of [["send", ref, "-y"], ["close", ref, "-y"], ["reply", ref, "yes"], ["assign", ref, "--project", "/work/alpha"]]) {
      const r = await desk(args, { env });
      expect([r.code, r.err.trim().split("\n")]).toEqual([1, [expect.stringContaining("owner")]]);
      expect(await desk(["show", ref, "--json"])).toEqual(before);
    }
    for (const args of [["--__new"], ["--__edit", ref], ["--__reply", ref], ["--__flow", "close", ref], ["--__flow", "send", ref]]) {
      expect((await desk(args, { env })).code).toBe(1);
    }
    expect(await desk(["show", ref, "--json"])).toEqual(before);
  });

  test("invalid aliases and owner impersonation stop before writing", async () => {
    for (const name of ["", "a".repeat(65), "two\nlines", "OwNeR", "desk", " desk", "worker ", "🐈".repeat(33)]) {
      const r = await desk(["--as", name, "add", "nothing"], { env: { CODEX_THREAD_ID: "test" } });
      expect([r.code, r.err.trim().split("\n").length]).toEqual([2, 1]);
    }
    expect(await cards()).toHaveLength(0);
    const name = "a".repeat(64);
    const valid = await desk(["--as", name, "add", "--json", "boundary"]);
    expect(valid.code).toBe(0);
    expect(JSON.parse(valid.out).writtenBy.by).toBe(name);
  });

  test("only an unsent draft can be rewritten, and its words change", async () => {
    await desk(["add", "--draft", "first words"]);
    const mine = (await cards())[0];
    expect((await desk(["edit", `FD-${mine.ref}`, "better", "words"])).code).toBe(0);
    expect((await cards())[0].text).toBe("better words");
    await desk(["send", `FD-${mine.ref}`, "-y"]);
    const late = await desk(["edit", `FD-${mine.ref}`, "too late"]);
    expect([late.code, late.err]).toEqual([1, expect.stringContaining("not an unsent draft")]);
    expect((await cards())[0].text).toBe("better words");
  });

  test("a lone dash reads the new words from stdin, and options may come before or after the words", async () => {
    await desk(["add", "--draft", "first words"]);
    const ref = `FD-${(await cards())[0].ref}`;
    expect((await desk(["edit", ref, "-"], { stdin: "words from a pipe\n" })).code).toBe(0);
    expect((await cards())[0].text).toBe("words from a pipe");
    const empty = await desk(["edit", ref, "-"], { stdin: "\n" });
    expect([empty.code, empty.err, (await cards())[0].text]).toEqual([1, expect.stringContaining("nothing written"), "words from a pipe"]);
    expect((await desk(["edit", ref, "--verb", "task", "better", "words"])).code).toBe(0);
    expect((await desk(["edit", ref, "last", "words", "--verb", "ask"])).code).toBe(0);
    expect((await cards())[0]).toMatchObject({ verb: "ask", text: "last words" });
  });

  test("words written in the editor are kept, and named, when the save is refused", async () => {
    await desk(["add", "--draft", "the draft"]);
    const card = (await cards())[0];
    const editor = join(mkdtempSync(join(tmpdir(), "desk-editor-")), "editor.sh");
    // Someone else rewrites the draft while the editor is open, then the owner's words are saved.
    writeFileSync(editor, `#!/bin/sh\n${rewrite(card.id, "words from someone else")}\nprintf 'the owner words' > "$1"\n`, { mode: 0o755 });
    const r = await desk(["--__edit", `FD-${card.ref}`], { env: { EDITOR: editor } });
    expect(r.err).toContain("changed by someone else");
    const kept = r.err.match(/kept in (\S+)/)?.[1] ?? "";
    expect([existsSync(kept), existsSync(kept) && readFileSync(kept, "utf8")]).toEqual([true, "the owner words"]);
    expect((await cards())[0].text).toBe("words from someone else");
  });

  test("closing and sending need a yes, and a short number reaches the long id", async () => {
    await desk(["add", "--draft", "to close"]);
    const ref = `FD-${(await cards())[0].ref}`;
    const nobody = await desk(["close", ref]);
    expect([nobody.code, nobody.err]).toEqual([1, expect.stringContaining("needs a yes")]);
    expect((await cards())[0].state).toBe("draft");
    expect((await desk(["close", ref], { tty: answers("n") })).out).toContain("Left open");
    expect((await cards())[0].state).toBe("draft");
    expect((await desk(["close", ref], { tty: answers("y") })).code).toBe(0);
    expect((await cards())[0].state).toBe("closed");
  });

  test("a send shows the words it will send, needs a yes, and goes only if they are unchanged", async () => {
    await desk(["add", "--draft", "the words you will read"]);
    const mine = (await cards())[0];
    const ref = `FD-${mine.ref}`;
    const nobody = await desk(["send", ref]);
    expect([nobody.code, nobody.err]).toEqual([1, expect.stringContaining("needs a yes")]);
    const no = await desk(["send", ref], { tty: answers("n") });
    expect([no.out, no.err]).toEqual([expect.stringContaining("Not sent"), expect.stringContaining("the words you will read")]);
    expect((await cards())[0].state).toBe("draft");
    // Another client rewrites the draft while the question is open: the yes must not send words nobody saw.
    const raced = await desk(["send", ref], { tty: answers("y", rewrite(mine.id, "words from someone else")) });
    expect([raced.code, raced.err]).toEqual([1, expect.stringContaining("changed by someone else")]);
    expect((await cards())[0]).toMatchObject({ state: "draft", text: "words from someone else" });
    expect((await desk(["send", ref], { tty: answers("y") })).code).toBe(0);
    expect((await cards())[0].state).not.toBe("draft");
  });

  test("answers from a plain file are not an answer, so a file of yeses cannot close cards", async () => {
    await desk(["add", "--draft", "stay open"]);
    const ref = `FD-${(await cards())[0].ref}`;
    const file = join(mkdtempSync(join(tmpdir(), "desk-tty-")), "yes");
    writeFileSync(file, "y\ny\ny\n");
    const r = await desk(["close", ref], { tty: file });
    expect([r.code, r.err, (await cards())[0].state]).toEqual([1, expect.stringContaining("needs a yes"), "draft"]);
  });

  test("--dry-run says what it would send and sends nothing", async () => {
    await desk(["add", "--draft", "stay put"]);
    const ref = `FD-${(await cards())[0].ref}`;
    const dry = await desk(["close", ref, "--dry-run"]);
    expect(dry.out).toMatch(/would POST .*\/api\/cards\/.*\/close/);
    expect((await desk(["add", "--dry-run", "nothing made"])).out).toContain("would POST");
    expect((await cards()).map((c) => [c.state, c.text])).toEqual([["draft", "stay put"]]);
  });

  test("a reply needs an agent that has the card", async () => {
    await rig.session("worker", "/work/alpha");
    await desk(["add", "--draft", "not out yet"]);
    const ref = `FD-${(await cards())[0].ref}`;
    const none = await desk(["reply", ref, "hello"]);
    expect([none.code, none.err]).toEqual([1, expect.stringContaining("no agent to reply to")]);
    await desk(["add", "--verb", "ask", "--project", "/work/alpha", "who is there"]);
    const out = (await cards()).find((c) => c.text === "who is there");
    const sent = await desk(["reply", `FD-${out.ref}`, "and", "then"]);
    expect([sent.code, sent.out]).toEqual([0, expect.stringContaining("FD-")]);
    expect((await desk(["show", `FD-${out.ref}`])).out).toContain("and then");
  });

  test("an unsorted card can be given a place", async () => {
    await rig.session("worker", "/work/alpha");
    await desk(["add", "where does this go"]);
    const ref = `FD-${(await cards())[0].ref}`;
    expect((await desk(["assign", ref])).err).toContain("say where");
    expect((await desk(["assign", ref, "--project", "alpha"])).code).toBe(0);
    expect((await cards())[0].project).toBe("/work/alpha");
    await desk(["add", "--draft", "a draft stays where it is"]);
    const draft = (await cards()).find((c) => c.state === "draft");
    const refused = await desk(["assign", `FD-${draft.ref}`, "--project", "alpha"]);
    expect([refused.code, refused.err]).toEqual([1, expect.stringContaining("cannot be moved")]);
  });
});

describe("how it fails and how it is installed", () => {
  test("a desk that is not running gives one plain line, not a trace", async () => {
    const r = await desk(["list"], { url: "http://127.0.0.1:1" });
    expect(await desk(["--as", "worker", "list"], { url: "http://127.0.0.1:1" })).toEqual(r);
    expect([r.code, r.err.trim().split("\n").length, r.err]).toEqual([1, 1, expect.stringContaining("frontdesk is not answering")]);
  });

  test("it works through a link in another folder, which is how it is installed", async () => {
    const bin = join(mkdtempSync(join(tmpdir(), "desk-link-")), "bin");
    mkdirSync(bin);
    symlinkSync(DESK, join(bin, "zdesk"));
    const linked = { bin: join(bin, "zdesk") };
    expect(await desk(["-V"], linked)).toEqual({ code: 0, out: "zdesk 0.1.0\n", err: "" });
    expect((await desk(["help"], linked)).out).toContain("zdesk list");
    expect((await desk(["list", "--bogus"], linked)).err).toStartWith("zdesk:");
    symlinkSync(DESK, join(bin, "desk"));
    await rig.post("/api/cards", { id: "l1", verb: "note", text: "seen through a link" });
    const r = await desk(["list"], { bin: join(bin, "desk") });
    expect([r.code, r.out]).toEqual([0, expect.stringContaining("seen through a link")]);
  });

  test("a mistyped command or flag stops with a pointer to help", async () => {
    const cmd = await desk(["frobnicate"]);
    expect([cmd.code, cmd.err]).toEqual([2, expect.stringContaining("desk help")]);
    const flag = await desk(["list", "--bogus"]);
    expect([flag.code, flag.err.trim().split("\n").length]).toEqual([2, 1]);
    expect(flag.err).not.toContain("usage:");
    expect((await desk(["help"])).out).toContain("COMMANDS");
    expect((await desk(["-V"])).out).toMatch(/^desk \d/);
  });
});

describe("the screen's steps", () => {
  test("rows put what needs you under its own heading, and every row key is a card number or a heading", async () => {
    await desk(["add", "--draft", "a draft"]);
    await rig.post("/api/cards", { id: "g2", verb: "task", text: "gated", project: "/work/alpha" });
    await rig.post("/api/cards/g2/gate", { why: "needs a key", by: "worker" });
    const rows = (await desk(["--__rows"])).out.trim().split("\n");
    const keys = rows.map((r) => r.split("\t")[0] ?? "");
    expect(keys.every((k) => /^FD-\d+$/.test(k) || k.startsWith("group:"))).toBe(true);
    expect(keys[0]).toBe("group:needs you");
    expect(keys.indexOf("group:drafts")).toBeGreaterThan(keys.findIndex((k) => k.startsWith("FD-")));
    expect((await desk(["--__header"])).out).toContain("1 need you");
  });

  test("a card cannot split its row or move the cursor, whatever its words or folder hold", async () => {
    await rig.post("/api/cards", { id: "x1", verb: "note", text: "a\x1b[31mred\nsecond\tline", project: "/work/we\tird\nname" });
    const rows = (await desk(["--__rows"])).out.split("\n").filter((l) => l.startsWith("FD-"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.split("\t")).toHaveLength(2);
    expect(rows[0]).toContain("a [31mred second line");
    expect(rows[0]).toContain("[we ird name]");
  });

  test("the pane for a heading is a note, and a card's pane keeps the same top lines", async () => {
    await desk(["add", "--draft", "pane words"]);
    const pane = (await desk(["--__detail", "FD-1"])).out.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
    expect(pane.slice(2, 5).map((l) => l.split(/\s+/)[0])).toEqual(["state", "place", "age"]);
    expect((await desk(["--__detail", "group:drafts"])).code).toBe(0);
  });

  test("an empty desk still has a row to draw, so the screen never opens blank", async () => {
    const rows = await desk(["--__rows"]);
    expect([rows.code, rows.out]).toEqual([0, expect.stringContaining("ctrl-n")]);
  });
});
