/**
 * The HTTP face of frontdesk: what the dashboards and the phone talk to.
 *
 * Every route answers JSON. Anything that changes state must carry the
 * `x-frontdesk` header, which a web page on another site cannot send without
 * the browser asking first, so a stray page cannot post cards on the owner's behalf.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, normalize } from "node:path";
import { CardError, VERBS, type Card, type CardStore, type NewCard, type State, STATES, type Verb, type Writer } from "./cards.ts";
import { DEFAULT_LANES, type Lanes } from "./config.ts";
import { INLINE, type Files } from "./files.ts";
import { NO_SIGNS, type Bus, type Peer } from "./ipc.ts";
import { buildJournal, type JournalSources } from "./journal.ts";
import { replyScope, within, type Loop } from "./loop.ts";
import { loadRules, OpenError, openPath, type Opened } from "./open.ts";
import { Attempts, browserKey, checkLoginPassword, installedKeys, installKey, PairError } from "./pair.ts";
import { checkDraft, draftProposal, fileProposal, ProposalError, type ProposalConfig } from "./proposals.ts";
import { verifyRequest, verifySignature, type SignedFields } from "./sign.ts";
import { cookieFor, tokenOf, UnlockError, type Unlock } from "./unlock.ts";

export const VERSION = "0.1.0";

export interface Deps {
  store: CardStore;
  loop: Loop;
  bus: Bus;
  /** Folder holding the dashboard's files, or null when there is none to serve. */
  webDir: string | null;
  /** Files of the shared page kit, served under /kit/ so this page uses the one token source. */
  kit: Record<string, string>;
  /**
   * The names this service answers to, such as 127.0.0.1:5127. A request that names any
   * other host is refused, which stops a web page elsewhere from reaching it through a
   * DNS name that points at this machine. Empty means any host (tests that predate it).
   */
  hosts: Set<string>;
  /**
   * Other addresses the owner opens this desk's page at, such as the one csync serves to their phone. A change
   * from a page there is accepted only when a proxy on this machine carried it. Unset means none.
   */
  pages?: Set<string>;
  /** The files that travel with cards. */
  files: Files;
  /** Whether the puller for the Pi's held cards is on, and why its last round failed if it did. */
  pi?: () => { on: boolean; error: string | null };
  /** The clerk's lifecycle state and what it has spent today, for the health check. */
  clerk?: () => { state: string; spentTodayUsd: number; dailyUsd: number; note: string | null };
  /** Folder of the owner's public keys, one `<key name>.pem` each. */
  ownerKeys: string;
  /** Where a project's journal reads its commits and goal rows. */
  journal: JournalSources;
  /** Turning a card into a gcc proposal. Absent means the feature is off. */
  proposals?: ProposalConfig;
  /** The rules file that says which Mac folders the phone may open. Unset means opening files is off. */
  openRules?: string;
  /** The kinds of model a card may ask for. Unset means the built-in list. */
  lanes?: Lanes;
  /** How pairing checks the macOS login password. The real check unless a test swaps it. */
  checkPassword?: (password: string) => Promise<boolean>;
  /** The fingerprint check for the owner's other devices at the tailnet address. Unset means it is switched off. */
  unlock?: Unlock;
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    detail: string,
  ) {
    super(detail);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A lane the owner asked for, checked against the list; undefined when none was given. */
function parseLane(v: unknown, lanes: Lanes): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !lanes.list.includes(v)) throw new HttpError(400, "bad_lane", `lane must be one of ${lanes.list.join(", ")}`);
  return v;
}

function parseCard(raw: unknown): NewCard {
  if (typeof raw !== "object" || raw === null) throw new HttpError(400, "bad_card", "the body must be a JSON object");
  const b = raw as Record<string, unknown>;
  const id = b.id === undefined ? crypto.randomUUID() : b.id;
  if (typeof id !== "string" || !ID.test(id)) throw new HttpError(400, "bad_card", "id must be 1 to 64 letters, digits, dashes or underscores");
  if (typeof b.verb !== "string" || !(VERBS as readonly string[]).includes(b.verb)) {
    throw new HttpError(400, "bad_card", `verb must be one of ${VERBS.join(", ")}`);
  }
  if (typeof b.text !== "string" || b.text.trim() === "" || b.text.length > 8000) {
    throw new HttpError(400, "bad_card", "text must be 1 to 8000 characters");
  }
  // Broken Unicode is stored as something else, and hashes like its replacement, so it is refused outright.
  if (![b.text, id, b.project, b.session, b.nonce].every((v) => typeof v !== "string" || v.isWellFormed())) throw new HttpError(400, "bad_card", "the card holds broken Unicode");
  const project = b.project ?? null;
  if (project !== null && (typeof project !== "string" || !isAbsolute(project))) {
    throw new HttpError(400, "bad_card", "project must be an absolute folder path");
  }
  const session = b.session ?? null;
  if (session !== null && (typeof session !== "string" || session.length > 128)) throw new HttpError(400, "bad_card", "session must be a session name");
  const num = (v: unknown, name: string): number | null => {
    if (v === undefined || v === null) return null;
    if (typeof v !== "number" || !Number.isFinite(v)) throw new HttpError(400, "bad_card", `${name} must be a number of seconds`);
    return Math.floor(v);
  };
  const signed = b.sig !== undefined && b.sig !== null;
  if (signed) {
    const s = b.sig as Record<string, unknown>;
    if (typeof s !== "object" || typeof s.key_id !== "string" || typeof s.alg !== "string" || typeof s.value !== "string") {
      throw new HttpError(422, "bad_signature", "sig must carry key_id, alg and value");
    }
    // A signature covers the text and place exactly as sent, so neither may be tidied afterwards.
    if (b.text !== b.text.trim()) throw new HttpError(422, "bad_signature", "signed text must not start or end with white space");
    if (typeof project === "string" && project !== (normalize(project).replace(/\/+$/, "") || "/")) throw new HttpError(422, "bad_signature", "a signed project path must be written without a trailing slash or dots");
    if (typeof b.created !== "number" || typeof b.expires !== "number" || typeof b.nonce !== "string" || !b.nonce) {
      throw new HttpError(422, "bad_signature", "a signed card needs created, expires and nonce");
    }
    if (b.draft === true) throw new HttpError(422, "bad_signature", "a signed card cannot be a draft");
    if (b.backlog === true) throw new HttpError(422, "bad_signature", "a backlog card is signed when it is sent");
  }
  if (b.lane !== undefined && b.lane !== null && typeof b.lane !== "string") throw new HttpError(400, "bad_lane", "lane must be a lane name");
  return {
    id,
    verb: b.verb as Verb,
    text: b.text.trim(),
    project: project === null ? null : normalize(project).replace(/\/+$/, "") || "/",
    session,
    created: num(b.created, "created") ?? undefined,
    expires: num(b.expires, "expires"),
    nonce: typeof b.nonce === "string" ? b.nonce : null,
    sig: (b.sig as NewCard["sig"]) ?? null,
    draft: b.draft === true,
    backlog: b.backlog === true,
    // Checked against today's lanes by takeCard, which first looks for a card already taken.
    lane: typeof b.lane === "string" ? b.lane : undefined,
  };
}

/** The fields of an edit, each checked the same way a new card's are. */
function parseEdit(raw: unknown, lanes: Lanes): { text?: string; verb?: Verb; project?: string | null; session?: string | null; lane?: string } {
  const b = (raw ?? {}) as Record<string, unknown>;
  const out: { text?: string; verb?: Verb; project?: string | null; session?: string | null; lane?: string } = {};
  const lane = parseLane(b.lane, lanes);
  if (lane) out.lane = lane;
  if (b.text !== undefined) {
    if (typeof b.text !== "string" || b.text.trim() === "" || b.text.length > 8000) throw new HttpError(400, "bad_card", "text must be 1 to 8000 characters");
    out.text = b.text.trim();
  }
  if (b.verb !== undefined) {
    if (typeof b.verb !== "string" || !(VERBS as readonly string[]).includes(b.verb)) throw new HttpError(400, "bad_card", `verb must be one of ${VERBS.join(", ")}`);
    out.verb = b.verb as Verb;
  }
  if (b.project !== undefined) {
    if (b.project !== null && (typeof b.project !== "string" || !isAbsolute(b.project))) throw new HttpError(400, "bad_card", "project must be an absolute folder path");
    out.project = b.project === null ? null : normalize(b.project).replace(/\/+$/, "") || "/";
  }
  if (b.session !== undefined) {
    if (b.session !== null && (typeof b.session !== "string" || b.session.length > 128)) throw new HttpError(400, "bad_card", "session must be a session name");
    out.session = b.session as string | null;
  }
  return out;
}

interface ProjectView {
  slug: string;
  path: string;
  live: { alias: string; status: string }[];
  open: number;
  held: number;
  /** True when the owner named this place, so it stays listed with no cards and no agent. */
  named: boolean;
}

/**
 * A folder path from a request: absolute, or starting with ~/ for the home folder.
 * Undefined when it is neither, so the caller can refuse it.
 */
function folder(v: unknown): string | undefined {
  if (typeof v !== "string" || !v.isWellFormed()) return undefined;
  const p = v.trim().startsWith("~/") ? join(homedir(), v.trim().slice(2)) : v.trim();
  if (!isAbsolute(p)) return undefined;
  const clean = normalize(p).replace(/\/+$/, "");
  return clean || "/";
}

/** A place name as it can appear in a link: letters, digits, dot, dash and underscore. */
const placeName = (s: string): string => s.trim().replace(/\s+/g, "-").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40);

/**
 * One entry per session. A session can answer to several names; the one a person
 * chose is kept over the default name ending in a run of hex digits.
 */
export function oneNameEach(peers: Peer[]): Peer[] {
  const best = new Map<string, Peer>();
  const chosen = (p: Peer): boolean => !/-[0-9a-f]{8}$/.test(p.alias);
  for (const p of peers) {
    const have = best.get(p.sessionId);
    if (!have || (chosen(p) && !chosen(have))) best.set(p.sessionId, p);
  }
  return [...best.values()];
}

function projects(cards: Card[], peers: Peer[], named: { path: string; name: string | null }[] = []): ProjectView[] {
  const paths = new Set<string>();
  const names = new Map(named.map((p) => [p.path, p.name]));
  for (const p of named) paths.add(p.path);
  for (const c of cards) if (c.project) paths.add(c.project);
  // A session's folder is a project of its own unless it sits inside one we already know.
  for (const p of peers.filter((x) => x.live)) {
    if (![...paths].some((known) => within(p.cwd, known))) paths.add(p.cwd);
  }
  const taken = new Set<string>();
  return [...paths].sort().map((path) => {
    const base = names.get(path) || basename(path) || "root";
    // A second folder with the same name gets a number, and the numbered name must be free too.
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
    taken.add(slug);
    const mine = cards.filter((c) => c.project === path && c.state !== "closed" && c.state !== "expired");
    return {
      slug,
      path,
      live: peers.filter((p) => p.live && within(p.cwd, path)).map((p) => ({ alias: p.alias, status: p.status })),
      open: mine.length,
      held: mine.filter((c) => c.state === "held").length,
      named: names.has(path),
    };
  });
}

/**
 * Take one card in, whoever brought it: the dashboard, the phone, or the puller that
 * collects what the Pi held. A signed card is checked here; a card seen before is handed back.
 */
export async function takeCard(d: Pick<Deps, "store" | "loop" | "ownerKeys" | "lanes">, raw: unknown, writer?: Writer, opts: { laneFallback?: boolean } = {}): Promise<{ card: Card; created: boolean }> {
  const incoming = { ...parseCard(raw), writer };
  const lanes = d.lanes ?? DEFAULT_LANES;
  // A card seen before is handed back as it was, whatever the lanes are today. A new card's lane is checked,
  // except where a refusal would lose the card (one that waited on the Pi, or a copy): those get the default.
  if (!d.store.find(incoming.id)) {
    incoming.lane = opts.laneFallback && !lanes.list.includes(incoming.lane ?? "") ? lanes.fallback : (parseLane(incoming.lane, lanes) ?? lanes.fallback);
  }
  if (incoming.sig) {
    const fields = { id: incoming.id, verb: incoming.verb, project: incoming.project ?? null, session: incoming.session ?? null, text: incoming.text, created: incoming.created as number, expires: incoming.expires as number, nonce: incoming.nonce as string };
    const checked = verifySignature(fields, incoming.sig, d.ownerKeys);
    if (!checked.ok) throw new HttpError(422, checked.unknownKey ? "unknown_key" : "bad_signature", checked.why);
    // Only a new card can be too old to take.
    if (!d.store.find(incoming.id) && fields.expires <= Math.floor(Date.now() / 1000)) throw new HttpError(409, "expired", "this signed card has passed its expiry time");
  }
  // The same id with different words is a different card, and must not be passed off as already taken.
  const have = d.store.find(incoming.id);
  if (have && (have.text !== incoming.text || have.verb !== incoming.verb || have.project !== (incoming.project ?? null) || have.session !== (incoming.session ?? null))) {
    throw new HttpError(409, "id_conflict", `a different card already uses the id ${incoming.id}`);
  }
  const { card, created } = d.store.add(incoming);
  if (created) await d.loop.tick();
  return { card: d.store.get(card.id), created };
}

/**
 * Who is writing, read from how the request arrived. The dashboard page sends an Origin
 * header naming this service; the csync agent that carries the phone's requests adds
 * X-Forwarded-For; anything else is a program calling the API, which may name itself
 * with `by` in the body.
 */
export function writerOf(req: Request, hosts: Set<string>, raw: unknown): Writer {
  if (req.headers.get("x-forwarded-for")) return { via: "phone", by: null };
  const origin = req.headers.get("origin");
  if (origin && (!hosts.size || hosts.has(origin.replace(/^https?:\/\//, "")))) return { via: "dashboard", by: null };
  const by = (raw as Record<string, unknown> | null)?.by;
  return { via: "api", by: typeof by === "string" && by.trim() && by.length <= 64 && by.isWellFormed() ? by.trim() : null };
}

async function body(req: Request, emptyOk = false): Promise<unknown> {
  // The server lets large bodies in for file uploads; anything read as JSON stays small.
  const raw = await req.text();
  if (raw.length > 256 * 1024) throw new HttpError(413, "too_large", "the request is larger than 256 KB");
  // Routes that need nothing from the body (close) also take an empty one.
  if (emptyOk && raw.trim() === "") return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "bad_json", "the body is not valid JSON");
  }
}

/**
 * The signed parts of a follow-up, an answer or a re-signed card, or null when it carries no signature.
 * Each part is checked for shape here; whether the signature matches is checked by the caller,
 * which knows the fields it covers.
 */
function signedParts(raw: unknown, needId: boolean): { id: string; created: number; expires: number; nonce: string; sig: { key_id: string; alg: "ES256"; value: string } } | null {
  const b = (raw ?? {}) as Record<string, unknown>;
  if (b.sig === undefined || b.sig === null) return null;
  const s = b.sig as Record<string, unknown>;
  if (typeof s !== "object" || typeof s.key_id !== "string" || typeof s.alg !== "string" || typeof s.value !== "string") throw new HttpError(422, "bad_signature", "sig must carry key_id, alg and value");
  if (typeof b.created !== "number" || typeof b.expires !== "number" || !Number.isInteger(b.created) || !Number.isInteger(b.expires)) throw new HttpError(422, "bad_signature", "a signed message needs whole-second created and expires");
  if (typeof b.nonce !== "string" || !b.nonce || b.nonce.length > 128 || !b.nonce.isWellFormed()) throw new HttpError(422, "bad_signature", "a signed message needs a nonce");
  if (needId && (typeof b.id !== "string" || !ID.test(b.id))) throw new HttpError(422, "bad_signature", "a signed message needs an id of 1 to 64 letters, digits, dashes or underscores");
  if (b.expires <= Math.floor(Date.now() / 1000)) throw new HttpError(409, "expired", "this signed message has passed its expiry time");
  return { id: typeof b.id === "string" ? b.id : "", created: b.created, expires: b.expires, nonce: b.nonce, sig: s as { key_id: string; alg: "ES256"; value: string } };
}

/** Refuse a signature that does not cover these fields, with the code the phone acts on. */
function mustVerify(fields: SignedFields, sig: { key_id: string; alg: string; value: string }, keysDir: string): void {
  const checked = verifySignature(fields, sig, keysDir);
  if (!checked.ok) throw new HttpError(422, checked.unknownKey ? "unknown_key" : "bad_signature", checked.why);
}

/** The words of a signed message, which must be sent exactly as signed. */
function signedText(raw: unknown): string {
  const t = (raw as { text?: unknown } | null)?.text;
  if (typeof t === "string" && t !== t.trim()) throw new HttpError(422, "bad_signature", "signed text must not start or end with white space");
  return textOf(raw);
}

/**
 * Re-aim a card that has not gone out, keeping its signature honest. A fresh signature over the new
 * place keeps it signed and is checked before anything changes; without one, a signed card whose
 * place changed loses its signature rather than carry one that no longer matches.
 */
function reaim(d: Pick<Deps, "store" | "ownerKeys">, before: Card, raw: unknown, to: { project: string | null; session: string | null }, change: () => void): void {
  const signed = signedParts(raw, false);
  if (signed) {
    mustVerify({ id: before.id, verb: before.verb, ...to, text: before.text, created: before.created, expires: signed.expires, nonce: signed.nonce }, signed.sig, d.ownerKeys);
    if (signed.nonce !== before.nonce) d.store.nonceFree(signed.nonce);
  }
  change();
  const after = d.store.get(before.id);
  if (signed) d.store.resign(after.id, signed);
  else if (before.sig && (after.project !== before.project || after.session !== before.session)) d.store.resign(after.id, null);
}

function textOf(raw: unknown): string {
  const t = (raw as { text?: unknown } | null)?.text;
  if (typeof t !== "string" || t.trim() === "" || t.length > 8000) throw new HttpError(400, "bad_text", "text must be 1 to 8000 characters");
  return t.trim();
}

const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  svg: "image/svg+xml",
  json: "application/json; charset=utf-8",
  png: "image/png",
  ico: "image/x-icon",
};

/** `where` tells the page which side it is on, when the desk answers the tailnet at all. */
function serveFile(webDir: string, pathname: string, where: "mac" | "tailnet" | null): Response | null {
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const full = normalize(join(webDir, rel));
  if (!full.startsWith(webDir) || !existsSync(full)) return null;
  const ext = full.slice(full.lastIndexOf(".") + 1);
  // The page carries the build it was served from, so it never stamps its writes with a newer one.
  if (rel === "index.html") {
    const page = readFileSync(full, "utf8").replace("</head>", `<meta name="fd-build" content="${pageBuild(webDir)}">\n${where ? `<meta name="fd-where" content="${where}">\n` : ""}</head>`);
    return new Response(page, { headers: { "content-type": MIME.html ?? "text/html; charset=utf-8", "cache-control": "no-cache" } });
  }
  return new Response(Bun.file(full), { headers: { "content-type": MIME[ext] ?? "application/octet-stream", "cache-control": "no-cache" } });
}

/** A short fingerprint of the page files, so a page can tell the desk which build it is running. */
function pageBuild(webDir: string | null): string {
  if (!webDir) return "none";
  const hash = new Bun.CryptoHasher("sha256");
  for (const name of ["index.html", "app.js", "rich.js", "app.css"]) {
    const full = join(webDir, name);
    if (existsSync(full)) hash.update(readFileSync(full));
  }
  return hash.digest("hex").slice(0, 12);
}

/** The parts of the API the page needs. Anything else, now or later, stays on the Mac. */
const OVER_TAILNET = new Set(["cards", "files", "health", "inbound", "places", "projects", "proposals", "reads", "recent", "search", "unlock", "waiting"]);

/** The steps of unlocking, which come before there is a session. */
const TO_UNLOCK = new Set(["/api/unlock/start", "/api/unlock/finish", "/api/unlock/add/start", "/api/unlock/add/finish"]);

/** Refuse a request from the tailnet unless it is the owner's, and a change unless it is also unlocked and from the desk's own page. */
function guardTailnet(req: Request, path: string, unlock: Unlock): void {
  if (req.headers.get("tailscale-user-login") !== unlock.at.login) throw new HttpError(403, "not_owner", "Not the owner's login.");
  const [top, part] = path.split("/").filter(Boolean);
  if (top === "api" && !OVER_TAILNET.has(part ?? "")) throw new HttpError(403, "not_here", "Only on the Mac.");
  if (req.method === "GET" || req.method === "HEAD") return;
  if (req.headers.get("origin") !== unlock.origin) throw new HttpError(403, "bad_origin", "state changes are not accepted from another site");
  if (req.headers.get("x-frontdesk") !== "1") throw new HttpError(403, "missing_header", "state changes need the x-frontdesk header");
  if (!TO_UNLOCK.has(path) && !unlock.until(tokenOf(req))) throw new HttpError(401, "locked", "Locked.");
}

/**
 * True when `tailscale serve` carried a request that claims to be local. It passes on whatever
 * Host the device sent and repeats it in X-Forwarded-Host, so a device could otherwise name
 * 127.0.0.1 and be taken for the Mac itself. The csync agent does not repeat the Host.
 */
function servedAsLocal(req: Request): boolean {
  const h = req.headers;
  return h.has("tailscale-user-login") || h.has("tailscale-funnel-request") || (h.has("x-forwarded-host") && h.get("x-forwarded-host") === h.get("host"));
}

export function makeHandler(d: Deps): (req: Request) => Promise<Response> {
  const attempts = new Attempts();
  /** Questions with an answer going out right now. */
  const answering = new Set<string>();
  /** Nonces of signed follow-ups and answers going out right now. */
  const sending = new Set<string>();
  const withNonce = async <T>(nonce: string, id: string, deliver: () => Promise<T>): Promise<T> => {
    if (sending.has(nonce)) throw new CardError("nonce_reused", `nonce is in use by ${id}, which is going out now`);
    sending.add(nonce);
    try {
      return await deliver();
    } finally {
      sending.delete(nonce);
    }
  };
  const fromTailnet = (req: Request): boolean => {
    const host = req.headers.get("host") ?? "";
    return !!d.unlock && host === d.unlock.at.host && !d.hosts.has(host);
  };
  const route = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname;
    const seg = path.split("/").filter(Boolean);
    const far = fromTailnet(req);
    if (d.unlock && far) guardTailnet(req, path, d.unlock);
    else if (d.unlock && servedAsLocal(req)) throw new HttpError(403, "bad_host", "this service does not answer to that host name");
    // An unlocked page on the tailnet is the dashboard; its X-Forwarded-For comes from Tailscale, not from the phone app.
    const writer = (raw: unknown): Writer => (far ? { via: "dashboard", by: null } : writerOf(req, d.hosts, raw));
    // Every card route answers to the short number (FD-12) as well as the long id,
    // so a person or a CLI can act on the number they see.
    const short = seg[1] === "cards" && seg[2] ? /^FD-(\d{1,9})$/i.exec(seg[2]) : null;
    if (short) {
      const found = d.store.byRef(Number(short[1]));
      if (!found) throw new HttpError(404, "not_found", `no card ${seg[2]}`);
      seg[2] = found.id;
    }
    const write = req.method === "POST";
    if (d.hosts.size && !far) {
      const host = req.headers.get("host") ?? "";
      if (!d.hosts.has(host)) throw new HttpError(403, "bad_host", "this service does not answer to that host name");
      const origin = req.headers.get("origin");
      const ownPage = !!origin && !!d.pages?.has(origin) && req.headers.has("x-forwarded-for");
      if (write && origin && !ownPage && !d.hosts.has(origin.replace(/^https?:\/\//, ""))) throw new HttpError(403, "bad_origin", "state changes are not accepted from another site");
    }
    if (write && req.headers.get("x-frontdesk") !== "1") throw new HttpError(403, "missing_header", "state changes need the x-frontdesk header");
    // A page names the build it loaded. One from before the desk's last upgrade is asked to reload before it writes,
    // so it cannot act on rules it does not know. Callers without the header (the terminal) are not pages and pass.
    // The build is read from the files on disk each time, so files replaced without a restart count as a new build.
    const seenBuild = req.headers.get("x-fd-build");
    if (write && seenBuild && seenBuild !== pageBuild(d.webDir)) throw new HttpError(409, "reload", "the desk was updated; reload the page and try again");

    if (seg[0] !== "api") {
      if (req.method !== "GET") throw new HttpError(405, "bad_method", "only GET is served here");
      const kitFile = seg[0] === "kit" && seg[1] ? d.kit[seg[1]] : undefined;
      if (kitFile && existsSync(kitFile)) {
        const ext = kitFile.slice(kitFile.lastIndexOf(".") + 1);
        return new Response(Bun.file(kitFile), { headers: { "content-type": MIME[ext] ?? "text/plain", "cache-control": "no-cache" } });
      }
      const where = !d.unlock ? null : far ? "tailnet" : req.headers.get("x-forwarded-for") ? null : "mac";
      const file = d.webDir ? serveFile(d.webDir, path, where) : null;
      if (file) return file;
      throw new HttpError(404, "not_found", `nothing at ${path}`);
    }

    if (path === "/api/health" && req.method === "GET") {
      return json({ ok: true, broker: d.loop.brokerError ? "down" : "up", brokerError: d.loop.brokerError, held: d.store.list({ state: "held" }).length, pi: d.pi?.() ?? { on: false, error: null }, clerk: d.clerk?.() ?? { state: "off", spentTodayUsd: 0, dailyUsd: 0, note: null }, openRules: d.openRules ? loadRules(d.openRules).problem : null, lanes: d.lanes ?? DEFAULT_LANES, version: VERSION, build: pageBuild(d.webDir) });
    }

    // Pairing a browser: the owner proves they are at this Mac with the login password, and the
    // browser's public key is installed so what it sends carries their signature. The password
    // is checked and dropped; no message here repeats it.
    if (path === "/api/pair" && req.method === "GET") {
      // `signs` tells the page which messages claude-ipc can check signed; the rest go unsigned, as they always did.
      return json({ keys: installedKeys(d.ownerKeys), owner: d.bus.owner ? await d.bus.owner().catch(() => "missing") : "unsupported", signs: (await d.bus.signs?.(d.store.inbound()[0]?.msgId)) ?? NO_SIGNS });
    }
    if (path === "/api/pair" && write) {
      // The phone reaches the desk through the csync agent; pairing is only for a browser on this Mac.
      if (req.headers.get("x-forwarded-for")) throw new HttpError(403, "not_here", "pair from a browser on this Mac");
      const b = (await body(req)) as Record<string, unknown> | null;
      const password = b?.password;
      if (typeof password !== "string" || !password || typeof b?.key !== "string" || typeof b?.browser !== "string") {
        throw new HttpError(400, "bad_pair", "pairing needs the password, the public key and the browser's name");
      }
      const attempt = attempts.begin();
      if (!attempt) throw new HttpError(429, "too_many", "too many wrong passwords; try again in ten minutes");
      if (!(await (d.checkPassword ?? checkLoginPassword)(password))) throw new HttpError(401, "bad_password", "that is not the login password");
      attempts.passed(attempt);
      const key = browserKey(b.key, b.browser);
      // The same password opens frontdesk's owner session when it has none, or when the broker no longer
      // accepts the one it holds, so setup is one step. The broker checks the password on its own; when it
      // refuses or does not answer, the desk cannot send as the owner, so pairing fails and no key is installed.
      let owner = d.bus.owner ? await d.bus.owner().catch(() => "missing" as const) : "unsupported";
      if (owner === "missing" && d.bus.unlockOwner) {
        const unlock = d.bus.unlockOwner;
        const opened = await unlock.call(d.bus, password).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
        if (opened !== "unlocked") {
          const why = opened === "refused" ? "the broker refused the password" : opened === "unsupported" ? "the broker has no owner sessions" : `the broker did not answer: ${opened}`;
          throw new HttpError(503, "no_owner_session", `not paired: ${why}`);
        }
        owner = "held";
        await d.loop.tick();
      }
      const keyId = installKey(d.ownerKeys, key);
      return json({ keyId, owner });
    }

    // Unlocking from another device, and on the Mac the list of devices that can.
    if (d.unlock && seg[1] === "unlock") {
      const unlock = d.unlock;
      const opened = (token: string | null): Response => {
        const r = json({ until: unlock.until(token) });
        r.headers.set("set-cookie", cookieFor(token));
        return r;
      };
      if (far) {
        if (path === "/api/unlock" && req.method === "GET") return json({ until: unlock.until(tokenOf(req)), devices: unlock.devices().length });
        if (path === "/api/unlock/lock" && write) {
          unlock.lock(tokenOf(req));
          return opened(null);
        }
        if (TO_UNLOCK.has(path) && write) {
          const b = ((await body(req, true)) ?? {}) as Record<string, unknown>;
          if (path === "/api/unlock/start") return json(unlock.startUnlock());
          if (path === "/api/unlock/add/start") return json(unlock.startAdd(b.code));
          return opened(path === "/api/unlock/finish" ? unlock.finishUnlock(b) : unlock.finishAdd(b));
        }
        throw new HttpError(403, "not_here", "Only on the Mac.");
      }
      // The csync agent carries other devices here under a local name, and they may not hand out codes.
      if (req.headers.get("x-forwarded-for")) throw new HttpError(403, "not_here", "Only on the Mac.");
      if (path === "/api/unlock" && req.method === "GET") return json({ host: unlock.at.host, devices: unlock.devices() });
      if ((path === "/api/unlock/code" || path === "/api/unlock/remove") && write) {
        if (writer(null).via !== "dashboard") throw new HttpError(403, "not_here", "Only from the page on the Mac.");
        if (path === "/api/unlock/code") return json(unlock.newCode());
        unlock.remove(((await body(req)) as { id?: unknown } | null)?.id);
        return json({ devices: unlock.devices() });
      }
    }

    if (path === "/api/cards" && write) {
      const b = await body(req);
      return json(await takeCard(d, b, writer(b)));
    }

    if (path === "/api/files" && write) {
      const bytes = new Uint8Array(await req.arrayBuffer());
      const name = decodeURIComponent(req.headers.get("x-filename") ?? "file");
      try {
        const info = d.files.put(bytes, name, (req.headers.get("content-type") ?? "").split(";")[0]);
        // The text to drop into a card: a picture shows in place, anything else is a link.
        const mark = `${INLINE.has(info.type) ? "!" : ""}[${info.name}](fd-file:${info.sha})`;
        return json({ file: info, markdown: mark });
      } catch (e) {
        throw new HttpError(400, "bad_file", e instanceof Error ? e.message : "the file could not be stored");
      }
    }

    // Opening a Mac file for the owner's phone. Files can hold anything, so each request must be
    // signed by one of the owner's keys, like the broker view below.
    if ((path === "/api/open" || path === "/api/open/raw") && req.method === "GET") {
      if (!d.openRules) throw new HttpError(404, "not_found", "opening files is off");
      const signed = verifyRequest(req.headers.get("x-fd-auth"), "GET", path + url.search, d.ownerKeys, Math.floor(Date.now() / 1000));
      if (!signed.ok) throw new HttpError(401, "unsigned", signed.why);
      const { rules } = loadRules(d.openRules);
      let opened: Opened;
      try {
        opened = openPath(url.searchParams.get("path") ?? "", rules, homedir(), { bytes: path === "/api/open/raw" });
      } catch (e) {
        if (!(e instanceof OpenError)) throw e;
        const status = { not_found: 404, outside: 403, secret: 403, too_large: 413, bad_path: 400 }[e.code];
        throw new HttpError(status, e.code, e.message);
      }
      if (path === "/api/open") return json(opened);
      if (opened.kind === "folder") throw new HttpError(400, "bad_path", "a folder has no bytes; open it as a list");
      const bytes = opened.kind === "text" ? Buffer.from(opened.text, "utf8") : (opened.data as Buffer);
      const type = opened.kind === "bytes" ? opened.type : "text/plain";
      // Pictures and PDFs open in place; a PDF gets a sandbox so nothing in it can run as this page.
      const inline = INLINE.has(type) || type === "application/pdf";
      const ascii = opened.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
      return new Response(new Uint8Array(bytes), {
        headers: {
          "content-type": inline ? type : "application/octet-stream",
          "content-disposition": `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(opened.name).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox",
          "cache-control": "private, no-store",
        },
      });
    }

    if (seg[1] === "files" && seg[2] && req.method === "GET") {
      const info = /^[0-9a-f]{64}$/.test(seg[2]) ? d.store.file(seg[2]) : null;
      if (!info || !existsSync(d.files.pathOf(info.sha))) throw new HttpError(404, "not_found", "no such file");
      const inline = INLINE.has(info.type);
      return new Response(Bun.file(d.files.pathOf(info.sha)), {
        headers: {
          "content-type": inline ? info.type : "application/octet-stream",
          "content-disposition": `${inline ? "inline" : "attachment"}; filename="${info.name.replace(/"/g, "")}"`,
          "x-content-type-options": "nosniff",
          "cache-control": "private, max-age=31536000, immutable",
        },
      });
    }

    // A read-only look at the broker for the owner's phone: every agent's mail is visible
    // here, so each request must be signed by one of the owner's keys.
    if (seg[1] === "ipc" && seg[2] && req.method === "GET") {
      const signed = verifyRequest(req.headers.get("x-fd-auth"), "GET", path + url.search, d.ownerKeys, Math.floor(Date.now() / 1000));
      if (!signed.ok) throw new HttpError(401, "unsigned", signed.why);
      if (!d.bus.look) throw new HttpError(503, "no_view", "the broker view is not available");
      const q = (name: string) => url.searchParams.get(name) ?? undefined;
      const what = seg[2];
      try {
        if (what === "peers" || what === "asks" || what === "projects") return json({ [what]: await d.bus.look(what) });
        if (what === "history") return json({ history: await d.bus.look("history", { peer: q("peer"), since: q("since"), conversation: q("conversation") }) });
        if (what === "message" && seg[3] && /^[\w-]{1,80}$/.test(seg[3])) return json({ message: await d.bus.look("message", { id: seg[3] }) });
        if (what === "inbox" && seg[3] && seg[3].length <= 128) return json({ inbox: await d.bus.look("inbox", { alias: decodeURIComponent(seg[3]) }) });
      } catch (e) {
        throw new HttpError(502, "broker", e instanceof Error ? e.message : "the broker did not answer");
      }
      throw new HttpError(404, "not_found", `no broker view called ${what}`);
    }

    // An agent marks a card as waiting on the owner, or the owner lifts the mark without replying.
    if (seg[1] === "cards" && seg[2] && (seg[3] === "gate" || seg[3] === "ungate") && write) {
      const card = d.store.find(seg[2]);
      if (!card) throw new HttpError(404, "not_found", `no card ${seg[2]}`);
      if (seg[3] === "ungate") return json({ card: d.store.setNeedsOwner(card.id, null) });
      const b = (await body(req)) as Record<string, unknown>;
      const why = typeof b?.why === "string" ? b.why.trim().slice(0, 300) : "";
      const by = typeof b?.by === "string" ? b.by.trim().slice(0, 128) : "";
      if (!why || !by || !why.isWellFormed() || !by.isWellFormed()) throw new HttpError(400, "bad_gate", "say why the card needs the owner, and who is saying so");
      return json({ card: d.store.setNeedsOwner(card.id, { why, by }) });
    }

    if (path === "/api/search" && req.method === "GET") {
      const q = (url.searchParams.get("q") ?? "").trim();
      if (q.length < 2) throw new HttpError(400, "bad_query", "search needs at least two characters");
      // A short number finds that one card first, then anything that mentions it.
      const short = /^FD-(\d{1,9})$/i.exec(q);
      const exact = short ? d.store.byRef(Number(short[1])) : null;
      const rest = d.store.search(q).filter((c) => c.id !== exact?.id);
      return json({ cards: exact ? [exact, ...rest] : rest });
    }

    if (path === "/api/cards" && req.method === "GET") {
      const state = url.searchParams.get("state");
      if (state && !(STATES as readonly string[]).includes(state)) throw new HttpError(400, "bad_state", `state must be one of ${STATES.join(", ")}`);
      const project = url.searchParams.get("project") ?? undefined;
      return json({ cards: d.store.list({ state: (state as State | null) ?? undefined, project, open: url.searchParams.get("open") === "1" }) });
    }

    if (seg[1] === "cards" && seg[2] && seg.length === 3 && req.method === "GET") {
      const stored = d.store.find(seg[2]);
      if (!stored) throw new HttpError(404, "not_found", `no card ${seg[2]}`);
      const card = await d.loop.restoreScope(stored).catch(() => stored);
      const thread = d.store.thread(card.id);
      const brief = (c: Card) => ({ id: c.id, ref: c.ref, verb: c.verb, state: c.state, text: c.text.slice(0, 140) });
      // The cards this one names by number, and the cards that name it.
      const named = new Set<number>();
      for (const words of [card.text, ...thread.map((e) => e.body)]) for (const m of words.matchAll(/\bFD-(\d{1,9})\b/gi)) named.add(Number(m[1]));
      named.delete(card.ref);
      const links = [...named].map((n) => d.store.byRef(n)).filter((c): c is Card => !!c).map(brief);
      return json({ card, thread, links, mentionedBy: d.store.mentioning(card.ref).map(brief), files: d.store.attachments(card.id) });
    }

    if (path === "/api/proposals/models" && req.method === "GET") {
      return json({ models: d.proposals?.models ?? [] });
    }

    // A card becomes a gcc proposal in two presses: draft with the model the owner picked, then file what they approved.
    if (seg[1] === "cards" && seg[2] && seg[3] === "proposal" && (seg[4] === "draft" || seg[4] === "file") && write) {
      if (!d.proposals) throw new HttpError(404, "off", "drafting proposals is not set up here");
      const card = d.store.get(seg[2]);
      const b = ((await body(req)) ?? {}) as Record<string, unknown>;
      if (seg[4] === "draft") {
        const model = typeof b.model === "string" ? b.model : "";
        return json(await draftProposal(d.proposals, card, d.store.thread(card.id), model));
      }
      const filed = await fileProposal(d.proposals, checkDraft(b), card);
      const said = filed.outcome === "filed" ? `Filed as gcc proposal ${filed.id}.` : `Added as evidence to gcc proposal ${filed.id}, which already covers this.`;
      d.store.addEntry({ cardId: card.id, msgId: `proposal:${filed.id}:${Date.now()}`, kind: "notice", from: "frontdesk", body: said, ts: Math.floor(Date.now() / 1000) });
      return json({ ...filed, said });
    }

    if (seg[1] === "cards" && seg[2] && seg[3] === "followup" && write) {
      const raw = await body(req);
      // A claude-ipc that cannot check a follow-up's parent would read the signature as forged, so there it goes unsigned.
      const signed = signedParts(raw, true);
      if (!signed) {
        const card = await d.loop.followUp(seg[2], textOf(raw));
        return json({ card, thread: d.store.thread(card.id) });
      }
      // A signed follow-up signs the card it is on and where that card went, so it reads as the owner's only there.
      const text = signedText(raw);
      const card = await d.loop.restoreScope(d.store.get(seg[2]));
      if (!card.scope) throw new HttpError(409, "no_scope", "the original delivery address is unavailable");
      mustVerify({ id: signed.id, verb: "followup", parent: card.id, ...replyScope(card), text, created: signed.created, expires: signed.expires, nonce: signed.nonce }, signed.sig, d.ownerKeys);
      const moved = await withNonce(signed.nonce, signed.id, () => d.loop.followUp(card.id, text, signed));
      return json({ card: moved, thread: d.store.thread(moved.id) });
    }

    if (seg[1] === "cards" && seg[2] && seg[3] === "edit" && write) {
      const b = await body(req);
      const before = d.store.get(seg[2]);
      const signed = signedParts(b, false);
      // A signature covers the card as it was written, so a signed card is rewritten only with a fresh signature
      // over the new words (a paired page sends one), or it is sent as it is or withdrawn.
      if (before.sig && !signed) throw new HttpError(409, "signed", "a signed card cannot be rewritten; withdraw it and write a new one");
      if (signed && before.state === "draft") throw new HttpError(422, "bad_signature", "a draft is signed when it is sent");
      if (d.loop.sending.has(seg[2])) throw new HttpError(409, "bad_move", "this card is going out to an agent right now and cannot be changed");
      const patch = parseEdit(b, d.lanes ?? DEFAULT_LANES);
      if (signed) {
        const next = { id: before.id, verb: patch.verb ?? before.verb, project: patch.project === undefined ? before.project : patch.project, session: patch.session === undefined ? before.session : patch.session, text: patch.text ?? before.text };
        mustVerify({ ...next, created: before.created, expires: signed.expires, nonce: signed.nonce }, signed.sig, d.ownerKeys);
        // Checked before the words change, so a refused signature leaves the card as it was.
        if (signed.nonce !== before.nonce) d.store.nonceFree(signed.nonce);
      }
      const card = d.store.edit(seg[2], patch, writer(b));
      if (signed) d.store.resign(card.id, signed);
      if (card.state !== "draft") await d.loop.tick();
      return json({ card: d.store.get(card.id) });
    }

    if (seg[1] === "cards" && seg[2] && seg[3] === "send" && write) {
      // A paired page signs a draft as it sends it, over the words and place the desk holds.
      const signed = signedParts(await body(req, true), false);
      const draft = d.store.get(seg[2]);
      if (signed) {
        mustVerify({ id: draft.id, verb: draft.verb, project: draft.project, session: draft.session, text: draft.text, created: draft.created, expires: signed.expires, nonce: signed.nonce }, signed.sig, d.ownerKeys);
        // Checked before the draft goes out, so a refused signature never lets it go unsigned.
        d.store.nonceFree(signed.nonce);
      }
      d.store.move(seg[2], "captured");
      if (signed) d.store.resign(seg[2], signed);
      await d.loop.tick();
      return json({ card: d.store.get(seg[2]) });
    }

    // Parked for later: the card waits, unsent, until the owner sends it.
    if (seg[1] === "cards" && seg[2] && seg[3] === "backlog" && write) {
      if (d.loop.sending.has(seg[2])) throw new HttpError(409, "sending", "this card is going out to an agent right now");
      return json({ card: d.store.park(seg[2]) });
    }

    if (path === "/api/recent" && req.method === "GET") {
      return json({ recent: d.store.recent() });
    }

    // Places the owner names, so one can exist before any agent works there.
    if (path === "/api/places" && write) {
      const b = (await body(req)) as { path?: unknown; name?: unknown } | null;
      const where = folder(b?.path);
      if (!where) throw new HttpError(400, "bad_place", "path must be a folder path that starts with / or ~/");
      const name = typeof b?.name === "string" && placeName(b.name) ? placeName(b.name) : null;
      d.store.namePlace(where, name);
      return json({ place: { path: where, name } });
    }

    if (path === "/api/places/merge" && write) {
      const b = (await body(req)) as { from?: unknown; into?: unknown } | null;
      const from = folder(b?.from);
      const into = folder(b?.into);
      if (!from || !into) throw new HttpError(400, "bad_place", "from and into must be folder paths");
      if (from === into) throw new HttpError(400, "bad_place", "a place cannot be merged into itself");
      while ([...d.loop.sending].some(id => d.store.get(id).project === from)) await d.loop.tick();
      const moved = d.store.mergePlaces(from, into);
      await d.loop.tick();
      return json({ moved, into });
    }

    // Move files a card under another place; a card not yet sent goes there, one already
    // with an agent stays with that agent. Copy writes a new card there, naming the first.
    if (seg[1] === "cards" && seg[2] && (seg[3] === "move" || seg[3] === "copy") && write) {
      const b = (await body(req)) as { project?: unknown; version?: unknown } | null;
      const where = b?.project === null ? null : folder(b?.project);
      if (where === undefined || (seg[3] === "copy" && where === null)) throw new HttpError(400, "bad_place", "project must be a folder path");
      const card = d.store.get(seg[2]);
      // Like close, a move made from the card as drawn stops if the card has changed since (an agent took it).
      if (seg[3] === "move" && b && typeof b === "object" && "version" in b) {
        if (typeof b.version !== "number" || !Number.isInteger(b.version)) throw new HttpError(400, "bad_version", "version must be the card's version number");
        if (card.version !== b.version) throw new HttpError(409, "changed", "the card changed since you looked; read it again before moving it");
        if (d.loop.sending.has(card.id) || d.loop.followingUp(card.id)) throw new HttpError(409, "sending", "this card is going out to an agent right now and cannot be moved");
      }
      if (seg[3] === "move") {
        // A card not yet sent goes to the new place with no session; one already out is only filed there.
        if (card.state === "captured" || card.state === "held") reaim(d, card, b, { project: where, session: null }, () => d.store.refile(card.id, where));
        else d.store.refile(card.id, where);
        await d.loop.tick();
        const moved = d.store.get(card.id);
        return json({ card: await d.loop.restoreScope(moved).catch(() => moved) });
      }
      // A paired page names the copy and signs it: the copied words, the new place and no session.
      const signedCopy = signedParts(b, true);
      const copyOf = { verb: card.verb, text: `${card.text}\n\nCopied from FD-${card.ref}.`, project: where, lane: card.lane, ...(signedCopy ? { id: signedCopy.id, session: null, created: signedCopy.created, expires: signedCopy.expires, nonce: signedCopy.nonce, sig: signedCopy.sig } : {}) };
      const copy = await takeCard(d, copyOf, writer(b),{ laneFallback: true });
      return json(copy);
    }

    if (seg[1] === "cards" && seg[2] && seg[3] === "assign" && write) {
      const b = (await body(req)) as { project?: unknown; session?: unknown } | null;
      const project = b?.project;
      const session = b?.session;
      if (project !== undefined && project !== null && (typeof project !== "string" || !isAbsolute(project))) {
        throw new HttpError(400, "bad_card", "project must be an absolute folder path");
      }
      if (session !== undefined && session !== null && typeof session !== "string") throw new HttpError(400, "bad_card", "session must be a session name");
      const before = d.store.get(seg[2]);
      const to = { project: project === undefined ? before.project : (project as string | null), session: session === undefined ? before.session : (session as string | null) };
      reaim(d, before, b, to, () => d.store.retarget(seg[2] as string, to));
      await d.loop.tick();
      return json({ card: d.store.get(seg[2]) });
    }

    // The agent's last reply was only a receipt: the card goes back to being with the agent.
    if (seg[1] === "cards" && seg[2] && seg[3] === "not-answer" && write) {
      const b = (await body(req)) as Record<string, unknown>;
      if (typeof b.msgId !== "string" || !b.msgId) throw new HttpError(400, "bad_card", "msgId must name the reply that was not an answer");
      const card = d.store.notAnswer(seg[2], b.msgId);
      // The agent took its receipt as the end of the job, so it is asked again; this also reopens the ask on the broker.
      try {
        return json({ card: await d.loop.followUp(card.id, "That was a receipt, not the answer. Send the result as your final reply when it is ready.") });
      } catch (e) {
        throw new HttpError(503, "not_told", `set aside, but the agent could not be asked again: ${e instanceof Error ? e.message : String(e)}. Send a follow-up on the card.`);
      }
    }

    if (seg[1] === "cards" && seg[2] && seg[3] === "close" && write) {
      const raw = await body(req, true);
      // Anything but an object (a bare `true`, a number) carries no version, so it is read as an empty body.
      const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
      // `version` is the card as the owner's screen drew it. The close stops if the card has changed since
      // (a reply, a follow-up, a move: anything) or a message on it is still going out. A card already closed
      // is closed again, which retries a recall that failed. Without a version (the terminal) it goes through.
      // A page from before versions sends `seen`; it cannot prove what it drew, so it is asked to reload.
      if ("seen" in b && !("version" in b)) throw new HttpError(409, "reload", "this page is out of date; reload it and close again");
      if ("version" in b) {
        if (typeof b.version !== "number" || !Number.isInteger(b.version)) throw new HttpError(400, "bad_version", "version must be the card's version number");
        const card = d.store.get(seg[2]);
        if (card.state !== "closed") {
          if (card.version !== b.version) throw new HttpError(409, "changed", "the card changed since you looked; read it again before closing");
          if (d.loop.sending.has(seg[2]) || d.loop.followingUp(seg[2])) throw new HttpError(409, "sending", "a message on this card is going out right now; try again in a moment");
        }
      }
      return json({ card: await d.loop.close(seg[2]) });
    }

    if (path === "/api/reads" && req.method === "GET") return json({ reads: d.store.reads() });
    if (path === "/api/reads" && write) {
      const marks = ((await body(req)) as { marks?: unknown } | null)?.marks;
      // A mark is the page's own short key (card:<id>:<reply id> or ask:<msg id>); anything else is refused whole.
      if (!Array.isArray(marks) || marks.length === 0 || marks.length > 500 || !marks.every((m) => typeof m === "string" && m.length > 0 && m.length < 200 && m.isWellFormed()))
        throw new HttpError(400, "bad_reads", "marks must be 1 to 500 short strings");
      // A card mark with no reply id names nothing the owner read, so it is dropped.
      d.store.markRead(marks.filter((m) => !/^card:[^:]+:$/.test(m)));
      return json({ ok: true });
    }

    if (path === "/api/waiting" && req.method === "GET") {
      const cards = d.store.list({ open: true });
      return json({
        replies: cards
          .filter((c) => c.state === "answered")
          .map((c) => {
            const thread = d.store.thread(c.id);
            return { card: c, last: thread.findLast((e) => e.kind === "reply") ?? null, thread };
          }),
        asks: d.store.inbound(true),
        unsorted: cards.filter((c) => c.state === "held" && c.reason === "no-target"),
        // Cards an agent says cannot move until the owner acts, longest wait first.
        gates: cards.filter((c) => c.needsOwner).sort((a, b) => (a.needsOwner?.since ?? 0) - (b.needsOwner?.since ?? 0)),
        // Where the clerk would put an unsorted card. Only shown; the owner applies it.
        hints: Object.fromEntries([...d.store.hints()].filter(([, hint]) => hint.project)),
        // What the owner has opened on any device, so every screen agrees on what is new.
        reads: d.store.reads(),
      });
    }

    if (seg[1] === "inbound" && seg[2] && seg[3] === "reply" && write) {
      const raw = await body(req);
      // A signed answer rides on the broker's reply; where claude-ipc cannot take a card there, it goes as the plain reply.
      const signed = signedParts(raw, true);
      const text = signed ? signedText(raw) : textOf(raw);
      // Only a question that was really put to the owner can be answered here.
      const asked = d.store.findInbound(seg[2]);
      if (!asked) throw new HttpError(404, "not_found", `no question ${seg[2]} is waiting for an answer`);
      if (asked.answered) throw new HttpError(409, "bad_move", "that question has already been answered");
      // One answer per question: an Approve and a Reject pressed together cannot both reach the asker. The first holds
      // the question until it is answered; another arriving meanwhile is refused, and nothing of it goes out.
      if (answering.has(asked.msgId)) throw new HttpError(409, "bad_move", "an answer to that question is going out now");
      // A signed answer names the question it answers and the agent who asked it, so it reads as the owner's only to that agent.
      if (signed) mustVerify({ id: signed.id, verb: "answer", parent: asked.msgId, terminal: true, project: null, session: asked.from, text, created: signed.created, expires: signed.expires, nonce: signed.nonce }, signed.sig, d.ownerKeys);
      answering.add(asked.msgId);
      try {
        if (signed) {
          await withNonce(signed.nonce, signed.id, async () => {
            d.store.nonceFree(signed.nonce);
            const capable = (await d.bus.signs?.(asked.msgId))?.answers;
            try {
              await d.loop.answer(asked, text, capable ? signed : undefined);
            } catch (e) {
              // A question asked before the broker kept the asking session cannot take a signed answer; it gets the plain reply it always did.
              if (!capable || (e as { code?: string }).code !== "asker_unknown") throw e;
              await d.loop.answer(asked, text);
            }
            d.store.useNonce(signed.nonce, signed.id);
          });
        } else await d.loop.answer(asked, text);
        d.store.markInboundAnswered(asked.msgId);
      } finally {
        answering.delete(asked.msgId);
      }
      return json({ ok: true });
    }

    if (path === "/api/projects" && req.method === "GET") {
      const peers = oneNameEach(await d.bus.peers().catch(() => [] as Peer[]));
      return json({ lanes: d.lanes ?? DEFAULT_LANES, projects: projects(d.store.list(), peers, d.store.places()), sessions: peers.filter((p) => p.live).map((p) => ({ alias: p.alias, cwd: p.cwd, status: p.status })) });
    }

    if (seg[1] === "projects" && seg[2] && seg[3] === "journal" && req.method === "GET") {
      const peers = oneNameEach(await d.bus.peers().catch(() => [] as Peer[]));
      const cards = d.store.list();
      const found = projects(cards, peers, d.store.places()).find((p) => p.slug === seg[2]);
      if (!found) throw new HttpError(404, "not_found", `no project called ${seg[2]}`);
      return json({ journal: buildJournal(found.path, cards, d.journal, Math.floor(Date.now() / 1000)) });
    }

    throw new HttpError(404, "not_found", `no route for ${req.method} ${path}`);
  };

  const answer = async (req: Request): Promise<Response> => {
    try {
      return await route(req);
    } catch (e) {
      if (e instanceof PairError) return json({ error: { code: e.code, message: e.message } }, 400);
      if (e instanceof HttpError || e instanceof UnlockError) return json({ error: { code: e.code, message: e.message } }, e.status);
      if (e instanceof ProposalError) {
        const status = e.code === "bad_model" || e.code === "bad_draft" ? 422 : e.code === "gated" ? 429 : 502;
        return json({ error: { code: e.code, message: e.message } }, status);
      }
      if (e instanceof CardError) {
        const status = e.code === "not_found" ? 404 : e.code === "bad_card" ? 400 : 409;
        return json({ error: { code: e.code, message: e.message } }, status);
      }
      // The broker refused frontdesk as the owner: its owner session is missing or was replaced. Nothing went out.
      if ((e as { code?: unknown }).code === "unauthorized") {
        return json({ error: { code: "no_owner_session", message: "frontdesk holds no owner session; pair the desk in Settings, Signing, and send again" } }, 503);
      }
      return json({ error: { code: "internal", message: e instanceof Error ? e.message : String(e) } }, 500);
    }
  };
  return async (req) => {
    const res = await answer(req);
    if (!fromTailnet(req)) return res;
    // Other pages on the tailnet count as the same site, so the desk refuses to be framed or embedded by them.
    res.headers.set("content-security-policy", "frame-ancestors 'none'");
    res.headers.set("cross-origin-resource-policy", "same-origin");
    return res;
  };
}
