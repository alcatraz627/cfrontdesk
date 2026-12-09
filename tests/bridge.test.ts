// The terminal-inbox bridge: what reaches the owner's inbox, when, and when it is taken back.

import { expect, test } from "bun:test";
import { Bridge, type InboxRunner } from "../src/bridge.ts";
import { CardStore } from "../src/cards.ts";

const H = 3600;

/** A stand-in inbox that records every call and keeps messages by key, like the real one. */
function fakeInbox(opts: { landThenFail?: boolean; throwOn?: string } = {}) {
  const calls: string[][] = [];
  const msgs = new Map<string, { done: boolean; subject: string }>();
  const ctl = { failNext: false };
  const run: InboxRunner = async (args) => {
    calls.push(args);
    const [verb] = args;
    if (verb === "add") {
      const key = args[args.indexOf("--key") + 1] ?? "";
      if (opts.throwOn && key.startsWith(opts.throwOn)) throw new Error("spawn refused the arguments");
      if (ctl.failNext) {
        ctl.failNext = false;
        return { ok: false, out: "inbox is locked" };
      }
      // Like the real inbox, adding a key it already holds reopens that message.
      msgs.set(key, { done: false, subject: args[args.indexOf("--") + 1] ?? "" });
      return opts.landThenFail ? { ok: false, out: "saved, then the banner failed" } : { ok: true, out: "added" };
    }
    if (verb === "done") {
      const m = msgs.get(args[1] ?? "");
      if (!m) return { ok: false, out: "no message" };
      m.done = true;
      return { ok: true, out: "done" };
    }
    if (verb === "edit") {
      const m = msgs.get(args[1] ?? "");
      if (!m) return { ok: false, out: "no message" };
      m.subject = (args[2] ?? "").replace(/^--subject=/, "");
      return { ok: true, out: "changed" };
    }
    if (verb === "list") return { ok: true, out: JSON.stringify([...msgs].map(([key, m]) => ({ key, subject: m.subject, done_at: m.done ? "2026-12-09T10:00:00Z" : null }))) };
    return { ok: false, out: "unknown" };
  };
  const keyOf = (c: string[]) => c[c.indexOf("--key") + 1];
  const subjectOf = (c: string[]) => c[c.indexOf("--") + 1];
  return { run, calls, msgs, ctl, adds: () => calls.filter((c) => c[0] === "add"), dones: () => calls.filter((c) => c[0] === "done"), keyOf, subjectOf };
}

function rig(opts: { landThenFail?: boolean; throwOn?: string; ready?: () => boolean } = {}) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (s: number) => (t += s) };
  const store = new CardStore(":memory:", clock.now);
  const inbox = fakeInbox(opts);
  const bridge = new Bridge(store, inbox.run, { afterS: 2 * H, deskUrl: "http://desk", ready: opts.ready }, clock.now);
  // A card an agent can mark has a place; one with none is the owner's unsorted note.
  const card = (text = "pick the deploy window", project: string | null = "/work/alpha") =>
    store.add({ id: crypto.randomUUID(), verb: "ask", text, project }).card;
  const gate = (id: string, why = "x") => store.setNeedsOwner(id, { why, by: "agent" });
  return { store, inbox, bridge, clock, card, gate };
}

test("a marked card reaches the inbox only after two hours, once", async () => {
  const r = rig();
  const c = r.card();
  r.gate(c.id, "pick the deploy window");
  r.clock.advance(1 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(0);
  r.clock.advance(1 * H + 1);
  await r.bridge.syncOnce();
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
  const add = r.inbox.adds()[0]!;
  expect(r.inbox.subjectOf(add)).toBe(`FD-${c.ref} needs you: pick the deploy window`);
  expect(r.inbox.keyOf(add)).toStartWith(`fd-${c.ref}-`);
  expect(add).toContain(`--body=zdesk show FD-${c.ref}`);
});

test("the owner's done in the inbox stands while the same wait goes on, across restarts", async () => {
  const r = rig();
  const c = r.card();
  r.gate(c.id);
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  for (const m of r.inbox.msgs.values()) m.done = true;
  await r.bridge.syncOnce();
  await new Bridge(r.store, r.inbox.run, { afterS: 2 * H, deskUrl: "http://desk" }, r.clock.now).syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
});

test("restating the reason keeps the wait, so the owner's done still stands", async () => {
  const r = rig();
  const c = r.card();
  r.gate(c.id, "pick a window");
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  for (const m of r.inbox.msgs.values()) m.done = true;
  r.gate(c.id, "pick a window, still");
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
});

test("marked and unmarked within two hours never reaches the inbox", async () => {
  const r = rig();
  const c = r.card();
  r.gate(c.id);
  r.clock.advance(1 * H);
  r.store.setNeedsOwner(c.id, null);
  r.clock.advance(2 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(0);
});

test("clearing the mark or closing the card marks the reminder done", async () => {
  const r = rig();
  const a = r.card();
  const b = r.card();
  r.gate(a.id);
  r.gate(b.id);
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  r.store.setNeedsOwner(a.id, null);
  r.store.move(b.id, "closed");
  await r.bridge.syncOnce();
  expect(r.inbox.dones()).toHaveLength(2);
  expect([...r.inbox.msgs.values()].every((m) => m.done)).toBe(true);
});

test("a wait that ended and began again clears the old reminder and raises a new one later", async () => {
  const r = rig();
  const c = r.card();
  r.gate(c.id);
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  r.store.setNeedsOwner(c.id, null);
  r.clock.advance(60);
  r.gate(c.id);
  await r.bridge.syncOnce();
  expect(r.inbox.dones()).toHaveLength(1);
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(2);
});

test("a failed add is tried again next pass; one that saved and then failed is not added twice", async () => {
  const r = rig();
  const c = r.card();
  r.gate(c.id);
  r.clock.advance(3 * H);
  r.inbox.ctl.failNext = true;
  await r.bridge.syncOnce();
  expect(r.bridge.lastError).toContain("inbox is locked");
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(2);
  expect(r.bridge.lastError).toBeNull();

  const s = rig({ landThenFail: true });
  const d = s.card();
  s.gate(d.id);
  s.clock.advance(3 * H);
  await s.bridge.syncOnce();
  await s.bridge.syncOnce();
  expect(s.inbox.adds()).toHaveLength(1);
});

test("one reminder that cannot be raised does not stop the others", async () => {
  const r = rig({ throwOn: "fd-1-" });
  const a = r.card();
  const b = r.card();
  r.gate(a.id);
  r.gate(b.id);
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect([...r.inbox.msgs.keys()].some((k) => k.startsWith(`fd-${b.ref}-`))).toBe(true);
  expect(r.bridge.lastError).toContain("spawn refused");
});

test("an open question qualifies after two hours, an inform never does, and an answer clears it", async () => {
  const r = rig();
  r.store.addInbound({ msgId: "m1", from: "csync", kind: "query", body: "Ship tonight or tomorrow?", ts: r.clock.now() });
  r.store.addInbound({ msgId: "m2", from: "csync", kind: "inform", body: "Deployed.", ts: r.clock.now() });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds().map(r.inbox.subjectOf)).toEqual(["csync asks: Ship tonight or tomorrow?"]);
  r.store.markInboundAnswered("m1");
  await r.bridge.syncOnce();
  expect(r.inbox.dones().map((d) => d[1])).toEqual(["fd-q-m1"]);
});

test("before the mailbox is read, questions are neither raised nor cleared; marked cards still are", async () => {
  let read = false;
  const r = rig({ ready: () => read });
  r.inbox.msgs.set("fd-q-old", { done: false, subject: "csync asks: still open?" });
  const c = r.card();
  r.gate(c.id);
  r.store.addInbound({ msgId: "m1", from: "csync", kind: "query", body: "Ship?", ts: r.clock.now() });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
  expect(r.inbox.dones()).toHaveLength(0);
  read = true;
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(2);
  expect(r.inbox.dones().map((d) => d[1])).toEqual(["fd-q-old"]);
});

test("messages in the inbox that are not the desk's are never touched", async () => {
  const r = rig();
  r.inbox.msgs.set("weekly-session", { done: false, subject: "Weekly gcc session" });
  await r.bridge.syncOnce();
  expect(r.inbox.dones()).toHaveLength(0);
});

test("card text is passed as plain one-line text: no leading dash, no terminal escapes", async () => {
  const r = rig();
  const c = r.card("--yes delete everything");
  r.gate(c.id, "");
  const d = r.card();
  r.gate(d.id, "red \u001b[31malert\u0000 now");
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  const byRef = (ref: number) => r.inbox.adds().find((a) => r.inbox.subjectOf(a)!.startsWith(`FD-${ref} `));
  const [first, second] = [byRef(c.ref), byRef(d.ref)];
  expect(r.inbox.subjectOf(first!)).toBe(`FD-${c.ref} needs you: --yes delete everything`);
  expect(first!.some((a) => a.startsWith("--body="))).toBe(true);
  expect(r.inbox.subjectOf(second!)).toBe(`FD-${d.ref} needs you: red [31malert now`);
});

test("an unsorted card stays out of the inbox even when marked", async () => {
  const r = rig();
  const c = r.card("my own note", null);
  r.store.move(c.id, "held", { reason: "no-target" });
  r.gate(c.id);
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(0);
});

test("moving a gated card to unsorted and back keeps its reminder as it was", async () => {
  const r = rig();
  const c = r.card();
  r.gate(c.id);
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  r.store.refile(c.id, null);
  await r.bridge.syncOnce();
  expect(r.inbox.dones()).toHaveLength(0);
  r.store.refile(c.id, "/work/alpha");
  await r.bridge.syncOnce();
  expect([...r.inbox.msgs.values()].every((m) => !m.done)).toBe(true);
  expect(r.inbox.adds()).toHaveLength(1);
});

test("an open reminder follows the agent's reworded reason; a done one is left alone", async () => {
  const r = rig();
  const c = r.card();
  r.gate(c.id, "Approve release A");
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  r.gate(c.id, "Approve release B instead");
  await r.bridge.syncOnce();
  expect([...r.inbox.msgs.values()][0]!.subject).toBe(`FD-${c.ref} needs you: Approve release B instead`);
  for (const m of r.inbox.msgs.values()) m.done = true;
  r.gate(c.id, "Approve release C");
  await r.bridge.syncOnce();
  expect([...r.inbox.msgs.values()][0]!.subject).toBe(`FD-${c.ref} needs you: Approve release B instead`);
});

test("stopping the bridge ends inbox calls still running", () => {
  let stopped = 0;
  const run = Object.assign(async () => ({ ok: true, out: "[]" }), { stopAll: () => void (stopped += 1) });
  const b = new Bridge(new CardStore(":memory:"), run, { afterS: 2 * H, deskUrl: "http://desk" });
  b.stop();
  expect(stopped).toBe(1);
});

test("a gated card still with an agent is raised even with its place label cleared", async () => {
  const r = rig();
  const c = r.card();
  r.store.move(c.id, "routed", { routedTo: "worker" });
  r.store.refile(c.id, null);
  r.gate(c.id);
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
});

test("a pass stops issuing commands once the bridge is stopped", async () => {
  const r = rig();
  for (let i = 0; i < 3; i++) r.gate(r.card().id);
  r.clock.advance(3 * H);
  const inner = r.inbox.run;
  let bridge: Bridge;
  const run = async (args: string[]) => {
    const out = await inner(args);
    if (args[0] === "add") bridge.stop();
    return out;
  };
  bridge = new Bridge(r.store, run, { afterS: 2 * H, deskUrl: "http://desk" }, r.clock.now);
  await bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
});
