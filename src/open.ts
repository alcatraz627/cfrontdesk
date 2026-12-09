/**
 * Opens a file or folder on this Mac for the owner's phone, when a path in a card is tapped.
 *
 * A path is resolved to its real place on disk and then checked against the owner's rules:
 * which folders the phone may open, and which names are never shown (keys, passwords).
 * The rules live in a small JSON file the owner, or an agent asked from the phone, can edit;
 * it is read on every request, so a change works on the next tap.
 */

import { closeSync, constants, type Dirent, existsSync, fstatSync, lstatSync, openSync, opendirSync, readFileSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { looksSecret, typeOf } from "./files.ts";
import { within } from "./loop.ts";

export interface OpenRules {
  /** Folders the phone may open, and everything below them. `~` means the home folder. */
  roots: string[];
  /** Folders and files never opened or listed, even inside a root: keys, logins, copied environments, raw transcripts. */
  deny: string[];
  /** Largest text shown in place, in bytes; a larger text file is offered as a download. */
  maxTextBytes: number;
  /** Largest file sent at all, in bytes. */
  maxFileBytes: number;
  /** Most folder entries listed. */
  maxEntries: number;
}

export const DEFAULT_RULES: OpenRules = {
  roots: ["~/Code", "~/.claude", "~/Documents", "~/Downloads", "~/Desktop", "~/Notes", "~/Claudebook", "/private/tmp/claude-501"],
  deny: [
    "~/.ssh", "~/.aws", "~/.gnupg", "~/.config", "~/.codex", "~/.gemini", "~/.render", "~/.versable", "~/.versable-rotate-20261126",
    "~/.claude-ipc", "~/.frontdesk", "~/.npmrc", "~/.claude.json", "~/render-env.json", "~/.emulator_console_auth_token",
    "~/.zenv", "~/.zshenv", "~/.zprofile", "~/.zshrc", "~/.zsh_history", "~/.bash_history", "~/.python_history", "~/.node_repl_history",
    "~/.pm2", "~/.claude/shell-snapshots", "~/.claude/session-env", "~/.claude/secrets",
    "~/.claude/projects", "~/.claude/history.jsonl", "~/.claude/paste-cache", "~/.claude/file-history", "~/.claude/config.json",
    "~/Library", "~/.claude/settings.json", "~/.kube", "~/.docker", "~/.m2", "~/.gradle", "~/.cargo/credentials", "~/.cargo/credentials.toml", "~/.gem/credentials",
  ],
  maxTextBytes: 2 * 1024 * 1024,
  maxFileBytes: 20 * 1024 * 1024,
  maxEntries: 500,
};

/** Why a path cannot be opened, in the owner's words, with a code a screen can switch on. */
export class OpenError extends Error {
  constructor(
    readonly code: "not_found" | "outside" | "secret" | "too_large" | "bad_path",
    message: string,
  ) {
    super(message);
  }
}

export type Opened =
  | { kind: "text"; name: string; path: string; lang: string; text: string; modified: number }
  | { kind: "folder"; name: string; path: string; entries: { name: string; folder: boolean; size: number }[]; total: number; more: boolean; modified: number }
  | { kind: "bytes"; name: string; path: string; type: string; size: number; modified: number; raw: string; data?: Buffer };

/** Most names read from one folder; a folder with more says so instead of being read whole. */
const FOLDER_READ_CAP = 5000;

/** Where a screen fetches a file's bytes, relative to the desk. */
const rawUrl = (real: string): string => `/api/open/raw?path=${encodeURIComponent(real)}`;

// Endings shown as text, with the language a screen can use to colour it.
const TEXT: Record<string, string> = {
  ".md": "markdown", ".txt": "text", ".log": "text", ".json": "json", ".csv": "csv", ".tsv": "csv", ".yaml": "yaml", ".yml": "yaml",
  ".toml": "toml", ".ts": "typescript", ".tsx": "typescript", ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascript",
  ".py": "python", ".sh": "shell", ".zsh": "shell", ".bash": "shell", ".go": "go", ".rs": "rust", ".java": "java", ".kt": "kotlin",
  ".swift": "swift", ".rb": "ruby", ".css": "css", ".html": "html", ".htm": "html", ".xml": "xml", ".svg": "xml", ".sql": "sql",
  ".diff": "diff", ".patch": "diff", ".ini": "ini", ".conf": "ini", ".gradle": "groovy", ".c": "c", ".h": "c", ".cpp": "cpp",
};

/**
 * The owner's rules, read fresh each time. A missing file is written with the defaults.
 * A broken file, or a list of the wrong shape, opens nothing until it is fixed, and says why.
 */
export function loadRules(file: string): { rules: OpenRules; problem: string | null } {
  if (!existsSync(file)) {
    try {
      // Written only if no file appeared meanwhile, so an owner's rules saved at the same moment are never replaced.
      writeFileSync(file, JSON.stringify(DEFAULT_RULES, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      return { rules: DEFAULT_RULES, problem: null };
    } catch (e) {
      // A read-only home opens files with the defaults; a file that just appeared is read below.
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") return { rules: DEFAULT_RULES, problem: null };
    }
  }
  const closed = (why: string) => ({ rules: { ...DEFAULT_RULES, roots: [] }, problem: `the phone can open no files until the rules file is fixed: ${why}` });
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return closed("the file must hold one object, such as {\"roots\": [...]}");
    const raw = parsed as Record<string, unknown>;
    const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : d);
    const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((r) => typeof r === "string" && r.length > 0);
    if (raw.roots !== undefined && !isList(raw.roots)) return closed("roots must be a list of folders");
    if (raw.deny !== undefined && !isList(raw.deny)) return closed("deny must be a list of folders or files");
    const roots = (raw.roots as string[] | undefined) ?? DEFAULT_RULES.roots;
    // The built-in protected list always applies; the file can only add to it.
    const deny = [...new Set([...DEFAULT_RULES.deny, ...((raw.deny as string[] | undefined) ?? [])])];
    return {
      rules: { roots, deny, maxTextBytes: num(raw.maxTextBytes, DEFAULT_RULES.maxTextBytes), maxFileBytes: num(raw.maxFileBytes, DEFAULT_RULES.maxFileBytes), maxEntries: num(raw.maxEntries, DEFAULT_RULES.maxEntries) },
      problem: null,
    };
  } catch (e) {
    return closed(e instanceof Error ? e.message : String(e));
  }
}

// Plain joining, so `..` is left for the real-path step to resolve after links are followed.
const expand = (p: string, home: string): string => (p === "~" ? home : p.startsWith("~/") ? `${home}/${p.slice(2)}` : p);

/** A path as typed in a card (`file:///…`, `/Users/…` or `~/…`) turned into an absolute path, or null when it is not one. */
export function pathFrom(link: string, home = homedir()): string | null {
  let p = link.trim();
  if (p.startsWith("file://")) {
    try {
      const u = new URL(p);
      // A link to a file on another machine is not a file on this one.
      if (u.host && u.host !== "localhost") return null;
      p = decodeURIComponent(u.pathname);
    } catch {
      return null;
    }
  }
  p = expand(p, home);
  return p.startsWith("/") && !p.includes("\0") ? p : null;
}

/** Look at one path under the rules and say what it is, without reading more than the rules allow. */
export function openPath(link: string, rules: OpenRules, home = homedir(), opts: { bytes?: boolean } = {}): Opened {
  const named = pathFrom(link, home);
  if (!named) throw new OpenError("bad_path", "that is not a path on this Mac");
  if (!existsSync(named)) throw new OpenError("not_found", "that file is not on this Mac any more");
  const real = realpathSync(named);
  const roots = rules.roots.map((r) => expand(r, home)).filter((r) => existsSync(r)).map((r) => realpathSync(r));
  if (!roots.some((r) => within(real, r))) throw new OpenError("outside", "that is outside the folders the phone may open");
  // Each protected path is compared as written and as its real path, since /tmp and /var are links on macOS.
  const denyPaths = rules.deny.map((r) => expand(r, home)).flatMap((d) => (existsSync(d) ? [d, realpathSync(d)] : [d]));
  const denied = (p: string) => denyPaths.some((d) => p === d || p.startsWith(d.endsWith("/") ? d : `${d}/`) || p.startsWith(`${d}.`));
  if (looksSecret(named) || looksSecret(real) || denied(named) || denied(real)) throw new OpenError("secret", "that looks like it holds a secret, so it is not shown");
  const name = basename(real);
  const st = lstatSync(real);
  if (st.isDirectory()) {
    // Read at most a few thousand names, so a huge generated folder cannot stall the desk.
    const dir = opendirSync(real);
    const seen: Dirent[] = [];
    let more = false;
    try {
      for (let d = dir.readSync(); d; d = dir.readSync()) {
        if (seen.length >= FOLDER_READ_CAP) {
          more = true;
          break;
        }
        seen.push(d);
      }
    } finally {
      dir.closeSync();
    }
    // The folder read must still be the one checked: one swapped for a link meanwhile is refused.
    try {
      if (realpathSync(named) !== real || lstatSync(real).ino !== st.ino) throw new Error("moved");
    } catch {
      throw new OpenError("not_found", "that folder changed while it was being read; try again");
    }
    const shown = seen
      // Hidden entries and secret-looking ones are left out of a listing, as they would be refused when opened.
      .filter((d) => !d.name.startsWith(".") && !looksSecret(join(real, d.name)) && !denied(join(real, d.name)))
      .sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name));
    const entries = shown.slice(0, rules.maxEntries).map((d) => {
      let size = 0;
      try {
        // A link is not followed for its size, so a listing never measures a file it would refuse to open.
        size = d.isFile() ? lstatSync(join(real, d.name)).size : 0;
      } catch {
        // An entry that vanished or cannot be read is listed with no size.
      }
      return { name: d.name, folder: d.isDirectory(), size };
    });
    return { kind: "folder", name, path: real, entries, total: shown.length, more: more || shown.length > entries.length, modified: Math.floor(st.mtimeMs / 1000) };
  }
  // The checked path is opened without following a link, and size and type are read from the open file,
  // so a file swapped for a link after the checks, or grown past the cap, is never sent.
  // A pipe or device could block the desk on open, so only a plain file is opened, and never waited on.
  if (!st.isFile()) throw new OpenError("bad_path", "that is not a file or a folder");
  let fd: number;
  try {
    fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw new OpenError("bad_path", "that is not a file or a folder");
  }
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) throw new OpenError("bad_path", "that is not a file or a folder");
    // The opened file must still be the one at the checked path: a folder on the way swapped for a link
    // after the checks would show up here as a different real path or a different file.
    let now: ReturnType<typeof lstatSync>;
    try {
      if (realpathSync(named) !== real) throw new Error("moved");
      now = lstatSync(real);
    } catch {
      throw new OpenError("not_found", "that file changed while it was being opened; try again");
    }
    if (now.ino !== fst.ino || now.dev !== fst.dev) throw new OpenError("not_found", "that file changed while it was being opened; try again");
    if (fst.size > rules.maxFileBytes) throw new OpenError("too_large", "that file is too large to send to the phone");
    const modified = Math.floor(fst.mtimeMs / 1000);
    const lang = TEXT[extname(real).toLowerCase()];
    // Raw bytes are sent exactly as stored, so a text file is not decoded on that path.
    const wantText = !!lang && fst.size <= rules.maxTextBytes && !opts.bytes;
    if (!wantText && !opts.bytes) return { kind: "bytes", name, path: real, type: typeOf(name), size: fst.size, modified, raw: rawUrl(real) };
    const cap = wantText ? rules.maxTextBytes : rules.maxFileBytes;
    // Room for a file that grows while it is read, up to the cap, plus one byte to notice going over it.
    const buf = Buffer.alloc(Math.min(cap, fst.size + 1024 * 1024) + 1);
    let got = 0;
    for (let n = 1; n > 0 && got < buf.length; got += n) n = readSync(fd, buf, got, buf.length - got, got);
    if (got > cap) throw new OpenError("too_large", "that file is too large to send to the phone");
    const data = buf.subarray(0, got);
    if (wantText) {
      try {
        // A file named like text that is not valid text is offered as a download instead.
        if (!data.includes(0)) return { kind: "text", name, path: real, lang: lang as string, text: new TextDecoder("utf-8", { fatal: true }).decode(data), modified };
      } catch {
        // Not valid UTF-8.
      }
    }
    return { kind: "bytes", name, path: real, type: typeOf(name), size: got, modified, raw: rawUrl(real), ...(opts.bytes ? { data } : {}) };
  } finally {
    closeSync(fd);
  }
}
