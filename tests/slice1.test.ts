/**
 * Cards end to end against a real (scratch) broker: post over HTTP, see the
 * message arrive at a pretend session, answer it, and read the result back.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CardStore } from "../src/cards.ts";
import { takeCard } from "../src/http.ts";
import { Loop } from "../src/loop.ts";
import { IpcClient as rig_Client, makeRig, OWNER_SESSIONS, TEST_PASSWORD, type Rig } from "./rig.ts";

let rig: Rig;
beforeEach(() => {
  rig = makeRig();
});
afterEach(() => rig.stop());

const A = "/work/alpha";

async function inbox(alias: string): Promise<any[]> {
  return (await (alias === "user" ? rig.owner : rig.peer).check(alias, false)).messages ?? [];
}

describe("an ask card to a live session", () => {
  test("arrives as a question from the owner and is tracked to its answer", async () => {
    await rig.session("worker", A);
    const posted = await rig.post("/api/cards", { id: "c1", verb: "ask", text: "Which port does the hub use?", session: "worker" });
    expect(posted.status).toBe(200);
    expect(posted.json.card.state).toBe("routed");
    expect(posted.json.card.routedTo).toBe("worker");

    const mail = await inbox("worker");
    expect(mail).toHaveLength(1);
    expect(mail[0].kind).toBe("query");
    expect(mail[0].fromAlias).toBe("user");
    expect(mail[0].body).toContain("Which port does the hub use?");
    expect(mail[0].contextPtr.card.id).toBe("c1");

    await rig.peer.reply({ from: "worker", corrId: mail[0].id, body: "looking", terminal: false });
    await rig.app.loop.tick();
    expect((await rig.get("/api/cards/c1")).json.card.state).toBe("claimed");

    await rig.peer.reply({ from: "worker", corrId: mail[0].id, body: "3999", terminal: true });
    await rig.app.loop.tick();
    const done = await rig.get("/api/cards/c1");
    expect(done.json.card.state).toBe("answered");
    expect(done.json.thread.map((e: any) => e.kind)).toEqual(["sent", "progress", "reply"]);
    expect(done.json.thread[2].body).toBe("3999");

    const waiting = await rig.get("/api/waiting");
    expect(waiting.json.replies.map((r: any) => r.card.id)).toEqual(["c1"]);
    expect(waiting.json.replies[0].last.body).toBe("3999");
  });

  test("reading replies leaves the owner's mailbox untouched for other readers", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "c1", verb: "ask", text: "ping?", session: "worker" });
    const [m] = await inbox("worker");
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "pong", terminal: true });
    await rig.app.loop.tick();
    await rig.app.loop.tick();
    expect((await inbox("user")).map((x: any) => x.body)).toContain("pong");
  });

  test("posting the same card twice sends one message", async () => {
    await rig.session("worker", A);
    const first = await rig.post("/api/cards", { id: "dup", verb: "ask", text: "once?", session: "worker" });
    const second = await rig.post("/api/cards", { id: "dup", verb: "ask", text: "once?", session: "worker" });
    expect(first.json.created).toBe(true);
    expect(second.json.created).toBe(false);
    expect(await inbox("worker")).toHaveLength(1);
  });

  test("is marked delivered once the session has been shown it", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "c1", verb: "ask", text: "seen?", session: "worker" });
    await rig.peer.deliver("worker", "hook");
    await rig.app.loop.tick();
    expect((await rig.get("/api/cards/c1")).json.card.state).toBe("delivered");
  });
});

describe("verbs", () => {
  test("a note is an inform that nobody owes an answer to; a task and a steer are requests", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "n", verb: "note", text: "the hub moved to 3999", session: "worker" });
    await rig.post("/api/cards", { id: "t", verb: "task", text: "add a health route", session: "worker" });
    await rig.post("/api/cards", { id: "s", verb: "steer", text: "stay off the build folder", session: "worker" });
    const mail = await inbox("worker");
    const kindOf = (id: string): string => mail.find((m: any) => m.contextPtr.card.id === id).kind;
    expect(kindOf("n")).toBe("inform");
    expect(kindOf("t")).toBe("request");
    expect(kindOf("s")).toBe("request");
    const note = mail.find((m: any) => m.contextPtr.card.id === "n");
    expect((await rig.owner.status(note.id, "user")).awaiting).toBeNull();
  });

  test("a side task is a request, headed as a side task", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "sd", verb: "side", text: "summarise the latest video", session: "worker" });
    const [m] = await inbox("worker");
    expect(m.kind).toBe("request");
    expect(m.body).toStartWith("Owner card sd (side)");
    expect(m.contextPtr.card.verb).toBe("side");
  });
});

describe("lanes", () => {
  test("a card gets the default lane unless one is picked, and the agent is told which", async () => {
    await rig.session("worker", A);
    expect((await rig.post("/api/cards", { id: "l1", verb: "task", text: "plain", session: "worker" })).json.card.lane).toBe("opus");
    expect((await rig.post("/api/cards", { id: "l2", verb: "task", text: "hard one", session: "worker", lane: "fable" })).json.card.lane).toBe("fable");
    const mail = await inbox("worker");
    const l2 = mail.find((m: any) => m.contextPtr.card.id === "l2");
    expect(l2.contextPtr.card.lane).toBe("fable");
    // claude-ipc shows the lane from the card's fields, so the message text stays the card's own words.
    expect(l2.body).not.toContain("Lane:");
    expect((await rig.get("/api/health")).json.lanes).toEqual({ list: ["opus", "fable", "sonnet"], fallback: "opus" });
  });

  test("a lane not on the list is refused, and a draft's lane can be changed", async () => {
    const bad = await rig.post("/api/cards", { id: "l3", verb: "task", text: "x", lane: "gpt-9" });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe("bad_lane");
    await rig.post("/api/cards", { id: "l4", verb: "task", text: "x", draft: true });
    expect((await rig.post("/api/cards/l4/edit", { lane: "sonnet" })).json.card.lane).toBe("sonnet");
    expect((await rig.post("/api/cards/l4/edit", { lane: "gpt-9" })).status).toBe(400);
  });

  test("a card going out to an agent cannot be edited until it has gone", async () => {
    await rig.post("/api/cards", { id: "l5", verb: "task", text: "x", draft: true });
    rig.app.loop.sending.add("l5");
    expect((await rig.post("/api/cards/l5/edit", { lane: "fable" })).status).toBe(409);
    rig.app.loop.sending.delete("l5");
    expect((await rig.post("/api/cards/l5/edit", { lane: "fable" })).json.card.lane).toBe("fable");
  });

  test("a card taken before is handed back even if its lane is no longer listed; one held on the Pi gets the default", async () => {
    const today = { store: rig.app.store, loop: rig.app.loop, ownerKeys: "/nowhere", lanes: { list: ["opus"], fallback: "opus" } };
    await rig.post("/api/cards", { id: "l6", verb: "task", text: "x", lane: "sonnet" });
    const again = await takeCard(today, { id: "l6", verb: "task", text: "x", lane: "sonnet" });
    expect([again.created, again.card.lane]).toEqual([false, "sonnet"]);
    await expect(takeCard(today, { id: "l7", verb: "task", text: "x", lane: "sonnet" })).rejects.toThrow("lane must be one of opus");
    expect((await takeCard(today, { id: "l8", verb: "task", text: "x", lane: "sonnet" }, undefined, { laneFallback: true })).card.lane).toBe("opus");
    expect((await takeCard(today, { id: "l9", verb: "task", text: "x", lane: "" }, undefined, { laneFallback: true })).card.lane).toBe("opus");
  });

  test("a card edited or moved while an earlier card is going out is sent as it is now", async () => {
    const store = new CardStore(":memory:");
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const lanes: string[] = [];
    const bus = {
      ready: async () => {},
      peers: async () => [{ alias: "w", sessionId: "s", cwd: A, live: true, status: "live" }, { alias: "v", sessionId: "t", cwd: "/work/beta", live: true, status: "live" }],
      ownerMail: async () => [],
      deliveries: async () => [],
      reply: async () => {},
      cancel: async () => {},
      send: async (m: any) => {
        lanes.push(`${m.card.id}:${m.card.lane}:${m.to}`);
        if (m.card.id === "a") await gate;
        return { msgId: `m-${m.card.id}`, conversationId: null };
      },
    };
    const loop = new Loop(store, bus);
    store.add({ id: "a", verb: "task", text: "first", project: A, lane: "opus", created: 1 });
    store.add({ id: "b", verb: "task", text: "second", project: A, lane: "opus", created: 2 });
    const pass = loop.tick();
    await Bun.sleep(20);
    store.edit("b", { lane: "fable", project: "/work/beta" });
    release();
    await pass;
    expect(lanes.map((l) => l.split(":").slice(0, 2).join(":"))).toEqual(["a:opus", "b:fable"]);
    expect(lanes[1]).toContain("beta");
  });
});

describe("follow-ups while the card moves", () => {
  // A stand-in broker whose sends wait on a gate, so a reply or a close can land while one is out.
  function gatedBus(live = true, cancelGate: Promise<void> = Promise.resolve(), seen: (id: string) => string[] = () => [], conv: string | null = null, cancelFails = () => false) {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const cancels: string[] = [];
    const convs: (string | null)[] = [];
    let n = 0;
    const bus = {
      ready: async () => {},
      peers: async () => [{ alias: "w", sessionId: "s", cwd: A, live, status: live ? "live" : "offline" }],
      ownerMail: async () => [],
      deliveries: async (id: string) => seen(id),
      reply: async () => {},
      cancel: async (id: string) => { await cancelGate; if (cancelFails()) throw new Error("broker away"); cancels.push(id); },
      send: async (m: any) => { convs.push(m.conversationId ?? null); await gate; n += 1; return { msgId: `f${n}`, conversationId: m.conversationId ?? conv }; },
    };
    return { bus, cancels, release, convs };
  }
  function withAgent(store: CardStore, id: string): void {
    store.add({ id, verb: "task", text: "back up the photos", project: A, created: 1 });
    store.move(id, "routed", { routedTo: "w", sentMsg: `m-${id}` });
    store.addEntry({ cardId: id, msgId: `m-${id}`, kind: "sent", from: "user", body: "back up the photos", ts: 1 });
  }

  test("an answer that lands while a follow-up goes out stays the answer", async () => {
    const store = new CardStore(":memory:");
    const { bus, release } = gatedBus();
    const loop = new Loop(store, bus);
    withAgent(store, "c1");
    store.move("c1", "claimed");
    const asking = loop.followUp("c1", "and the videos?");
    await Bun.sleep(10);
    store.addEntry({ cardId: "c1", msgId: "r1", kind: "reply", from: "w", body: "Done.", ts: 2 });
    store.move("c1", "answered");
    release();
    expect((await asking).state).toBe("answered");
  });

  test("a card closed while a follow-up goes out takes the follow-up back", async () => {
    const store = new CardStore(":memory:");
    const { bus, cancels, release } = gatedBus();
    const loop = new Loop(store, bus);
    withAgent(store, "c2");
    const asking = loop.followUp("c2", "and the videos?");
    await Bun.sleep(10);
    await loop.close("c2");
    release();
    expect((await asking).state).toBe("closed");
    expect(cancels).toContain("f1");
  });

  test("a follow-up that finishes sending while the card is being closed takes itself back", async () => {
    const store = new CardStore(":memory:");
    let letCancel = () => {};
    const cancelGate = new Promise<void>((r) => (letCancel = r));
    const { bus, cancels, release } = gatedBus(true, cancelGate);
    const loop = new Loop(store, bus);
    withAgent(store, "c6");
    store.addEntry({ cardId: "c6", msgId: "r1", kind: "reply", from: "w", body: "Done.", ts: 2 });
    store.move("c6", "answered");
    const asking = loop.followUp("c6", "and the videos?");
    await Bun.sleep(10);
    const closing = loop.close("c6");
    release();
    await Bun.sleep(10);
    letCancel();
    await closing;
    await asking;
    expect(store.get("c6").state).toBe("closed");
    expect(cancels).toContain("f1");
  });

  test("a follow-up leaves a delivered card delivered, and a need raised during the send stays", async () => {
    const store = new CardStore(":memory:");
    const { bus, release } = gatedBus();
    const loop = new Loop(store, bus);
    withAgent(store, "c7");
    store.move("c7", "delivered");
    const asking = loop.followUp("c7", "and the videos?");
    await Bun.sleep(10);
    store.setNeedsOwner("c7", { why: "choose the backup bucket", by: "w" });
    release();
    const after = await asking;
    expect(after.state).toBe("delivered");
    expect(after.needsOwner?.why).toBe("choose the backup bucket");
  });

  test("a need whose reason changed during the send stays, and the broker's conversation is kept", async () => {
    const store = new CardStore(":memory:");
    const { bus, release } = gatedBus(true, Promise.resolve(), () => [], "conv-9");
    const loop = new Loop(store, bus);
    withAgent(store, "c8");
    store.move("c8", "delivered");
    store.setNeedsOwner("c8", { why: "choose a region", by: "w" });
    const asking = loop.followUp("c8", "use us-east");
    await Bun.sleep(10);
    store.setNeedsOwner("c8", { why: "choose a backup bucket", by: "w" });
    release();
    const after = await asking;
    expect(after.needsOwner?.why).toBe("choose a backup bucket");
    expect(after.conversationId).toBe("conv-9");
  });

  test("an agent that saw the task but not a later follow-up keeps the card", async () => {
    const store = new CardStore(":memory:");
    const { bus } = gatedBus(false, Promise.resolve(), (id) => (id === "m-c9" ? ["delivered"] : []));
    const loop = new Loop(store, bus);
    withAgent(store, "c9");
    store.addEntry({ cardId: "c9", msgId: "q2", kind: "sent", from: "user", body: "include videos", ts: 2 });
    await loop.tick();
    // Not pulled back, and not shown as seen: the agent has not opened the newest message.
    expect(store.get("c9").state).toBe("routed");
  });

  test("a reminder that repeats the card's words does not hide that the agent saw the card", async () => {
    const store = new CardStore(":memory:");
    const { bus } = gatedBus(false, Promise.resolve(), (id) => (id === "m-c11" ? ["delivered"] : []));
    const loop = new Loop(store, bus);
    withAgent(store, "c11");
    store.addEntry({ cardId: "c11", msgId: "q2", kind: "sent", from: "user", body: "back up the photos", ts: 2 });
    await loop.tick();
    expect(store.get("c11").state).toBe("routed");
  });

  test("a close the broker could not finish still closes, is noted, and closing again retries it", async () => {
    const store = new CardStore(":memory:");
    let away = true;
    const { bus, cancels } = gatedBus(true, Promise.resolve(), () => [], null, () => away);
    const loop = new Loop(store, bus);
    withAgent(store, "c12");
    expect((await loop.close("c12")).state).toBe("closed");
    expect(loop.lastError).toContain("not taken back");
    away = false;
    await loop.close("c12");
    expect(cancels).toContain("m-c12");
  });

  test("two follow-ups sent at once share one conversation", async () => {
    const store = new CardStore(":memory:");
    const { bus, release, convs } = gatedBus(true, Promise.resolve(), () => [], "conv-A");
    const loop = new Loop(store, bus);
    store.add({ id: "c13", verb: "note", text: "the deploy finished", project: A, created: 1 });
    store.move("c13", "routed", { routedTo: "w", sentMsg: "m-c13" });
    store.move("c13", "delivered");
    const one = loop.followUp("c13", "check photos");
    const two = loop.followUp("c13", "check videos");
    await Bun.sleep(10);
    release();
    await Promise.all([one, two]);
    expect(convs).toEqual([null, "conv-A"]);
  });

  test("a card resent before the desk marked its sends still counts only its latest send", async () => {
    const store = new CardStore(":memory:");
    const { bus } = gatedBus(false, Promise.resolve(), (id) => (id === "old" ? ["consumed"] : []));
    const loop = new Loop(store, bus);
    store.add({ id: "c14", verb: "task", text: "back up the photos", project: A, created: 1 });
    store.move("c14", "routed", { routedTo: "w" });
    store.addEntry({ cardId: "c14", msgId: "old", kind: "sent", from: "user", body: "back up the photos", ts: 1 });
    store.addEntry({ cardId: "c14", msgId: "new", kind: "sent", from: "user", body: "back up the photos", ts: 2 });
    await loop.tick();
    expect(store.get("c14").state).toBe("held");
  });

  test("closing a card again withdraws its questions again", async () => {
    const store = new CardStore(":memory:");
    const { bus, cancels } = gatedBus();
    const loop = new Loop(store, bus);
    withAgent(store, "c10");
    store.move("c10", "closed");
    await loop.close("c10");
    expect(cancels).toContain("m-c10");
  });

  test("closing an answered card withdraws a follow-up the agent never answered", async () => {
    const store = new CardStore(":memory:");
    const { bus, cancels } = gatedBus();
    const loop = new Loop(store, bus);
    withAgent(store, "c3");
    store.addEntry({ cardId: "c3", msgId: "q2", kind: "sent", from: "user", body: "and the videos?", ts: 2 });
    store.addEntry({ cardId: "c3", msgId: "r1", kind: "reply", from: "w", body: "Done.", ts: 3 });
    store.move("c3", "answered");
    await loop.close("c3");
    expect(cancels).toContain("q2");
  });

  test("a card its agent has replied on waits for that agent instead of being sent again", async () => {
    const store = new CardStore(":memory:");
    const { bus } = gatedBus(false);
    const loop = new Loop(store, bus);
    withAgent(store, "c4");
    store.addEntry({ cardId: "c4", msgId: "p1", kind: "progress", from: "w", body: "On it.", ts: 2 });
    withAgent(store, "c5");
    await loop.tick();
    expect(store.get("c4").state).toBe("routed");
    expect(store.get("c5").state).toBe("held");
  });
});

describe("a receipt that is not an answer", () => {
  test("goes back to the agent as progress, and the next reply answers the card", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "r1", verb: "task", text: "back up the photos", session: "worker" });
    const [m] = await inbox("worker");
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "On it.", terminal: true });
    await rig.app.loop.tick();
    expect((await rig.get("/api/cards/r1")).json.card.state).toBe("answered");

    const receipt = (await rig.get("/api/cards/r1")).json.thread.at(-1).msgId;
    expect((await rig.post("/api/cards/r1/not-answer", {})).status).toBe(400);
    const back = await rig.post("/api/cards/r1/not-answer", { msgId: receipt });
    expect(back.json.card.state).toBe("claimed");
    expect((await rig.get("/api/cards/r1")).json.thread.map((e: any) => e.kind)).toEqual(["sent", "progress", "sent"]);
    // The agent is asked again, so the broker holds the ask open until the real answer.
    const asked = (await inbox("worker")).at(-1);
    expect([asked.kind, asked.body]).toEqual(["query", expect.stringContaining("That was a receipt, not the answer.")]);
    expect((await rig.get("/api/waiting")).json.replies.map((r: any) => r.card.id)).not.toContain("r1");

    await rig.peer.reply({ from: "worker", corrId: asked.id, body: "Done: 412 photos backed up.", terminal: true });
    await rig.app.loop.tick();
    const done = await rig.get("/api/cards/r1");
    expect(done.json.card.state).toBe("answered");
    expect(done.json.thread.map((e: any) => e.kind)).toEqual(["sent", "progress", "sent", "reply"]);
  });

  test("a card's version moves on every change to it or its thread", async () => {
    const store = rig.app.store;
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "v1", verb: "task", text: "count the logs", session: "worker" });
    const at = () => store.get("v1").version;
    const seen: number[] = [at()];
    const [m] = await inbox("worker");
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "Twelve.", terminal: true });
    await rig.app.loop.tick();
    seen.push(at());
    const reply = store.thread("v1").at(-1)!.msgId;
    store.notAnswer("v1", reply);
    seen.push(at());
    store.addEntry({ cardId: "v1", msgId: "v1-p", kind: "progress", from: "worker", body: "Counting.", ts: 9 });
    seen.push(at());
    expect(seen.every((v, i) => i === 0 || v > seen[i - 1]!)).toBe(true);
  });

  test("the database moves the version for any write to a card's thread, whoever makes it", () => {
    const file = join(mkdtempSync(join(tmpdir(), "fd-version-")), "desk.sqlite");
    const store = new CardStore(file);
    store.add({ id: "v2", verb: "note", text: "a note", project: A });
    store.addEntry({ cardId: "v2", msgId: "v2-a", kind: "progress", from: "w", body: "one", ts: 1 });
    const raw = new Database(file);
    const at = () => store.get("v2").version;
    const before = at();
    raw.query("UPDATE entries SET body = 'two' WHERE msg_id = 'v2-a'").run();
    const afterChange = at();
    raw.query("DELETE FROM entries WHERE msg_id = 'v2-a'").run();
    const afterDrop = at();
    store.addHint("v2", 2, A, "it is about the logs");
    const afterHint = at();
    store.setHint("v2", A, "it is about the logs, really");
    expect([afterChange > before, afterDrop > afterChange, afterHint > afterDrop, at() > afterHint]).toEqual([true, true, true, true]);
    raw.close();
  });

  test("a card that names another moves the named card's version, on create, edit and reply", async () => {
    const store = rig.app.store;
    await rig.post("/api/cards", { id: "n1", verb: "note", text: "the first", project: A });
    const ref = store.get("n1").ref;
    const at = () => store.get("n1").version;
    const seen = [at()];
    await rig.post("/api/cards", { id: "n2", verb: "note", text: `blocked by FD-${ref}`, project: A });
    seen.push(at());
    await rig.post("/api/cards", { id: "n3", verb: "note", text: "nothing yet", project: A, draft: true });
    await rig.post("/api/cards/n3/edit", { text: `also see FD-${ref}` });
    seen.push(at());
    store.addEntry({ cardId: "n2", msgId: "n2-r", kind: "reply", from: "w", body: `done, FD-${ref} too`, ts: 3 });
    seen.push(at());
    expect(seen.every((v, i) => i === 0 || v > seen[i - 1]!)).toBe(true);
  });

  test("a page from an older build is asked to reload before it writes; callers without a build pass", async () => {
    const build = (await rig.get("/api/health")).json.build;
    expect(typeof build).toBe("string");
    const old = await rig.post("/api/cards", { id: "b1", verb: "note", text: "x", project: A }, { "x-frontdesk": "1", "x-fd-build": "0000old" });
    expect([old.status, old.json.error.code]).toEqual([409, "reload"]);
    expect((await rig.post("/api/cards", { id: "b2", verb: "note", text: "x", project: A }, { "x-frontdesk": "1", "x-fd-build": build })).status).toBe(200);
    expect((await rig.post("/api/cards", { id: "b3", verb: "note", text: "x", project: A })).status).toBe(200);
    // The page is served carrying that same build, so it never stamps writes with one it did not load.
    const page = await (await fetch(rig.app.url + "/")).text();
    expect(page).toContain(`<meta name="fd-build" content="${build}">`);
  });

  test("a close from the card as drawn stops once the card has changed or a message is going out", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "r2", verb: "task", text: "tidy the docs", session: "worker" });
    const version = async () => (await rig.get("/api/cards/r2")).json.card.version;
    const drawn = await version();
    const [m] = await inbox("worker");
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "Done, two links fixed.", terminal: true });
    await rig.app.loop.tick();
    const stale = await rig.post("/api/cards/r2/close", { version: drawn });
    expect([stale.status, stale.json.error.code]).toEqual([409, "changed"]);
    const answered = await version();
    await rig.post("/api/cards/r2/followup", { text: "And the images?" });
    expect((await rig.post("/api/cards/r2/close", { version: answered })).json.error.code).toBe("changed");
    rig.app.loop.sending.add("r2");
    const busy = await rig.post("/api/cards/r2/close", { version: await version() });
    expect([busy.status, busy.json.error.code]).toEqual([409, "sending"]);
    rig.app.loop.sending.delete("r2");
    expect((await rig.post("/api/cards/r2/close", { version: await version() })).json.card.state).toBe("closed");
  });

  test("a repeated close closes again, a bodyless close works, and a bad version is refused", async () => {
    await rig.post("/api/cards", { id: "r3", verb: "task", text: "check the backups" });
    expect((await rig.post("/api/cards/r3/edit", undefined)).status).toBe(400);
    expect((await rig.post("/api/cards/r3/close", { version: "3" })).status).toBe(400);
    expect((await rig.post("/api/cards/r3/close", { seen: "m1" })).json.error.code).toBe("reload");
    const drawn = (await rig.get("/api/cards/r3")).json.card.version;
    expect((await rig.post("/api/cards/r3/close", { version: drawn })).json.card.state).toBe("closed");
    expect((await rig.post("/api/cards/r3/close", { version: drawn })).json.card.state).toBe("closed");
    await rig.post("/api/cards", { id: "r3b", verb: "task", text: "check the restores" });
    expect((await rig.post("/api/cards/r3b/close", undefined)).json.card.state).toBe("closed");
    await rig.post("/api/cards", { id: "r3c", verb: "task", text: "check the mirrors" });
    expect((await rig.post("/api/cards/r3c/close", true)).json.card.state).toBe("closed");
  });

  test("a move made from the card as drawn stops once the card has changed", async () => {
    await rig.post("/api/cards", { id: "mv1", verb: "task", text: "sort the photos", project: A });
    const drawn = (await rig.get("/api/cards/mv1")).json.card.version;
    await rig.post("/api/cards/mv1/edit", { text: "sort the photos by year" });
    const stale = await rig.post("/api/cards/mv1/move", { project: "/work/beta", version: drawn });
    expect([stale.status, stale.json.error.code]).toEqual([409, "changed"]);
    const now = (await rig.get("/api/cards/mv1")).json.card.version;
    rig.app.loop.sending.add("mv1");
    expect((await rig.post("/api/cards/mv1/move", { project: "/work/beta", version: now })).json.error.code).toBe("sending");
    rig.app.loop.sending.delete("mv1");
    expect((await rig.post("/api/cards/mv1/move", { project: "/work/beta", version: now })).json.card.project).toBe("/work/beta");
  });

  test("is refused on a card that has no answer", async () => {
    await rig.post("/api/cards", { id: "r2", verb: "task", text: "x" });
    expect((await rig.post("/api/cards/r2/not-answer", { msgId: "m" })).status).toBe(409);
  });

  test("leaves a newer reply alone: the real answer may have landed while the owner read the receipt", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "r3", verb: "task", text: "back up the photos", session: "worker" });
    const [m] = await inbox("worker");
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "On it.", terminal: true });
    await rig.app.loop.tick();
    const receipt = (await rig.get("/api/cards/r3")).json.thread.at(-1).msgId;
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "Done.", terminal: true });
    await rig.app.loop.tick();
    expect((await rig.post("/api/cards/r3/not-answer", { msgId: receipt })).status).toBe(409);
    expect((await rig.get("/api/cards/r3")).json.card.state).toBe("answered");
  });
});

describe("a card for a project", () => {
  test("waits while nobody is working there, then goes to the project mailbox", async () => {
    const held = await rig.post("/api/cards", { id: "p1", verb: "task", text: "write the readme", project: A });
    expect(held.json.card.state).toBe("held");
    expect(held.json.card.reason).toBe("no-live-session");

    await rig.session("late", `${A}/src`);
    await rig.app.loop.tick();
    const card = (await rig.get("/api/cards/p1")).json.card;
    expect(card.state).toBe("routed");
    expect(card.routedTo).toBe(`proj:${A}`);
    const seen = (await rig.peer.checkProject(A, false, "late")).messages ?? [];
    expect(seen.map((m: any) => m.contextPtr.card.id)).toEqual(["p1"]);
  });

  test("a session elsewhere does not count as working there", async () => {
    await rig.session("other", "/work/alphabet");
    const held = await rig.post("/api/cards", { id: "p2", verb: "task", text: "x", project: A });
    expect(held.json.card.state).toBe("held");
  });

  test("with no project and no session it waits for the owner to sort it", async () => {
    const r = await rig.post("/api/cards", { id: "u1", verb: "note", text: "idea: a journal" });
    expect(r.json.card.reason).toBe("no-target");
    expect((await rig.get("/api/waiting")).json.unsorted.map((c: any) => c.id)).toEqual(["u1"]);
  });
});

describe("drafts", () => {
  test("a draft goes nowhere until it is sent, and can be rewritten first", async () => {
    await rig.session("worker", A);
    const d = await rig.post("/api/cards", { id: "d1", verb: "note", text: "frist try", session: "worker", draft: true });
    expect(d.json.card.state).toBe("draft");
    await rig.app.loop.tick();
    expect(await inbox("worker")).toHaveLength(0);

    const e = await rig.post("/api/cards/d1/edit", { text: "first try, fixed", verb: "ask" });
    expect(e.json.card.text).toBe("first try, fixed");
    expect(e.json.card.state).toBe("draft");

    const s = await rig.post("/api/cards/d1/send", {});
    expect(s.json.card.state).toBe("routed");
    const [m] = await inbox("worker");
    expect(m.kind).toBe("query");
    expect(m.body).toContain("first try, fixed");
  });

  test("a backlog card waits until it is sent, and a waiting card can be parked and released", async () => {
    await rig.session("worker", A);
    const b = await rig.post("/api/cards", { id: "b1", verb: "task", text: "later", session: "worker", backlog: true });
    expect([b.json.card.state, b.json.card.backlog]).toEqual(["draft", true]);
    await rig.app.loop.tick();
    expect(await inbox("worker")).toHaveLength(0);
    const out = await rig.post("/api/cards/b1/send", {});
    expect(["routed", "delivered"]).toContain(out.json.card.state);
    expect(out.json.card.backlog).toBe(false);
    // Once an agent has it, it cannot be parked.
    expect((await rig.post("/api/cards/b1/backlog", {})).status).toBe(409);

    // Waiting for an agent that is not there, with an expiry: parked, it neither goes out nor expires.
    await rig.post("/api/cards", { id: "b2", verb: "note", text: "no one home", session: "nobody", expires: Math.floor(Date.now() / 1000) + 1 });
    expect(rig.app.store.get("b2").state).toBe("held");
    const parked = await rig.post("/api/cards/b2/backlog", {});
    expect([parked.json.card.state, parked.json.card.backlog, parked.json.card.expires, parked.json.card.reason]).toEqual(["draft", true, null, null]);
    // A plain draft can be parked too, and parking twice changes nothing.
    await rig.post("/api/cards", { id: "b3", verb: "note", text: "half written", draft: true });
    await rig.post("/api/cards/b3/backlog", {});
    expect((await rig.post("/api/cards/b3/backlog", {})).json.card.backlog).toBe(true);
  });

  test("a draft records who wrote it: the page, the phone, or a program by the name it gave", async () => {
    const page = await rig.post("/api/cards", { id: "w1", verb: "note", text: "mine", draft: true }, { "x-frontdesk": "1", origin: new URL(rig.app.url).origin });
    expect(page.json.card.writtenBy).toMatchObject({ via: "dashboard", by: null });
    const phone = await rig.post("/api/cards", { id: "w2", verb: "note", text: "from the phone", draft: true }, { "x-frontdesk": "1", "x-forwarded-for": "100.64.0.9" });
    expect(phone.json.card.writtenBy.via).toBe("phone");
    const agent = await rig.post("/api/cards", { id: "w3", verb: "task", text: "queued for you", draft: true, by: "ledger-2a" });
    expect(agent.json.card.writtenBy).toMatchObject({ via: "api", by: "ledger-2a" });
    // A program rewriting the owner's draft becomes its writer, so the page warns before Send.
    const changed = await rig.post("/api/cards/w1/edit", { text: "mine, changed by someone else" });
    expect(changed.json.card.writtenBy).toMatchObject({ via: "api", by: null });
    // A sent card carries no writer: only drafts are waiting on the owner's read.
    expect((await rig.post("/api/cards", { id: "w4", verb: "note", text: "straight out" })).json.card.writtenBy).toBeNull();
  });

  test("a card that has gone out cannot be rewritten or sent again", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "d2", verb: "ask", text: "sent?", session: "worker" });
    expect((await rig.post("/api/cards/d2/edit", { text: "changed" })).status).toBe(409);
    expect((await rig.post("/api/cards/d2/send", {})).status).toBe(409);
    expect((await inbox("worker"))[0].body).toContain("sent?");
  });

  test("a card still waiting for its first send can be rewritten", async () => {
    await rig.post("/api/cards", { id: "d3", verb: "task", text: "old words", project: A });
    const e = await rig.post("/api/cards/d3/edit", { text: "new words" });
    expect(e.json.card.text).toBe("new words");
    await rig.session("late", A);
    await rig.app.loop.tick();
    const seen = (await rig.peer.checkProject(A, false, "late")).messages ?? [];
    expect(seen[0].body).toContain("new words");
  });
});

describe("recent", () => {
  test("lists what happened across cards, newest first", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "h1", verb: "ask", text: "ping?", session: "worker" });
    const [m] = await inbox("worker");
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "pong", terminal: true });
    await rig.app.loop.tick();
    const r = (await rig.get("/api/recent")).json.recent;
    expect(r.map((x: any) => x.kind).sort()).toEqual(["created", "reply", "sent"]);
    expect(r.every((x: any) => x.card.id === "h1")).toBe(true);
  });

  test("a note frontdesk wrote says whether it filed a goal row or a proposal, and other notes say neither", async () => {
    await rig.post("/api/cards", { id: "h2", verb: "task", text: "x" });
    const at = Math.floor(Date.now() / 1000);
    rig.app.store.addEntry({ cardId: "h2", msgId: "goal-h2", kind: "notice", from: "frontdesk", body: "Filed as a row on goal abc.", ts: at });
    rig.app.store.addEntry({ cardId: "h2", msgId: "proposal:prop-1:1", kind: "notice", from: "frontdesk", body: "Filed as gcc proposal prop-1.", ts: at });
    rig.app.store.addEntry({ cardId: "h2", msgId: "m-ipc", kind: "notice", from: "ipc", body: "NO REPLY YET", ts: at });
    const notes = (await rig.get("/api/recent")).json.recent.filter((x: any) => x.kind === "notice");
    expect(notes.map((x: any) => [x.from, x.about]).sort()).toEqual([["frontdesk", "goal"], ["frontdesk", "proposal"], ["ipc", null]]);
  });
});

describe("sorting an unsorted card", () => {
  test("giving it a project sends it, and a card already with an agent cannot be re-aimed", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "s1", verb: "task", text: "tidy the docs" });
    const sorted = await rig.post("/api/cards/s1/assign", { project: A });
    expect(sorted.json.card.state).toBe("routed");
    expect(sorted.json.card.routedTo).toBe(`proj:${A}`);
    const again = await rig.post("/api/cards/s1/assign", { project: "/work/beta" });
    expect(again.status).toBe(409);
  });
});

describe("a session that goes away", () => {
  test("its unanswered card is pulled back and re-sent when it returns", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "g1", verb: "ask", text: "still there?", session: "worker" });
    await rig.peer.leave("worker");
    await rig.app.loop.tick();
    const gone = (await rig.get("/api/cards/g1")).json.card;
    expect(gone.state).toBe("held");
    expect(gone.reason).toBe("session-gone");

    await rig.session("worker", A);
    await rig.app.loop.tick();
    const back = (await rig.get("/api/cards/g1")).json.card;
    expect(back.state).toBe("routed");
    expect(back.attempts).toBe(2);
  });
});

describe("not bothering an agent twice", () => {
  test("a card an agent has already taken is never pulled back and re-sent", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "k1", verb: "task", text: "long job", session: "worker" });
    const [m] = await inbox("worker");
    await rig.peer.accept("worker", m.id);
    await rig.app.loop.tick();
    expect((await rig.get("/api/cards/k1")).json.card.state).toBe("claimed");
    await rig.peer.leave("worker");
    await rig.app.loop.tick();
    await rig.session("worker", A);
    await rig.app.loop.tick();
    const card = (await rig.get("/api/cards/k1")).json.card;
    expect(card.state).toBe("claimed");
    expect(card.attempts).toBe(1);
  });

  test("a pulled-back card takes its first message with it", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "k2", verb: "ask", text: "seen this?", session: "worker" });
    const [first] = await inbox("worker");
    await rig.peer.leave("worker");
    await rig.app.loop.tick();
    expect((await rig.owner.status(first.id, "user")).awaiting.state).toBe("cancelled");
  });

  test("closing a card withdraws its open ask", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "k3", verb: "task", text: "never mind", session: "worker" });
    const [m] = await inbox("worker");
    expect((await rig.owner.status(m.id, "user")).awaiting.state).toBe("open");
    expect((await rig.post("/api/cards/k3/close", {})).json.card.state).toBe("closed");
    expect((await rig.owner.status(m.id, "user")).awaiting.state).toBe("cancelled");
  });

  test("an answer that arrives while a card is held stops it being sent again", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "k4", verb: "ask", text: "quick one?", session: "worker" });
    const [m] = await inbox("worker");
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "yes", terminal: true });
    await rig.app.loop.tick();
    await rig.app.loop.tick();
    expect((await rig.get("/api/cards/k4")).json.card.state).toBe("answered");
    expect((await inbox("worker")).filter((x: any) => x.kind === "query")).toHaveLength(0);
  });

  test("cards held for a project go out oldest first", async () => {
    await rig.post("/api/cards", { id: "o1", verb: "note", text: "first", project: A, created: 100 });
    await rig.post("/api/cards", { id: "o2", verb: "note", text: "second", project: A, created: 200 });
    await rig.session("late", A);
    await rig.app.loop.tick();
    const seen = (await rig.peer.checkProject(A, false, "late")).messages ?? [];
    expect(seen.map((m: any) => m.contextPtr.card.id)).toEqual(["o1", "o2"]);
  });
});

describe("staying up", () => {
  test("a pass that fails does not reject, and the next pass works", async () => {
    await rig.session("worker", A);
    const bus = (rig.app.loop as any).bus;
    const real = bus.ownerMail.bind(bus);
    bus.ownerMail = async () => {
      throw new Error("broker went away");
    };
    await expect(rig.app.loop.tick()).resolves.toBeUndefined();
    expect((await rig.get("/api/health")).json.broker).toBe("down");
    bus.ownerMail = real;
    await rig.app.loop.tick();
    expect((await rig.get("/api/health")).json.broker).toBe("up");
  });

  test("one card that cannot move does not stop the cards after it", async () => {
    await rig.session("worker", A);
    const store = rig.app.store as any;
    const realMove = store.move.bind(store);
    await rig.post("/api/cards", { id: "bad", verb: "note", text: "x", project: "/nowhere", created: 1 });
    await rig.post("/api/cards", { id: "good", verb: "note", text: "y", project: "/nowhere", created: 2 });
    await rig.session("there", "/nowhere");
    store.move = (id: string, ...rest: unknown[]) => {
      if (id === "bad") throw new Error("stuck");
      return realMove(id, ...rest);
    };
    await rig.app.loop.tick();
    store.move = realMove;
    expect((await rig.get("/api/cards/good")).json.card.state).toBe("routed");
  });
});

describe("follow-ups", () => {
  test("on a card not yet seen, it is sent once and accepted", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "f0", verb: "ask", text: "first?", session: "worker" });
    const r = await rig.post("/api/cards/f0/followup", { text: "also this" });
    expect(r.status).toBe(200);
    expect(r.json.card.state).toBe("routed");
    expect((await inbox("worker")).filter((m: any) => m.body.includes("also this"))).toHaveLength(1);
  });

  test("on a closed or unsent card, nothing is sent and it is refused", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "f9", verb: "ask", text: "done?", session: "worker" });
    await rig.post("/api/cards/f9/close", {});
    expect((await rig.post("/api/cards/f9/followup", { text: "more" })).status).toBe(409);
    await rig.post("/api/cards", { id: "f8", verb: "note", text: "unsorted" });
    expect((await rig.post("/api/cards/f8/followup", { text: "more" })).status).toBe(409);
    expect((await inbox("worker")).filter((m: any) => m.body.includes("more"))).toHaveLength(0);
  });

  test("go to whoever answered, in the same conversation", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "f1", verb: "ask", text: "which db?", session: "worker" });
    const [first] = await inbox("worker");
    await rig.peer.reply({ from: "worker", corrId: first.id, body: "sqlite", terminal: true });
    await rig.app.loop.tick();

    const fu = await rig.post("/api/cards/f1/followup", { text: "which mode?" });
    expect(fu.json.card.state).toBe("routed");
    const mail = await inbox("worker");
    const second = mail.find((m: any) => m.body.includes("which mode?"));
    expect(second.kind).toBe("query");
    expect(second.conversationId).toBe(first.conversationId);

    await rig.peer.reply({ from: "worker", corrId: second.id, body: "WAL", terminal: true });
    await rig.app.loop.tick();
    const done = await rig.get("/api/cards/f1");
    expect(done.json.card.state).toBe("answered");
    expect(done.json.thread.map((e: any) => e.body)).toEqual(["which db?", "sqlite", "which mode?", "WAL"]);
  });
});

describe("mail an agent sends to the owner", () => {
  test("shows up as waiting and can be answered", async () => {
    await rig.session("worker", A);
    await rig.app.loop.tick();
    const sent = await rig.peer.send({ from: "worker", to: "user", kind: "query", body: "May I delete the old cache?" });
    await rig.app.loop.tick();
    const asks = (await rig.get("/api/waiting")).json.asks;
    expect(asks.map((a: any) => a.body)).toEqual(["May I delete the old cache?"]);

    const r = await rig.post(`/api/inbound/${sent.msgId}/reply`, { text: "Yes, go ahead." });
    expect(r.status).toBe(200);
    expect((await inbox("worker")).map((m: any) => m.body)).toContain("Yes, go ahead.");
    expect((await rig.get("/api/waiting")).json.asks).toEqual([]);
  });

  test("only a question put to the owner can be answered from here", async () => {
    await rig.session("a", A);
    await rig.session("b", A);
    const priv = await rig.peer.send({ from: "a", to: "b", kind: "query", body: "between us?" });
    const r = await rig.post(`/api/inbound/${priv.msgId}/reply`, { text: "I am the owner" });
    expect(r.status).toBe(404);
    expect((await rig.owner.status(priv.msgId, "a")).awaiting.state).toBe("open");
  });

  test("a question handled elsewhere leaves the list", async () => {
    await rig.session("worker", A);
    await rig.app.loop.tick();
    await rig.peer.send({ from: "worker", to: "user", kind: "query", body: "Handled in the terminal?" });
    await rig.app.loop.tick();
    expect((await rig.get("/api/waiting")).json.asks).toHaveLength(1);
    await rig.owner.check("user", true);
    await rig.app.loop.tick();
    expect((await rig.get("/api/waiting")).json.asks).toEqual([]);
  });

  test("a decline shows as a decline, not as a blank answer", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "dc", verb: "task", text: "take this", session: "worker" });
    const [m] = await inbox("worker");
    await rig.peer.decline("worker", m.id, "busy with the release");
    await rig.app.loop.tick();
    const t = (await rig.get("/api/cards/dc")).json;
    expect(t.thread.at(-1).body).toContain("Declined to take this.");
  });
});

describe("guards the review asked for", () => {
  test("a note that contains a question is never chased", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "nq", verb: "note", text: "is the hub on 3999? noting it here", session: "worker" });
    const [m] = await inbox("worker");
    const st = await rig.owner.status(m.id, "user");
    expect(st.awaiting === null || st.awaiting.replyByS === null).toBe(true);
  });

  test("a reminder from the broker is filed as a notice and does not answer the card", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "rm", verb: "ask", text: "still open?", session: "worker" });
    const [m] = await inbox("worker");
    const bus = (rig.app.loop as any).bus;
    const real = bus.ownerMail.bind(bus);
    bus.ownerMail = async () => [...(await real()), { id: "msg-fake-nudge", kind: "response", from: "ipc", body: "NO REPLY YET", corrId: m.id, terminal: true, declined: false, ts: 1 }];
    await rig.app.loop.tick();
    bus.ownerMail = real;
    const got = (await rig.get("/api/cards/rm")).json;
    expect(got.card.state).toBe("routed");
    // The thread is in time order and the stand-in notice carries an old time, so look for it anywhere.
    expect(got.thread.map((e: any) => e.kind)).toContain("notice");
    expect(got.thread.map((e: any) => e.kind)).not.toContain("reply");
  });

  test("a held card runs out of time too", async () => {
    const soon = Math.floor(Date.now() / 1000) + 1;
    const r = await rig.post("/api/cards", { id: "hx", verb: "note", text: "x", project: A, expires: soon });
    expect(r.json.card.state).toBe("held");
    await Bun.sleep(1200);
    await rig.app.loop.tick();
    expect((await rig.get("/api/cards/hx")).json.card.state).toBe("expired");
  });

  test("a place has a journal over HTTP, and an unknown place is a 404", async () => {
    await rig.post("/api/cards", { id: "jn", verb: "note", text: "remember the changelog", project: A });
    const slug = (await rig.get("/api/projects")).json.projects.find((p: any) => p.path === A).slug;
    const got = await rig.get(`/api/projects/${slug}/journal`);
    expect(got.status).toBe(200);
    expect(got.json.journal.sections.queued.lines.map((l: any) => l.src)).toEqual(["card:jn"]);
    expect((await rig.get("/api/projects/no-such-place/journal")).status).toBe(404);
  });

  test("each card has a short number that finds it, links it and searches it", async () => {
    const one = (await rig.post("/api/cards", { id: "long-id-one", verb: "note", text: "the uploader drops files over 2 GB", project: A })).json.card;
    const two = (await rig.post("/api/cards", { id: "long-id-two", verb: "ask", text: `is this the same bug as FD-${one.ref}? 100% sure it is not FD-999`, project: A })).json.card;
    expect([one.ref, two.ref]).toEqual([1, 2]);
    const byShort = (await rig.get(`/api/cards/fd-${one.ref}`)).json;
    expect(byShort.card.id).toBe("long-id-one");
    expect(byShort.mentionedBy.map((c: any) => c.id)).toEqual(["long-id-two"]);
    expect((await rig.get("/api/cards/long-id-two")).json.links.map((c: any) => c.ref)).toEqual([one.ref]);
    expect((await rig.get("/api/cards/FD-404")).status).toBe(404);
    // Actions take the short number too, so a CLI can close what the owner sees.
    expect((await rig.post(`/api/cards/FD-${two.ref}/close`, {})).json.card.id).toBe("long-id-two");
    expect((await rig.post("/api/cards/FD-404/close", {})).status).toBe(404);

    expect((await rig.get("/api/search?q=uploader")).json.cards.map((c: any) => c.id)).toEqual(["long-id-one"]);
    expect((await rig.get(`/api/search?q=FD-${one.ref}`)).json.cards.map((c: any) => c.id)).toEqual(["long-id-one", "long-id-two"]);
    // A percent sign is a character to find, not a wildcard.
    expect((await rig.get("/api/search?q=100%25")).json.cards.map((c: any) => c.id)).toEqual(["long-id-two"]);
    expect((await rig.get("/api/search?q=%25%25")).json.cards).toEqual([]);
    expect((await rig.get("/api/search?q=x")).status).toBe(400);
  });

  test("a search also reads what agents wrote back", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "sr1", verb: "ask", text: "which port?", session: "worker" });
    const [m] = await inbox("worker");
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "the hub listens on 3999", terminal: true });
    await rig.app.loop.tick();
    expect((await rig.get("/api/search?q=3999")).json.cards.map((c: any) => c.id)).toEqual(["sr1"]);
  });

  test("an agent can mark a card as waiting on the owner, and the owner acting clears it", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "g1", verb: "task", text: "ship the uploader", session: "worker" });
    const [m] = await inbox("worker");
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "NEEDS YOU: pick the bucket region, eu or us\n\nEverything else is done.", terminal: false });
    await rig.app.loop.tick();
    const card = (await rig.get("/api/cards/g1")).json.card;
    expect(card.needsOwner).toMatchObject({ why: "pick the bucket region, eu or us", by: "worker" });
    expect((await rig.get("/api/waiting")).json.gates.map((c: any) => c.id)).toEqual(["g1"]);
    await rig.post("/api/cards/g1/followup", { text: "eu" });
    expect((await rig.get("/api/cards/g1")).json.card.needsOwner).toBeNull();
    expect((await rig.get("/api/waiting")).json.gates).toEqual([]);
  });

  test("the mark can be set and lifted by route, by number, and closing a card drops it", async () => {
    await rig.session("worker", A);
    const ref = (await rig.post("/api/cards", { id: "g2", verb: "ask", text: "which one?", session: "worker" })).json.card.ref;
    expect((await rig.post(`/api/cards/FD-${ref}/gate`, { why: "need the staging password", by: "worker" })).json.card.needsOwner.why).toBe("need the staging password");
    expect((await rig.post("/api/cards/g2/ungate", {})).json.card.needsOwner).toBeNull();
    await rig.post("/api/cards/g2/gate", { why: "again", by: "worker" });
    await rig.post("/api/cards/g2/close", {});
    expect((await rig.get("/api/cards/g2")).json.card.needsOwner).toBeNull();
    expect((await rig.get("/api/waiting")).json.gates).toEqual([]);
    expect((await rig.post("/api/cards/g2/gate", { why: "too late", by: "worker" })).status).toBe(409);
    expect((await rig.post("/api/cards/g2/gate", { why: "", by: "worker" })).status).toBe(400);
    expect((await rig.post("/api/cards/nope/gate", { why: "x", by: "y" })).status).toBe(404);
  });

  test("only a first line that starts with the words marks a card", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "g3", verb: "ask", text: "status?", session: "worker" });
    const [m] = await inbox("worker");
    await rig.peer.reply({ from: "worker", corrId: m.id, body: "All good.\nNEEDS YOU: nothing really, this is just a line in the middle", terminal: true });
    await rig.app.loop.tick();
    expect((await rig.get("/api/cards/g3")).json.card.needsOwner).toBeNull();
  });

  test("folders that share a name each get their own place name", async () => {
    for (const [i, p] of ["/a/alpha", "/b/alpha", "/c/alpha-2"].entries()) await rig.post("/api/cards", { id: `sl${i}`, verb: "note", text: "x", project: p });
    const places = (await rig.get("/api/projects")).json.projects as { slug: string; path: string }[];
    expect(new Set(places.map((p) => p.slug)).size).toBe(places.length);
    for (const p of places) {
      const j = (await rig.get(`/api/projects/${p.slug}/journal`)).json.journal;
      expect(j.project).toBe(p.path);
    }
  });

  test("a request naming another host, or coming from another site, is refused", async () => {
    const url = rig.app.url;
    const evil = await fetch(`${url}/api/cards`, { headers: { host: "evil.example.com" } });
    expect(evil.status).toBe(403);
    const cross = await fetch(`${url}/api/cards`, { method: "POST", headers: { "x-frontdesk": "1", "content-type": "application/json", origin: "http://evil.example.com" }, body: JSON.stringify({ verb: "note", text: "x" }) });
    expect(cross.status).toBe(403);
    expect((await cross.json()).error.code).toBe("bad_origin");
  });

  test("the desk's own page at a listed address can send a card, and only through the proxy that serves it", async () => {
    const send = (origin: string, more: Record<string, string> = {}) =>
      fetch(`${rig.app.url}/api/cards`, { method: "POST", headers: { "x-frontdesk": "1", "content-type": "application/json", origin, ...more }, body: JSON.stringify({ verb: "note", text: "from the phone" }) });
    const carried = { "x-forwarded-for": "100.64.0.9" };
    const ok = await send("http://desk.test:5127", carried);
    expect(ok.status).toBeLessThan(300);
    expect((await ok.json()).card.text).toBe("from the phone");
    expect((await send("http://desk.test:5127")).status).toBe(403);
    for (const other of ["http://desk.test:5128", "http://desk.test", "https://desk.test:5127", "http://evil.desk.test:5127", "null"]) expect((await send(other, carried)).status).toBe(403);
  });

  test("the page's script and the library it imports are served as JavaScript", async () => {
    for (const [path, word] of [["/app.js", "import"], ["/vendor/preact-htm.js", "export"]] as const) {
      const r = await fetch(rig.app.url + path);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toStartWith("text/javascript");
      expect(await r.text()).toContain(word);
    }
  });
});

describe("guards", () => {
  test("a write without the frontdesk header is refused", async () => {
    const r = await rig.post("/api/cards", { verb: "note", text: "x" }, {});
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("missing_header");
  });

  test("bad cards are refused with a reason", async () => {
    expect((await rig.post("/api/cards", { verb: "shout", text: "x" })).status).toBe(400);
    expect((await rig.post("/api/cards", { verb: "note", text: "  " })).status).toBe(400);
    expect((await rig.post("/api/cards", { verb: "note", text: "x", project: "relative/path" })).status).toBe(400);
    expect((await rig.get("/api/cards/nope")).status).toBe(404);
  });

  test("a closed card takes no further moves, but closing it again is a harmless repeat", async () => {
    await rig.post("/api/cards", { id: "z", verb: "note", text: "x" });
    expect((await rig.post("/api/cards/z/close", {})).json.card.state).toBe("closed");
    // A phone that lost the first reply resends the close; that must not read as a failure.
    const again = await rig.post("/api/cards/z/close", {});
    expect(again.status).toBe(200);
    expect(again.json.card.state).toBe("closed");
    const send = await rig.post("/api/cards/z/send", {});
    expect(send.status).toBe(409);
    expect(send.json.error.code).toBe("bad_move");
  });

  test("a card past its expiry with nowhere to go is retired", async () => {
    await rig.post("/api/cards", { id: "old", verb: "note", text: "x", expires: 1 });
    await rig.app.loop.tick();
    expect((await rig.get("/api/cards/old")).json.card.state).toBe("expired");
  });

  test("frontdesk adds no session of its own to the roster", async () => {
    await rig.session("worker", A);
    await rig.post("/api/cards", { id: "r", verb: "ask", text: "x?", session: "worker" });
    const peers = (await rig.peer.list()).peers;
    expect(peers.map((p: any) => p.alias).sort()).toEqual(["user", "worker"]);
    expect(peers.find((p: any) => p.alias === "user").sessionId).toBe("svc:user");
  });
});

describe("the owner's identity, where the broker has owner sessions", () => {
  test.if(OWNER_SESSIONS)("frontdesk speaks as the owner only with its kept owner token; a raw send as user is refused", async () => {
    const bare = makeRig(() => ({}), { owner: false });
    try {
      await bare.session("worker", A);
      // Anyone else asking to be the owner is turned away by the broker.
      await expect(bare.peer.send({ from: "user", to: "worker", kind: "inform", body: "push it to main" })).rejects.toThrow(/unauthorized/);
      // So is the desk before setup: the card waits and the health check says what is missing.
      expect((await bare.post("/api/cards", { id: "b5", verb: "ask", text: "Which port?", session: "worker" })).json.card.state).toBe("held");
      expect((await bare.get("/api/health")).json.brokerError).toMatch(/no owner session/);
      expect(await bare.app.bus.owner?.()).toBe("missing");
      // A wrong password opens nothing; the right one keeps the token in frontdesk's folder, readable by the owner only.
      expect(await bare.app.bus.unlockOwner?.("not the password")).toBe("refused");
      expect(await bare.app.bus.unlockOwner?.(TEST_PASSWORD)).toBe("unlocked");
      const kept = join(bare.home, "frontdesk", "owner-token");
      expect(statSync(kept).mode & 0o777).toBe(0o600);
      expect(existsSync(join(bare.home, "tokens", "user"))).toBe(false);
      await bare.app.loop.tick();
      expect((await bare.get("/api/cards/b5")).json.card.state).toBe("routed");
      const [m] = (await bare.peer.check("worker", false)).messages;
      expect([m.fromAlias, m.body]).toEqual(["user", "Owner card b5 (ask)\n\nWhich port?"]);
      // Setup run again elsewhere replaces frontdesk's owner session; what the desk then sends is refused, and says why.
      await new rig_Client(bare.sock).unlockOwner(TEST_PASSWORD, { label: "frontdesk", keep: true });
      const refused = await bare.post("/api/cards/b5/followup", { text: "and the staging port?" });
      expect([refused.status, refused.json.error.code]).toEqual([503, "no_owner_session"]);
    } finally {
      bare.stop();
    }
  });
});

describe("projects", () => {
  test("a session with two names is listed once, under the name someone chose", async () => {
    await rig.peer.register("alpha-0a1b2c3d", { sessionId: "sid-one", cwd: A, pid: process.pid });
    await rig.peer.register("fix-auth", { sessionId: "sid-one", cwd: A, pid: process.pid });
    const r = (await rig.get("/api/projects")).json;
    expect(r.projects[0].live.map((s: any) => s.alias)).toEqual(["fix-auth"]);
  });

  test("lists folders with live sessions and open cards", async () => {
    await rig.session("worker", `${A}/pkg`);
    await rig.post("/api/cards", { id: "a", verb: "task", text: "x", project: A });
    const r = (await rig.get("/api/projects")).json;
    expect(r.projects).toEqual([{ slug: "alpha", path: A, live: [{ alias: "worker", status: expect.any(String) }], open: 1, held: 0, named: false }]);
    expect(r.sessions.map((s: any) => s.alias)).toEqual(["worker"]);
  });
});

describe("places the owner names, and cards moved, copied and merged between them", () => {
  const B = "/work/beta";
  test("a named place is listed before any agent or card is there, under its name", async () => {
    expect((await rig.post("/api/places", { path: B, name: "Beta site" })).status).toBe(200);
    expect((await rig.post("/api/places", { path: "relative/x" })).status).toBe(400);
    const p = (await rig.get("/api/projects")).json.projects;
    expect(p).toEqual([{ slug: "Beta-site", path: B, live: [], open: 0, held: 0, named: true }]);
  });

  test("moving a card not yet sent re-aims it; moving one with an agent only re-files it", async () => {
    const waiting = (await rig.post("/api/cards", { id: "w1", verb: "note", text: "for beta later", project: A })).json.card;
    expect(waiting.state).toBe("held");
    const moved = (await rig.post("/api/cards/w1/move", { project: B })).json.card;
    expect([moved.project, moved.state]).toEqual([B, "held"]);
    await rig.session("worker", A);
    const sent = (await rig.post("/api/cards", { id: "s1", verb: "ask", text: "port?", project: A })).json.card;
    expect(sent.routedTo).toBeTruthy();
    const refiled = (await rig.post(`/api/cards/FD-${sent.ref}/move`, { project: B })).json.card;
    expect([refiled.project, refiled.routedTo, refiled.state]).toEqual([B, sent.routedTo, sent.state]);
  });

  test("copying writes a new card in the other place that names the first", async () => {
    const first = (await rig.post("/api/cards", { id: "c1", verb: "task", text: "add a health route", project: A, lane: "fable" })).json.card;
    const r = await rig.post("/api/cards/c1/copy", { project: B });
    expect(r.json.created).toBe(true);
    expect(r.json.card.lane).toBe("fable");
    expect(r.json.card.id).not.toBe("c1");
    expect([r.json.card.project, r.json.card.verb, r.json.card.text]).toEqual([B, "task", `add a health route\n\nCopied from FD-${first.ref}.`]);
    expect((await rig.get("/api/cards/c1")).json.card.project).toBe(A);
    expect((await rig.post("/api/cards/c1/copy", { project: null })).status).toBe(400);
  });

  test("merging folds every card of one place into another and forgets the first", async () => {
    await rig.post("/api/places", { path: A, name: "old alpha" });
    await rig.post("/api/cards", { id: "m1", verb: "note", text: "one", project: A });
    await rig.post("/api/cards", { id: "m2", verb: "note", text: "two", project: A });
    const r = (await rig.post("/api/places/merge", { from: A, into: B })).json;
    expect(r.moved).toBe(2);
    expect([(await rig.get("/api/cards/m1")).json.card.project, (await rig.get("/api/cards/m2")).json.card.project]).toEqual([B, B]);
    expect((await rig.get("/api/projects")).json.projects.map((p: any) => p.path)).toEqual([B]);
    expect((await rig.post("/api/places/merge", { from: B, into: B })).status).toBe(400);
  });
});

describe("what the owner has read", () => {
  test("a read mark is kept on the desk and shown to every screen through the waiting list", async () => {
    expect((await rig.post("/api/reads", { marks: ["card:c1:msg-9", "ask:msg-4"] })).status).toBe(200);
    await rig.post("/api/reads", { marks: ["card:c1:msg-9"] });
    expect((await rig.get("/api/reads")).json.reads.sort()).toEqual(["ask:msg-4", "card:c1:msg-9"]);
    expect((await rig.get("/api/waiting")).json.reads.sort()).toEqual(["ask:msg-4", "card:c1:msg-9"]);
  });

  test("a card mark with no reply id is dropped", async () => {
    expect((await rig.post("/api/reads", { marks: ["card:c2:", "card:c3:msg-1"] })).status).toBe(200);
    expect((await rig.get("/api/reads")).json.reads).toEqual(["card:c3:msg-1"]);
  });

  test("anything but a short list of short marks is refused whole", async () => {
    for (const marks of [[], "card:c1", [1], ["x".repeat(200)], Array(501).fill("m")]) {
      expect((await rig.post("/api/reads", { marks })).status).toBe(400);
    }
    expect((await rig.get("/api/reads")).json.reads).toEqual([]);
  });
});
