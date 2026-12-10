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

/** Observe the request at the HTTP boundary, then forward it to this test's scratch desk. */
function recordPosts() {
  const posts: { path: string; body: unknown }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const { pathname, search } = new URL(req.url);
      const body = req.method === "POST" ? await req.text() : undefined;
      if (body !== undefined) posts.push({ path: pathname, body: JSON.parse(body) });
      return fetch(rig.app.url + pathname + search, {
        method: req.method, body, headers: { "content-type": "application/json", "x-frontdesk": req.headers.get("x-frontdesk") ?? "" },
      });
    },
  });
  return { posts, url: server.url.origin, [Symbol.dispose]() { void server.stop(true); } };
}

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

/** A private tmux server gives desk a controlling terminal and lets the test read its actual screen. */
async function withTerminal(command: string[], check: (key: (key: string) => void, frame: (text: string, absent?: string) => Promise<void>) => Promise<void>, url = rig.app.url) {
  const socket = "desk-test-" + crypto.randomUUID();
  const tmux = (...args: string[]) => {
    const r = Bun.spawnSync(["tmux", "-L", socket, "-f", "/dev/null", ...args]);
    if (r.exitCode) throw new Error(r.stderr.toString());
    return r.stdout.toString();
  };
  tmux("new-session", "-d", "-x", "150", "-y", "44", "env", "-u", "DESK_TTY", "-u", "CLAUDECODE", "-u", "CODEX_THREAD_ID",
    "FRONTDESK_URL=" + url, ...command);
  try {
    await check(key => { tmux("send-keys", key); }, async (text, absent) => {
      let screen = "";
      for (let i = 0; i < 40; i++) {
        screen = tmux("capture-pane", "-p");
        if (screen.includes(text) && (!absent || !screen.includes(absent))) return;
        await Bun.sleep(50);
      }
      throw new Error("Expected " + text + " on screen:\n" + screen);
    });
  } finally {
    Bun.spawnSync(["tmux", "-L", socket, "kill-server"]);
  }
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
    expect(all.map((c) => [c.verb, c.state === "draft", c.text])).toEqual(expect.arrayContaining([["task", false, "fix the importer"], ["task", true, "think about it"]]));
    expect(all.find((c) => c.text === "fix the importer").project).toBe("/work/alpha");
  });

  test("a side task and a lane can be picked, and a lane the desk does not know is refused", async () => {
    expect((await desk(["add", "-d", "-v", "side", "-l", "fable", "summarise the video"])).code).toBe(0);
    const card = (await cards()).find((c) => c.text === "summarise the video");
    expect([card.verb, card.lane]).toEqual(["side", "fable"]);
    const bad = await desk(["add", "-d", "-l", "gpt-9", "x"]);
    expect([bad.code, bad.err]).toEqual([1, expect.stringContaining("lane must be one of opus, fable, sonnet")]);
  });

  test("alias flags after the verb belong to the words", async () => {
    using observer = recordPosts();
    for (const words of [["note", "about", "the", "--as", "flag"], ["--as=worker"], ["--", "--draft", "--as", "--help", "--"]]) {
      const r = await desk(["add", "--json", ...words], { url: observer.url });
      expect(r.code).toBe(0);
      const card = JSON.parse(r.out);
      expect(card.text).toBe((words[0] === "--" ? words.slice(1) : words).join(" "));
      expect(observer.posts.at(-1)).toMatchObject({ path: "/api/cards", body: { by: "desk", text: card.text, draft: false } });
      expect(card.state).not.toBe("draft");
    }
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
    expect(await desk([String(ref), "extra"])).toEqual(await desk(["show", String(ref)]));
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
    for (const [flags, by] of [[[], "agent"], [["--as=worker"], "worker"]] as const) {
      const r = await desk([...flags, "add", "--draft", "--json", "agent words"], { env });
      expect([r.code, r.err.trim().split("\n")]).toEqual([0, [expect.stringContaining("draft")]]);
      const draft = JSON.parse(r.out);
      expect(draft).toMatchObject({ state: "draft", writtenBy: { by } });
      expect(Object.keys(draft).sort()).toEqual(Object.keys(owner).filter(k => k !== "stage").sort());
    }
    const rows = await cards();
    expect(rows).toHaveLength(3);
    const own = rows.find(c => c.writtenBy.by === "worker");
    expect((await desk(["--as=worker", "show", String(own.ref)])).out).toContain("Written by you (worker)");
    expect((await desk(["show", String(own.ref)])).out).toContain("Written by worker, not you");
    for (const foreign of rows.filter(c => c.id !== own.id)) {
      const r = await desk(["--as", "worker", "edit", String(foreign.ref), "changed"]);
      expect([r.code, r.err.trim().split("\n").length]).toEqual([1, 1]);
      expect((await cards()).find(c => c.id === foreign.id)).toEqual(foreign);
    }
    expect((await desk(["--as", "worker", "edit", String(own.ref), "revised"])).code).toBe(0);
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
    for (const verb of ["send", "close", "reply", "assign"]) {
      for (const args of [[verb], [verb, ref, "--bogus"]]) {
        const r = await desk(args, { env });
        expect([r.code, r.err.trim().split("\n")]).toEqual([1, [expect.stringContaining("owner")]]);
      }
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

  test("confirmation follows the controlling terminal with stdin redirected", async () => {
    await desk(["add", "--draft", "tty test"]);
    const detached = Bun.spawn(["env", "-u", "DESK_TTY", "-u", "CLAUDECODE", "-u", "CODEX_THREAD_ID",
      "/usr/bin/python3", "-c", "import subprocess,sys; sys.exit(subprocess.run(sys.argv[1:], start_new_session=True).returncode)",
      DESK, "close", "1"], { env: { ...process.env, FRONTDESK_URL: rig.app.url }, stdin: "ignore", stderr: "pipe" });
    expect([await detached.exited, await new Response(detached.stderr).text()]).toEqual([1, expect.stringContaining("needs a yes")]);
    await withTerminal(["sh", "-c", '"$1" close 1 </dev/null; echo "finished $?"; read hold', "sh", DESK], async (key, frame) => {
      await frame("[y/N]");
      key("y");
      key("Enter");
      await frame("finished 0");
    });
    expect((await cards())[0].state).toBe("closed");
  });

  test("send catches a writer change even when words and timestamps match", async () => {
    const card = JSON.parse((await desk(["add", "--draft", "--json", "same words"])).out);
    const db = join(rig.home, "frontdesk", "frontdesk.sqlite");
    const writerOnly = `sqlite3 '${db}' "UPDATE cards SET written_by = 'worker' WHERE ref = ${card.ref}"`;
    const r = await desk(["send", String(card.ref)], { tty: answers("y", writerOnly) });
    expect([r.code, r.err]).toEqual([1, expect.stringContaining("changed by someone else")]);
    expect((await cards())[0]).toMatchObject({ state: "draft", text: card.text, updated: card.updated, writtenBy: { by: "worker" } });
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
    const percent = { bin: join(bin, "a%sb") };
    symlinkSync(DESK, percent.bin);
    expect((await desk(["help"], percent)).out).toContain("a%sb [--as NAME]");
    symlinkSync(DESK, join(bin, "desk"));
    await rig.post("/api/cards", { id: "l1", verb: "note", text: "seen through a link" });
    const r = await desk(["list"], { bin: join(bin, "desk") });
    expect([r.code, r.out]).toEqual([0, expect.stringContaining("seen through a link")]);
  });

  test("both help forms explain each public verb", async () => {
    for (const verb of ["list", "show", "add", "edit", "send", "reply", "close", "assign", "search", "projects", "help", "examples"]) {
      const help = await desk(["help", verb]);
      expect([help.code, help.err]).toEqual([0, ""]);
      expect(help.out).toContain("desk " + (verb === "help" ? "list" : verb));
      if (verb === "examples") expect(help.out).toContain("desk add -d");
      expect(help.out.trim().split("\n").length).toBeGreaterThan(3);
      expect(await desk([verb, "--help"])).toEqual(help);
    }
  });

  test("plain and JSON list the same cards and projects", async () => {
    await rig.session("worker", "/work/alpha");
    for (const text of ["common first", "common second"]) await desk(["add", "--project", "alpha", text]);
    for (const args of [["list"], ["search", "common"], ["show", "1"], ["projects"]]) {
      const json = await desk([...args, "--json"]);
      const plain = await desk([...args, "--plain"]);
      expect([json.code, plain.code]).toEqual([0, 0]);
      expect(plain.out).not.toContain("\x1b");
      const data = JSON.parse(json.out);
      if (args[0] === "projects") {
        expect(plain.out.trim().split("\n").map(line => line.split(/\s+/)[0])).toEqual(data.projects.map((p: any) => p.slug));
      } else if (args[0] === "show") {
        expect(plain.out).toContain(data.card.text);
        expect(plain.out).toContain("FD-" + data.card.ref);
      } else {
        expect(plain.out.trim().split("\n").map(line => line.split(/\s+/)[0])).toEqual(data.map((c: any) => "FD-" + c.ref));
        expect(data).toHaveLength(2);
      }
    }
  });

  test("a mistyped command or flag stops with a pointer to help", async () => {
    const cmd = await desk(["frobnicate"]);
    expect([cmd.code, cmd.err]).toEqual([2, expect.stringContaining("no command frobnicate")]);
    expect((await desk(["help", "frob"])).err).toContain("no command frob");
    const flag = await desk(["list", "--bogus"]);
    expect([flag.code, flag.err.trim().split("\n").length]).toEqual([2, 1]);
    expect(flag.err).not.toContain("usage:");
    expect((await desk(["help"])).out).toContain("COMMANDS");
    expect((await desk(["-V"])).out).toMatch(/^desk \d/);
  });
});

describe("the screen's steps", () => {
  test("agent browse keys show refusals, restore the legend, and leave the board alone", async () => {
    const legend = await desk(["--as=worker", "--__keys"]);
    expect([legend.code, legend.out]).toEqual([0, expect.stringContaining("Unavailable to agents")]);
    const empty = await desk(["--as=worker", "--__rows"]);
    expect(empty.out).toContain("Nothing on the desk");
    expect(empty.out).not.toContain("ctrl-n");
    await desk(["add", "--draft", "screen test"]);
    const before = await desk(["show", "1", "--json"]);
    using observer = recordPosts();
    await withTerminal(["sh", "-c", '"$1" --as=worker; read hold', "sh", DESK], async (key, frame) => {
      await frame("Unavailable to agents");
      for (const [press, verb] of [["C-r", "reply"], ["C-e", "edit"], ["C-n", "add"], ["C-s", "send"], ["C-x", "close"]] as const) {
        const callback = await desk(["--as=worker", "--__refusal", verb]);
        expect(callback.code).toBe(0);
        expect(callback.out).toStartWith(legend.out);
        const refusal = callback.out.slice(legend.out.length).trim();
        expect(refusal).toMatch(/owner|your draft/);
        key(press);
        await frame(refusal);
        if (verb === "reply") {
          await Bun.sleep(300);
          await frame(refusal);
        }
        key("Left");
        await frame("Unavailable to agents", refusal);
      }
    }, observer.url);
    expect(observer.posts).toEqual([]);
    expect(await desk(["show", "1", "--json"])).toEqual(before);
    expect(await cards()).toHaveLength(1);
  }, 15000);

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

describe("choosing where a new card goes", () => {
  test("short flags write the same card as the long ones", async () => {
    const short = JSON.parse((await desk(["add", "--json", "-v", "task", "-p", "/work/alpha", "fix", "it"])).out);
    expect([short.verb, short.project]).toEqual(["task", "/work/alpha"]);
    const draft = JSON.parse((await desk(["add", "--json", "-d", "later"])).out);
    expect(draft.state).toBe("draft");
  });

  test("help for add lists the kinds and the places the desk knows", async () => {
    await desk(["add", "-p", "/work/alpha", "seed a place"]);
    const help = await desk(["help", "add"]);
    expect(help.out).toContain("note, ask, task, steer");
    expect(help.out).toContain("PLACES (-p)");
    expect(help.out).toContain("/work/alpha");
  });

  test("at a terminal, add with no place opens a list and sends the card where the owner picks", async () => {
    await desk(["add", "-p", "/work/alpha", "seed a place"]);
    await withTerminal(["sh", "-c", '"$1" add hello there; echo "finished $?"; read hold', "sh", DESK], async (key, frame) => {
      await frame("Leave unsorted");
      key("alpha");
      key("Enter");
      await frame("finished 0");
    });
    const made = (await cards()).find((c) => c.text === "hello there");
    expect(made.project).toBe("/work/alpha");
    expect(made.state).not.toBe("draft");
  });

  test("a line separator in a place's path cannot send the card to another place", async () => {
    await desk(["add", "-p", "/work/team\u20281", "seed one"]);
    await desk(["add", "-p", "/work/zulu", "seed two"]);
    await withTerminal(["sh", "-c", '"$1" add for the team; echo "finished $?"; read hold', "sh", DESK], async (key, frame) => {
      await frame("Leave unsorted");
      key("team");
      key("Enter");
      await frame("finished 0");
    });
    expect((await cards()).find((c) => c.text === "for the team").project).toBe("/work/team\u20281");
  });

  test("Esc on the list leaves the card unsorted, as before", async () => {
    await desk(["add", "-p", "/work/alpha", "seed a place"]);
    await withTerminal(["sh", "-c", '"$1" add just a note; echo "finished $?"; read hold', "sh", DESK], async (key, frame) => {
      await frame("Leave unsorted");
      key("Escape");
      await frame("finished 0");
    });
    expect((await cards()).find((c) => c.text === "just a note").project).toBeNull();
  });

  test("the owner's fzf defaults cannot pick for them or change what is read back", async () => {
    await desk(["add", "-p", "/work/alpha", "seed a place"]);
    await withTerminal(["sh", "-c", 'FZF_DEFAULT_OPTS="--filter=alpha --print0 --print-query" "$1" add for later; echo "finished $?"; read hold', "sh", DESK], async (key, frame) => {
      await frame("Keep as a draft");
      key("draft");
      key("Enter");
      await frame("finished 0");
    });
    expect((await cards()).find((c) => c.text === "for later").state).toBe("draft");
  });

  test("a session or an empty place on the command line skips the list", async () => {
    await withTerminal(["sh", "-c", '"$1" add -s worker to a session; "$1" add -p "" no place; echo "finished $?"; read hold', "sh", DESK], async (_key, frame) => {
      await frame("finished 0", "Leave unsorted");
    });
    const all = await cards();
    expect(all.find((c) => c.text === "to a session").session).toBe("worker");
    expect(all.find((c) => c.text === "no place").project).toBeNull();
  });

  test("an agent at a terminal never gets the list and saves a draft", async () => {
    await withTerminal(["sh", "-c", 'CLAUDECODE=1 "$1" add from an agent; echo "finished $?"; read hold', "sh", DESK], async (_key, frame) => {
      await frame("finished 0", "Leave unsorted");
    });
    expect((await cards()).find((c) => c.text === "from an agent").state).toBe("draft");
  });
});

describe("reading marks a card read everywhere", () => {
  test("zdesk show marks the newest answer read for the owner, never for an agent", async () => {
    await rig.post("/api/cards", { id: "r1", verb: "task", text: "read me", project: "/work/alpha" });
    // With no answer yet there is nothing to mark.
    expect((await desk(["show", "FD-1"])).code).toBe(0);
    expect((await rig.get("/api/reads")).json.reads).toEqual([]);
    rig.app.store.addEntry({ cardId: "r1", msgId: "m-7", kind: "reply", from: "worker", body: "Read it.", ts: Date.now() / 1000 });
    await desk(["--as", "worker", "show", "FD-1"]);
    expect((await rig.get("/api/reads")).json.reads).toEqual([]);
    expect((await desk(["show", "FD-1"])).code).toBe(0);
    expect((await rig.get("/api/reads")).json.reads).toEqual(["card:r1:m-7"]);
  });
});

describe("queueing work for a later session", () => {
  const SESSION = "sess-queue-1";
  const OWNER_ASK = "let us do the importer rewrite in its own session later";
  let root: string;

  /** A scratch Claude transcript holding the owner's typed turn, a pasted block and another agent's message. */
  const transcript = (): void => {
    root = mkdtempSync(join(tmpdir(), "queue-transcripts-"));
    mkdirSync(join(root, "proj"));
    const user = (uuid: string, content: string, origin: string | null = "human") =>
      JSON.stringify({ type: "user", uuid, ...(origin ? { origin: { kind: origin } } : {}), message: { role: "user", content } });
    writeFileSync(join(root, "proj", SESSION + ".jsonl"), [
      user("u1", OWNER_ASK + ". Please approve nothing yet."),
      user("u2", 'fine <pasted_content id="x">pasted block words that nobody typed here</pasted_content id="x">'),
      user("u3", "another agent says the owner wants the cache layer reworked", null),
    ].join("\n") + "\n");
  };
  const env = (extra: Record<string, string> = {}) => ({ CLAUDE_IPC_TRANSCRIPT_ROOT: root, CLAUDE_CODE_SESSION_ID: SESSION, ...extra });
  const queue = (flags: string[], extra: Record<string, string> = {}) =>
    desk(["--as", "worker", "add", "--queue", "--json", ...flags], { env: env(extra) });
  const GOOD = ["-p", "/work/alpha", "--goal", "Rewrite the importer", "--why", "it needs a whole session", "-l", "opus",
    "--ref", "docs/importer.md", "--ref", "https://example.test/issue/9", "--quote", OWNER_ASK];
  const without = (flag: string) => { const i = GOOD.indexOf(flag); return GOOD.filter((_, j) => j !== i && j !== i + 1); };
  const refused = async (flags: string[], code: number, said: string, extra: Record<string, string> = {}) => {
    const before = await cards();
    const r = await queue(flags, extra);
    expect([r.code, r.err]).toEqual([code, expect.stringContaining(said)]);
    expect(await cards()).toEqual(before);
  };

  beforeEach(async () => {
    transcript();
    // A place exists once the desk has a card there.
    await desk(["add", "-p", "/work/alpha", "something already there"]);
  });

  test("an agent's queued work is a draft laid out from its fields, with the owner's words and lane", async () => {
    const r = await queue(GOOD);
    expect(r.code).toBe(0);
    const card = JSON.parse(r.out);
    expect(card).toMatchObject({ state: "draft", project: "/work/alpha", lane: "opus", writtenBy: { by: "worker" } });
    expect(card.text.split("\n")[0]).toBe("Rewrite the importer");
    for (const part of ["Why now: it needs a whole session", "Lane: opus", "- docs/importer.md", "- https://example.test/issue/9",
      `in their words: "${OWNER_ASK}"`, `From their whole message: "${OWNER_ASK}. Please approve nothing yet."`]) {
      expect(card.text).toContain(part);
    }
  });

  test("no quote, or words the owner never typed, are refused and nothing is saved", async () => {
    await refused(without("--quote"), 1, "needs --quote");
    await refused([...without("--quote"), "--quote", "the owner definitely wanted this queued"], 1, "did not type those words");
  });

  test("a quote that is only a fragment of the owner's words is refused", async () => {
    const quote = (words: string) => [...without("--quote"), "--quote", words];
    await refused(quote("in its own"), 1, "at least four words");
    await refused(quote("the importer rewrite in its own sess"), 1, "did not type those words");
    await refused(quote("pasted block words that nobody typed"), 1, "pasted block");
    await refused(quote("the owner wants the cache layer reworked"), 1, "nothing marks it as typed by a human");
    await refused(quote("importer rewrite ... its own session"), 1, "did not type those words");
  });

  test("outside a Claude Code session there is nothing to check a quote against", async () => {
    await refused(GOOD, 1, "not in one", { CLAUDE_CODE_SESSION_ID: "" });
  });

  test("a place the desk does not know is refused with the places it does", async () => {
    await refused(["-p", "/work/nowhere", ...without("-p")], 1, "Places: alpha");
  });

  test("concurrent queue posts return one draft and one conflict naming it", async () => {
    const draft = { verb: "task", project: "/work/alpha", draft: true, text: "One goal\n\nQueued for a later session by worker." };
    const results = await Promise.all([rig.post("/api/cards", draft), rig.post("/api/cards", draft)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    const ref = results.find(r => r.status === 200)!.json.card.ref;
    expect(results.find(r => r.status === 409)!.json.error.message).toContain(`already queued for alpha as FD-${ref}`);
  });

  test("the same goal for one place is refused naming the first card, and fine for another place", async () => {
    const first = JSON.parse((await queue(GOOD)).out);
    await refused([...GOOD.slice(0, 3), "rewrite  THE importer", ...GOOD.slice(4)], 1, `already queued for alpha as FD-${first.ref}`);
    await desk(["add", "-p", "/work/beta", "a card in beta"]);
    expect((await queue(["-p", "/work/beta", ...without("-p")])).code).toBe(0);
  });

  test("a missing field, a stray word or an unknown lane is refused; the owner has no use for the flag", async () => {
    for (const [flag, said] of [["--goal", "--goal"], ["--why", "--why"], ["-l", "--lane"], ["-p", "--project"]] as const) await refused(without(flag), 2, `--queue needs ${said}`);
    await refused(["-l", "gpt-9", ...without("-l")], 1, "lane must be one of");
    await refused([...GOOD, "extra words"], 2, "takes no words");
    expect([(await desk(["add", "--queue", ...GOOD], { env: env() })).code, (await cards()).length]).toEqual([2, 1]);
  });

  test("an agent can queue a card but never send it", async () => {
    const card = JSON.parse((await queue(GOOD)).out);
    const r = await desk(["--as", "worker", "send", `FD-${card.ref}`, "-y"], { env: env() });
    expect([r.code, r.err]).toEqual([1, expect.stringContaining("owner")]);
    expect((await cards()).find((c) => c.id === card.id).state).toBe("draft");
  });

  test("a sent queued card waits for the next agent to start in its place and then reaches it", async () => {
    const card = JSON.parse((await queue(GOOD)).out);
    expect((await desk(["send", `FD-${card.ref}`, "-y"])).code).toBe(0);
    expect((await rig.get(`/api/cards/${card.id}`)).json.card).toMatchObject({ state: "held", reason: "no-live-session" });
    await rig.session("late", "/work/alpha/src");
    await rig.app.loop.tick();
    expect((await rig.get(`/api/cards/${card.id}`)).json.card).toMatchObject({ state: "routed", routedTo: "proj:/work/alpha" });
    const seen = (await rig.peer.checkProject("/work/alpha", false, "late")).messages ?? [];
    expect(seen.map((m: any) => m.contextPtr.card.id)).toContain(card.id);
  });

  test("sent while an agent is live in that place, it goes there at once", async () => {
    await rig.session("live", "/work/alpha/src");
    const card = JSON.parse((await queue(GOOD)).out);
    await desk(["send", `FD-${card.ref}`, "-y"]);
    await rig.app.loop.tick();
    expect((await rig.get(`/api/cards/${card.id}`)).json.card.state).not.toBe("held");
  });
});
