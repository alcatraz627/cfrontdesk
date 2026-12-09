/**
 * Opens a file or folder on this Mac for the owner's phone, when a path in a card is tapped.
 *
 * A path is resolved to its real place on disk and then checked against the owner's rules:
 * which folders the phone may open, and which names are never shown (keys, passwords).
 * The rules live in a small JSON file the owner, or an agent asked from the phone, can edit;
 * it is read on every request, so a change works on the next tap.
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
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
    "~/Library",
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
  | { kind: "folder"; name: string; path: string; entries: { name: string; folder: boolean; size: number }[]; total: number; modified: number }
  | { kind: "bytes"; name: string; path: string; type: string; size: number; modified: number };

// Endings shown as text, with the language a screen can use to colour it.
const TEXT: Record<string, string> = {
  ".md": "markdown", ".txt": "text", ".log": "text", ".json": "json", ".csv": "csv", ".tsv": "csv", ".yaml": "yaml", ".yml": "yaml",
  ".toml": "toml", ".ts": "typescript", ".tsx": "typescript", ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascript",
  ".py": "python", ".sh": "shell", ".zsh": "shell", ".bash": "shell", ".go": "go", ".rs": "rust", ".java": "java", ".kt": "kotlin",
  ".swift": "swift", ".rb": "ruby", ".css": "css", ".html": "html", ".htm": "html", ".xml": "xml", ".svg": "xml", ".sql": "sql",
  ".diff": "diff", ".patch": "diff", ".ini": "ini", ".conf": "ini", ".gradle": "groovy", ".c": "c", ".h": "c", ".cpp": "cpp",
};

/** The owner's rules, read fresh each time. A missing file is written with the defaults; a broken one falls back to them. */
export function loadRules(file: string): { rules: OpenRules; problem: string | null } {
  if (!existsSync(file)) {
    try {
      writeFileSync(file, JSON.stringify(DEFAULT_RULES, null, 2) + "\n", { mode: 0o600 });
    } catch {
      // A read-only home still opens files with the defaults.
    }
    return { rules: DEFAULT_RULES, problem: null };
  }
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<OpenRules>;
    const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : d);
    const list = (v: unknown, d: string[]) => (Array.isArray(v) && v.every((r) => typeof r === "string" && r.length > 0) ? (v as string[]) : d);
    const roots = list(raw.roots, DEFAULT_RULES.roots);
    // The built-in protected list always applies; the file can only add to it.
    const deny = [...new Set([...DEFAULT_RULES.deny, ...list(raw.deny, [])])];
    return {
      rules: { roots, deny, maxTextBytes: num(raw.maxTextBytes, DEFAULT_RULES.maxTextBytes), maxFileBytes: num(raw.maxFileBytes, DEFAULT_RULES.maxFileBytes), maxEntries: num(raw.maxEntries, DEFAULT_RULES.maxEntries) },
      problem: null,
    };
  } catch (e) {
    return { rules: DEFAULT_RULES, problem: `the open rules file could not be read, so the defaults are used: ${e instanceof Error ? e.message : String(e)}` };
  }
}

const expand = (p: string, home: string): string => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p);

/** A path as typed in a card (`file:///…`, `/Users/…` or `~/…`) turned into an absolute path, or null when it is not one. */
export function pathFrom(link: string, home = homedir()): string | null {
  let p = link.trim();
  if (p.startsWith("file://")) {
    try {
      p = decodeURIComponent(new URL(p).pathname);
    } catch {
      return null;
    }
  }
  p = expand(p, home);
  return p.startsWith("/") && !p.includes("\0") ? p : null;
}

/** Look at one path under the rules and say what it is, without reading more than the rules allow. */
export function openPath(link: string, rules: OpenRules, home = homedir()): Opened {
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
  const st = statSync(real);
  const name = basename(real);
  if (st.isDirectory()) {
    const all = readdirSync(real, { withFileTypes: true })
      // Hidden entries and secret-looking ones are left out of a listing, as they would be refused when opened.
      .filter((d) => !d.name.startsWith(".") && !looksSecret(join(real, d.name)) && !denied(join(real, d.name)))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    const entries = all.slice(0, rules.maxEntries).map((d) => {
      let size = 0;
      try {
        size = d.isDirectory() ? 0 : statSync(join(real, d.name)).size;
      } catch {
        // An entry that vanished or cannot be read is listed with no size.
      }
      return { name: d.name, folder: d.isDirectory(), size };
    });
    return { kind: "folder", name, path: real, entries, total: all.length, modified: Math.floor(st.mtimeMs / 1000) };
  }
  if (!st.isFile()) throw new OpenError("bad_path", "that is not a file or a folder");
  if (st.size > rules.maxFileBytes) throw new OpenError("too_large", "that file is too large to send to the phone");
  const lang = TEXT[extname(real).toLowerCase()];
  if (lang && st.size <= rules.maxTextBytes) {
    const bytes = readFileSync(real);
    // A file named like text that holds binary is offered as a download instead.
    if (!bytes.includes(0)) return { kind: "text", name, path: real, lang, text: bytes.toString("utf8"), modified: Math.floor(st.mtimeMs / 1000) };
  }
  return { kind: "bytes", name, path: real, type: typeOf(name), size: st.size, modified: Math.floor(st.mtimeMs / 1000) };
}
