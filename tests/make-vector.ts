/**
 * Writes docs/signing-vector.json: one card, the exact bytes that get signed, a
 * signature, and the public key that verifies it. The phone app checks its own
 * signing code against this file. The private key is thrown away.
 */

import { createSign, generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonical, sha256, type SignedFields } from "../src/sign.ts";

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const card: SignedFields = {
  id: "vector-0001",
  verb: "task",
  project: "/Users/example/Code/alpha",
  session: null,
  text: "Add a retry to the uploader — three tries, then give up.",
  created: 1796250000,
  expires: 1796336400,
  nonce: "b3f1c2d4e5a60718293a4b5c6d7e8f90",
};
const signedBytes = canonical(card);
const value = createSign("SHA256").update(signedBytes, "utf8").sign(privateKey).toString("base64");

const out = {
  about: "Test vector for signed frontdesk cards. Sign `signed_bytes` (UTF-8) with ECDSA P-256 and SHA-256, DER-encode the signature, base64 it into sig.value.",
  rules: [
    "signed_bytes is one line of JSON with exactly these keys in this order and no spaces: v, id, verb, project, session, text_sha256, created, expires, nonce",
    "text_sha256 is the lowercase hex SHA-256 of the card text as UTF-8, exactly as sent",
    "project and session are JSON null when absent; created and expires are whole seconds since 1970",
    "the text must not start or end with white space, and the project path has no trailing slash",
    "the POST body is the card fields plus sig: {key_id, alg: \"ES256\", value}",
  ],
  card,
  text_sha256: sha256(card.text),
  signed_bytes: signedBytes,
  sig: { key_id: "vector", alg: "ES256", value },
  public_key_pem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  server_answers: { accepted: 200, bad_signature_or_unknown_key: 422, expired: 409, nonce_used_by_another_card: 409 },
};
writeFileSync(join(import.meta.dir, "..", "docs", "signing-vector.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log("wrote docs/signing-vector.json");
