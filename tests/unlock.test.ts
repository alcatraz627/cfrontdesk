// Using the desk from the owner's other devices: who may read, what a change needs, and how a
// passkey opens a session. The authenticator is a stand-in written here, with its own ES256 key.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { CHALLENGE_MS, CODE_MS, SESSION_S, Unlock } from "../src/unlock.ts";
import { makeRig, type Rig } from "./rig.ts";

const HOST = "mac.example-tail.ts.net:8444";
const LOGIN = "owner@example.com";
const ORIGIN = `https://${HOST}`;
const sha = (v: string | Uint8Array): Buffer => createHash("sha256").update(v).digest();

interface Twist {
  type?: string;
  origin?: string;
  rpId?: string;
  flags?: number;
  counter?: number;
}

/** A pretend phone: it answers the desk's questions correctly unless a twist makes one part wrong. */
class Phone {
  readonly id = randomBytes(16);
  counter = 0;
  private keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

  private data(challenge: string, type: string, t: Twist, more: Buffer): { client: Buffer; auth: Buffer } {
    const client = Buffer.from(JSON.stringify({ type: t.type ?? type, challenge, origin: t.origin ?? ORIGIN, crossOrigin: false }));
    const count = Buffer.alloc(4);
    count.writeUInt32BE(t.counter ?? this.counter);
    const flags = t.flags ?? (more.length ? 0x45 : 0x05);
    return { client, auth: Buffer.concat([sha(t.rpId ?? "mac.example-tail.ts.net"), Buffer.from([flags]), count, more]) };
  }
  add(challenge: string, t: Twist = {}): Record<string, unknown> {
    const size = Buffer.alloc(2);
    size.writeUInt16BE(this.id.length);
    const { client, auth } = this.data(challenge, "webauthn.create", t, Buffer.concat([Buffer.alloc(16), size, this.id]));
    const key = this.keys.publicKey.export({ type: "spki", format: "der" }) as Buffer;
    return { id: this.id.toString("base64url"), key: key.toString("base64url"), name: "iPhone", clientData: client.toString("base64url"), authData: auth.toString("base64url") };
  }
  get(challenge: string, t: Twist = {}): Record<string, unknown> {
    const { client, auth } = this.data(challenge, "webauthn.get", t, Buffer.alloc(0));
    const signature = createSign("SHA256").update(auth).update(sha(client)).sign(this.keys.privateKey);
    return { id: this.id.toString("base64url"), clientData: client.toString("base64url"), authData: auth.toString("base64url"), signature: signature.toString("base64url") };
  }
}

/** The code a call is refused with, or "allowed". */
const refusal = (fn: () => unknown): string => {
  try {
    fn();
    return "allowed";
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
};

describe("passkeys and sessions", () => {
  let clock: number;
  let desk: Unlock;
  let phone: Phone;
  let token: string;
  const add = (p: Phone, t: Twist = {}): string => desk.finishAdd(p.add(desk.startAdd(desk.newCode().code).challenge, t));
  const unlock = (t: Twist = {}): string => desk.finishUnlock(phone.get(desk.startUnlock().challenge, t));

  beforeEach(() => {
    clock = 1_800_000_000_000;
    desk = new Unlock(":memory:", { host: HOST, login: LOGIN }, () => clock);
    phone = new Phone();
    token = add(phone);
  });
  afterEach(() => desk.close());

  test("a device added with a code is unlocked, and unlocks again with its passkey", () => {
    expect(desk.until(token)).toBe(clock / 1000 + SESSION_S);
    expect(desk.devices().map((d) => d.name)).toEqual(["iPhone"]);
    const again = unlock();
    expect(again).not.toBe(token);
    expect(desk.until(again)).not.toBeNull();
  });

  test("a session ends after twelve hours", () => {
    clock += SESSION_S * 1000 - 1000;
    expect(desk.until(token)).not.toBeNull();
    clock += 1000;
    expect(desk.until(token)).toBeNull();
  });

  test("a challenge is good once, for two minutes, and only for what it was asked for", () => {
    const { challenge } = desk.startUnlock();
    desk.finishUnlock(phone.get(challenge));
    expect(refusal(() => desk.finishUnlock(phone.get(challenge)))).toBe("bad_challenge");
    // A failed answer uses it up too.
    const second = desk.startUnlock().challenge;
    expect(refusal(() => desk.finishUnlock(phone.get(second, { flags: 0x01 })))).toBe("not_verified");
    expect(refusal(() => desk.finishUnlock(phone.get(second)))).toBe("bad_challenge");
    const late = desk.startUnlock().challenge;
    clock += CHALLENGE_MS;
    expect(refusal(() => desk.finishUnlock(phone.get(late)))).toBe("bad_challenge");
    // Asking to unlock takes no code, so its challenge must never add a device.
    desk.newCode();
    expect(refusal(() => desk.finishAdd(new Phone().add(desk.startUnlock().challenge)))).toBe("bad_type");
    expect(refusal(() => unlock({ type: "webauthn.create" }))).toBe("bad_type");
  });

  test("an answer from another page is refused", () => {
    expect(refusal(() => unlock({ origin: "https://evil.example.com" }))).toBe("bad_origin");
    // Another app on the same Mac shares the host name and so the passkey, but not the port.
    expect(refusal(() => unlock({ origin: "https://mac.example-tail.ts.net" }))).toBe("bad_origin");
  });

  test("an answer made for another site is refused", () => {
    expect(refusal(() => unlock({ rpId: "evil.example.com" }))).toBe("bad_rp");
  });

  test("an answer with nobody there, or nobody verified, is refused", () => {
    expect(refusal(() => unlock({ flags: 0x04 }))).toBe("not_present");
    expect(refusal(() => unlock({ flags: 0x01 }))).toBe("not_verified");
    expect(refusal(() => add(new Phone(), { flags: 0x41 }))).toBe("not_verified");
  });

  test("a signature from another key is refused", () => {
    const forged = new Phone();
    const answer = { ...forged.get(desk.startUnlock().challenge), id: phone.id.toString("base64url") };
    expect(refusal(() => desk.finishUnlock(answer))).toBe("bad_signature");
    expect(refusal(() => desk.finishUnlock(forged.get(desk.startUnlock().challenge)))).toBe("unknown_device");
  });

  test("a counter that counts must go up", () => {
    unlock({ counter: 7 });
    expect(refusal(() => unlock({ counter: 7 }))).toBe("bad_counter");
    expect(refusal(() => unlock({ counter: 3 }))).toBe("bad_counter");
    expect(refusal(() => unlock({ counter: 0 }))).toBe("bad_counter");
    expect(refusal(() => unlock({ counter: 8 }))).toBe("allowed");
  });

  test("a code adds one device, within five minutes, and a newer code replaces it", () => {
    const { code } = desk.newCode();
    expect(code).toMatch(/^\d{8}$/);
    const [first, second] = [desk.startAdd(code).challenge, desk.startAdd(code).challenge];
    desk.finishAdd(new Phone().add(first));
    // The second question was asked while the code was still good, and the code is used up by now.
    expect(refusal(() => desk.finishAdd(new Phone().add(second)))).toBe("bad_code");
    expect(refusal(() => desk.startAdd(code))).toBe("bad_code");
    const old = desk.newCode().code;
    clock += CODE_MS;
    expect(refusal(() => desk.startAdd(old))).toBe("bad_code");
    const replaced = desk.newCode().code;
    desk.newCode();
    expect(refusal(() => desk.startAdd(replaced))).toBe("bad_code");
  });

  test("five guessed codes stop the right one too, for ten minutes", () => {
    const { code } = desk.newCode();
    const wrong = code === "00000000" ? "00000001" : "00000000";
    for (let i = 0; i < 5; i++) expect(refusal(() => desk.startAdd(wrong))).toBe("bad_code");
    expect(refusal(() => desk.startAdd(code))).toBe("too_many");
    clock += 10 * 60_000;
    expect(refusal(() => desk.startAdd(desk.newCode().code))).toBe("allowed");
  });

  test("a removed device is locked at once and cannot unlock", () => {
    const other = add(new Phone());
    desk.remove(phone.id.toString("base64url"));
    expect(desk.until(token)).toBeNull();
    expect(desk.until(other)).not.toBeNull();
    expect(refusal(() => unlock())).toBe("unknown_device");
  });
});

const on = (): Record<string, string> => ({ FRONTDESK_FINGERPRINT: "1", FRONTDESK_TAILNET_HOST: HOST, FRONTDESK_TAILNET_LOGIN: LOGIN });

test("the fingerprint check is off unless it is switched on, with an address and a login", () => {
  const { FRONTDESK_FINGERPRINT: _, ...missing } = on();
  expect(loadConfig({}).tailnet).toBeNull();
  for (const env of [missing, { ...on(), FRONTDESK_FINGERPRINT: "0" }, { ...on(), FRONTDESK_FINGERPRINT: "" }]) expect(loadConfig(env).tailnet).toBeNull();
  for (const env of [{ ...on(), FRONTDESK_TAILNET_HOST: undefined }, { ...on(), FRONTDESK_TAILNET_LOGIN: undefined }, { ...on(), FRONTDESK_TAILNET_HOST: "https://not a host" }]) expect(loadConfig(env).tailnet).toBeNull();
  expect(loadConfig(on()).tailnet).toEqual({ host: HOST, login: LOGIN });
});

describe("the desk over the tailnet", () => {
  let rig: Rig;
  // What `tailscale serve` puts on a request from one of the owner's own devices.
  const served = { host: HOST, "tailscale-user-login": LOGIN, "x-forwarded-for": "100.64.0.9", "x-forwarded-host": HOST, "x-forwarded-proto": "https" };
  const page = { ...served, origin: ORIGIN, "x-frontdesk": "1" };
  const call = async (path: string, headers: Record<string, string>, body?: unknown) => {
    const r = await fetch(rig.app.url + path, body === undefined ? { headers } : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    const text = await r.text();
    const json = r.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null;
    return { status: r.status, json, text, code: json?.error?.code as string | undefined, headers: r.headers };
  };
  const mac = () => ({ origin: rig.app.url, "x-frontdesk": "1" });
  const card = { verb: "note", text: "from the sofa", draft: true };
  /** Add a phone through the desk's own routes and give back its session cookie. */
  const addPhone = async (phone = new Phone()): Promise<string> => {
    const { code } = (await call("/api/unlock/code", mac(), {})).json;
    const { challenge } = (await call("/api/unlock/add/start", page, { code })).json;
    const r = await call("/api/unlock/add/finish", page, phone.add(challenge));
    expect(r.status).toBe(200);
    return (r.headers.get("set-cookie") ?? "").split(";")[0] as string;
  };

  afterEach(() => rig.stop());

  test("with the switch missing, the desk answers as it always did, csync's calls included", async () => {
    rig = makeRig(() => ({ FRONTDESK_TAILNET_HOST: HOST, FRONTDESK_TAILNET_LOGIN: LOGIN }));
    const csync = { host: new URL(rig.app.url).host, "x-forwarded-for": "100.64.0.9" };
    expect((await call("/api/cards", csync)).status).toBe(200);
    expect((await call("/api/cards", { ...csync, "x-frontdesk": "1" }, card)).json.card.writtenBy.via).toBe("phone");
    // A browser on csync's page port names that port as its origin, which the desk has never taken changes from.
    expect((await call("/api/cards", { ...csync, "x-frontdesk": "1", origin: "http://100.64.0.1:5127" }, card)).code).toBe("bad_origin");
    const unknown = await call("/api/cards", { host: "evil.example.com" });
    const far = await call("/api/cards", served);
    expect([far.status, far.text]).toEqual([unknown.status, unknown.text]);
    expect(far.code).toBe("bad_host");
    expect((await call("/api/cards", { "tailscale-user-login": LOGIN })).status).toBe(200);
    expect((await call("/api/unlock", {})).json.error.message).toBe("no route for GET /api/unlock");
    expect((await call("/", {})).text).not.toContain("fd-where");
  });

  test("reading needs the owner's login", async () => {
    rig = makeRig(on);
    expect((await call("/api/cards", served)).status).toBe(200);
    const front = await call("/", served);
    expect(front.text).toContain('name="fd-where" content="tailnet"');
    expect(front.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    const { "tailscale-user-login": _, ...nobody } = served;
    for (const path of ["/", "/api/cards", "/api/unlock"]) {
      expect((await call(path, nobody)).code).toBe("not_owner");
      expect((await call(path, { ...served, "tailscale-user-login": "guest@example.com" })).code).toBe("not_owner");
    }
  });

  test("a change needs an unlocked session, the desk's own page and the header", async () => {
    rig = makeRig(on);
    expect((await call("/api/cards", page, card)).code).toBe("locked");
    const cookie = await addPhone();
    const made = await call("/api/cards", { ...page, cookie }, card);
    expect(made.status).toBe(200);
    // Tailscale's X-Forwarded-For must not make this page look like the phone app.
    expect(made.json.card.writtenBy.via).toBe("dashboard");
    const { origin: _o, ...noOrigin } = page;
    const { "x-frontdesk": _x, ...noHeader } = page;
    expect((await call("/api/cards", { ...noOrigin, cookie }, card)).code).toBe("bad_origin");
    expect((await call("/api/cards", { ...page, origin: "https://other.example-tail.ts.net", cookie }, card)).code).toBe("bad_origin");
    expect((await call("/api/cards", { ...noHeader, cookie }, card)).code).toBe("missing_header");
    expect((await call("/api/cards", { ...page, cookie: `${cookie}x` }, card)).code).toBe("locked");
    expect((await call("/api/cards", { ...page, "tailscale-user-login": "guest@example.com", cookie }, card)).code).toBe("not_owner");
    expect((await call("/api/cards", {})).json.cards).toHaveLength(1);
  });

  test("the cookie is out of a script's reach, and the database holds only its hash", async () => {
    rig = makeRig(on);
    const { code } = (await call("/api/unlock/code", mac(), {})).json;
    const { challenge } = (await call("/api/unlock/add/start", page, { code })).json;
    const r = await call("/api/unlock/add/finish", page, new Phone().add(challenge));
    const set = r.headers.get("set-cookie") ?? "";
    for (const part of ["Secure", "HttpOnly", "SameSite=Strict", "Path=/"]) expect(set).toContain(part);
    const token = set.split(";")[0]?.split("=")[1] as string;
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(r.text).not.toContain(token);
    const db = new Database(join(rig.home, "frontdesk", "frontdesk.sqlite"));
    expect((db.query("SELECT hash FROM unlock_sessions").get() as { hash: string }).hash).toBe(sha(token).toString("hex"));
    // A restart reads the same rows, so it does not sign the owner out.
    const restarted = new Unlock(join(rig.home, "frontdesk", "frontdesk.sqlite"), { host: HOST, login: LOGIN });
    expect(restarted.until(token)).not.toBeNull();
    restarted.close();
    db.query("UPDATE unlock_sessions SET expires = 1").run();
    db.close();
    expect((await call("/api/cards", { ...page, cookie: set.split(";")[0] as string }, card)).code).toBe("locked");
  });

  test("Lock ends the session, and removing the device on the Mac does too", async () => {
    rig = makeRig(on);
    const phone = new Phone();
    const cookie = await addPhone(phone);
    expect((await call("/api/unlock/lock", { ...page, cookie }, {})).headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await call("/api/cards", { ...page, cookie }, card)).code).toBe("locked");
    const { challenge } = (await call("/api/unlock/start", page, {})).json;
    const again = ((await call("/api/unlock/finish", page, phone.get(challenge))).headers.get("set-cookie") ?? "").split(";")[0] as string;
    expect((await call("/api/cards", { ...page, cookie: again }, card)).status).toBe(200);
    const id = (await call("/api/unlock", {})).json.devices[0].id;
    expect((await call("/api/unlock/remove", mac(), { id })).json.devices).toEqual([]);
    expect((await call("/api/cards", { ...page, cookie: again }, card)).code).toBe("locked");
  });

  test("a request served by Tailscale under a local name is refused", async () => {
    rig = makeRig(on);
    const local = new URL(rig.app.url).host;
    const send = { host: local, "x-frontdesk": "1", "x-forwarded-for": "100.64.0.9" };
    expect((await call("/api/cards", { ...send, "tailscale-user-login": LOGIN }, card)).code).toBe("bad_host");
    // Tailscale names no login for a tagged device or a Funnel visitor, but it still repeats the Host.
    expect((await call("/api/cards", { ...send, "x-forwarded-host": local }, card)).code).toBe("bad_host");
    expect((await call("/api/cards", { ...send, "tailscale-funnel-request": "?1" }, card)).code).toBe("bad_host");
    // The csync agent's calls look the same from its token door and its page port, so neither meets the fingerprint check.
    expect((await call("/api/cards", send, card)).json.card.writtenBy.via).toBe("phone");
  });

  test("pairing, Mac files, the broker view and codes stay on the Mac", async () => {
    rig = makeRig(on);
    const cookie = await addPhone();
    const far = { ...page, cookie };
    for (const path of ["/api/pair", "/api/open?path=/etc/hosts", "/api/open/raw?path=/etc/hosts", "/api/ipc/peers", "//api//ipc/peers", "/api/anything-new"]) expect((await call(path, far)).code).toBe("not_here");
    for (const path of ["/api/pair", "/api/unlock/code", "/api/unlock/remove"]) expect((await call(path, far, {})).code).toBe("not_here");
    expect((await call("/api/unlock", far)).json).toEqual({ until: expect.any(Number), devices: 1 });
    // Nor may the csync agent's callers, or a program that does not say it is the page, ask for a code.
    expect((await call("/api/unlock/code", { ...mac(), "x-forwarded-for": "100.64.0.9" }, {})).code).toBe("not_here");
    expect((await call("/api/unlock/code", { "x-frontdesk": "1" }, {})).code).toBe("not_here");
  });
});
