// The terminal-inbox bridge: what reaches the owner's inbox, when, and when it is taken back.

import { expect, test } from "bun:test";
import { Bridge, type InboxRunner } from "../src/bridge.ts";
import { CardStore } from "../src/cards.ts";

const H = 3600;

/** A stand-in inbox that records every call and keeps messages by key, like the real one. */
function fakeInbox(opts: { failAdd?: boolean } = {}) {
  const calls: string[][] = [];
  const msgs = new Map<string, { done: boolean }>();
  const run: InboxRunner = async (args) => {
    calls.push(args);
    const [verb] = args;
    if (verb === "add") {
      if (opts.failAdd) return { ok: false, out: "inbox is locked" };
      const key = args[args.indexOf("--key") + 1] ?? "";
      msgs.set(key, { done: false });
      return { ok: true, out: "added" };
    }
    if (verb === "done") {
      const m = msgs.get(args[1] ?? "");
      if (!m) return { ok: false, out: "no message" };
      m.done = true;
      return { ok: true, out: "done" };
    }
    if (verb === "list") return { ok: true, out: JSON.stringify([...msgs.keys()].map((key) => ({ key }))) };
    return { ok: false, out: "unknown" };
  };
  return { run, calls, msgs, adds: () => calls.filter((c) => c[0] === "add"), dones: () => calls.filter((c) => c[0] === "done") };
}

function rig(opts: { failAdd?: boolean } = {}) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (s: number) => (t += s) };
  const store = new CardStore(":memory:", clock.now);
  const inbox = fakeInbox(opts);
  const bridge = new Bridge(store, inbox.run, { afterS: 2 * H, deskUrl: "http://desk" }, clock.now);
  const card = (text = "pick the deploy window") => store.add({ id: crypto.randomUUID(), verb: "ask", text }).card;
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
  expect(r.store.raisedKeys().size).toBe(0);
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
  expect(r.store.raisedKeys().size).toBe(0);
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
  expect(r.store.raisedKeys().size).toBe(0);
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
