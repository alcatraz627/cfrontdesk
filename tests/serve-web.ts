/**
 * Serves the dashboard on a free port with no broker behind it, for the UI check.
 *
 * The check answers every /api/ request itself, so this only has to hand out the
 * page and its files. It prints the address on its first line and then waits.
 * The signing rows also call this desk's own API, to check that what the page signed
 * verifies on the real desk; pairing here takes a stand-in password, never a real one.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import type { Bus } from "../src/ipc.ts";

// One pretend agent in the check's alpha folder, and the question and approval the check's stand-in data shows,
// so a card, follow-up or answer the page signed can be taken by this desk exactly as the live one would.
const ALPHA = "/Users/someone/Code/alpha";
let sent = 0;
const nobody: Bus = {
  ready: async () => {},
  send: async () => ({ msgId: `msg-web${++sent}`, conversationId: "conv-web" }),
  ownerMail: async () => [
    { id: "m20", kind: "query", from: "ledger-2a", body: "May I delete the old cache folder? It is 4 GB and nothing reads it.", corrId: null, terminal: false, declined: false, ts: 1 },
    { id: "m21", kind: "request", from: "ledger-2a", body: "Push the release branch to main? The checks are green.", corrId: null, terminal: false, declined: false, ts: 1 },
    { id: "m22", kind: "request", from: "ledger-2a", body: "Drop the old sessions table? Nothing has read it since March.", corrId: null, terminal: false, declined: false, ts: 1 },
  ],
  peers: async () => [{ alias: "worker-7c", sessionId: "sid-w", cwd: ALPHA, live: true, status: "live" }],
  deliveries: async () => [],
  reply: async () => {},
  cancel: async () => {},
  // This desk checks every signature the page makes, as a desk on a claude-ipc that checks them all would.
  signs: async () => ({ followups: true, answers: true }),
};

const cfg = loadConfig({ FRONTDESK_HOME: mkdtempSync(join(tmpdir(), "frontdesk-web-")) });
const app = createApp(cfg, nobody, { autoTick: false, checkPassword: async (p) => p === "ui-check-password" });
console.log(app.url);
