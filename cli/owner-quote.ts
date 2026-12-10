/**
 * Checks that the owner typed some words in an agent's session, using claude-ipc's own rule
 * so the desk and the broker never disagree. Run as: bun owner-quote.ts <session-id> <words>.
 * Prints one JSON line, ok or a refusal code with its reason.
 */

import { join } from "node:path";
import { loadConfig } from "../src/config.ts";

type Found = { ok: true; quote: { words: string; turn?: string } } | { ok: false; code: string; detail: string };
type Proof = { findOwnerQuote(words: string, sessionId: string | undefined): Found };

const [sessionId, words] = process.argv.slice(2);
const proof = (await import(join(loadConfig().ipcSrc, "ownerProof.ts"))) as Proof;

const found = proof.findOwnerQuote(words ?? "", sessionId || undefined);
console.log(JSON.stringify(found.ok
  ? { ok: true, words: found.quote.words, turn: found.quote.turn ?? found.quote.words }
  : { ok: false, code: found.code, detail: found.detail }));
