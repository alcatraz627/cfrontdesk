import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CardStore } from "../src/cards.ts";
import { parseAnswer } from "../src/clerk.ts";
import { loadConfig } from "../src/config.ts";
import { readRun } from "../src/model.ts";
import { makeRig, type Rig } from "./rig.ts";

const A = "/work/alpha";
const B = "/work/beta";
let rig: Rig;
afterEach(() => {
  // A test that needs no running desk leaves this unset.
  (rig as Rig | undefined)?.stop();
  rig = undefined as unknown as Rig;
});

/** Write a small shell script that stands in for a real command. */
function script(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const lines = (path: string): string[] => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []);

function clerkRig(opts: { answer: string; gate?: string }): Rig {
  return makeRig((home) => ({
    FRONTDESK_CLERK: "1",
    FRONTDESK_CLERK_BIN: script(join(home, "model"), `cat > "${join(home, "prompt.txt")}"\necho ran >> "${join(home, "calls.log")}"\necho '${opts.answer}'`),
    FRONTDESK_USAGE_GATE: opts.gate === undefined ? "" : script(join(home, "gate"), opts.gate),
  }));
}

async function twoPlaces(): Promise<void> {
  await rig.session("worker", A);
  await rig.session("other", B);
}

describe("the clerk", () => {
  test("an unsorted card gets a suggested place, shown but not applied", async () => {
    rig = clerkRig({ answer: `{"project": "${B}", "why": "mentions the beta importer"}` });
    await twoPlaces();
    await rig.post("/api/cards", { id: "u1", verb: "task", text: "fix the beta importer" });
    await rig.app.loop.tick();
    await rig.app.loop.clerking;
    const waiting = (await rig.get("/api/waiting")).json;
    expect([(rig.app.loop as any).helpers.clerk.lastNote, rig.app.loop.lastError]).toEqual([null, null]);    expect(waiting.hints.u1).toMatchObject({ project: B, why: "mentions the beta importer" });
    const card = (await rig.get("/api/cards/u1")).json.card;
    expect(card).toMatchObject({ project: null, state: "held", verb: "task" });
    expect(readFileSync(join(rig.home, "prompt.txt"), "utf8")).toContain(A);
  });

  test("a card is looked at once, and a card with a place is never looked at", async () => {
    rig = clerkRig({ answer: `{"project": null, "why": "unclear"}` });
    await twoPlaces();
    await rig.post("/api/cards", { id: "u2", verb: "note", text: "hm" });
    await rig.post("/api/cards", { id: "p1", verb: "note", text: "for alpha", project: A });
    for (let i = 0; i < 3; i++) {
      await rig.app.loop.tick();
      await rig.app.loop.clerking;
    }
    expect(lines(join(rig.home, "calls.log")).length).toBe(1);
    expect((await rig.get("/api/waiting")).json.hints).toEqual({});
  });

  test("when the usage gate says wait, no model call is made", async () => {
    rig = clerkRig({ answer: `{"project": "${B}", "why": "x"}`, gate: "exit 1" });
    await twoPlaces();
    await rig.post("/api/cards", { id: "u3", verb: "note", text: "anything" });
    await rig.app.loop.tick();
    await rig.app.loop.clerking;
    expect(lines(join(rig.home, "calls.log"))).toEqual([]);
  });

  test("with the clerk switched off, nothing is called", async () => {
    rig = makeRig((home) => ({ FRONTDESK_CLERK_BIN: script(join(home, "model"), `echo ran >> "${join(home, "calls.log")}"`) }));
    await twoPlaces();
    await rig.post("/api/cards", { id: "u4", verb: "note", text: "anything" });
    await rig.app.loop.tick();
    await rig.app.loop.clerking;
    expect(lines(join(rig.home, "calls.log"))).toEqual([]);
  });

  test("a suggestion carries the model, effort and cost, the call runs stripped, and the day's cap pauses the clerk", async () => {
    rig = makeRig((home) => {
      // The CLI's own reply shape: a list of events ending in one result.
      const reply = [{ type: "system" }, { type: "result", result: JSON.stringify({ project: B, why: "beta" }), total_cost_usd: 0.0005, duration_ms: 900, is_error: false, modelUsage: { "claude-haiku-5-5": {} } }];
      writeFileSync(join(home, "reply.json"), JSON.stringify(reply));
      return {
        FRONTDESK_CLERK: "1",
        FRONTDESK_CLERK_DAILY_USD: "0.0012",
        FRONTDESK_CLERK_BIN: script(join(home, "model"), `printf '%s\\n' "$@" > "${join(home, "args.txt")}"\necho ran >> "${join(home, "calls.log")}"\ncat "${join(home, "reply.json")}"`),
        FRONTDESK_USAGE_GATE: "",
      };
    });
    await twoPlaces();
    await rig.post("/api/cards", { id: "c1", verb: "task", text: "the beta importer" });
    await rig.app.loop.tick();
    await rig.app.loop.clerking;
    expect((await rig.get("/api/waiting")).json.hints.c1).toMatchObject({ project: B, model: "claude-haiku-5-5", effort: "low", costUsd: 0.0005 });
    const args = lines(join(rig.home, "args.txt"));
    expect(args.slice(0, 3)).toEqual(["-p", "--model", "haiku"]);
    expect(args).toEqual(expect.arrayContaining(["--tools", "--setting-sources", "--strict-mcp-config", "--no-session-persistence"]));
    // The call may spend only what is left of the day, here the whole $0.0012 cap.
    expect(args[args.indexOf("--max-budget-usd") + 1]).toBe("0.0012");
    await rig.post("/api/cards", { id: "c2", verb: "task", text: "another" });
    await rig.app.loop.tick();
    await rig.app.loop.clerking;
    expect(lines(join(rig.home, "calls.log")).length).toBe(1);
    expect((await rig.get("/api/health")).json.clerk).toMatchObject({ state: "paused", spentTodayUsd: 0.0005 });
    // Over the cap stays a pause even with no card left to look at.
    await rig.post("/api/cards/c2/close", {});
    await rig.app.loop.tick();
    await rig.app.loop.clerking;
    expect((await rig.get("/api/health")).json.clerk.state).toBe("paused");
  });

  test("a failed call keeps its cost, a cap that is not a number falls back, and a half-done upgrade finishes", () => {
    const failed = readRun(JSON.stringify({ type: "result", subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 0.021, modelUsage: { "claude-haiku-5-5": {} } }), { model: "haiku", effort: "low" }, 10, false);
    expect(failed).toMatchObject({ ok: false, costUsd: 0.021, model: "claude-haiku-5-5" });
    expect(readRun(JSON.stringify({ result: "words", total_cost_usd: 0.001 }), { model: "haiku", effort: "low" }, 10, true)).toMatchObject({ ok: true, text: "words", costUsd: 0.001 });
    expect(loadConfig({ FRONTDESK_CLERK_DAILY_USD: "$0.25" }).clerk.dailyUsd).toBe(0.25);
    expect(loadConfig({ FRONTDESK_CLERK_DAILY_USD: "1e309" }).clerk.dailyUsd).toBe(0.25);
    expect(loadConfig({ FRONTDESK_CLERK_DAILY_USD: "0.5" }).clerk.dailyUsd).toBe(0.5);
    const path = join(mkdtempSync(join(tmpdir(), "fd-hints-")), "db.sqlite");
    new CardStore(path).close();
    const db = new Database(path);
    db.exec("CREATE TABLE hints_old AS SELECT card_id, ts, project, why FROM hints; DROP TABLE hints; ALTER TABLE hints_old RENAME TO hints; ALTER TABLE hints ADD COLUMN model TEXT");
    db.close();
    const store = new CardStore(path);
    store.addHint("x", 1, null, "why");
    store.setHint("x", null, "why", { model: "m", effort: "low", costUsd: 0.001 });
    expect(store.hints().get("x")).toMatchObject({ model: "m", effort: "low", costUsd: 0.001 });
    store.close();
  });

  test("a reply naming a place that is not on the list is no suggestion", () => {
    expect(parseAnswer('{"project": "/etc", "why": "go here"}', [A, B]).project).toBeNull();
    expect(parseAnswer("sure! I think alpha", [A, B]).project).toBeNull();
    expect(parseAnswer(`noise {"project": "${A}", "why": "fits"} noise`, [A, B])).toEqual({ project: A, why: "fits" });
  });
});

describe("the goal link", () => {
  function goalRig(): Rig {
    return makeRig((home) => ({
      FRONTDESK_GOAL_LINK: "1",
      FRONTDESK_GS: script(join(home, "gs"), [
        `echo "$@" >> "${join(home, "gs.log")}"`,
        `if [ "$1" = list ]; then echo "abc123def456  live  a goal"; fi`,
        `if [ "$1" = show ]; then echo '{"projects":["/work/alpha"],"milestones":[{"id":"m1","status":"met"},{"id":"m2","status":"open"}],"tasks":[]}'; fi`,
      ].join("\n")),
    }));
  }

  async function sendAndTake(id: string, verb: string, terminal = true, declined = false): Promise<void> {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id, verb, text: "add a retry to the uploader", session: "worker" });
    await rig.app.loop.tick();
    const mail = (await rig.peer.check("worker", false)).messages ?? (await rig.peer.check("worker", false));
    const m = (Array.isArray(mail) ? mail : mail.messages)[0];
    if (declined) await rig.peer.reply({ from: "worker", corrId: m.id, body: "not mine", terminal: true, declined: true });
    else await rig.peer.reply({ from: "worker", corrId: m.id, body: "on it", terminal });
    await rig.app.loop.tick();
    await rig.app.loop.tick();
  }

  const taskCalls = (): string[] => lines(join(rig.home, "gs.log")).filter((l) => l.startsWith("task "));

  test("a task card an agent takes is filed once on the project's open milestone", async () => {
    rig = goalRig();
    await sendAndTake("t1", "task", false);
    expect(taskCalls()).toEqual(["task --note card:t1 -- abc123def456 m2 add a retry to the uploader"]);
    const thread = (await rig.get("/api/cards/t1")).json.thread;
    expect(thread.some((e: any) => e.from === "frontdesk" && /goal abc123def456/.test(e.body))).toBe(true);
  });

  test("a goal for another folder with the same name gets no row", async () => {
    rig = goalRig();
    await rig.session("worker", "/archive/alpha");
    await rig.post("/api/cards", { id: "t2", verb: "task", text: "tidy up", session: "worker" });
    await rig.app.loop.tick();
    const m = (await rig.peer.check("worker", false)).messages[0];
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "on it", terminal: false });
    await rig.app.loop.tick();
    expect(taskCalls()).toEqual([]);
  });

  test("a question is never filed as work", async () => {
    rig = goalRig();
    await sendAndTake("q1", "ask");
    expect(taskCalls()).toEqual([]);
  });
});

describe("drafting a gcc proposal from a card", () => {
  const DRAFT = JSON.stringify({ title: "Let cards become proposals", body: "Owners lose ideas. Add a button.", category: "scripts", effort: "small", tags: ["Frontdesk UI", "x"] });
  function proposalRig(opts: { answer?: string; propose?: string; gate?: string } = {}): Rig {
    return makeRig((home) => ({
      FRONTDESK_CLERK_BIN: script(join(home, "model"), `echo "$3" >> "${join(home, "models.log")}"\ncat > "${join(home, "prompt.txt")}"\necho '${opts.answer ?? DRAFT}'`),
      FRONTDESK_PROPOSE: script(join(home, "propose"), opts.propose ?? `printf '%s\\n' "$@" > "${join(home, "filed.txt")}"\necho "✓ filed prop-20261206-120000-ab"`),
      FRONTDESK_USAGE_GATE: opts.gate === undefined ? "" : script(join(home, "gate"), opts.gate),
      FRONTDESK_PROPOSAL_MODELS: "haiku,sonnet",
    }));
  }

  test("the owner's chosen model drafts it, and nothing is filed until they approve", async () => {
    rig = proposalRig();
    await rig.post("/api/cards", { id: "p1", verb: "task", text: "file gcc proposals from cards" });
    expect((await rig.get("/api/proposals/models")).json.models).toEqual(["haiku", "sonnet"]);
    const d = await rig.post("/api/cards/p1/proposal/draft", { model: "sonnet" });
    expect(d.json.draft).toMatchObject({ title: "Let cards become proposals", category: "scripts", effort: "small", tags: ["frontdesk-ui", "x"] });
    expect(lines(join(rig.home, "models.log"))).toEqual(["sonnet"]);
    // A stand-in that prints plain text still names the model it was asked for.
    expect(d.json.by).toMatchObject({ model: "sonnet", effort: "medium", costUsd: null });
    expect(readFileSync(join(rig.home, "prompt.txt"), "utf8")).toContain("file gcc proposals from cards");
    expect(existsSync(join(rig.home, "filed.txt"))).toBe(false);

    const f = await rig.post("/api/cards/p1/proposal/file", { ...d.json.draft, title: "Edited by the owner" });
    expect(f.json).toMatchObject({ id: "prop-20261206-120000-ab", outcome: "filed" });
    const args = lines(join(rig.home, "filed.txt"));
    expect(args.slice(0, 3)).toEqual(["add", "--title", "Edited by the owner"]);
    expect(args[args.indexOf("--tags") + 1]).toBe("frontdesk card:FD-1 frontdesk-ui x");

    // The same proposal filed again, from another tab or twice at once, is refused and propose.sh runs no more.
    const again = { ...d.json.draft, title: "Edited by the owner" };
    expect([(await rig.post("/api/cards/p1/proposal/file", again)).status, (await rig.post("/api/cards/p1/proposal/file", again)).json.error.code]).toEqual([409, "duplicate"]);
    const both = await Promise.all([rig.post("/api/cards/p1/proposal/file", { ...again, title: "A second idea" }), rig.post("/api/cards/p1/proposal/file", { ...again, title: "A second idea" })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await rig.get("/api/cards/p1")).json.thread.filter((e: any) => e.kind === "notice")).toHaveLength(2);
  });

  test("a model not on the list, a closed usage gate, and a refused filing each say why", async () => {
    rig = proposalRig({ gate: "exit 1", propose: "echo 'propose add: invalid --effort' >&2; exit 2" });
    await rig.post("/api/cards", { id: "p2", verb: "note", text: "idea" });
    expect((await rig.post("/api/cards/p2/proposal/draft", { model: "gpt" })).json.error.code).toBe("bad_model");
    const gated = await rig.post("/api/cards/p2/proposal/draft", { model: "haiku" });
    expect([gated.status, gated.json.error.code]).toEqual([429, "gated"]);
    expect(existsSync(join(rig.home, "models.log"))).toBe(false);
    const refused = await rig.post("/api/cards/p2/proposal/file", { title: "t", body: "b", category: "docs", effort: "small", tags: [] });
    expect([refused.status, refused.json.error.message]).toEqual([502, "propose add: invalid --effort"]);
    expect((await rig.post("/api/cards/p2/proposal/file", { title: "", body: "b" })).json.error.code).toBe("bad_draft");
  });
});
