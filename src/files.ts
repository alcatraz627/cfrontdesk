/**
 * Keeps the files that travel with cards: pictures and documents the owner attaches,
 * and files an agent names in a reply.
 *
 * Every file is stored once, under the hash of its bytes. A card or reply points at a
 * file by writing `fd-file:<hash>` in its text, so the pointer is part of what is signed.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { CardStore, FileInfo } from "./cards.ts";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const FILE_REF = /fd-file:([0-9a-f]{64})/g;

const TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown", ".log": "text/plain", ".json": "application/json",
  ".csv": "text/csv", ".html": "text/html", ".svg": "image/svg+xml", ".zip": "application/zip", ".diff": "text/plain", ".patch": "text/plain",
};
/** Types a browser may draw in place. Anything else is handed over as a download, so a file can never run as a page. */
export const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export const typeOf = (name: string): string => TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";

const within = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`);

// Files that hold keys or passwords are never copied, even inside the project: a reply naming
// one would otherwise put it on the owner's phone. Both the path as named and the real path are
// checked, so a link named `.env`, or a project inside `.aws`, is refused too.
const SECRET_NAME = /^(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore|jks)|id_[a-z0-9]+(\.pub)?|\.npmrc|\.netrc|\.pypirc|\.mcp\.json|settings\.local\.json|\.git-credentials|\.pgpass|\.my\.cnf|\.s3cfg|\.vault-token|gradle\.properties|.*\.tfstate(\.backup)?|.*\.tfvars(\.json)?|(.*[-_.])?(secrets?|tokens?|credentials?|passwords?)([-_.].*)?)$/i;
// Folders: the dot-folders tools keep keys in, and folders named for secrets or credentials as a whole word.
// "tokens" is left out here, since folders such as design-tokens are ordinary.
const SECRET_DIR = /^(\.ssh|\.aws|\.gnupg|\.git|(.*[-_.])?(secrets?|credentials?)([-_.].*)?)$/i;

/** Whether a file looks like it holds a secret, by its name or any folder on its path. */
export function looksSecret(path: string): boolean {
  const parts = path.split("/").filter(Boolean);
  return SECRET_NAME.test(parts.at(-1) ?? "") || parts.slice(0, -1).some((p) => SECRET_DIR.test(p));
}

export class Files {
  constructor(
    private store: CardStore,
    readonly dir: string,
    private now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  pathOf(sha: string): string {
    return join(this.dir, sha);
  }

  /** Store these bytes and return what is now known about them. Storing the same bytes twice is one file. */
  put(bytes: Uint8Array, name: string, type?: string): FileInfo {
    if (bytes.byteLength === 0) throw new Error("the file is empty");
    if (bytes.byteLength > MAX_FILE_BYTES) throw new Error("the file is larger than 20 MB");
    const sha = createHash("sha256").update(bytes).digest("hex");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (!existsSync(this.pathOf(sha))) writeFileSync(this.pathOf(sha), bytes, { mode: 0o600 });
    const clean = basename(name).replace(/[^\w. -]/g, "_").slice(0, 120) || "file";
    this.store.addFile({ sha, name: clean, type: type && /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : typeOf(clean), size: bytes.byteLength, ts: this.now() });
    return this.store.file(sha) as FileInfo;
  }

  /**
   * Take in the files an agent named in a reply, and note them against that message.
   *
   * Only a file that really sits inside `root` (the card's project, or the folder the
   * agent works in) is copied. Without that rule a reply could name any file on this
   * machine and have it shown on the owner's phone.
   */
  collect(msgId: string, body: string, root: string | null): FileInfo[] {
    if (!root || !existsSync(root)) return [];
    const base = realpathSync(root);
    const out: FileInfo[] = [];
    const seen = new Set<string>();
    for (const m of body.matchAll(/(?<![\w/.-])(\/[^\s"'`<>()\[\]]+\.[A-Za-z0-9]{1,6})(?![\w/])/g)) {
      const named = m[1] as string;
      if (seen.has(named) || seen.size >= 12) continue;
      seen.add(named);
      try {
        const real = realpathSync(named);
        const st = statSync(real);
        if (!within(real, base) || looksSecret(named) || looksSecret(real) || !st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) continue;
        const info = this.put(readFileSync(real), basename(real));
        this.store.attach(msgId, info.sha, basename(real));
        out.push(info);
      } catch {
        // A path that does not exist, or cannot be read, is just words.
      }
    }
    return out;
  }
}

/** The line added after a card's words telling the agent where its attached files are on disk. */
export function filesTrailer(text: string, dir: string): string {
  const shas = [...new Set([...text.matchAll(FILE_REF)].map((m) => m[1] as string))];
  return shas.length ? `\n\nAttached files, by the name after fd-file: in the text above:\n${shas.map((s) => join(dir, s)).join("\n")}` : "";
}
