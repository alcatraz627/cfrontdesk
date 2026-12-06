import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, createSign, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { takeCard } from "../src/http.ts";
import { requestBytes } from "../src/sign.ts";
import { Puller } from "../src/pull.ts";
import { makeRig, type Rig } from "./rig.ts";

const A = "/work/alpha";
let rig: Rig;
beforeEach(() => {
  rig = makeRig();
});
afterEach(() => rig.stop());

/** A stand-in for the Pi: holds cards, lists them, forgets the ones it is told to. */
function fakePi(held: { id: string; card: unknown }[]) {
  const seen = { tokens: [] as (string | null)[], acks: [] as string[][], lists: 0 };
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.tokens.push(req.headers.get("x-csync-token"));
      if (req.headers.get("x-csync-token") !== "pi-secret") return new Response("no", { status: 401 });
      if (url.pathname === "/desk/cards" && req.method === "GET") {
        seen.lists += 1;
        return Response.json({ cards: held.map((h, i) => ({ ...h, held_at: 1, cursor: String(i) })), cursor: String(held.length) });
      }
      if (url.pathname === "/desk/cards/ack" && req.method === "POST") {
        const ids = ((await req.json()) as { ids: string[] }).ids;
        seen.acks.push(ids);
        for (const id of ids) held.splice(held.findIndex((h) => h.id === id), 1);
        return Response.json({ ok: true });
      }
      return new Response("?", { status: 404 });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, seen, held, stop: () => void server.stop(true) };
}

const puller = (url: string, token = "pi-secret"): Puller => new Puller({ url, token }, (raw) => takeCard({ store: rig.app.store, loop: rig.app.loop, ownerKeys: join(rig.home, "frontdesk", "owner-keys") }, raw));

describe("collecting what the Pi held", () => {
  test("three held cards arrive once each, in order, and the Pi is told to forget them", async () => {
    const pi = fakePi(["one", "two", "three"].map((t, i) => ({ id: `h${i}`, card: { id: `p${i}`, verb: "note", text: t, project: A, created: 1000 + i } })));
    try {
      const p = puller(pi.url);
      expect(await p.pullOnce()).toEqual({ taken: 3, refused: 0 });
      expect(await p.pullOnce()).toEqual({ taken: 0, refused: 0 });
      const cards = (await rig.get("/api/cards")).json.cards as { id: string; text: string; created: number }[];
      expect(cards.sort((a, b) => a.created - b.created).map((c) => [c.id, c.text])).toEqual([["p0", "one"], ["p1", "two"], ["p2", "three"]]);
      expect(pi.seen.acks).toEqual([["h0", "h1", "h2"]]);
      expect(p.lastError).toBeNull();
    } finally {
      pi.stop();
    }
  });

  test("a card delivered twice because the acknowledgement was lost is still one card", async () => {
    const pi = fakePi([{ id: "h0", card: { id: "dup", verb: "note", text: "once", project: A } }]);
    try {
      await rig.post("/api/cards", { id: "dup", verb: "note", text: "once", project: A });
      expect(await puller(pi.url).pullOnce()).toEqual({ taken: 1, refused: 0 });
      expect((await rig.get("/api/cards")).json.cards.length).toBe(1);
    } finally {
      pi.stop();
    }
  });

  test("a card this desk refuses does not block the ones behind it", async () => {
    const pi = fakePi([
      { id: "bad", card: { id: "x1", verb: "shout", text: "not a kind" } },
      { id: "forged", card: { id: "x2", verb: "task", text: "t", project: A, created: 1, expires: 9999999999, nonce: "n", sig: { key_id: "nobody", alg: "ES256", value: "AAAA" } } },
      { id: "good", card: { id: "x3", verb: "note", text: "fine", project: A } },
    ]);
    try {
      const p = puller(pi.url);
      expect(await p.pullOnce()).toEqual({ taken: 1, refused: 1 });
      expect((await rig.get("/api/cards")).json.cards.map((c: any) => c.id)).toEqual(["x3"]);
      // The card signed with a key that is not installed yet stays on the Pi for later.
      expect(pi.held.map((h) => h.id)).toEqual(["forged"]);
      expect(p.lastError).toContain("forged");
    } finally {
      pi.stop();
    }
  });

  test("a held card whose id a different card already has is kept on the Pi, not thrown away", async () => {
    await rig.post("/api/cards", { id: "same", verb: "note", text: "the first words", project: A });
    const pi = fakePi([{ id: "h0", card: { id: "same", verb: "note", text: "different words", project: A } }]);
    try {
      expect(await puller(pi.url).pullOnce()).toEqual({ taken: 0, refused: 0 });
      expect(pi.held.length).toBe(1);
      expect((await rig.get("/api/cards/same")).json.card.text).toBe("the first words");
    } finally {
      pi.stop();
    }
  });

  test("a Pi that is down, or refuses the token, is recorded and never thrown", async () => {
    const down = puller("http://127.0.0.1:9");
    expect(await down.pullOnce()).toEqual({ taken: 0, refused: 0 });
    expect(down.lastError).not.toBeNull();
    const pi = fakePi([{ id: "h0", card: { id: "k", verb: "note", text: "kept", project: A } }]);
    try {
      const wrong = puller(pi.url, "wrong");
      await wrong.pullOnce();
      expect(wrong.lastError).toContain("401");
      expect(pi.held.length).toBe(1);
    } finally {
      pi.stop();
    }
  });

  test("with no address set the puller does nothing", async () => {
    expect(await puller("").pullOnce()).toEqual({ taken: 0, refused: 0 });
    expect(rig.app.puller.lastError).toBeNull();
  });
});

describe("stopping a session", () => {
  const hook = join(import.meta.dir, "..", "hooks", "frontdesk-stop.py");
  const runHook = (sessionId: string) => {
    const p = Bun.spawnSync(["python3", hook], { stdin: new Blob([JSON.stringify({ session_id: sessionId, tool_name: "Bash" })]), env: { ...process.env, FRONTDESK_HOME: join(rig.home, "frontdesk") }, stdout: "pipe", stderr: "pipe" });
    return { code: p.exitCode, err: p.stderr.toString() };
  };
  // A stop must be signed by the owner's key, as the phone signs it.
  let priv: KeyObject;
  beforeEach(() => {
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    priv = pair.privateKey;
    const keys = join(rig.home, "frontdesk", "owner-keys");
    mkdirSync(keys, { recursive: true });
    writeFileSync(join(keys, "day.pem"), pair.publicKey.export({ type: "spki", format: "pem" }));
  });
  const auth = (path: string, key = priv) => {
    const ts = Math.floor(Date.now() / 1000);
    return `day.${ts}.${createSign("SHA256").update(requestBytes("POST", path, ts), "utf8").sign(key).toString("base64url")}`;
  };
  const signedPost = (path: string, body: unknown) => rig.post(path, body, { "x-frontdesk": "1", "x-fd-auth": auth(path) });

  test("a stop without the owner's signature is refused, and nothing is left behind", async () => {
    await rig.session("worker", A);
    const bare = await rig.post("/api/stops", { session: "worker" });
    expect(bare.status).toBe(401);
    const forged = await rig.post("/api/stops", { session: "worker" }, { "x-frontdesk": "1", "x-fd-auth": auth("/api/stops", generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey) });
    expect(forged.status).toBe(401);
    expect(runHook("sid-worker").code).toBe(0);
    expect((await rig.post("/api/stops/worker/clear", {})).status).toBe(401);
  });

  test("a stop blocks that session's next tool call with the owner's words, and no other session's", async () => {
    await rig.session("worker", A);
    await rig.session("other", "/work/beta");
    expect(runHook("sid-worker")).toEqual({ code: 0, err: "" });
    const r = await signedPost("/api/stops", { session: "worker", text: "hold on, wrong branch" });
    expect(r.json.stopped).toBe("worker");
    const blocked = runHook("sid-worker");
    expect(blocked.code).toBe(2);
    expect(blocked.err).toContain("hold on, wrong branch");
    expect(runHook("sid-other")).toEqual({ code: 0, err: "" });
  });

  test("clearing the stop lets the session work again", async () => {
    await rig.session("worker", A);
    await signedPost("/api/stops", { session: "worker" });
    expect(runHook("sid-worker").code).toBe(2);
    expect((await signedPost("/api/stops/worker/clear", {})).json.cleared).toBe(true);
    expect(runHook("sid-worker").code).toBe(0);
  });

  test("a stop that has run out, a strange session id, or broken input is silent", async () => {
    await rig.session("worker", A);
    await signedPost("/api/stops", { session: "worker" });
    const file = join(rig.home, "frontdesk", "stops", "sid-worker.json");
    expect(existsSync(file)).toBe(true);
    await Bun.write(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), until: 1 }));
    expect(runHook("sid-worker").code).toBe(0);
    expect(runHook("../../etc/passwd").code).toBe(0);
    expect(Bun.spawnSync(["python3", hook], { stdin: new Blob(["not json"]) }).exitCode).toBe(0);
  });

  test("stopping a session that is not there is a 404", async () => {
    expect((await signedPost("/api/stops", { session: "ghost" })).status).toBe(404);
  });
});
