/**
 * Lets the owner change things on the desk from their other devices, after a fingerprint.
 *
 * Over the tailnet the desk can be read by the owner's login, but a change needs an unlocked
 * session. A passkey check opens one for twelve hours. A device gets its passkey once, with a
 * short code that only the page on the Mac shows. Nothing here logs or repeats a code or a token.
 */

import { Database } from "bun:sqlite";
import { createHash, createVerify, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { Attempts, browserKey } from "./pair.ts";

/** The desk's address as a browser on the tailnet sees it, and the one login it answers there. */
export interface Tailnet {
  /** Host and port, without the port when it is 443. */
  host: string;
  login: string;
}

export interface Device {
  id: string;
  name: string;
  created: number;
  used: number | null;
}

export class UnlockError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    detail: string,
  ) {
    super(detail);
  }
}

export const SESSION_S = 12 * 3600;
export const CHALLENGE_MS = 2 * 60_000;
export const CODE_MS = 5 * 60_000;

/** `__Host-` makes the browser refuse this cookie from any other host, and without Secure and Path=/. */
const COOKIE = "__Host-fd-unlock";

const PRESENT = 0x01;
const VERIFIED = 0x04;
const HAS_KEY = 0x40;

const digest = (v: string | Uint8Array): Buffer => createHash("sha256").update(v).digest();
const hashed = (v: string): string => digest(v).toString("hex");
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && timingSafeEqual(a, b);

type Fields = Record<string, unknown>;
const bytes = (b: Fields, name: string): Buffer => {
  const v = b[name];
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]+$/.test(v)) throw new UnlockError(400, "bad_passkey", `${name} must be base64url text`);
  return Buffer.from(v, "base64url");
};

/** The session token a request carries, or null. */
export function tokenOf(req: Request): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === COOKIE && value) return value;
  }
  return null;
}

/** The cookie that carries a session, or that ends it when the token is null. */
export const cookieFor = (token: string | null): string => `${COOKIE}=${token ?? ""}; Path=/; Max-Age=${token ? SESSION_S : 0}; Secure; HttpOnly; SameSite=Strict`;

export class Unlock {
  private db: Database;
  private attempts: Attempts;
  private code: { hash: Buffer; until: number } | null = null;
  /** Questions put to a device and not answered yet. One asked for a new device remembers the code it came with. */
  private challenges = new Map<string, { until: number; code: Buffer | null }>();

  /** `now` is in milliseconds. */
  constructor(
    dbPath: string,
    public readonly at: Tailnet,
    private now: () => number = () => Date.now(),
  ) {
    this.attempts = new Attempts(now);
    this.db = new Database(dbPath);
    this.db.exec(`
      PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS passkeys (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, pem TEXT NOT NULL, counter INTEGER NOT NULL, created INTEGER NOT NULL, used INTEGER
      );
      CREATE TABLE IF NOT EXISTS unlock_sessions (
        hash TEXT PRIMARY KEY, passkey TEXT NOT NULL, expires INTEGER NOT NULL
      );
    `);
  }

  private seconds(): number {
    return Math.floor(this.now() / 1000);
  }

  devices(): Device[] {
    return this.db.query("SELECT id, name, created, used FROM passkeys ORDER BY created, id").all() as Device[];
  }

  /** A fresh code for adding one device. The one before it stops working. */
  newCode(): { code: string; expires: number } {
    const code = String(randomInt(0, 100_000_000)).padStart(8, "0");
    const until = this.now() + CODE_MS;
    this.code = { hash: digest(code), until };
    return { code, expires: Math.floor(until / 1000) };
  }

  private codeIs(hash: Buffer): boolean {
    return !!this.code && this.code.until > this.now() && same(this.code.hash, hash);
  }

  private challenge(code: Buffer | null): string {
    for (const [k, c] of this.challenges) if (c.until <= this.now()) this.challenges.delete(k);
    // Only the newest are kept, so asking over and over cannot fill the memory.
    for (const k of this.challenges.keys()) if (this.challenges.size >= 100) this.challenges.delete(k);
    const value = randomBytes(32).toString("base64url");
    this.challenges.set(value, { until: this.now() + CHALLENGE_MS, code });
    return value;
  }

  /** The one page that may change things from the tailnet, as its browser names it. */
  get origin(): string {
    return `https://${this.at.host}`;
  }

  private get rpId(): string {
    return this.at.host.replace(/:\d+$/, "");
  }

  /** Begin adding a device. A wrong code counts towards a limit like the one pairing has. */
  startAdd(code: unknown): { challenge: string; rpId: string; user: string; login: string; known: string[] } {
    const attempt = this.attempts.begin();
    if (!attempt) throw new UnlockError(429, "too_many", "Too many wrong codes. Locked for ten minutes.");
    const hash = digest(typeof code === "string" ? code.replace(/\s/g, "") : "");
    if (!this.codeIs(hash)) throw new UnlockError(401, "bad_code", "Wrong or expired code.");
    this.attempts.passed(attempt);
    // The same person on every device, so adding one again replaces the passkey it already holds.
    const user = digest(this.at.login).toString("base64url");
    return { challenge: this.challenge(hash), rpId: this.rpId, user, login: this.at.login, known: this.devices().map((d) => d.id) };
  }

  startUnlock(): { challenge: string; rpId: string; known: string[] } {
    return { challenge: this.challenge(null), rpId: this.rpId, known: this.devices().map((d) => d.id) };
  }

  /**
   * Everything a device's answer must get right whichever question it answers: it answers this
   * question, once, from this page, and the owner was there and verified.
   */
  private answer(b: Fields, type: "webauthn.create" | "webauthn.get"): { client: Buffer; auth: Buffer; code: Buffer | null } {
    const client = bytes(b, "clientData");
    const auth = bytes(b, "authData");
    let said: Fields;
    try {
      said = (JSON.parse(client.toString("utf8")) ?? {}) as Fields;
    } catch {
      throw new UnlockError(400, "bad_passkey", "clientData is not valid JSON");
    }
    const asked = this.challenges.get(String(said.challenge));
    // Gone before anything else is looked at, so a failed answer cannot be tried again either.
    this.challenges.delete(String(said.challenge));
    if (!asked || asked.until <= this.now()) throw new UnlockError(401, "bad_challenge", "Expired. Try again.");
    if (said.type !== type || (type === "webauthn.create") !== !!asked.code) throw new UnlockError(401, "bad_type", "Wrong kind of passkey answer.");
    if (said.origin !== this.origin) throw new UnlockError(401, "bad_origin", "Passkey answer from another page.");
    if (auth.length < 37) throw new UnlockError(400, "bad_passkey", "authData is too short");
    if (!same(auth.subarray(0, 32), digest(this.rpId))) throw new UnlockError(401, "bad_rp", "Passkey for another site.");
    const flags = auth[32] as number;
    if (!(flags & PRESENT)) throw new UnlockError(401, "not_present", "No touch recorded.");
    if (!(flags & VERIFIED)) throw new UnlockError(401, "not_verified", "No fingerprint, face or device PIN recorded.");
    return { client, auth, code: asked.code };
  }

  /** Keep a new device's passkey and unlock it. This is what uses up the code. */
  finishAdd(b: Fields): string {
    const { auth, code } = this.answer(b, "webauthn.create");
    const id = bytes(b, "id");
    const { pem } = browserKey(bytes(b, "key").toString("base64"), "device");
    const named = (auth[32] as number) & HAS_KEY && auth.length >= 55 ? auth.subarray(55, 55 + auth.readUInt16BE(53)) : Buffer.alloc(0);
    if (!same(named, id)) throw new UnlockError(400, "bad_passkey", "the passkey id does not match its data");
    const key = id.toString("base64url");
    if (this.devices().some((d) => d.id === key)) throw new UnlockError(409, "known_device", "Already added.");
    if (!code || !this.codeIs(code)) throw new UnlockError(401, "bad_code", "Wrong or expired code.");
    this.code = null;
    const name = (typeof b.name === "string" ? b.name : "").replace(/[^\w .-]/g, "").trim().slice(0, 40) || "Device";
    this.db.query("INSERT INTO passkeys (id, name, pem, counter, created, used) VALUES (?, ?, ?, ?, ?, ?)").run(key, name, pem, auth.readUInt32BE(33), this.seconds(), this.seconds());
    return this.open(key);
  }

  finishUnlock(b: Fields): string {
    const { client, auth } = this.answer(b, "webauthn.get");
    const id = bytes(b, "id").toString("base64url");
    const key = this.db.query("SELECT pem, counter FROM passkeys WHERE id = ?").get(id) as { pem: string; counter: number } | null;
    if (!key) throw new UnlockError(401, "unknown_device", "Device not added.");
    const good = createVerify("SHA256").update(auth).update(digest(client)).verify(key.pem, bytes(b, "signature"));
    if (!good) throw new UnlockError(401, "bad_signature", "Passkey signature does not match.");
    // Phones that sync passkeys always count zero. One that counts must count up, or it is a copy.
    const counter = auth.readUInt32BE(33);
    if ((counter || key.counter) && counter <= key.counter) throw new UnlockError(401, "bad_counter", "Passkey may be a copy. Remove the device on the Mac.");
    this.db.query("UPDATE passkeys SET counter = ?, used = ? WHERE id = ?").run(counter, this.seconds(), id);
    return this.open(id);
  }

  private open(passkey: string): string {
    const token = randomBytes(32).toString("base64url");
    this.db.query("DELETE FROM unlock_sessions WHERE expires <= ?").run(this.seconds());
    this.db.query("INSERT INTO unlock_sessions (hash, passkey, expires) VALUES (?, ?, ?)").run(hashed(token), passkey, this.seconds() + SESSION_S);
    return token;
  }

  /** When this token's session ends, or null when it opens nothing. */
  until(token: string | null): number | null {
    if (!token) return null;
    const row = this.db.query("SELECT expires FROM unlock_sessions WHERE hash = ? AND expires > ?").get(hashed(token), this.seconds()) as { expires: number } | null;
    return row?.expires ?? null;
  }

  lock(token: string | null): void {
    if (token) this.db.query("DELETE FROM unlock_sessions WHERE hash = ?").run(hashed(token));
  }

  /** Forget a device. Whatever it had unlocked is locked at once. */
  remove(id: unknown): void {
    if (typeof id !== "string" || !this.devices().some((d) => d.id === id)) throw new UnlockError(404, "not_found", "No such device.");
    this.db.transaction(() => {
      this.db.query("DELETE FROM unlock_sessions WHERE passkey = ?").run(id);
      this.db.query("DELETE FROM passkeys WHERE id = ?").run(id);
    })();
  }

  close(): void {
    this.db.close();
  }
}
