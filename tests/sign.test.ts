import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, sha256, verifySignature, type SignedFields } from "../src/sign.ts";
import { makeRig, type Rig } from "./rig.ts";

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

  test("a signed card cannot be rewritten, and a follow-up goes out without its signature", async () => {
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
    const later = (await rig.peer.check("worker", false)).messages.filter((m: any) => m.contextPtr?.card?.id === "go1").at(-1);
    expect(later.body).toContain("and one more thing");
    expect(later.contextPtr.card.sig).toBeNull();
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
});
