// The terminal-inbox bridge: what reaches the owner's inbox, when, and when it is taken back.

import { expect, test } from "bun:test";
import { Bridge, type InboxRunner } from "../src/bridge.ts";
import { CardStore } from "../src/cards.ts";

const H = 3600;

/** A stand-in inbox that records every call and keeps messages by key, like the real one. */
function fakeInbox(opts: { failAdd?: boolean; landThenFail?: boolean; throwOn?: string; now?: () => number } = {}) {
  const calls: string[][] = [];
  const msgs = new Map<string, { done: boolean; updated: number; subject: string }>();
  const ctl = { failNext: false };
  const stamp = () => opts.now?.() ?? 0;
  const run: InboxRunner = async (args) => {
    calls.push(args);
    const [verb] = args;
    if (verb === "add") {
      const key = args[args.indexOf("--key") + 1] ?? "";
      if (opts.throwOn && key === opts.throwOn) throw new Error("spawn refused the arguments");
      if (opts.failAdd || ctl.failNext) {
        ctl.failNext = false;
        return { ok: false, out: "inbox is locked" };
      }
      msgs.set(key, { done: false, updated: stamp(), subject: args[1] ?? "" });
      if (opts.landThenFail) return { ok: false, out: "saved, then the banner failed" };
      return { ok: true, out: "added" };
    }
    if (verb === "done") {
      const m = msgs.get(args[1] ?? "");
      if (!m) return { ok: false, out: "no message" };
      m.done = true;
      m.updated = stamp();
      return { ok: true, out: "done" };
    }
    if (verb === "list") {
      const iso = (t: number) => new Date(t * 1000).toISOString();
      return { ok: true, out: JSON.stringify([...msgs].map(([key, m]) => ({ key, subject: m.subject, updated: iso(m.updated), done_at: m.done ? iso(m.updated) : null }))) };
    }
    return { ok: false, out: "unknown" };
  };
  return { run, calls, msgs, ctl, adds: () => calls.filter((c) => c[0] === "add"), dones: () => calls.filter((c) => c[0] === "done") };
}

function rig(opts: { failAdd?: boolean; landThenFail?: boolean; throwOn?: string; ready?: () => boolean } = {}) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (s: number) => (t += s) };
  const store = new CardStore(":memory:", clock.now);
  const inbox = fakeInbox({ ...opts, now: clock.now });
  const bridge = new Bridge(store, inbox.run, { afterS: 2 * H, deskUrl: "http://desk", ready: opts.ready }, clock.now);
  // A card an agent can mark has a place; one with none is the owner's unsorted note.
  const card = (text = "pick the deploy window", project: string | null = "/work/alpha") =>
    store.add({ id: crypto.randomUUID(), verb: "ask", text, project }).card;
  return { store, inbox, bridge, clock, card };
}

test("a card marked as needing the owner reaches the inbox only after two hours, once", async () => {
  const r = rig();
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "pick the deploy window", by: "csync" });
  r.clock.advance(1 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(0);
  r.clock.advance(1 * H + 1);
  await r.bridge.syncOnce();
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
  const add = r.inbox.adds()[0]!;
  expect(add[1]).toBe(`FD-${c.ref} needs you: pick the deploy window`);
  expect(add).toContain(`fd-${c.ref}`);
  expect(add).toContain(`--body=zdesk show FD-${c.ref}`);
});

test("the owner's done in the inbox is not undone while the card still qualifies", async () => {
  const r = rig();
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "x", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  r.inbox.msgs.get(`fd-${c.ref}`)!.done = true;
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
});

test("marked and unmarked within two hours never reaches the inbox", async () => {
  const r = rig();
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "x", by: "a" });
  r.clock.advance(1 * H);
  r.store.setNeedsOwner(c.id, null);
  r.clock.advance(2 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.calls).toHaveLength(0);
});

test("clearing the mark or closing the card marks the reminder done and forgets it", async () => {
  const r = rig();
  const a = r.card();
  const b = r.card();
  r.store.setNeedsOwner(a.id, { why: "x", by: "a" });
  r.store.setNeedsOwner(b.id, { why: "y", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  r.store.setNeedsOwner(a.id, null);
  r.store.move(b.id, "closed");
  await r.bridge.syncOnce();
  expect(r.inbox.dones().map((d) => d[1]).sort()).toEqual([`fd-${a.ref}`, `fd-${b.ref}`].sort());
  expect(r.store.raised().size).toBe(0);
});

test("a reminder the owner deleted from the inbox is forgotten without a done call", async () => {
  const r = rig();
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "x", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  r.inbox.msgs.delete(`fd-${c.ref}`);
  r.store.setNeedsOwner(c.id, null);
  await r.bridge.syncOnce();
  expect(r.inbox.dones()).toHaveLength(0);
  expect(r.store.raised().size).toBe(0);
  expect(r.bridge.lastError).toBeNull();
});

test("a failed add writes nothing and is tried again next pass", async () => {
  const r = rig({ failAdd: true });
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "x", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(2);
  expect(r.store.raised().size).toBe(0);
  expect(r.bridge.lastError).toContain("inbox is locked");
});

test("an open question from an agent qualifies after two hours; an inform never does", async () => {
  const r = rig();
  r.store.addInbound({ msgId: "m1", from: "csync", kind: "query", body: "Ship tonight or tomorrow?", ts: r.clock.now() });
  r.store.addInbound({ msgId: "m2", from: "csync", kind: "inform", body: "Deployed.", ts: r.clock.now() });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
  expect(r.inbox.adds()[0]![1]).toBe("csync asks: Ship tonight or tomorrow?");
  r.store.markInboundAnswered("m1");
  await r.bridge.syncOnce();
  expect(r.inbox.dones().map((d) => d[1])).toEqual(["fd-q-m1"]);
});

test("a desk restart on the same database raises nothing twice", async () => {
  const r = rig();
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "x", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  const again = new Bridge(r.store, r.inbox.run, { afterS: 2 * H, deskUrl: "http://desk" }, r.clock.now);
  await again.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
});

test("a body or subject that starts with a dash is passed as text, not an option", async () => {
  const r = rig();
  const c = r.card("--yes delete everything");
  r.store.setNeedsOwner(c.id, { why: "", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  const add = r.inbox.adds()[0]!;
  expect(add[1]!.startsWith("FD-")).toBe(true);
  expect(add.some((a) => a.startsWith("--body="))).toBe(true);
});

test("restating the reason on a marked card keeps its wait, so the owner's done stands", async () => {
  const r = rig();
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "pick a window", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  r.inbox.msgs.get(`fd-${c.ref}`)!.done = true;
  r.store.setNeedsOwner(c.id, { why: "pick a window, still", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
  expect(r.inbox.dones()).toHaveLength(0);
});

test("a wait that ended and began again while the desk was down is raised afresh", async () => {
  const r = rig();
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "x", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  r.store.setNeedsOwner(c.id, null);
  r.clock.advance(60);
  r.store.setNeedsOwner(c.id, { why: "y", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(2);
});

test("an add that saved the message but then failed still counts as raised", async () => {
  const r = rig({ landThenFail: true });
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "x", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
  expect(r.store.raised().get(`fd-${c.ref}`)).toBeDefined();
});

test("one reminder that cannot be raised does not stop the others", async () => {
  // Card refs start at 1 in a fresh store, so the first card is fd-1.
  const bad = rig({ throwOn: "fd-1" });
  const a2 = bad.card();
  const b2 = bad.card();
  bad.store.setNeedsOwner(a2.id, { why: "x", by: "a" });
  bad.store.setNeedsOwner(b2.id, { why: "y", by: "a" });
  bad.clock.advance(3 * H);
  await bad.bridge.syncOnce();
  expect(bad.store.raised().has(`fd-${b2.ref}`)).toBe(true);
  expect(bad.bridge.lastError).toContain("spawn refused");
});

test("terminal escapes and NUL in a gate reason never reach the inbox", async () => {
  const r = rig();
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "red \u001b[31malert\u0000 now", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()[0]![1]).toBe(`FD-${c.ref} needs you: red [31malert now`);
});

test("an unsorted card stays out of the inbox even when marked", async () => {
  const r = rig();
  const c = r.card("my own note", null);
  r.store.move(c.id, "held", { reason: "no-target" });
  r.store.setNeedsOwner(c.id, { why: "x", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.calls).toHaveLength(0);
});

test("a failed add after clearing the old reminder is not mistaken for a landed one", async () => {
  const r = rig();
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "x", by: "a" });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  r.store.setNeedsOwner(c.id, null);
  r.clock.advance(60);
  r.store.setNeedsOwner(c.id, { why: "x", by: "a" });
  r.clock.advance(3 * H);
  r.inbox.ctl.failNext = true;
  await r.bridge.syncOnce();
  expect(r.store.raised().has(`fd-${c.ref}`)).toBe(false);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(3);
  expect(r.store.raised().get(`fd-${c.ref}`)?.pending).toBe(false);
});

test("a reminder left half-written by a stopped desk is found, or written again", async () => {
  const r = rig();
  const a = r.card();
  const b = r.card();
  r.store.setNeedsOwner(a.id, { why: "x", by: "a" });
  r.store.setNeedsOwner(b.id, { why: "y", by: "a" });
  r.clock.advance(3 * H);
  const [wa, wb] = r.bridge.waiting();
  // a landed before the stop, b did not.
  r.inbox.msgs.set(wa!.key, { done: false, updated: r.clock.now(), subject: wa!.subject });
  r.store.markRaised(wa!.key, wa!.since, true);
  r.store.markRaised(wb!.key, wb!.since, true);
  await r.bridge.syncOnce();
  expect(r.inbox.adds().map((x) => x[x.indexOf("--key") + 1])).toEqual([wb!.key]);
  expect([...r.store.raised().values()].every((x) => !x.pending)).toBe(true);
});

test("questions wait until the mailbox has been read; marked cards do not", async () => {
  let read = false;
  const r = rig({ ready: () => read });
  const c = r.card();
  r.store.setNeedsOwner(c.id, { why: "x", by: "a" });
  r.store.addInbound({ msgId: "m1", from: "csync", kind: "query", body: "Ship?", ts: r.clock.now() });
  r.clock.advance(3 * H);
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(1);
  read = true;
  await r.bridge.syncOnce();
  expect(r.inbox.adds()).toHaveLength(2);
});
