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

const nobody: Bus = {
  ready: async () => {},
  send: async () => ({ msgId: "none", conversationId: null }),
  ownerMail: async () => [],
  peers: async () => [],
  deliveries: async () => [],
  reply: async () => {},
  cancel: async () => {},
};

const cfg = loadConfig({ FRONTDESK_HOME: mkdtempSync(join(tmpdir(), "frontdesk-web-")) });
const app = createApp(cfg, nobody, { autoTick: false, checkPassword: async (p) => p === "ui-check-password" });
console.log(app.url);
