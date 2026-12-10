import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, requestBytes, sha256, verifySignature, type SignedFields } from "../src/sign.ts";
import { loadConfig } from "../src/config.ts";
import { makeRig, OWNER_SESSIONS, TEST_PASSWORD, type Rig } from "./rig.ts";

const NOW = Math.floor(Date.now() / 1000);
let rig: Rig;
let priv: KeyObject;

beforeEach(() => {
  rig = makeRig();
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  priv = pair.privateKey;
  const keys = join(rig.home, "frontdesk", "owner-keys");
  mkdirSync(keys, { recursive: true });
  writeFileSync(join(keys, "day.pem"), pair.publicKey.export({ type: "spki", format: "pem" }));
});
afterEach(() => rig.stop());

function fields(over: Partial<SignedFields> = {}): SignedFields {
  return { id: "s1", verb: "task", project: "/work/alpha", session: null, text: "add a retry", created: NOW, expires: NOW + 3600, nonce: "n-1", ...over };
}

function signedBody(f: SignedFields, key: KeyObject = priv, keyId = "day"): Record<string, unknown> {
  const value = createSign("SHA256").update(canonical(f), "utf8").sign(key).toString("base64");
  return { ...f, sig: { key_id: keyId, alg: "ES256", value } };
}

describe("signed cards", () => {
  test("a card signed by an installed owner key is taken and keeps its signature", async () => {
    const r = await rig.post("/api/cards", signedBody(fields()));
    expect(r.status).toBe(200);
    expect(r.json.card.sig).toMatchObject({ key_id: "day", alg: "ES256" });
  });

  test("changing the text, the place or the kind after signing is refused", async () => {
    for (const change of [{ text: "delete everything" }, { project: "/work/other" }, { verb: "steer" }, { expires: NOW + 99999 }]) {
      const r = await rig.post("/api/cards", { ...signedBody(fields()), ...change });
      expect([r.status, r.json.error?.code]).toEqual([422, "bad_signature"]);
    }
    expect((await rig.get("/api/cards")).json.cards).toEqual([]);
  });

  test("a signature from a key that is not installed is refused", async () => {
    const stranger = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
    expect((await rig.post("/api/cards", signedBody(fields(), stranger))).status).toBe(422);
    expect((await rig.post("/api/cards", signedBody(fields(), priv, "nobody"))).status).toBe(422);
    expect((await rig.post("/api/cards", signedBody(fields(), priv, "../day"))).status).toBe(422);
  });

  test("a signed card past its expiry is refused", async () => {
    const r = await rig.post("/api/cards", signedBody(fields({ created: NOW - 7200, expires: NOW - 3600 })));
    expect([r.status, r.json.error.code]).toEqual([409, "expired"]);
  });

  test("the same card sent twice is one card; its nonce on another card is refused", async () => {
    expect((await rig.post("/api/cards", signedBody(fields()))).json.created).toBe(true);
    const again = await rig.post("/api/cards", signedBody(fields()));
    expect([again.status, again.json.created]).toEqual([200, false]);
    const replay = await rig.post("/api/cards", signedBody(fields({ id: "s2" })));
    expect([replay.status, replay.json.error.code]).toEqual([409, "nonce_reused"]);
  });

  test("a signed card missing its times or nonce, or with padded text, is refused", async () => {
    const whole = signedBody(fields());
    for (const drop of ["created", "expires", "nonce"]) {
      const body = { ...whole };
      delete body[drop];
      expect((await rig.post("/api/cards", body)).status).toBe(422);
    }
    expect((await rig.post("/api/cards", signedBody(fields({ text: " padded " })))).status).toBe(422);
  });

  test("broken Unicode is refused, signed or not", async () => {
    expect((await rig.post("/api/cards", signedBody(fields({ text: "A\uD800Z" })))).status).toBe(400);
    expect((await rig.post("/api/cards", { verb: "note", text: "A\uD800Z" })).status).toBe(400);
  });

  test("a signed card cannot be rewritten without a new signature, and an unsigned follow-up goes out unsigned under its own id", async () => {
    await rig.post("/api/cards", signedBody(fields({ id: "held1", nonce: "n-held" })));
    const edit = await rig.post("/api/cards/held1/edit", { text: "something else" });
    expect([edit.status, edit.json.error.code]).toEqual([409, "signed"]);

    await rig.session("worker", "/work/alpha");
    await rig.post("/api/cards", signedBody(fields({ id: "go1", nonce: "n-go", verb: "ask", session: "worker", project: null })));
    await rig.app.loop.tick();
    const first = (await rig.peer.check("worker", false)).messages.find((m: any) => m.contextPtr?.card?.id === "go1");
    expect(first.contextPtr.card.sig).toMatchObject({ key_id: "day" });
    expect(first.contextPtr.card.text).toBe("add a retry");
    await rig.post("/api/cards/go1/followup", { text: "and one more thing" });
    const later = (await rig.peer.check("worker", false)).messages.find((m: any) => m.contextPtr?.card?.parent === "go1");
    expect(later.body).toContain("and one more thing");
    expect(later.contextPtr.card).toMatchObject({ verb: "followup", parent: "go1" });
    expect(later.contextPtr.card.id).not.toBe("go1");
    expect(later.contextPtr.card.sig).toBeUndefined();
  });

  test("a signed card moved before it goes out keeps a signature only with a fresh one over the new place", async () => {
    const parts = (b: Record<string, unknown>) => ({ created: b.created, expires: b.expires, nonce: b.nonce, sig: b.sig });
    await rig.post("/api/cards", signedBody(fields({ id: "m1", nonce: "n-m1" })));
    expect((await rig.post("/api/cards/m1/move", { project: "/work/beta" })).json.card.sig).toBeNull();
    await rig.post("/api/cards", signedBody(fields({ id: "m2", nonce: "n-m2" })));
    const fresh = parts(signedBody(fields({ id: "m2", project: "/work/beta", nonce: "n-m2b" })));
    const elsewhere = await rig.post("/api/cards/m2/move", { project: "/work/gamma", ...fresh });
    expect([elsewhere.status, elsewhere.json.error.code]).toEqual([422, "bad_signature"]);
    expect((await rig.get("/api/cards/m2")).json.card.project).toBe("/work/alpha");
    const kept = (await rig.post("/api/cards/m2/move", { project: "/work/beta", ...fresh })).json.card;
    expect([kept.project, kept.nonce, kept.sig?.key_id]).toEqual(["/work/beta", "n-m2b", "day"]);
  });

  test("the broker view answers only a request signed by the owner, for that path, right now", async () => {
    await rig.session("worker", "/work/alpha");
    await rig.app.loop.tick();
    await rig.peer.send({ from: "worker", to: "user", kind: "query", body: "may I rebase?" });
    const auth = (path: string, ts = NOW, key = priv, keyId = "day") => `${keyId}.${ts}.${createSign("SHA256").update(requestBytes("GET", path, ts), "utf8").sign(key).toString("base64url")}`;
    const get = async (path: string, header?: string) => {
      const r = await fetch(rig.app.url + path, { headers: header ? { "x-fd-auth": header } : {} });
      return { status: r.status, json: (await r.json()) as any };
    };
    const peers = await get("/api/ipc/peers", auth("/api/ipc/peers"));
    expect(peers.status).toBe(200);
    expect(JSON.stringify(peers.json)).toContain("worker");
    // A session's broker token, process id and terminal stay on this machine.
    expect(Array.isArray(peers.json.peers)).toBe(true);
    expect(Object.keys(peers.json.peers[0]).sort()).toEqual(["alias", "aliases", "cwd", "lastSeen", "service", "sinceSeenS", "status"]);
    expect(JSON.stringify(peers.json)).not.toMatch(/token|"pid"|tty|sessionId/);
    const inbox = await get("/api/ipc/inbox/user", auth("/api/ipc/inbox/user"));
    expect(JSON.stringify(inbox.json)).toContain("may I rebase?");
    // Reading through the view leaves the mailbox as it was.
    expect((await rig.owner.check("user", false)).messages.length).toBe(1);
    expect((await get("/api/ipc/history?peer=worker", auth("/api/ipc/history?peer=worker"))).status).toBe(200);

    expect((await get("/api/ipc/peers")).status).toBe(401);
    expect((await get("/api/ipc/asks", auth("/api/ipc/peers"))).status).toBe(401);
    expect((await get("/api/ipc/history?peer=other", auth("/api/ipc/history?peer=worker"))).status).toBe(401);
    expect((await get("/api/ipc/peers", auth("/api/ipc/peers", NOW - 3600))).status).toBe(401);
    expect((await get("/api/ipc/peers", auth("/api/ipc/peers", NOW, generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey))).status).toBe(401);
    expect((await get("/api/ipc/peers", auth("/api/ipc/peers", NOW, priv, "nobody"))).status).toBe(401);
    expect((await get("/api/ipc/nothing", auth("/api/ipc/nothing"))).status).toBe(404);
  });

  test("the published test vector verifies, and one changed byte does not", () => {
    const v = JSON.parse(readFileSync(join(import.meta.dir, "..", "docs", "signing-vector.json"), "utf8"));
    const keys = mkdtempSync(join(tmpdir(), "fd-vector-"));
    writeFileSync(join(keys, "vector.pem"), v.public_key_pem);
    expect(canonical(v.card)).toBe(v.signed_bytes);
    expect(sha256(v.card.text)).toBe(v.text_sha256);
    expect(verifySignature(v.card, v.sig, keys)).toEqual({ ok: true });
    expect(verifySignature({ ...v.card, text: `${v.card.text}!` }, v.sig, keys).ok).toBe(false);
  });

  test("a key that other users could replace is not trusted, in the file or its folder", () => {
    const v = JSON.parse(readFileSync(join(import.meta.dir, "..", "docs", "signing-vector.json"), "utf8"));
    const keys = mkdtempSync(join(tmpdir(), "fd-perms-"));
    const file = join(keys, "vector.pem");
    writeFileSync(file, v.public_key_pem);
    chmodSync(file, 0o644);
    expect(verifySignature(v.card, v.sig, keys)).toEqual({ ok: true });
    chmodSync(file, 0o666);
    expect(verifySignature(v.card, v.sig, keys)).toEqual({ ok: false, why: "the owner key or its folder can be changed by other users, so it is not trusted" });
    chmodSync(file, 0o644);
    chmodSync(keys, 0o777);
    expect(verifySignature(v.card, v.sig, keys).ok).toBe(false);
    chmodSync(keys, 0o700);
    expect(verifySignature(v.card, v.sig, keys)).toEqual({ ok: true });
  });
});

describe("pairing a browser", () => {
  const spki = (k: KeyObject): string => k.export({ type: "spki", format: "der" }).toString("base64");

  test("the login password installs the browser's key, and what it signs then verifies; a wrong password installs nothing", async () => {
    const browser = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const keys = join(rig.home, "frontdesk", "owner-keys");
    const wrong = await rig.post("/api/pair", { password: "not it", key: spki(browser.publicKey), browser: "Chrome" });
    expect([wrong.status, wrong.json.error.code]).toEqual([401, "bad_password"]);
    expect(JSON.stringify(wrong.json)).not.toContain("not it");
    expect((await rig.get("/api/pair")).json.keys).toEqual(["day"]);

    const paired = await rig.post("/api/pair", { password: TEST_PASSWORD, key: spki(browser.publicKey), browser: "Chrome" });
    expect(paired.status).toBe(200);
    expect(paired.json.keyId).toMatch(/^desk-chrome-\d{8}$/);
    expect(statSync(join(keys, `${paired.json.keyId}.pem`)).mode & 0o777).toBe(0o600);
    // Pairing the same key again keeps its name.
    expect((await rig.post("/api/pair", { password: TEST_PASSWORD, key: spki(browser.publicKey), browser: "Chrome" })).json.keyId).toBe(paired.json.keyId);
    const card = signedBody(fields({ id: "p1", nonce: "n-p1" }), browser.privateKey, paired.json.keyId);
    expect((await rig.post("/api/cards", card)).status).toBe(200);
  });

  test("pairing is refused through the phone's relay, and after five wrong passwords", async () => {
    const key = spki(generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey);
    const relayed = await rig.post("/api/pair", { password: TEST_PASSWORD, key, browser: "chrome" }, { "x-frontdesk": "1", "x-forwarded-for": "10.0.0.2" });
    expect([relayed.status, relayed.json.error.code]).toEqual([403, "not_here"]);
    for (let i = 0; i < 5; i++) await rig.post("/api/pair", { password: `guess ${i}`, key, browser: "chrome" });
    const locked = await rig.post("/api/pair", { password: TEST_PASSWORD, key, browser: "chrome" });
    expect([locked.status, locked.json.error.code]).toEqual([429, "too_many"]);
  });

  test.if(OWNER_SESSIONS)("on a desk with no owner session yet, pairing also opens it", async () => {
    const bare = makeRig(() => ({}), { owner: false });
    try {
      expect((await bare.get("/api/pair")).json.owner).toBe("missing");
      const key = spki(generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey);
      const r = await bare.post("/api/pair", { password: TEST_PASSWORD, key, browser: "safari" });
      expect([r.status, r.json.owner]).toEqual([200, "held"]);
      expect(existsSync(join(bare.home, "frontdesk", "owner-token"))).toBe(true);
    } finally {
      bare.stop();
    }
  });
});

describe("signed follow-ups and answers, read by an agent through the broker", () => {
  // What an agent's hook shows it, from the claude-ipc under test. Only a claude-ipc with trust tiers has these words.
  const frame = async (m: any, self: string, cwd: string): Promise<string> => {
    const { formatMessages } = await import(join(loadConfig().ipcSrc, "hooks/shared.ts"));
    return formatMessages([m], self, cwd);
  };
  const keysDir = process.env.CLAUDE_IPC_OWNER_KEYS as string;
  let desk: Rig;
  let key: KeyObject;
  const sign = (f: SignedFields): Record<string, unknown> => ({
    id: f.id, created: f.created, expires: f.expires, nonce: f.nonce, text: f.text,
    sig: { key_id: "desk-test", alg: "ES256", value: createSign("SHA256").update(canonical(f), "utf8").sign(key).toString("base64") },
  });
  beforeEach(() => {
    desk = makeRig(() => ({ FRONTDESK_OWNER_KEYS: keysDir }));
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    key = pair.privateKey;
    mkdirSync(keysDir, { recursive: true });
    writeFileSync(join(keysDir, "desk-test.pem"), pair.publicKey.export({ type: "spki", format: "pem" }));
  });
  afterEach(() => desk.stop());

  test.if(OWNER_SESSIONS)("a follow-up typed on a paired desk reaches the agent as the owner's verified words; unsigned, it reads unverified", async () => {
    const A = "/work/alpha";
    await desk.session("worker", A);
    await desk.post("/api/cards", signedBodyWith(key, "desk-test", fields({ id: "c1", nonce: "n-c1", verb: "ask", text: "Which port does the hub use?" })));
    const [asked] = (await desk.peer.checkProject(A, false, "worker")).messages;
    expect(await frame(asked, "worker", A)).toContain("owner, verified · signed card");
    await desk.peer.reply({ from: "worker", corrId: asked.id, body: "3999", terminal: true });
    await desk.app.loop.tick();

    const fu = fields({ id: "fu1", verb: "followup", parent: "c1", project: A, session: null, text: "Is it claimed in the ledger?", nonce: "n-fu1" });
    const posted = await desk.post("/api/cards/c1/followup", sign(fu));
    expect(posted.status).toBe(200);
    const signedFu = (await desk.peer.check("worker", false)).messages.find((m: any) => m.contextPtr?.card?.id === "fu1");
    const seen = await frame(signedFu, "worker", A);
    expect(seen).toContain("⟨query from user · owner, verified · signed card");
    expect(seen).toContain("Parent c1: Which port does the hub use?");

    // The same words moved onto another card, or sent again, are refused at the desk.
    const moved = await desk.post("/api/cards/c1/followup", sign({ ...fu, parent: "c2", nonce: "n-fu2", id: "fu2" }));
    expect([moved.status, moved.json.error.code]).toEqual([422, "bad_signature"]);
    const replay = await desk.post("/api/cards/c1/followup", sign(fu));
    expect([replay.status, replay.json.error.code]).toEqual([409, "nonce_reused"]);

    await desk.post("/api/cards/c1/followup", { text: "and the staging port?" });
    const plain = (await desk.peer.check("worker", false)).messages.find((m: any) => m.body.includes("staging port"));
    expect(await frame(plain, "worker", A)).toContain("⟨query from user · unverified · unsigned");
  });

  test.if(OWNER_SESSIONS)("an answer typed on a paired desk reaches the agent who asked as the owner's verified words", async () => {
    await desk.session("worker", "/work/alpha");
    await desk.app.loop.tick();
    const q = await desk.peer.send({ from: "worker", to: "user", kind: "query", body: "May I delete the old cache folder?" });
    await desk.app.loop.tick();
    const ans = fields({ id: "an1", verb: "answer", parent: q.msgId, project: null, session: "worker", text: "Yes, delete it.", nonce: "n-an1" });
    const wrongAsker = await desk.post(`/api/inbound/${q.msgId}/reply`, sign({ ...ans, session: "someone-else" }));
    expect([wrongAsker.status, wrongAsker.json.error.code]).toEqual([422, "bad_signature"]);
    expect((await desk.post(`/api/inbound/${q.msgId}/reply`, sign(ans))).status).toBe(200);
    const got = (await desk.peer.check("worker", false)).messages.find((m: any) => m.contextPtr?.card?.id === "an1");
    const seen = await frame(got, "worker", "/work/alpha");
    expect(seen).toContain("⟨inform from user · owner, verified · signed card");
    expect(seen).toContain(`Parent ${q.msgId}: May I delete the old cache folder?`);
    expect(got.conversationId).toBe(q.conversationId);
    expect((await desk.get("/api/waiting")).json.asks).toEqual([]);
  });

  test.if(OWNER_SESSIONS)("an approval asked for with claude-ipc's request: Approve and Reject both reach the asker as the owner's, comment carried", async () => {
    await desk.session("worker", "/work/alpha");
    await desk.app.loop.tick();
    // The colleague rule's way to ask: claude-ipc send --to user --kind request "<what and why>".
    const push = await desk.peer.send({ from: "worker", to: "user", kind: "request", body: "Push the release branch to main? The checks are green." });
    const drop = await desk.peer.send({ from: "worker", to: "user", kind: "request", body: "Drop the old sessions table?" });
    await desk.app.loop.tick();
    expect((await desk.get("/api/waiting")).json.asks.map((a: any) => `${a.msgId} ${a.kind}`).sort()).toEqual([`${push.msgId} request`, `${drop.msgId} request`].sort());
    const answer = (id: string, parent: string, text: string) => sign(fields({ id, verb: "answer", parent, project: null, session: "worker", text, nonce: `n-${id}` }));
    expect((await desk.post(`/api/inbound/${push.msgId}/reply`, answer("ap1", push.msgId, "Approved.\n\nAfter the 3pm deploy."))).status).toBe(200);
    expect((await desk.post(`/api/inbound/${drop.msgId}/reply`, answer("ap2", drop.msgId, "Rejected.\n\nKeep it until the export lands."))).status).toBe(200);
    const mail = (await desk.peer.check("worker", false)).messages;
    const yes = await frame(mail.find((m: any) => m.contextPtr?.card?.id === "ap1"), "worker", "/work/alpha");
    const no = await frame(mail.find((m: any) => m.contextPtr?.card?.id === "ap2"), "worker", "/work/alpha");
    expect(yes).toContain("owner, verified · signed card");
    expect(yes).toContain("Approved.\n\nAfter the 3pm deploy.");
    expect(yes).toContain(`Parent ${push.msgId}: Push the release branch to main?`);
    expect(no).toContain("owner, verified · signed card");
    expect(no).toContain("Rejected.\n\nKeep it until the export lands.");
    expect((await desk.get("/api/waiting")).json.asks).toEqual([]);
  });
});

function signedBodyWith(k: KeyObject, keyId: string, f: SignedFields): Record<string, unknown> {
  return signedBody(f, k, keyId);
}
