// Keeps every test away from the real message broker. claude-ipc reads its home
// folder from the environment when it is first imported, so this has to run before
// any test file loads it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "frontdesk-ipc-"));
process.env.CLAUDE_IPC_HOME = scratch;
process.env.CLAUDE_IPC_TRANSCRIPT_ROOT = join(scratch, "projects");
