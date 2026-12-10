/**
 * Pairing a browser with the desk, so what the owner sends from it carries their signature.
 *
 * The page makes a key pair whose private half never leaves the browser. Pairing proves the
 * owner is at this Mac with the macOS login password, then installs the public half in the
 * owner-keys folder that frontdesk and claude-ipc both read. The password is checked by
 * macOS and is never stored, logged or returned.
 */

import { createPublicKey } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

/** The one dscl that may see the password. */
const DSCL = "/usr/bin/dscl";

/**
 * True only when macOS accepts this password for the user running frontdesk.
 *
 * The password goes to dscl on stdin, never on the command line where the process list
 * would show it. dscl runs by absolute path with an empty environment and no terminal, so
 * nothing else named dscl can receive it, and it cannot prompt instead of reading stdin.
 */
export async function checkLoginPassword(password: string, user: string = userInfo().username): Promise<boolean> {
  if (!password || /[\r\n]/.test(password)) return false;
  try {
    const p = Bun.spawn([DSCL, ".", "-authonly", user], { stdin: "pipe", stdout: "ignore", stderr: "ignore", detached: true, env: {}, cwd: "/" });
    const timer = setTimeout(() => p.kill(), 10_000);
    try {
      p.stdin.write(`${password}\n`);
      await p.stdin.end();
      return (await p.exited) === 0;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false; // dscl could not start: never a pass
  }
}

export class PairError extends Error {
  constructor(
    public readonly code: "bad_key" | "bad_browser",
    detail: string,
  ) {
    super(detail);
  }
}

/** A short lowercase word for the browser, as the key's name carries it. */
function browserWord(browser: string): string {
  return browser.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 16);
}

/**
 * Install a browser's public key and return the name it is known by: `desk-<browser>-<date>`.
 *
 * The same key paired twice keeps its first name. Another key on the same day gets a number.
 * The folder and the file are writable by their owner only, which is what a key must be
 * for frontdesk and claude-ipc to trust it.
 */
export function installKey(dir: string, spkiBase64: string, browser: string, now: Date = new Date()): string {
  let pem: string;
  try {
    const key = createPublicKey({ key: Buffer.from(spkiBase64, "base64"), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new PairError("bad_key", "the key must be a P-256 public key");
    pem = key.export({ type: "spki", format: "pem" }) as string;
  } catch (e) {
    if (e instanceof PairError) throw e;
    throw new PairError("bad_key", "the key could not be read as a public key");
  }
  const word = browserWord(browser);
  if (!word) throw new PairError("bad_browser", "name the browser in letters or digits");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // A folder others can write to makes every key in it untrusted, so their write access is taken away.
  const mode = statSync(dir).mode & 0o777;
  if (mode & 0o022) chmodSync(dir, mode & ~0o022);
  const day = now.toISOString().slice(0, 10).replace(/-/g, "");
  const base = `desk-${word}-${day}`;
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    const file = join(dir, `${id}.pem`);
    if (existsSync(file)) {
      if (readFileSync(file, "utf8") === pem) return id;
      continue;
    }
    writeFileSync(file, pem, { mode: 0o600 });
    return id;
  }
}

/** The names of the installed owner keys. */
export function installedKeys(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".pem")).map((f) => f.slice(0, -4)).sort();
}

/**
 * Pairing attempts are counted, and after five failed or unfinished ones in ten minutes pairing stops
 * answering until the ten minutes are up, so the page cannot be used to guess the login password.
 * Each attempt is counted before its password is checked, so attempts sent together cannot slip past
 * the limit while their checks are still running; a right password takes its own attempt back.
 */
export class Attempts {
  private tries: { at: number }[] = [];
  constructor(private now: () => number = () => Date.now()) {}
  /** Count an attempt, or return null when the limit is already reached. Pass what it returns to `passed` on success. */
  begin(): { at: number } | null {
    const since = this.now() - 10 * 60_000;
    this.tries = this.tries.filter((t) => t.at > since);
    if (this.tries.length >= 5) return null;
    const t = { at: this.now() };
    this.tries.push(t);
    return t;
  }
  passed(t: { at: number }): void {
    this.tries = this.tries.filter((x) => x !== t);
  }
}
