/**
 * Where frontdesk keeps its data and how it reaches the message broker.
 *
 * Everything is read once from the environment so a test can point the whole
 * service at a throwaway folder and a scratch broker.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import type { Tailnet } from "./unlock.ts";

export interface Config {
  /** Folder for the card database and anything else frontdesk owns. */
  home: string;
  dbPath: string;
  /** Address to listen on. Port 0 asks the system for a free one (tests). */
  host: string;
  port: number;
  /** How often the loop looks for work when nothing has nudged it. */
  tickMs: number;
  /** Source folder of claude-ipc, whose client is imported by path. */
  ipcSrc: string;
  /** Broker socket and token folder. Undefined means claude-ipc's own defaults. */
  ipcSocket: string | undefined;
  ipcTokens: string | undefined;
  /** The shared page kit: colours, base styles and the theme switch every gcc page uses. */
  kit: { colors: string; css: string; js: string };
  /** The goal tool the journal reads rows from and task cards file rows through. */
  gs: string;
  /** Folder of the owner's public keys. A signed card must verify against one of them. */
  ownerKeys: string;
  /** Where the Pi holds cards while this Mac is away. An empty address turns the puller off. */
  pi: { url: string; token: string; everyMs: number };
  /** Whether an agent taking a task card files a row on the project's goal. */
  goalLink: boolean;
  /** The clerk that suggests a place for unsorted cards. Off unless switched on. */
  clerk: { enabled: boolean; bin: string; model: string; effort: string; usageGate: string; dailyUsd: number };
  /** Reminders in the terminal inbox for what still needs the owner after `afterH` hours. */
  bridge: { enabled: boolean; afterH: number; everyMs: number };
  /** Drafting a gcc proposal from a card: the models the owner may pick, the effort, and the script that files it. */
  proposals: { models: string[]; effort: string; propose: string };
  /** The kinds of model a card can ask for, and the one a new card gets when none is picked. */
  lanes: Lanes;
  /** Other addresses the owner opens this desk's page at, such as http://my-mac:5127. Empty means only this machine's own. */
  pages: string[];
  /** The fingerprint check and the tailnet address it guards. Null, the default, means there is no such check or address. */
  tailnet: Tailnet | null;
}

export interface Lanes {
  list: string[];
  fallback: string;
}

export const DEFAULT_LANES: Lanes = { list: ["opus", "fable", "sonnet"], fallback: "opus" };

const LANE = /^[a-z0-9][a-z0-9.-]{0,31}$/;

/** The lanes from the environment. A list with no usable name, or a default not in the list, falls back. */
function lanesFrom(env: Record<string, string | undefined>): Lanes {
  const list = (env.FRONTDESK_LANES ?? "").split(",").map((l) => l.trim()).filter((l) => LANE.test(l));
  const use = list.length ? list : DEFAULT_LANES.list;
  const want = env.FRONTDESK_DEFAULT_LANE?.trim();
  return { list: use, fallback: want && use.includes(want) ? want : list.length ? (use[0] as string) : DEFAULT_LANES.fallback };
}

/** The tailnet address and login, or null unless the fingerprint check is switched on, both are given and the address is a plain name with an optional port. */
function tailnetFrom(env: Record<string, string | undefined>): Tailnet | null {
  if (env.FRONTDESK_FINGERPRINT !== "1") return null;
  const host = (env.FRONTDESK_TAILNET_HOST ?? "").trim().toLowerCase().replace(/:443$/, "");
  const login = (env.FRONTDESK_TAILNET_LOGIN ?? "").trim();
  return login && /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/.test(host) ? { host, login } : null;
}

/** The page addresses from the environment. Anything that is not a whole http or https address, with no path, is dropped. */
function pagesFrom(env: Record<string, string | undefined>): string[] {
  return (env.FRONTDESK_PAGES ?? "").split(",").map((p) => p.trim().toLowerCase()).filter((p) => /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/.test(p));
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const home = env.FRONTDESK_HOME ?? join(homedir(), ".frontdesk");
  return {
    home,
    dbPath: env.FRONTDESK_DB ?? join(home, "frontdesk.sqlite"),
    host: env.FRONTDESK_HOST ?? "127.0.0.1",
    port: Number(env.FRONTDESK_PORT ?? 0),
    tickMs: Number(env.FRONTDESK_TICK_MS ?? 3000),
    ipcSrc: env.FRONTDESK_IPC_SRC ?? "/Users/alcatraz627/Code/Claude/claude-ipc/src",
    ipcSocket: env.FRONTDESK_IPC_SOCKET,
    ipcTokens: env.FRONTDESK_IPC_TOKENS,
    gs: env.FRONTDESK_GS ?? join(homedir(), ".claude/scripts/goals/gs"),
    ownerKeys: env.FRONTDESK_OWNER_KEYS ?? join(home, "owner-keys"),
    pi: { url: env.FRONTDESK_PI_URL ?? "", token: env.FRONTDESK_PI_TOKEN ?? "", everyMs: Number(env.FRONTDESK_PI_EVERY_MS ?? 30000) },
    goalLink: env.FRONTDESK_GOAL_LINK === "1",
    clerk: {
      enabled: env.FRONTDESK_CLERK === "1",
      bin: env.FRONTDESK_CLERK_BIN ?? "claude",
      model: env.FRONTDESK_CLERK_MODEL ?? "haiku",
      effort: env.FRONTDESK_CLERK_EFFORT ?? "low",
      usageGate: env.FRONTDESK_USAGE_GATE ?? join(homedir(), ".claude/scripts/cron/usage-gate.sh"),
      // The clerk stands down for the rest of the day once it has spent this much.
      // A value that is not a positive number, such as "$0.25", falls back to the default rather than switching the cap off.
      dailyUsd: Number.isFinite(Number(env.FRONTDESK_CLERK_DAILY_USD)) && Number(env.FRONTDESK_CLERK_DAILY_USD) > 0 ? Number(env.FRONTDESK_CLERK_DAILY_USD) : 0.25,
    },
    bridge: {
      enabled: env.FRONTDESK_BRIDGE !== "0",
      afterH: Number.isFinite(Number(env.FRONTDESK_BRIDGE_AFTER_H)) && Number(env.FRONTDESK_BRIDGE_AFTER_H) > 0 ? Number(env.FRONTDESK_BRIDGE_AFTER_H) : 2,
      // A value outside one second to one day falls back to five minutes; the timer cannot hold more, and would poll nonstop.
      everyMs: Number(env.FRONTDESK_BRIDGE_EVERY_MS) >= 1000 && Number(env.FRONTDESK_BRIDGE_EVERY_MS) <= 86400000 ? Number(env.FRONTDESK_BRIDGE_EVERY_MS) : 300000,
    },
    proposals: {
      models: (env.FRONTDESK_PROPOSAL_MODELS ?? "haiku,sonnet,opus").split(",").map((m) => m.trim()).filter(Boolean),
      effort: env.FRONTDESK_PROPOSAL_EFFORT ?? "medium",
      propose: env.FRONTDESK_PROPOSE ?? join(homedir(), ".claude/scripts/propose.sh"),
    },
    lanes: lanesFrom(env),
    pages: pagesFrom(env),
    tailnet: tailnetFrom(env),
    kit: {
      colors: env.FRONTDESK_KIT_COLORS ?? join(homedir(), ".claude/conventions/html-assets/colors.css"),
      css: env.FRONTDESK_KIT_CSS ?? join(homedir(), ".claude/scripts/pages/kit.css"),
      js: env.FRONTDESK_KIT_JS ?? join(homedir(), ".claude/scripts/pages/kit.js"),
    },
  };
}
