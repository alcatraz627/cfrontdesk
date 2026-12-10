// Keeps every test away from the real message broker. claude-ipc reads its home
// folder from the environment when it is first imported, so this has to run before
// any test file loads it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "frontdesk-ipc-"));
process.env.CLAUDE_IPC_HOME = scratch;
process.env.CLAUDE_IPC_TRANSCRIPT_ROOT = join(scratch, "projects");
// The owner keys claude-ipc checks signed cards against. A test that renders what an agent sees points its desk here too.
process.env.CLAUDE_IPC_OWNER_KEYS = join(scratch, "owner-keys");
