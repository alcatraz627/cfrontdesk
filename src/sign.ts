/**
 * Checks that a card was signed by one of the owner's keys.
 *
 * The phone signs a fixed, ordered record of the card with a key that only unlocks
 * for the owner's fingerprint. The matching public keys live in a folder on this
 * machine. An unsigned card is still accepted, but nothing downstream treats it as proven.
 */

import { createHash, createPublicKey, createVerify } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

export interface SignedFields {
  id: string;
  verb: string;
  /** For a follow-up, the card it is on; for an answer, the question it answers. Signed only for those two verbs. */
  parent?: string | null;
  /** For an answer, whether it settles the question. Signed only for answers that carry it. */
  terminal?: boolean;
  project: string | null;
  session: string | null;
  text: string;
  created: number;
  expires: number;
  nonce: string;
}

export interface Sig {
  key_id: string;
  alg: string;
  value: string;
}

export const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Verbs that are about something already said, and so also sign what that is. */
export const REPLY_VERBS = new Set(["followup", "answer"]);

/**
 * The exact bytes that are signed: one line of JSON, keys in this order, no spaces.
 * A follow-up or an answer also signs its parent right after the verb, so the same words
 * cannot be moved onto another thread. An answer also signs whether it settles the question,
 * right after the parent. claude-ipc checks the same bytes (src/ownerCard.ts).
 */
export function canonical(c: SignedFields): string {
  return JSON.stringify({ v: 1, id: c.id, verb: c.verb, ...(REPLY_VERBS.has(c.verb) ? { parent: c.parent ?? null } : {}), ...(c.verb === "answer" && typeof c.terminal === "boolean" ? { terminal: c.terminal } : {}), project: c.project, session: c.session, text_sha256: sha256(c.text), created: c.created, expires: c.expires, nonce: c.nonce });
}

const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Why an installed owner key cannot be trusted, or null when it can.
 *
 * A key that another user on this Mac could replace proves nothing, so the key file and
 * the folder holding it must be writable by their owner only.
 */
export function keyUnsafe(file: string): string | null {
  for (const p of [file, dirname(file)]) {
    try {
      if (statSync(p).mode & 0o022) return "the owner key or its folder can be changed by other users, so it is not trusted";
    } catch {
      return "the installed key could not be checked";
    }
  }
  return null;
}

/** The bytes a signed request covers: what is being asked for, and when. */
export const requestBytes = (method: string, pathAndQuery: string, ts: number): string => `fd-request-v1\n${method}\n${pathAndQuery}\n${ts}`;

/**
 * Check a request the owner's phone signed, sent as the header `x-fd-auth: <key>.<time>.<signature>`.
 *
 * The signature covers the method, the path with its query, and the time, and is good for
 * two minutes either side. A captured header cannot be used for another path or much later.
 */
export function verifyRequest(header: string | null, method: string, pathAndQuery: string, keysDir: string, now: number): { ok: true; keyId: string } | { ok: false; why: string } {
  const parts = (header ?? "").split(".");
  if (parts.length !== 3) return { ok: false, why: "this view needs a request signed by the owner's key" };
  const [keyId, tsText, value] = parts as [string, string, string];
  const ts = Number(tsText);
  if (!KEY_ID.test(keyId) || !Number.isInteger(ts)) return { ok: false, why: "the signed header is malformed" };
  if (Math.abs(now - ts) > 120) return { ok: false, why: "the signed request is too old or too new" };
  const file = join(keysDir, `${keyId}.pem`);
  if (!existsSync(file)) return { ok: false, why: `no owner key called ${keyId} is installed` };
  const unsafe = keyUnsafe(file);
  if (unsafe) return { ok: false, why: unsafe };
  try {
    const key = createPublicKey(readFileSync(file));
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return { ok: false, why: "the installed key is not a P-256 key" };
    const good = createVerify("SHA256").update(requestBytes(method, pathAndQuery, ts), "utf8").verify(key, Buffer.from(value, "base64url"));
    return good ? { ok: true, keyId } : { ok: false, why: "the signature does not match the request" };
  } catch {
    return { ok: false, why: "the signature or the installed key could not be read" };
  }
}

/** True when `sig` is a valid ES256 signature of the card by the named key in `keysDir`. Never throws. */
export function verifySignature(c: SignedFields, sig: Sig, keysDir: string): { ok: true } | { ok: false; why: string; unknownKey?: boolean } {
  if (sig.alg !== "ES256") return { ok: false, why: "only ES256 signatures are accepted" };
  if (typeof sig.key_id !== "string" || !KEY_ID.test(sig.key_id)) return { ok: false, why: "the key name is not valid" };
  const file = join(keysDir, `${sig.key_id}.pem`);
  // A key that is not installed yet may be installed later, so callers can tell this apart from a forgery.
  if (!existsSync(file)) return { ok: false, why: `no owner key called ${sig.key_id} is installed`, unknownKey: true };
  const unsafe = keyUnsafe(file);
  if (unsafe) return { ok: false, why: unsafe };
  try {
    const key = createPublicKey(readFileSync(file));
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return { ok: false, why: "the installed key is not a P-256 key" };
    const good = createVerify("SHA256").update(canonical(c), "utf8").verify(key, Buffer.from(sig.value, "base64"));
    return good ? { ok: true } : { ok: false, why: "the signature does not match the card" };
  } catch {
    return { ok: false, why: "the signature or the installed key could not be read" };
  }
}
