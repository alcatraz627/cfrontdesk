import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, requestBytes, sha256, verifySignature, type SignedFields } from "../src/sign.ts";
import { loadConfig } from "../src/config.ts";
import { IpcBus } from "../src/ipc.ts";
import { IpcClient, makeRig, OWNER_SESSIONS, TEST_PASSWORD, type Rig } from "./rig.ts";

const { cardSignedBytes } = await import(join(loadConfig().ipcSrc, "ownerCard.ts"));
const terminalBytes = JSON.parse(cardSignedBytes({ id: "probe", verb: "answer", parent: "question", terminal: true, text: "", created: 0, expires: 0, nonce: "probe" })).terminal === true;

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

  test("a signed card cannot be rewritten without a new signature, and an unsigned follow-up goes out unsigned", async () => {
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
    const later = (await rig.peer.check("worker", false)).messages.find((m: any) => m.body.includes("and one more thing"));
    expect(later.body).toBe("Owner follow-up on card go1\n\nand one more thing");
    // Where claude-ipc checks signed parents, a follow-up has its own id; elsewhere it carries the card's stamp, as before.
    if ((await rig.app.bus.signs?.())?.followups) expect(later.contextPtr.card).toMatchObject({ verb: "followup", parent: "go1" });
    else expect(later.contextPtr.card).toMatchObject({ id: "go1", verb: "ask", sig: null });
    expect(later.contextPtr.card.sig ?? null).toBeNull();
  });

  test("a draft send, an edit or a re-aim with a spent nonce changes nothing; a replaced nonce stays spent", async () => {
    const parts = (b: Record<string, unknown>) => ({ created: b.created, expires: b.expires, nonce: b.nonce, sig: b.sig });
    await rig.post("/api/cards", signedBody(fields({ id: "used", nonce: "n-used" })));
    await rig.post("/api/cards", { id: "d1", verb: "task", text: "add a retry", project: "/work/alpha", draft: true });
    const created = (await rig.get("/api/cards/d1")).json.card.created;
    const send = await rig.post("/api/cards/d1/send", parts(signedBody(fields({ id: "d1", created, nonce: "n-used" }))));
    expect([send.status, send.json.error.code]).toEqual([409, "nonce_reused"]);
    expect((await rig.get("/api/cards/d1")).json.card.state).toBe("draft");

    await rig.post("/api/cards", signedBody(fields({ id: "h1", nonce: "n-h1" })));
    const edit = await rig.post("/api/cards/h1/edit", { text: "add two retries", ...parts(signedBody(fields({ id: "h1", text: "add two retries", nonce: "n-used" }))) });
    expect([edit.status, edit.json.error.code]).toEqual([409, "nonce_reused"]);
    expect((await rig.get("/api/cards/h1")).json.card.text).toBe("add a retry");
    const move = await rig.post("/api/cards/h1/move", { project: "/work/beta", ...parts(signedBody(fields({ id: "h1", project: "/work/beta", nonce: "n-used" }))) });
    expect([move.status, move.json.error.code]).toEqual([409, "nonce_reused"]);
    expect((await rig.get("/api/cards/h1")).json.card.project).toBe("/work/alpha");

    // h1 re-aimed with a fresh nonce: its old one may not sign anything else.
    expect((await rig.post("/api/cards/h1/move", { project: "/work/beta", ...parts(signedBody(fields({ id: "h1", project: "/work/beta", nonce: "n-h1b" }))) })).status).toBe(200);
    const reuse = await rig.post("/api/cards", signedBody(fields({ id: "h2", nonce: "n-h1" })));
    expect([reuse.status, reuse.json.error.code]).toEqual([409, "nonce_reused"]);
  });

  test("a copy made on a paired page is signed over the copied words and its new place", async () => {
    await rig.post("/api/cards", { id: "orig", verb: "task", text: "add a retry", project: "/work/alpha" });
    const ref = (await rig.get("/api/cards/orig")).json.card.ref;
    const copy = signedBody(fields({ id: "copy1", project: "/work/beta", text: `add a retry\n\nCopied from FD-${ref}.`, nonce: "n-copy1" }));
    const r = await rig.post("/api/cards/orig/copy", { project: "/work/beta", id: copy.id, created: copy.created, expires: copy.expires, nonce: copy.nonce, sig: copy.sig });
    expect(r.status).toBe(200);
    expect([r.json.card.id, r.json.card.project, r.json.card.sig?.key_id]).toEqual(["copy1", "/work/beta", "day"]);
    const forged = await rig.post("/api/cards/orig/copy", { project: "/work/gamma", id: "copy2", created: copy.created, expires: copy.expires, nonce: "n-copy2", sig: copy.sig });
    expect(forged.status).toBe(422);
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

  test("attempts sent together are counted before their passwords are checked: the sixth never reaches the check", async () => {
    let checks = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((ok) => (release = ok));
    const slow = makeRig(() => ({}), { checkPassword: async () => { checks += 1; await gate; return false; } });
    try {
      const key = spki(generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey);
      const all = Array.from({ length: 6 }, (_, i) => slow.post("/api/pair", { password: `guess ${i}`, key, browser: "chrome" }));
      await Bun.sleep(150);
      release();
      const codes = (await Promise.all(all)).map((r) => r.json.error.code).sort();
      expect(checks).toBe(5);
      expect(codes).toEqual(["bad_password", "bad_password", "bad_password", "bad_password", "bad_password", "too_many"]);
    } finally {
      slow.stop();
    }
  });

  test.if(OWNER_SESSIONS)("pairing renews an owner session the broker no longer accepts", async () => {
    await rig.session("worker", "/work/alpha");
    // Setup run elsewhere replaces frontdesk's session; the desk still holds the old token.
    await new IpcClient(rig.sock).unlockOwner(TEST_PASSWORD, { label: "frontdesk", keep: true });
    expect((await rig.get("/api/pair")).json.owner).toBe("missing");
    const key = spki(generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey);
    expect((await rig.post("/api/pair", { password: TEST_PASSWORD, key, browser: "chrome" })).json.owner).toBe("held");
    expect((await rig.post("/api/cards", { id: "after", verb: "ask", text: "port?", session: "worker" })).json.card.state).toBe("routed");
  });

  test("when the broker refuses or does not answer the owner session, pairing fails and installs no key", async () => {
    for (const unlockOwner of [async () => "refused" as const, async () => { throw new Error("timed out"); }]) {
      const refusing = makeRig(() => ({}), { bus: (real) => Object.assign(Object.create(real), { owner: async () => "missing", unlockOwner }) });
      try {
        const key = spki(generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey);
        const r = await refusing.post("/api/pair", { password: TEST_PASSWORD, key, browser: "chrome" });
        expect([r.status, r.json.error?.code]).toEqual([503, "no_owner_session"]);
        expect((await refusing.get("/api/pair")).json.keys).toEqual([]);
      } finally {
        refusing.stop();
      }
    }
  });

  test.if(OWNER_SESSIONS)("an invalid browser key leaves the broker locked and held cards waiting", async () => {
    const bare = makeRig(() => ({}), { owner: false });
    try {
      await bare.session("worker", "/work/alpha");
      await bare.post("/api/cards", { id: "held", verb: "ask", session: "worker", text: "Still there?" });
      const r = await bare.post("/api/pair", { password: TEST_PASSWORD, key: "invalid", browser: "chrome" });
      expect([r.status, r.json.error.code]).toEqual([400, "bad_key"]);
      expect((await bare.get("/api/pair")).json.owner).toBe("missing");
      expect(bare.app.store.get("held").state).toBe("held");
      expect((await bare.peer.check("worker", false)).messages).toHaveLength(0);
    } finally {
      bare.stop();
    }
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
    return formatMessages([m], self, cwd, `sid-${self}`);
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

  test.if(OWNER_SESSIONS)("an answer or approval goes back as the broker's reply to the request: the request closes and the asker is woken", async () => {
    await desk.session("worker", "/work/alpha");
    await desk.app.loop.tick();
    // The colleague rule's way to ask: claude-ipc send --to user --kind request "<what and why>".
    const push = await desk.peer.send({ from: "worker", to: "user", kind: "request", body: "Push the release branch to main? The checks are green." });
    const drop = await desk.peer.send({ from: "worker", to: "user", kind: "request", body: "Drop the old sessions table?" });
    await desk.app.loop.tick();
    expect((await desk.get("/api/waiting")).json.asks.map((a: any) => `${a.msgId} ${a.kind}`).sort()).toEqual([`${push.msgId} request`, `${drop.msgId} request`].sort());
    const answer = (id: string, parent: string, text: string) => sign(fields({ id, verb: "answer", parent, terminal: true, project: null, session: "worker", text, nonce: `n-${id}` }));
    expect((await desk.post(`/api/inbound/${push.msgId}/reply`, answer("ap1", push.msgId, "Approved.\n\nAfter the 3pm deploy."))).status).toBe(200);
    expect((await desk.post(`/api/inbound/${drop.msgId}/reply`, { text: "Rejected.\n\nKeep it until the export lands." })).status).toBe(200);
    const mail = (await desk.peer.check("worker", false)).messages;
    const yes = mail.find((m: any) => m.corrId === push.msgId);
    const no = mail.find((m: any) => m.corrId === drop.msgId);
    // A response to the request is what wakes the asker (the watcher and the turn-end hook wake on responses), and it closes the ask.
    expect([yes.kind, yes.terminal, no.kind, no.terminal]).toEqual(["response", true, "response", true]);
    expect(yes.body).toContain("Approved.\n\nAfter the 3pm deploy.");
    expect(no.body).toBe("Rejected.\n\nKeep it until the export lands.");
    expect((await desk.owner.status(push.msgId, "user")).awaiting.state).toBe("responded");
    expect((await desk.owner.status(drop.msgId, "user")).awaiting.state).toBe("responded");
    expect(mail.filter((m: any) => m.kind === "inform")).toEqual([]);
    expect((await desk.get("/api/waiting")).json.asks).toEqual([]);
    // This claude-ipc cannot yet take the owner's card on a reply, so the signature is not sent, and the asker reads it unsigned.
    if (!terminalBytes) expect(await frame(yes, "worker", "/work/alpha")).toContain("unverified · unsigned");
  });

  test.if(OWNER_SESSIONS)("a paired approval closes the request and carries a verified signature on a terminal-aware broker", async () => {
    await desk.session("worker", "/work/alpha");
    await desk.app.loop.tick();
    const push = await desk.peer.send({ from: "worker", to: "user", kind: "request", body: "Push the release branch to main? The checks are green.\nDetails in the PR." });
    await desk.app.loop.tick();
    const text = "Approved.\n\nAfter the 3pm deploy.";
    const ans = fields({ id: "apr1", verb: "answer", parent: push.msgId, terminal: true, project: null, session: "worker", text, nonce: "n-apr1" });
    expect((await desk.post(`/api/inbound/${push.msgId}/reply`, sign(ans))).status).toBe(200);
    const got = (await desk.peer.check("worker", false)).messages.find((m: any) => m.corrId === push.msgId);
    // A terminal response to the request: it closes the ask and is what wakes the asker.
    expect([got.kind, got.terminal]).toEqual(["response", true]);
    expect((await desk.owner.status(push.msgId, "user")).awaiting.state).toBe("responded");
    expect((await desk.get("/api/waiting")).json.asks).toEqual([]);
    const seen = await frame(got, "worker", "/work/alpha");
    if (!terminalBytes) {
      expect(got.contextPtr?.card).toBeUndefined();
      expect(seen).toContain("unverified · unsigned");
      return;
    }
    expect(seen).toContain("owner, verified · signed card");
    expect(seen).toContain(`Parent ${push.msgId}: Push the release branch to main? The checks are green.`);
    expect(seen).toContain("After the 3pm deploy.");
  });

  test("where claude-ipc takes the owner's card on a reply, a signed answer rides on that reply, naming the request it answers", async () => {
    const replies: unknown[][] = [];
    const signsAll = makeRig(() => ({ FRONTDESK_OWNER_KEYS: keysDir }), {
      bus: (real) => Object.assign(Object.create(real), { signs: async () => ({ followups: true, answers: true }), reply: async (...a: unknown[]) => { replies.push(a); } }),
    });
    try {
      await signsAll.session("worker", "/work/alpha");
      await signsAll.app.loop.tick();
      const push = await signsAll.peer.send({ from: "worker", to: "user", kind: "request", body: "Push to main?" });
      await signsAll.app.loop.tick();
      const ans = fields({ id: "ap9", verb: "answer", parent: push.msgId, terminal: true, project: null, session: "worker", text: "Approved.", nonce: "n-ap9" });
      expect((await signsAll.post(`/api/inbound/${push.msgId}/reply`, sign(ans))).status).toBe(200);
      expect(replies).toHaveLength(1);
      const [corrId, body, card] = replies[0] as [string, string, Record<string, unknown>];
      expect([corrId, body]).toEqual([push.msgId, `Owner answer ap9 on ${push.msgId}\n\nApproved.`]);
      expect(card).toMatchObject({ id: "ap9", verb: "answer", parent: push.msgId, terminal: true, project: null, session: "worker", text: "Approved.", sig: { key_id: "desk-test" } });
      // An answer signed without saying it settles the question would never close it in claude-ipc, so the desk refuses it.
      const again = await signsAll.peer.send({ from: "worker", to: "user", kind: "request", body: "Deploy too?" });
      await signsAll.app.loop.tick();
      const old = fields({ id: "ap10", verb: "answer", parent: again.msgId, project: null, session: "worker", text: "Approved.", nonce: "n-ap10" });
      expect((await signsAll.post(`/api/inbound/${again.msgId}/reply`, sign(old))).status).not.toBe(200);
      expect(replies).toHaveLength(1);
    } finally {
      signsAll.stop();
    }
  });

  test("follow-ups and answers are signed only where claude-ipc checks what they are about", async () => {
    await desk.session("worker", "/work/alpha");
    await desk.app.loop.tick();
    await desk.peer.send({ from: "worker", to: "user", kind: "query", body: "Ready?" });
    await desk.app.loop.tick();
    expect((await desk.get("/api/pair")).json.signs).toEqual(OWNER_SESSIONS ? { followups: true, answers: terminalBytes } : { followups: false, answers: false });
    await desk.session("worker", "/work/alpha");
    await desk.post("/api/cards", { id: "g1", verb: "ask", text: "Which port?", session: "worker" });
    const [asked] = (await desk.peer.check("worker", false)).messages;
    await desk.peer.reply({ from: "worker", corrId: asked.id, body: "3999", terminal: true });
    await desk.app.loop.tick();
    const fu = fields({ id: "gfu", verb: "followup", parent: "g1", project: null, session: "worker", text: "And the ledger?", nonce: "n-gfu" });
    expect((await desk.post("/api/cards/g1/followup", sign(fu))).status).toBe(200);
    const sent = (await desk.peer.check("worker", false)).messages.find((m: any) => m.body.includes("And the ledger?"));
    if (OWNER_SESSIONS) {
      expect(sent.contextPtr.card).toMatchObject({ id: "gfu", sig: { key_id: "desk-test" } });
    } else {
      // Exactly as before signing existed: the card's own stamp, no signature, the old heading.
      expect(sent.body).toBe("Owner follow-up on card g1\n\nAnd the ledger?");
      expect(sent.contextPtr.card).toMatchObject({ id: "g1", verb: "ask", sig: null });
    }
  });

  test.if(OWNER_SESSIONS)("a signed follow-up goes to the agent whose thread it is, even after the card is filed elsewhere", async () => {
    await desk.session("worker", "/work/alpha");
    await desk.session("other", "/work/beta");
    await desk.post("/api/cards", { id: "t1", verb: "ask", text: "Which port?", project: "/work/alpha" });
    const [asked] = (await desk.peer.checkProject("/work/alpha", false, "worker")).messages;
    await desk.peer.reply({ from: "worker", corrId: asked.id, body: "3999", terminal: true });
    await desk.app.loop.tick();
    expect((await desk.post("/api/cards/t1/move", { project: "/work/beta" })).json.card).toMatchObject({ project: "/work/beta", scope: { project: "/work/alpha", session: null } });
    const fu = fields({ id: "tfu", verb: "followup", parent: "t1", project: "/work/alpha", session: null, text: "And the ledger?", nonce: "n-tfu" });
    expect((await desk.post("/api/cards/t1/followup", sign(fu))).status).toBe(200);
    const got = (await desk.peer.check("worker", false)).messages.find((m: any) => m.contextPtr?.card?.id === "tfu");
    expect(await frame(got, "worker", "/work/alpha")).toContain("owner, verified · signed card");
    expect((await desk.peer.check("other", false)).messages).toEqual([]);
  });

  test.if(OWNER_SESSIONS)("a signed follow-up on a note joins the note's thread, after an unsigned one too", async () => {
    await desk.session("worker", "/work/alpha");
    await desk.post("/api/cards", { id: "n1", verb: "note", text: "The hub moved to 3999.", session: "worker" });
    await desk.post("/api/cards/n1/followup", { text: "Tell the ledger too." });
    const fu = fields({ id: "nfu", verb: "followup", parent: "n1", project: null, session: "worker", text: "And the readme.", nonce: "n-nfu" });
    const r = await desk.post("/api/cards/n1/followup", sign(fu));
    expect(r.status).toBe(200);
    const got = (await desk.peer.check("worker", false)).messages.find((m: any) => m.contextPtr?.card?.id === "nfu");
    expect(await frame(got, "worker", "/work/alpha")).toContain("owner, verified · signed card");
  });

  test.if(OWNER_SESSIONS)("a card sent before the desk kept its scope: a signed follow-up is for where the card went, never where it is filed now", async () => {
    await desk.session("worker", "/work/alpha");
    await desk.session("other", "/work/beta");
    await desk.post("/api/cards", { id: "old1", verb: "ask", text: "Which port?", project: "/work/alpha" });
    const [first] = (await desk.peer.checkProject("/work/alpha", false, "worker")).messages;
    await desk.peer.reply({ from: "worker", corrId: first.id, body: "3999", terminal: true });
    await desk.app.loop.tick();
    await desk.post("/api/cards/old1/followup", { text: "Is that final?" });
    expect(desk.app.store.get("old1").routedTo).toBe("worker");
    await desk.session("worker", "/work/beta");
    await desk.session("alpha-worker", "/work/alpha");
    (desk.app.store as any).db.query("UPDATE cards SET scope_project = NULL, scope_session = NULL, routed_msg = NULL WHERE id = 'old1'").run();
    expect((await desk.post("/api/cards/old1/move", { project: "/work/beta" })).json.card).toMatchObject({ project: "/work/beta", scope: { project: "/work/alpha", session: null } });
    const forB = fields({ id: "ofb", verb: "followup", parent: "old1", project: "/work/beta", session: null, text: "And the ledger?", nonce: "n-ofb" });
    expect((await desk.post("/api/cards/old1/followup", sign(forB))).json.error?.code).toBe("bad_signature");
    const forA = fields({ id: "ofa", verb: "followup", parent: "old1", project: "/work/alpha", session: null, text: "And the ledger?", nonce: "n-ofa" });
    expect((await desk.post("/api/cards/old1/followup", sign(forA))).status).toBe(200);
    expect((await desk.peer.check("other", false)).messages).toEqual([]);
    const got = (await desk.peer.checkProject("/work/alpha", false, "alpha-worker")).messages.find((m: any) => m.contextPtr?.card?.id === "ofa");
    expect(got.toAlias).toBe("proj:/work/alpha");
    expect(await frame(got, "alpha-worker", "/work/alpha")).toContain("owner, verified · signed card");
  });

  test.if(OWNER_SESSIONS)("a note whose older follow-up carried the note's own id: a signed follow-up goes out unsigned, marked, instead of being refused", async () => {
    await desk.session("worker", "/work/alpha");
    await desk.post("/api/cards", { id: "n2", verb: "note", text: "The hub moved to 3999.", session: "worker" });
    // A follow-up as the desk sent one before the upgrade: the note's own stamp, in a thread of its own.
    const old = await desk.owner.send({ from: "user", to: "worker", kind: "query", body: "Owner follow-up on card n2\n\nTell the ledger too.", contextPtr: { card: { id: "n2", verb: "note", sig: null } } });
    desk.app.store.addEntry({ cardId: "n2", msgId: old.msgId, kind: "sent", from: "user", body: "Tell the ledger too.", ts: NOW });
    const fu = fields({ id: "n2fu", verb: "followup", parent: "n2", project: null, session: "worker", text: "And the readme.", nonce: "n-n2fu" });
    expect((await desk.post("/api/cards/n2/followup", sign(fu))).status).toBe(200);
    const got = (await desk.peer.check("worker", false)).messages.find((m: any) => m.body.includes("And the readme."));
    expect(await frame(got, "worker", "/work/alpha")).toContain("unverified · unsigned");
    expect(desk.app.store.thread("n2").map((e) => e.body)).toContain("Unsigned · more than one thread on the broker");
  });

  test.if(OWNER_SESSIONS)("a card signed for a session that is gone goes to its project unsigned and marked, never with a signature the agent there reads as failed", async () => {
    await desk.session("w2", "/work/alpha");
    const r = await desk.post("/api/cards", signedBodyWith(key, "desk-test", fields({ id: "so1", nonce: "n-so1", verb: "task", session: "worker", project: "/work/alpha" })));
    expect(r.status).toBe(200);
    await desk.app.loop.tick();
    const got = (await desk.peer.checkProject("/work/alpha", false, "w2")).messages.find((m: any) => m.contextPtr?.card?.id === "so1");
    const seen = await frame(got, "w2", "/work/alpha");
    expect(seen).not.toContain("FAILED");
    expect(seen).toContain("unverified · unsigned");
    expect((await desk.get("/api/cards/so1")).json.card.sig).toBeNull();
    expect(desk.app.store.thread("so1").map((e) => e.body)).toContain("Unsigned · worker offline");
  });

  test.if(OWNER_SESSIONS)("a waiting signed card whose place is merged into another goes there unsigned and marked", async () => {
    await desk.post("/api/cards", signedBodyWith(key, "desk-test", fields({ id: "mg1", nonce: "n-mg1", verb: "task", project: "/work/alpha" })));
    await desk.app.loop.tick();
    await desk.session("w2", "/work/beta");
    expect((await desk.post("/api/places/merge", { from: "/work/alpha", into: "/work/beta" })).status).toBe(200);
    const got = (await desk.peer.checkProject("/work/beta", false, "w2")).messages.find((m: any) => m.contextPtr?.card?.id === "mg1");
    const seen = await frame(got, "w2", "/work/beta");
    expect(seen).not.toContain("FAILED");
    expect((await desk.get("/api/cards/mg1")).json.card).toMatchObject({ project: "/work/beta", sig: null });
    expect(desk.app.store.thread("mg1").map((e) => e.body)).toContain("Unsigned · place merged into /work/beta");
  });

  test("losing the follow-up acknowledgement leaves one question after retry", async () => {
    await desk.session("worker", "/work/alpha");
    await desk.post("/api/cards", { id: "lost", verb: "ask", text: "First question", session: "worker" });
    const send = desk.app.bus.send.bind(desk.app.bus);
    desk.app.bus.send = async m => {
      await send(m);
      throw new Error("acknowledgement lost");
    };
    const payload = sign(fields({ id: "second", verb: "followup", parent: "lost", project: null, session: "worker", text: "Second question", nonce: "lost-ack" }));
    const path = "/api/cards/lost/followup";
    expect((await desk.post(path, payload)).status).toBe(500);
    desk.app.bus.send = send;
    expect((await desk.post(path, payload)).status).toBe(200);
    const mail = (await desk.peer.check("worker", false)).messages.filter((m: any) => m.contextPtr?.card?.id === "second");
    expect(mail).toHaveLength(1);
    expect(desk.app.store.thread("lost").filter(e => e.body === "Second question").map(e => e.msgId)).toEqual([mail[0].id]);
    expect((await desk.post(path, payload)).json.error.code).toBe("nonce_reused");
  });

  test("a failed unsigned fallback preserves the signature for the returning session", async () => {
    await desk.session("other", "/work/alpha");
    const send = desk.app.bus.send.bind(desk.app.bus);
    desk.app.bus.send = async () => { throw new Error("offline"); };
    const card = fields({ id: "fallback", session: "worker" });
    await desk.post("/api/cards", signedBodyWith(key, "desk-test", card));
    expect(desk.app.store.get(card.id).sig).toBeTruthy();
    expect(desk.app.store.thread(card.id)).toHaveLength(0);
    desk.app.bus.send = send;
    await desk.session("worker", "/work/alpha");
    await desk.app.loop.tick();
    const [got] = (await desk.peer.check("worker", false)).messages;
    expect(await frame(got, "worker", "/work/alpha")).toContain("owner, verified · signed card");
  });

  test("merging during a signed send preserves its signature and delivered scope", async () => {
    await desk.session("worker", "/work/alpha");
    const send = desk.app.bus.send.bind(desk.app.bus);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    desk.app.bus.send = async m => { entered.resolve(); await release.promise; return send(m); };
    const card = fields({ id: "merging" });
    const posted = desk.post("/api/cards", signedBodyWith(key, "desk-test", card));
    await entered.promise;
    const mergeWaiting = Promise.withResolvers<void>();
    const tick = desk.app.loop.tick.bind(desk.app.loop);
    desk.app.loop.tick = () => { mergeWaiting.resolve(); return tick(); };
    const merge = desk.post("/api/places/merge", { from: "/work/alpha", into: "/work/beta" });
    await mergeWaiting.promise;
    release.resolve();
    expect((await posted).status).toBe(200);
    expect((await merge).status).toBe(200);
    expect(desk.app.store.get(card.id)).toMatchObject({ sig: { key_id: "desk-test" }, scope: { project: "/work/alpha" } });
    expect(desk.app.store.thread(card.id).filter(e => e.kind === "notice")).toHaveLength(0);
  });

  test("Approve and Reject sent together: the first answer goes out, the second is refused with 409", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((ok) => (release = ok));
    const slow = makeRig(() => ({}), { bus: (real) => Object.assign(Object.create(real), { reply: async (...a: [string, string]) => { await gate; return real.reply.apply(slow.app.bus, a); } }) });
    try {
      await slow.session("worker", "/work/alpha");
      await slow.app.loop.tick();
      const push = await slow.peer.send({ from: "worker", to: "user", kind: "request", body: "Push to main?" });
      await slow.app.loop.tick();
      const both = [slow.post(`/api/inbound/${push.msgId}/reply`, { text: "Approved." }), slow.post(`/api/inbound/${push.msgId}/reply`, { text: "Rejected." })];
      await Bun.sleep(100);
      release();
      expect((await Promise.all(both)).map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await slow.peer.check("worker", false)).messages.filter((m: any) => m.corrId === push.msgId)).toHaveLength(1);
    } finally {
      slow.stop();
    }
  });

  test("a signed answer or follow-up the broker did not take keeps its nonce, so the same message can be sent again", async () => {
    let failNext = false;
    const flaky = makeRig(() => ({ FRONTDESK_OWNER_KEYS: keysDir }), {
      bus: (real) => Object.assign(Object.create(real), {
        signs: async () => ({ followups: true, answers: true }),
        reply: async () => { if (failNext) { failNext = false; throw new Error("broker unavailable"); } },
        send: async (m: unknown) => { if (failNext) { failNext = false; throw new Error("broker unavailable"); } return real.send.call(flaky.app.bus, m as never); },
      }),
    });
    try {
      await flaky.session("worker", "/work/alpha");
      await flaky.app.loop.tick();
      const push = await flaky.peer.send({ from: "worker", to: "user", kind: "request", body: "Push to main?" });
      await flaky.app.loop.tick();
      const ans = sign(fields({ id: "fl1", verb: "answer", parent: push.msgId, terminal: true, project: null, session: "worker", text: "Approved.", nonce: "n-fl1" }));
      failNext = true;
      expect((await flaky.post(`/api/inbound/${push.msgId}/reply`, ans)).status).toBe(500);
      expect((await flaky.post(`/api/inbound/${push.msgId}/reply`, ans)).status).toBe(200);

      await flaky.post("/api/cards", { id: "f1", verb: "ask", text: "Which port?", session: "worker" });
      const fu = sign(fields({ id: "flf", verb: "followup", parent: "f1", project: null, session: "worker", text: "And the ledger?", nonce: "n-flf" }));
      failNext = true;
      expect((await flaky.post("/api/cards/f1/followup", fu)).status).toBe(500);
      expect((await flaky.post("/api/cards/f1/followup", fu)).status).toBe(200);
      expect((await flaky.post("/api/cards/f1/followup", fu)).json.error?.code).toBe("nonce_reused");
    } finally {
      flaky.stop();
    }
  });

  test("a question from before the broker kept the asking session still takes the owner's answer, unsigned", async () => {
    const replies: unknown[][] = [];
    const old = makeRig(() => ({ FRONTDESK_OWNER_KEYS: keysDir }), {
      bus: (real) => Object.assign(Object.create(real), {
        signs: async () => ({ followups: true, answers: true }),
        reply: async (...a: unknown[]) => {
          if (a[2]) throw Object.assign(new Error("asker_unknown"), { code: "asker_unknown" });
          replies.push(a);
        },
      }),
    });
    try {
      await old.session("worker", "/work/alpha");
      await old.app.loop.tick();
      const push = await old.peer.send({ from: "worker", to: "user", kind: "request", body: "Push to main?" });
      await old.app.loop.tick();
      const ans = sign(fields({ id: "au1", verb: "answer", parent: push.msgId, terminal: true, project: null, session: "worker", text: "Approved.", nonce: "n-au1" }));
      expect((await old.post(`/api/inbound/${push.msgId}/reply`, ans)).status).toBe(200);
      expect(replies).toEqual([[push.msgId, "Approved."]]);
    } finally {
      old.stop();
    }
  });
});

describe("what the running broker can check", () => {
  test("answer capability requires the running broker to recognize terminal on answers", async () => {
    const bus = new IpcBus(loadConfig());
    (bus as any).client = { reply: async () => { throw Object.assign(new Error("missing"), { code: "no_origin" }); } };
    expect(await bus.signs()).toEqual({ followups: false, answers: false });
    let recognizesTerminal = false;
    (bus as any).client = { reply: async ({ contextPtr }: any) => {
      const code = contextPtr.card.verb !== "answer" ? "wrong_verb" : recognizesTerminal && typeof contextPtr.card.terminal !== "boolean" ? "incomplete" : "unknown_key";
      throw Object.assign(new Error(code), { code });
    } };
    expect((await bus.signs("question")).answers).toBe(false);
    recognizesTerminal = true;
    expect((await bus.signs("question")).answers).toBe(true);
    // With no question in hand the page still learns to sign answers, from a source that signs terminal.
    expect((await bus.signs()).answers).toBe(true);
  });

  test("a transport failure during capability detection can be retried immediately", async () => {
    const bus = new IpcBus(loadConfig());
    let offline = true;
    (bus as any).client = { reply: async () => {
      if (offline) throw new Error("connection closed");
      throw Object.assign(new Error("card refused"), { code: "wrong_verb" });
    } };
    await expect(bus.signs()).rejects.toThrow("connection closed");
    offline = false;
    expect((await bus.signs()).followups).toBe(true);
  });
});

function signedBodyWith(k: KeyObject, keyId: string, f: SignedFields): Record<string, unknown> {
  return signedBody(f, k, keyId);
}
