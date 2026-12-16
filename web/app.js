// Frontdesk's dashboard: write cards for agents, see where each one is, answer what came back.
//
// One set of items is drawn five ways (list, table, board, recent, journal). Every action
// has a button and a key. Each part of the page is a Preact component drawn from one
// state object; a poll redraws them all and only what changed is touched, so text being
// written and the focus are never lost to a refresh.

import { html, render, useLayoutEffect, useRef, useState } from './vendor/preact-htm.js';
import { rich } from './rich.js';

const POLL_MS = 4000;
const $ = (id) => document.getElementById(id);

// The four kinds of card. `mark` is what the owner can type first to pick the kind.
// Now or Backlog: whether a card goes to an agent when it is sent, or waits until the owner sends it.
const WHENS = [
  { id: 'now', word: 'Now', icon: 'send', help: 'To an agent now' },
  { id: 'backlog', word: 'Backlog', icon: 'hangar', help: 'Kept, not sent' },
];
const KINDS = [
  { verb: 'note', word: 'Note', icon: 'note', mark: '-', help: 'Read at the agent’s next pause. No answer expected.' },
  { verb: 'ask', word: 'Question', icon: 'ask', mark: '?', help: 'Wakes an agent and waits for an answer.' },
  { verb: 'task', word: 'Task', icon: 'task', mark: '!', help: 'Asks an agent to take this on.' },
  { verb: 'steer', word: 'Steer', icon: 'steer', mark: '>', help: 'Changes what an agent is doing now.' },
  { verb: 'side', word: 'Side task', icon: 'side', mark: null, help: 'Handed to a helper, so the agent keeps its own work going.' },
];
// The models a card can ask for, until the desk says which it runs.
const LANES = { list: ['opus', 'fable', 'sonnet'], fallback: 'opus' };
const kindOf = (verb) => KINDS.find((k) => k.verb === verb) || KINDS[0];

// Where a card is, as the owner would say it. `col` is its column on the board.
const STAGES = {
  draft: { word: 'Draft', icon: 'pencil', col: 'drafts' },
  unsorted: { word: 'Unsorted', icon: 'inbox', col: 'you' },
  waiting: { word: 'Held', icon: 'clock', col: 'waiting' },
  pulled: { word: 'Pulled back', icon: 'alert', col: 'waiting', tone: 'warn' },
  blocked: { word: 'Blocked', icon: 'alert', col: 'waiting', tone: 'bad' },
  sent: { word: 'Sent', icon: 'send', col: 'sent' },
  seen: { word: 'Seen', icon: 'eye', col: 'agent' },
  working: { word: 'Working', icon: 'work', col: 'agent' },
  backlog: { word: 'Backlog', icon: 'hangar', col: 'drafts' },
  gated: { word: 'Needs you', icon: 'alert', col: 'you', tone: 'warn' },
  answered: { word: 'Answered', icon: 'reply', col: 'you', tone: 'you' },
  asked: { word: 'Asks you', icon: 'ask', col: 'you', tone: 'you' },
  done: { word: 'Done', icon: 'check', col: 'done' },
};
// Needs you leads, so the cards waiting on the owner never sit past the right edge.
const COLUMNS = [
  { id: 'you', title: 'Needs you', empty: 'Nothing needs you.' },
  { id: 'drafts', title: 'Drafts', empty: 'None' },
  { id: 'waiting', title: 'Held', empty: 'None' },
  { id: 'sent', title: 'Sent', empty: 'None' },
  { id: 'agent', title: 'With an agent', empty: 'No agent has a card.' },
  { id: 'done', title: 'Done', empty: 'Nothing finished yet.' },
];
const VIEWS = [
  { id: 'list', word: 'List', icon: 'list', key: '1' },
  { id: 'table', word: 'Table', icon: 'table', key: '2' },
  { id: 'board', word: 'Board', icon: 'board', key: '3' },
  { id: 'recent', word: 'Recent', icon: 'clock', key: '4' },
  { id: 'journal', word: 'Journal', icon: 'journal', key: '5' },
];
const JOURNAL_PARTS = [
  { id: 'now', title: 'Now', icon: 'work' },
  { id: 'queued', title: 'Queued', icon: 'clock' },
  { id: 'waiting', title: 'Needs you', icon: 'reply' },
  { id: 'done', title: 'Done this week', icon: 'check' },
];
const JOURNAL_SOURCE = { commit: ['commit', 'From commit'], goal: ['goal', 'From goal row'], card: ['note', 'From card'] };
const KEYS = [
  ['c', 'Write a card'], ['/', 'Find a card'], ['1 2 3 4 5', 'List, table, board, recent, journal'],
  ['j k', 'Next and previous card'], ['Enter', 'Open the card and answer'], ['r', 'Reply or follow up'],
  ['e', 'Mark done'], ['u', 'Keep unread and go to the next'], ['b', 'Move the open card between Now and Backlog'], ['x x', 'Withdraw, pressed twice'], ['[ ]', 'Previous and next place'],
  ['s', 'Settings, or send the open draft'], [',', 'Settings'],
  ['Esc', 'Close or step back'], ['?', 'Show these keys'],
  ['⌘ Enter', 'Send what you are writing'], ['⌘ S', 'Save it as a draft'],
  ['? ! > -', 'Start a card with one to pick question, task, steer or note'], ['@name', 'Start a card with a place name to aim it'],
  ['---', 'A line of three dashes starts the next card'],
];

// Unsent words in the box and their kind are saved as one record, so another tab can never pair one tab's words
// with its own kind. Words the older page saved alone come back as a note, the kind it always started with.
function scratch() {
  const v = stored('fd-scratch', '');
  const text = typeof v === 'string' ? v : (v && typeof v.text === 'string' ? v.text : '');
  if (!text.trim()) return { text: '', kind: 'task' };
  const kind = v && typeof v === 'object' && KINDS.some((k) => k.verb === v.kind) ? v.kind : 'note';
  return { text, kind };
}
function stored(key, fallback) {
  try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
}
function store(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private mode */ } }

// Drafts: every box the owner writes words in keeps them as they are typed, and gives them back whenever that box
// opens for that card (or place, for a place name). Only the owner ends a draft, by sending, saving or discarding it.
// The words belong to this tab alone: they are kept in the tab's session storage under fd-draft:<box>:<id>, which a
// reload of the tab, or the browser reopening it, gives back, and which no other tab ever reads or changes. They are
// held in memory first, so a browser that refuses the write still has them on screen, and the box says a reload would
// lose them. The capture box keeps its own record, fd-scratch.
const DRAFTS = 'fd-draft:';
const drafts = new Map();
const unsaved = new Set();
const draftKey = (box, id) => DRAFTS + box + ':' + id;
// Drafts that test builds kept in storage every tab shares are cleared, so none of them turns up in any tab.
try { for (const k of Object.keys(localStorage)) if (k.startsWith(DRAFTS) || k === 'fd-words-before-reload') localStorage.removeItem(k); } catch (e) { /* private mode */ }
function draftRead(box, id) {
  const k = draftKey(box, id);
  if (drafts.has(k)) return drafts.get(k);
  try { return sessionStorage.getItem(k) || ''; } catch (e) { return ''; }
}
// Returns whether the tab's storage took the change, which is what a reload would give back.
function draftWrite(box, id, text) {
  const k = draftKey(box, id);
  const has = !!(text && text.trim());
  drafts.set(k, has ? text : '');
  try { if (has) sessionStorage.setItem(k, text); else sessionStorage.removeItem(k); } catch (e) { unsaved.add(k); return false; }
  unsaved.delete(k);
  return true;
}
const draftSaved = (box, id) => !unsaved.has(draftKey(box, id));
const draftDrop = (box, id) => draftWrite(box, id, '');
// A send, a save or a filing ends the draft only while the box still holds the words that went out: words written
// while they were on the way stay. A place name goes out trimmed.
function draftSent(box, id, sent) {
  const now = draftRead(box, id);
  if (now && (box === 'place-name' ? now.trim() === sent.trim() : now === sent)) draftDrop(box, id);
}
// Shown beside a box whose words the tab's storage refused, until a write is taken.
const unsavedNote = (saved) => saved ? null : html`<span class="fd-unsaved" role="status">Not saved for reload</span>`;

const state = {
  view: stored('fd-view', 'list'),
  // A new card starts as a task, the kind most cards are, so a kind left over from last week cannot turn it into a steer.
  // Words left unsent in the box come back with the kind they were written as, so a restored note is not sent as a task.
  verb: scratch().kind,
  // Whether the next card is sent now or kept in the backlog; it stays where the owner left it, so several ideas can be parked in a row.
  when: stored('fd-when', 'now') === 'backlog' ? 'backlog' : 'now',
  place: stored('fd-place', undefined), // { project, session } for the next card, null for unsorted, undefined until chosen
  filter: null, // a project path, or 'unsorted'
  query: '',
  sort: stored('fd-sort', { by: 'updated', dir: -1 }),
  sel: null,
  showDone: false,
  showKeys: false,
  showPlaces: false,
  data: null,
  threads: {},
  // The card's version as each thread read gave it, kept beside that thread so a close names the card the pane drew.
  threadVersions: {},
  extras: {},
  found: null,
  journals: {},
  journalFailed: {},
  loadedAt: null,
  order: [],
  known: new Set(),
  settled: false,
  armed: null,
  // The model the owner picked for the next card; with none picked, the card follows the default lane in settings.
  lane: null,
  // Cards the owner asked to keep unread on this visit, so leaving them does not mark them read.
  keep: new Set(),
  // Folded lists the owner opened: "5 more" read cards, "9 more" with agents, the quiet places.
  more: {},
  showQuiet: false,
  opened: false, // the pane has opened on the newest answer once, at the first load
  earlier: new Set(), // earlier messages in the open card the owner unfolded
  settings: null, // { tab, query } while the settings window is open
};
// Each read the desk has not taken yet is kept under its own key, so tabs never overwrite each other's.
const READ = 'fd-read:';
// A read mark names one thing the owner was shown: an agent's question by its id, or a card and the id of the reply
// drawn for it. A mark with no reply id would count a card read whose answer nobody has seen, so none is kept or sent.
const realMark = (m) => typeof m === 'string' && /^(ask:.+|card:[^:]+:.+)$/.test(m);
function pendingReads() {
  const out = [];
  const bad = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(READ)) (realMark(k.slice(READ.length)) ? out : bad).push(k.slice(READ.length));
    }
  } catch (e) { /* private mode */ }
  bad.forEach(dropRead);
  return out;
}
const holdRead = (m) => { try { localStorage.setItem(READ + m, '1'); return true; } catch (e) { return false; } };
const dropRead = (m) => { try { localStorage.removeItem(READ + m); } catch (e) { /* private mode */ } };
// Reads from before the desk kept them were one shared list; each becomes its own key and is sent like any other.
(() => {
  const old = stored('fd-seen', null);
  if (!Array.isArray(old)) return;
  // The old list goes only once every read in it has its own key; storage that is full keeps it for next time.
  if (!old.every((m) => !realMark(m) || holdRead(m))) return;
  try { localStorage.removeItem('fd-seen'); } catch (e) { /* private mode */ }
})();
const seen = new Set(pendingReads());

// small helpers

const baseName = (p) => (p || '').split('/').filter(Boolean).pop() || p || '';

function ago(ts) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' min ago';
  const hr = Math.floor(m / 60);
  if (hr < 24) return hr + (hr === 1 ? ' hour ago' : ' hours ago');
  const d = Math.floor(hr / 24);
  return d + (d === 1 ? ' day ago' : ' days ago');
}
const clock = (date) => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function dayWord(ts) {
  const d = new Date(ts * 1000);
  const today = new Date();
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

// The desk's build this page was served with (the desk puts it in the page itself), so a page left open across an
// upgrade keeps naming its own build. Every write names it, and a desk upgraded since asks the page to reload
// instead of accepting a write made on old rules.
const pageBuild = (() => { const m = document.querySelector('meta[name="fd-build"]'); return m && m.content ? m.content : null; })();
async function api(path, body, signal) {
  const write = body !== undefined;
  if (write && locked() && !path.startsWith('/api/unlock')) throw Object.assign(new Error('Locked.'), { status: 401, code: 'locked' });
  const init = !write ? { signal } : { method: 'POST', headers: { 'content-type': 'application/json', 'x-frontdesk': '1', ...(pageBuild ? { 'x-fd-build': pageBuild } : {}) }, body: JSON.stringify(body), signal };
  // A request that never reached the service is reported in the page's words, not the browser's.
  const r = await fetch(path, init).catch(() => { throw new Error('Frontdesk is not answering.'); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const code = j.error && j.error.code;
    if (code === 'locked') { lock.until = null; drawAll(); }
    // A read the owner never pressed for is kept and sent again on the next load, so it asks nothing of them.
    if (write && r.status === 409 && code === 'reload' && path !== '/api/reads') askReload('Not saved.', 'try again');
    throw Object.assign(new Error((j.error && j.error.message) || 'The request failed'), { status: r.status, code });
  }
  return j;
}
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/[^A-Za-z0-9_-]/g, '');

// Signing: a browser paired with the desk signs what the owner sends from it, so agents can tell the owner's own words
// from anyone else's. The key pair is made here and kept in this browser's IndexedDB. Its private half cannot be read
// out, even by this page; only the public half went to the desk, at pairing, after the macOS login password.
// `signs` says which messages the desk's claude-ipc can check signed: follow-ups and answers sign what they are
// about, which an older claude-ipc cannot check, so there they go unsigned as they always did.
const trust = { key: null, keyId: null, installed: null, signs: { followups: false, answers: false } };
function keyStore(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('fd-trust', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('keys', mode);
      const req = fn(tx.objectStore('keys'));
      tx.oncomplete = () => { open.result.close(); resolve(req.result); };
      tx.onerror = () => { open.result.close(); reject(tx.error); };
    };
  });
}
// The key this browser holds, and whether the desk still has its public half.
async function loadTrust() {
  try { const kept = await keyStore('readonly', (s) => s.get('owner')); if (kept) { trust.key = kept.key; trust.keyId = kept.keyId; } } catch (err) { /* no key store in this browser */ }
  if (!trust.key) return;
  const r = await api('/api/pair');
  trust.installed = r.keys.includes(trust.keyId);
  trust.signs = r.signs || { followups: false, answers: false };
}
const paired = () => !!(trust.key && trust.installed);
// Whether what a box sends goes signed (`kind` is followups or answers): a lock when it does, and Unsigned on a paired
// browser whose desk's claude-ipc cannot check that kind yet, so the box never claims a signature that is not sent.
const signChip = (kind) => !paired() ? null : trust.signs[kind]
  ? html`<span class="fd-signed" role="img" aria-label="Signed" data-tip="Signed with this browser's key">${icon('lock')}</span>`
  : html`<span class="fd-unsigned" data-tip="Not checked by this desk's claude-ipc">Unsigned</span>`;
const hexOf = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const base64 = (bytes) => btoa(String.fromCharCode(...bytes));
// WebCrypto gives the signature's two numbers side by side; the desk and claude-ipc read the DER form the phone sends.
function derOf(raw) {
  const int = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; const t = [...b.slice(i)]; return t[0] & 0x80 ? [0, ...t] : t; };
  const r = int(raw.slice(0, 32)), s = int(raw.slice(32));
  const seq = [0x02, r.length, ...r, 0x02, s.length, ...s];
  return new Uint8Array([0x30, seq.length, ...seq]);
}
// The bytes the desk and claude-ipc check, in this order (src/sign.ts): a follow-up or an answer also signs what it is about.
async function signatureOf(f) {
  const textSha = hexOf(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(f.text)));
  const bytes = JSON.stringify({ v: 1, id: f.id, verb: f.verb, ...(f.verb === 'followup' || f.verb === 'answer' ? { parent: f.parent } : {}), ...(f.verb === 'answer' && typeof f.terminal === 'boolean' ? { terminal: f.terminal } : {}), project: f.project ?? null, session: f.session ?? null, text_sha256: textSha, created: f.created, expires: f.expires, nonce: f.nonce });
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, trust.key.privateKey, new TextEncoder().encode(bytes)));
  return { key_id: trust.keyId, alg: 'ES256', value: base64(derOf(raw)) };
}
// The signed parts to send with a message from this browser, or none when it is not paired. Each is good for a week.
async function signing(f) {
  if (!paired()) return {};
  const created = Math.floor(Date.now() / 1000);
  const extra = { created, expires: created + 7 * 86400, nonce: newId() };
  return { ...extra, sig: await signatureOf({ ...f, ...extra }) };
}
// A card's signature after a change to its words or place, over the fields as they will be, or none when unpaired.
async function signCard(card, next = {}) {
  if (!paired()) return {};
  const f = { id: card.id, verb: next.verb || card.verb, project: 'project' in next ? next.project : card.project, session: 'session' in next ? next.session : card.session, text: (next.text ?? card.text).trim() };
  const extra = { created: card.created, expires: Math.floor(Date.now() / 1000) + 7 * 86400, nonce: newId() };
  return { ...extra, sig: await signatureOf({ ...f, ...extra }) };
}
// A new card from this browser, signed when paired. A draft or a backlog card is signed when it is sent, so it goes
// unsigned. `how` is send, draft or backlog.
async function newCard(f, how) {
  const card = { id: newId(), ...f, text: f.text.trim() };
  if (how === 'backlog') return api('/api/cards', { ...card, draft: false, backlog: true });
  return api('/api/cards', { ...card, draft: how === 'draft', ...(how === 'draft' ? {} : await signing(card)) });
}
// Keep the signed envelope if the desk may have delivered it. A retry of the same draft uses its original nonce.
const pendingFollowUps = new Map();
async function sendFollowUp(card, text) {
  await loadTrust();
  let body = pendingFollowUps.get(card.id);
  if (!body || body.text !== text || body.sig.key_id !== trust.keyId) {
    pendingFollowUps.delete(card.id);
    body = { text };
    if (paired() && trust.signs.followups) {
      if (!card.scope) card = (await api('/api/cards/' + card.id)).card;
      if (!card.scope) throw new Error("The original delivery address is unavailable.");
      const id = newId();
      body = { id, text, ...await signing({ id, verb: 'followup', parent: card.id, ...card.scope, text }) };
      pendingFollowUps.set(card.id, body);
    }
  }
  try {
    const result = await api('/api/cards/' + card.id + '/followup', body);
    pendingFollowUps.delete(card.id);
    return result;
  } catch (e) {
    if (e.status >= 400 && e.status < 500 && e.code !== 'nonce_reused') pendingFollowUps.delete(card.id);
    throw e;
  }
}
// An answer names the question it answers and the agent who asked it. Every answer from the desk settles the question.
async function sendAnswer(ask, text) {
  const id = newId();
  await loadTrust();
  const signed = trust.signs.answers ? await signing({ id, verb: 'answer', parent: ask.msgId, terminal: true, project: null, session: ask.from, text }) : {};
  return api('/api/inbound/' + ask.msgId + '/reply', { text, ...(signed.sig ? { id, ...signed } : {}) });
}
const unsentCard = (card) => card.state === 'captured' || card.state === 'held';
// An agent asks for the owner's approval with a request (claude-ipc's colleague rule); the owner answers yes or no,
// with a comment if they like. The answer is the owner's signed answer, so the agent can act on it as theirs.
const isApproval = (it) => it.type === 'ask' && it.ask.kind === 'request';
const decisionText = (approve, comment) => (approve ? 'Approved.' : 'Rejected.') + (comment && comment.trim() ? '\n\n' + comment.trim() : '');
// The desk takes an answer of up to 8000 characters, the Approved or Rejected line included.
const ANSWER_MAX = 8000;
const overLimit = (approve, comment) => {
  const over = decisionText(approve, comment).length - ANSWER_MAX;
  return over > 0 ? 'Comment ' + over + ' characters over the limit.' : '';
};
// Requests with a decision going out right now. One decision per request: the other button waits, wherever it is.
const deciding = new Set();
async function decideOnce(ask, approve, comment) {
  const over = overLimit(approve, comment);
  if (over) throw new Error(over);
  if (deciding.has(ask.msgId)) return false;
  deciding.add(ask.msgId);
  drawAll();
  try {
    await sendAnswer(ask, decisionText(approve, comment));
    draftSent('answer', ask.msgId, comment);
    flash((approve ? 'Approved: ' : 'Rejected: ') + ask.from + '.');
    return true;
  } finally {
    deciding.delete(ask.msgId);
    drawAll();
  }
}
// From the list, a comment already written in the open card's box goes with the decision, and its draft ends.
const decide = (ask, approve) => act(() => decideOnce(ask, approve, draftRead('answer', ask.msgId)));
function browserWord() {
  const ua = navigator.userAgent;
  return /Edg\//.test(ua) ? 'edge' : /Firefox\//.test(ua) ? 'firefox' : /Chrome\//.test(ua) ? 'chrome' : /Safari\//.test(ua) ? 'safari' : 'browser';
}
// Pair this browser: a new key pair whose private half stays here, its public half installed by the desk.
async function pairBrowser(password) {
  const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', key.publicKey));
  const r = await api('/api/pair', { password, key: base64(spki), browser: browserWord() });
  await keyStore('readwrite', (s) => s.put({ key, keyId: r.keyId, ts: Date.now() }, 'owner'));
  Object.assign(trust, { key, keyId: r.keyId, installed: true });
  await loadTrust();
  return r;
}

// Over the tailnet the page only reads until a passkey check opens a session on the desk. The desk says in the page
// itself which side this is: 'tailnet', 'mac' on the Mac of a desk that answers the tailnet, or nothing on any other.
const where = (() => { const m = document.querySelector('meta[name="fd-where"]'); return m ? m.content : null; })();
const far = where === 'tailnet';
// `devices` is a count on the tailnet and the list itself on the Mac, where `code` is the one being shown.
const lock = { until: null, devices: far ? 0 : [], host: '', code: null, adding: false, busy: false };
const locked = () => far && !(lock.until && lock.until * 1000 > Date.now());
async function loadLock() {
  if (!where) return;
  const had = lock.devices.length;
  Object.assign(lock, await api('/api/unlock'));
  if (lock.devices.length > had) lock.code = null;
}
// Everything on the page that changes the desk. The desk refuses these while locked whatever the page does.
const CHANGES = '.fd-capture, .fd-quicks, .fd-tile-acts, .fd-hintline .fd-pill, .fd-heldmove, .fd-strip-act, .fd-detail-tools .fd-when, [data-act="mark-all-read"], [data-act="close-all"], .fd-empty .kit-btn, .fd-pane-acts, .fd-morewrap, .fd-gate-act, .fd-back-tools, .fd-detail-foot, .fd-actions, .fd-reply-box, .fd-approval, #fd-detail .fd-kinds, #fd-detail .fd-chips, .fd-proposal, .fd-sheet-tools .kit-btn:not(.fd-quick), .fd-placerow-name, .fd-placerow-merge';
function syncLock() {
  const on = locked();
  for (const el of document.querySelectorAll(CHANGES)) { el.inert = on; el.toggleAttribute('data-locked', on); }
}
const url64 = (buf) => base64(new Uint8Array(buf)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const bytesOf = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const deviceWord = () => (/iPhone|iPad|Android|Macintosh|Windows|Linux/.exec(navigator.userAgent) || ['Device'])[0].replace('Macintosh', 'Mac') + ' ' + browserWord();
// One passkey check: with a code it adds this device, without one it uses the passkey the device already has.
async function passkeyCheck(code) {
  const step = code ? '/api/unlock/add/' : '/api/unlock/';
  const q = await api(step + 'start', code ? { code } : {});
  const known = q.known.map((id) => ({ type: 'public-key', id: bytesOf(id) }));
  const ask = { challenge: bytesOf(q.challenge), timeout: 120000 };
  const got = code
    ? await navigator.credentials.create({ publicKey: { ...ask, rp: { id: q.rpId, name: 'Frontdesk' }, user: { id: bytesOf(q.user), name: q.login, displayName: q.login }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' }, excludeCredentials: known } })
    : await navigator.credentials.get({ publicKey: { ...ask, rpId: q.rpId, userVerification: 'required', allowCredentials: known } });
  const r = got.response;
  const proof = code ? { name: deviceWord(), key: url64(r.getPublicKey()), authData: url64(r.getAuthenticatorData()) } : { authData: url64(r.authenticatorData), signature: url64(r.signature) };
  lock.until = (await api(step + 'finish', { id: url64(got.rawId), clientData: url64(r.clientDataJSON), ...proof })).until;
}
async function openDesk(code) {
  if (lock.busy) return;
  lock.busy = true;
  drawAll();
  try {
    await passkeyCheck(code);
    lock.adding = false;
    flash('Open until ' + clock(new Date(lock.until * 1000)) + '.');
  } catch (e) {
    flash(e.name === 'NotAllowedError' ? 'Fingerprint check cancelled.' : e.name === 'InvalidStateError' ? 'This device is already added.' : e.message, true);
  }
  lock.busy = false;
  drawAll();
  refresh();
}
// The pressed button goes away with the state it was for, so focus moves on and the keyboard still works.
const lockDesk = () => act(async () => { lock.until = (await api('/api/unlock/lock', {})).until; closeSettings(); drawAll(); });
const showCode = () => act(async () => { lock.code = await api('/api/unlock/code', {}); drawAll(); });
const removeDevice = (id) => act(async () => { lock.devices = (await api('/api/unlock/remove', { id })).devices; drawAll(); document.querySelector('[data-act="device-code"]').focus(); });
// Takes the place of the capture box while the page is locked. A device the desk does not know yet needs a code first.
function LockBar() {
  if (!locked()) return null;
  const add = (e) => { e.preventDefault(); const code = $('fd-lock-code').value.replace(/\D/g, ''); if (code) openDesk(code); };
  const ask = (on) => { lock.adding = on; drawAll(); if (on) $('fd-lock-code').focus(); };
  return html`<span class="fd-lock-state">${icon('lock')}<b>Locked</b></span>${lock.adding
    ? html`<form class="fd-pair-form" onSubmit=${add}>
      <label class="fd-pair-field">${icon('keys')}<input id="fd-lock-code" type="password" data-secret="" inputmode="numeric" autocomplete="one-time-code" maxlength="9" placeholder="Code from the Mac" aria-label="Code from the Mac" disabled=${lock.busy}/></label>
      <button type="submit" class="kit-btn fd-send" data-act="add-device" disabled=${lock.busy}>${icon('check')}<span>Add this device</span></button>
      ${quick('Cancel', 'close', () => ask(false))}
    </form>`
    : html`<span class="fd-lock-acts">${lock.devices ? quick('New device', 'keys', () => ask(true)) : null}${button('Open with fingerprint', 'lock', () => (lock.devices ? openDesk() : ask(true)), { cls: 'fd-send', act: 'open-desk', disabled: lock.busy })}</span>`}`;
}
// In Settings: on the Mac, the devices that may open the desk; on one of those devices, its own state.
function DevicesControl() {
  const at = (ts) => 'Until ' + clock(new Date(ts * 1000));
  if (locked()) return html`<p class="fd-pair-state is-warn">${icon('lock')}<b>Locked</b></p>`;
  if (far) return html`<div class="fd-pair"><p class="fd-pair-state is-ok">${icon('check')}<b>Open</b><span>${at(lock.until)}</span></p><div>${button('Lock', 'lock', lockDesk, { act: 'lock' })}</div></div>`;
  const code = lock.code && lock.code.expires * 1000 > Date.now() ? lock.code : null;
  return html`<div class="fd-pair">
    ${lock.devices.map((d) => html`<div class="fd-pair-state" key=${d.id} data-device=${d.id}>${icon('keys')}<b>${d.name}</b><span>${'Last used ' + ago(d.used || d.created)}</span>${button('Remove', 'close', () => removeDevice(d.id), { act: 'remove-device', cls: 'fd-device-remove' })}</div>`)}
    ${lock.devices.length ? null : html`<p class="fd-pair-state">${icon('keys')}<b>No devices</b></p>`}
    ${code ? html`<p class="fd-pair-state is-ok"><b class="fd-device-code">${code.code.slice(0, 4) + ' ' + code.code.slice(4)}</b><span>${at(code.expires)}</span><span class="fd-pair-key">${'https://' + lock.host}</span></p>` : null}
    <div>${button(code ? 'New code' : 'Add a device', 'keys', showCode, { act: 'device-code' })}</div>
  </div>`;
}

// Each place keeps one colour and two letters, so it can be recognised at a glance anywhere.
// Blues through magentas only: green, amber and red are kept for "fine", "careful" and "broken".
const HUES = [220, 245, 270, 295, 320];
const hashOf = (path) => { let n = 0; for (const ch of path) n = (n * 31 + ch.charCodeAt(0)) >>> 0; return n; };
function hueOf(path) { return HUES[hashOf(path) % HUES.length]; }
// A place's stamp takes one of eight shapes, the one its name hashes to. Going through the places in name order,
// a place whose shape is taken moves on to the next free one, so up to eight places never share a shape and the same
// place keeps its shape from one visit to the next.
const STAMP_SHAPES = 8;
let stampMap = { from: null, shapes: new Map() };
function stampShape(path) {
  const places = (state.data && state.data.projects) || [];
  if (stampMap.from !== places) {
    const used = new Set();
    stampMap = { from: places, shapes: new Map() };
    for (const p of [...places].map((x) => x.path).sort()) {
      let s = hashOf(p) % STAMP_SHAPES;
      while (used.has(s) && used.size < STAMP_SHAPES) s = (s + 1) % STAMP_SHAPES;
      used.add(s);
      if (used.size === STAMP_SHAPES) used.clear();
      stampMap.shapes.set(p, s);
    }
  }
  return stampMap.shapes.has(path) ? stampMap.shapes.get(path) : hashOf(path) % STAMP_SHAPES;
}
// A folder under the owner's home reads with ~ in place of the home path.
const homePath = (path) => path.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, '~');

// Small pieces every region draws with: an icon from the page's sprite, a key cap, a place tile, an agent's face.
const icon = (name, extra) => html`<svg class=${'kit-i' + (extra ? ' ' + extra : '')} aria-hidden="true"><use href=${'#kit-i-' + name}/></svg>`;
const kbd = (k) => html`<kbd>${k}</kbd>`;
// A place's two letters: the first two of its name, or the first letters of its first two words.
function stampLetters(path) {
  const name = baseName(path).replace(/^[^A-Za-z0-9]+/, '') || baseName(path);
  const parts = name.split(/[-_. ]+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toLowerCase();
}
function tile(path, cls) {
  if (!path) return html`<span class=${'fd-tile fd-tile-none ' + (cls || '')} aria-hidden="true">${icon('inbox')}</span>`;
  const letters = stampLetters(path);
  return html`<span class=${'fd-tile ' + (cls || '')} style=${'--h:' + hueOf(path)} data-shape=${stampShape(path)} aria-hidden="true">${letters}</span>`;
}
const face = (alias) => html`<span class="fd-face" aria-hidden="true">${alias.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toLowerCase()}</span>`;
// A named button with an icon, and its key shown beside the word when it has one.
const button = (label, iconName, onClick, o = {}) => html`<button type="button" class=${'kit-btn' + (o.cls ? ' ' + o.cls : '')} disabled=${o.disabled} data-act=${o.act} aria-haspopup=${o.popup ? 'dialog' : null} aria-expanded=${o.popup ? String(!!o.expanded) : null} onClick=${onClick}>
  ${icon(iconName)}<span>${label}</span>${o.key ? kbd(o.key) : null}
</button>`;
// An icon-only button for a dense row: it carries a tooltip and a spoken name.
// After one is pressed the next press waits a moment: when a row moves away, a second
// quick click must not land on the row that slid under the pointer.
let lastQuick = 0;
const quick = (label, iconName, onClick, key) => html`<button type="button" class="kit-btn kit-icon-only fd-quick" aria-label=${label} data-tip=${label + (key ? ' (' + key + ')' : '')} onClick=${(e) => {
  e.stopPropagation();
  if (Date.now() - lastQuick < 450) return;
  lastQuick = Date.now();
  onClick(e);
}}>${icon(iconName)}</button>`;
const empty = (text) => html`<p class="fd-empty">${text}</p>`;
const loading = () => html`<p class="fd-empty fd-loading"><span class="kit-spin" role="img" aria-label="Loading"></span>Loading</p>`;
const agentDots = (p) => html`<span class="fd-agent-dots">${p.live.map((s) => html`<span class=${'fd-agent-dot is-' + (s.status === 'live' ? 'live' : 'idle')} data-tip=${s.alias + ', ' + (s.status === 'live' ? 'working' : s.status)} aria-label=${s.alias + ', ' + (s.status === 'live' ? 'working' : s.status)}></span>`)}</span>`;

// The agent a card went to, when it went to one by name. A card sent to a place is already labelled with that place.
function who(card) {
  return card.routedTo && !card.routedTo.startsWith('proj:') ? card.routedTo : '';
}
const target = (card) => card.routedTo ? (card.routedTo.startsWith('proj:') ? baseName(card.routedTo.slice(5)) : card.routedTo) : '';
function stageOf(card) {
  // An agent's "I cannot go on without you" outranks wherever the card otherwise is.
  if (card.needsOwner && card.state !== 'closed' && card.state !== 'expired') return 'gated';
  switch (card.state) {
    case 'draft': return 'draft';
    case 'captured': case 'routed': return 'sent';
    case 'delivered': return 'seen';
    case 'claimed': return 'working';
    case 'answered': return 'answered';
    case 'closed': case 'expired': return 'done';
    default:
      if (card.reason === 'no-target') return 'unsorted';
      if (card.reason === 'session-gone') return 'pulled';
      if (card.reason === 'broker-down') return 'blocked';
      return 'waiting';
  }
}
// A card in the backlog is a draft the owner parked on purpose; it says Backlog, not Draft.
const stageInfo = (it) => it.type === 'card' && it.stage === 'draft' && it.card.backlog ? STAGES.backlog : STAGES[it.stage];
// A draft whose words came from a program rather than the owner's page or phone, named as it named itself.
function foreignWriter(card) {
  const w = card.writtenBy;
  return card.state === 'draft' && w && w.via === 'api' ? (w.by || 'a program') : null;
}
// What else to know about where a card is, in a few words beside its stage. Empty when the stage says it all.
function whereabouts(card) {
  switch (stageOf(card)) {
    case 'draft':
      if (foreignWriter(card)) return 'Written by ' + foreignWriter(card) + ', not you';
      return card.writtenBy && card.writtenBy.via === 'phone' ? 'From your phone' : '';
    case 'waiting': return 'No agent in ' + baseName(card.project) + ' yet';
    case 'pulled': return (card.session || 'The session') + ' left';
    case 'blocked': return 'Broker unreachable';
    case 'sent': return 'Not opened yet';
    case 'seen': case 'working': return who(card);
    default: return card.state === 'expired' ? 'Expired' : '';
  }
}
function placeName(place) {
  if (!place) return 'Unsorted';
  if (place.session) return place.session + (place.project ? ' in ' + baseName(place.project) : '');
  return baseName(place.project);
}

// items: everything the page can show, in one shape

function buildItems() {
  const d = state.data;
  if (!d) return [];
  const answered = new Map(d.waiting.replies.map((r) => [r.card.id, r]));
  const cards = [...d.cards, ...d.closed].map((card) => {
    const stage = stageOf(card);
    const waiting = answered.get(card.id);
    const reply = waiting ? waiting.last : null;
    const key = 'card:' + card.id;
    const mark = key + ':' + (reply ? reply.msgId : '');
    // An answer whose reply the list does not have yet cannot have been read, whatever marks exist for the card.
    // The row draws its answer from the waiting list, so its version is the one that list read gave, which matches that answer.
    const version = waiting ? waiting.card.version : card.version;
    return { key, type: 'card', card, stage, kind: kindOf(card.verb), text: card.text, project: card.project, withWho: who(card), ts: card.updated, reply, version, unread: stage === 'answered' && !(reply && seen.has(mark)), mark };
  });
  const asks = d.waiting.asks.map((a) => ({ key: 'ask:' + a.msgId, type: 'ask', ask: a, stage: 'asked', kind: KINDS[1], text: a.body, project: null, withWho: a.from, ts: a.ts, reply: null, unread: !seen.has('ask:' + a.msgId), mark: 'ask:' + a.msgId }));
  return [...asks, ...cards];
}
function visible(items) {
  const q = state.query.trim().toLowerCase();
  return items.filter((it) => {
    if (state.filter === 'unsorted' && it.project) return false;
    if (state.filter && state.filter !== 'unsorted' && it.project !== state.filter) return false;
    // A card matches by what its row shows, by its number, or because the desk found the words in its thread.
    const shown = (it.text + ' ' + baseName(it.project) + ' ' + it.withWho + ' ' + stageInfo(it).word + ' ' + it.kind.word + (it.type === 'card' ? ' ' + refWord(it.card) : '')).toLowerCase();
    if (q && !shown.includes(q) && !(it.type === 'card' && state.found && state.found.has(it.card.id))) return false;
    return true;
  });
}
const needsYou = (it) => it.stage === 'gated' || it.stage === 'answered' || it.stage === 'asked' || it.stage === 'unsorted';
const byTime = (a, b) => b.ts - a.ts;

// The list groups cards by what the owner has to do, in the order they read them.
const GROUPS = {
  you: { title: 'Waiting on you', icon: 'hand' },
  new: { title: 'New answers', icon: 'reply', empty: 'Nothing new.' },
  sort: { title: 'To sort', icon: 'inbox' },
  read: { title: 'Read, still open', icon: 'done' },
  agents: { title: 'With agents', icon: 'work', empty: 'Nothing is out with an agent.' },
  backlog: { title: 'Backlog', icon: 'hangar' },
  drafts: { title: 'Drafts', icon: 'pencil' },
  held: { title: 'Waiting for an agent to start', icon: 'pause' },
  done: { title: 'Done', icon: 'check' },
};
const GROUP_ORDER = ['you', 'new', 'sort', 'read', 'agents', 'backlog', 'drafts', 'held', 'done'];
function groupOf(it) {
  switch (it.stage) {
    case 'gated': case 'asked': return 'you';
    // An answer stays new until the owner has opened it and moved on.
    case 'answered': return it.unread ? 'new' : 'read';
    case 'unsorted': return 'sort';
    case 'sent': case 'seen': case 'working': return 'agents';
    case 'draft': return it.card && it.card.backlog ? 'backlog' : 'drafts';
    case 'waiting': case 'pulled': case 'blocked': return 'held';
    default: return 'done';
  }
}
// A card out with an agent and quiet for two days says so; the number is whole days without an answer.
const DAY = 86400;
function stalledDays(it) {
  if (it.type !== 'card' || groupOf(it) !== 'agents') return 0;
  const days = Math.floor((Date.now() / 1000 - it.card.updated) / DAY);
  return days >= 2 ? days : 0;
}
const isNew = (it) => it.type === 'card' && groupOf(it) === 'new';

// actions, each usable from a button or a key

// One action at a time: a second press while the first is still going is dropped.
let acting = false;
async function act(fn) {
  if (acting) return;
  acting = true;
  try { await fn(); } catch (e) { flash('That did not work. ' + e.message, true); }
  acting = false;
  refresh();
}
// What the owner has read is kept on the desk, so the phone, the terminal and this page agree.
// A read stays in this browser until the desk has taken it, and is sent again on each load until then.
// A send that hangs is given up after ten seconds, so it cannot block the next try or hold a connection.
function sendReads(marks) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 10000);
  return api('/api/reads', { marks }, stop.signal)
    .then(() => marks.forEach(dropRead), () => { /* tried again next load */ })
    .finally(() => clearTimeout(timer));
}
// The reply each open pane drew in its answer block, by card key, recorded as the pane is drawn and cleared only
// when the card is left. Only a reply that was drawn is ever marked read: a reply the list knows and the pane
// has not shown stays unread.
const drawn = new Map();
function shownMark(it) {
  if (it.type !== 'card') return it.mark;
  const id = drawn.get(it.key);
  return id ? it.key + ':' + id : null;
}
// Every read the page makes goes through here: only real marks, kept in this browser until the desk takes them,
// and sent at most 500 at a time, as the desk takes them. Returns how many were marked.
function markRead(marks) {
  const real = marks.filter(realMark);
  for (const m of real) { seen.add(m); holdRead(m); }
  for (let i = 0; i < real.length; i += 500) sendReads(real.slice(i, i + 500));
  return real.length;
}
const markSeen = (it) => {
  if (!it || !it.unread) return;
  const mark = shownMark(it);
  if (mark) markRead([mark]);
};
let syncing = false;
function syncReads(onDesk) {
  for (const m of onDesk) { if (realMark(m)) seen.add(m); dropRead(m); }
  const pending = pendingReads().slice(0, 500);
  if (syncing || !pending.length) return;
  syncing = true;
  sendReads(pending).finally(() => { syncing = false; });
}
// A card counts as read when the owner leaves it, not when it opens, so the row being read stays
// in New answers until they move on. Keep unread lets them leave one without marking it.
function leave() {
  const was = state.sel;
  if (!was) return;
  if (!state.keep.delete(was)) markSeen(findItem(was));
  drawn.delete(was);
}
function deselect() { leave(); state.sel = null; closeCardMenu(); }
function select(key, opts) {
  if (state.sel !== key) { leave(); state.earlier = new Set(); closeCardMenu(); }
  state.sel = key;
  state.armed = null;
  state.showKeys = false;
  state.showPlaces = false;
  const it = findItem(key);
  if (it && it.type === 'card') loadThread(it.card.id);
  // Keyboard focus follows the selection, so only one row is ever ringed.
  const onRow = document.activeElement instanceof HTMLElement && document.activeElement.closest('#fd-view') && document.activeElement.dataset.sel;
  drawAll();
  if (onRow && onRow !== key) { const row = document.querySelector('#fd-view [data-sel="' + CSS.escape(key) + '"]'); if (row) row.focus({ preventScroll: true }); }
  if (opts && opts.focus) focusDraft('detail');
  if (opts && opts.scroll) { const el = document.querySelector('#fd-view [data-sel="' + CSS.escape(key) + '"]'); if (el) el.scrollIntoView({ block: 'nearest' }); }
}
const findItem = (key) => buildItems().find((it) => it.key === key) || null;
// Done is how the owner works through what needs them, so it moves straight on to the
// next card that does, the one below first.
function nextNeeding(it) {
  const waiting = new Set(buildItems().filter((x) => needsYou(x) && x.key !== it.key && !state.keep.has(x.key)).map((x) => x.key));
  const at = state.order.indexOf(it.key);
  return state.order.slice(at + 1).find((k) => waiting.has(k)) || state.order.slice(0, Math.max(0, at)).reverse().find((k) => waiting.has(k)) || null;
}
// Keep unread leaves the card new and moves on to the next one that needs the owner.
function keepUnread(it) {
  if (!it || !it.unread) return;
  const next = nextNeeding(it);
  state.keep.add(it.key);
  if (next) select(next); else { deselect(); drawAll(); }
}
// The open pane draws a card from its last thread read, even when a newer list has come in; until a read with messages
// arrives it draws what the row knows, as does any card not open.
const paneDraws = (it) => state.sel === it.key && state.threadVersions[it.card.id] !== undefined && (state.threads[it.card.id] || []).some((e) => e.kind !== 'notice');
// The reply this page showed the owner for a card: the one the open pane drew, else the one its row shows, else none.
const shownReply = (it) => paneDraws(it) ? drawn.get(it.key) || null : (it.reply && it.reply.msgId) || null;
// The newest reply on the card in what the screen draws from: the pane's thread read, else the row's answer.
const newestReply = (it) => paneDraws(it) ? ((state.threads[it.card.id] || []).findLast((e) => e.kind === 'reply' && e.msgId) || {}).msgId || null : (it.reply && it.reply.msgId) || null;
// Every version of a card the page holds: one from each list read that carries the card, and the thread read while the
// card is open in the pane. The reads land at different moments, so they can disagree; when they do, no one version
// describes the screen.
function heldVersions(it) {
  const id = it.card.id;
  const d = state.data;
  const out = [];
  if (d) {
    const copies = [...d.cards, ...d.closed, ...(d.waiting.unsorted || []), ...d.waiting.replies.map((r) => r.card), ...(d.recent || []).map((r) => r.card)];
    for (const c of copies) if (c && c.id === id && c.version !== undefined) out.push(c.version);
  }
  if (state.sel === it.key && state.threadVersions[id] !== undefined) out.push(state.threadVersions[id]);
  return out;
}
// The version of the card as the owner's screen drew it: the pane's thread read, else the row's.
const drawnVersion = (it) => paneDraws(it) ? state.threadVersions[it.card.id] : it.version;
// A close or a move names a version only when every read of the card the page holds says the same one; a thread read
// newer than the list (or the other way round) means the screen is not showing one card, so nothing acts on it.
const readsAgree = (it, version) => heldVersions(it).every((v) => v === version);
// Every close the page sends goes through here and names the version of the card as drawn, once every read of the
// card agrees on it. The desk refuses when the card has changed since (a reply, a follow-up, a move: anything) or a
// message on it is still going out, so nothing closes over what the owner has not seen. Close all passes the version
// it was armed on.
async function closeCard(it, version = drawnVersion(it)) {
  const shown = shownReply(it);
  const changed = () => Object.assign(new Error('the card changed'), { status: 409, code: 'changed', shown });
  // An answered card whose answer this page never drew has no version to name: the list that said it is answered is
  // ahead of what was drawn. A card whose newest reply is not the one drawn is the same. Each is refused here as the
  // desk would refuse a card that changed.
  if (it.stage === 'answered' && !shown) throw changed();
  // A close goes only when every read of the card agrees with the version it names; otherwise the card is read again.
  // A card a read shows closed already has nothing left to close over, and the desk closes it again.
  const closedNow = state.data && state.data.closed.some((c) => c.id === it.card.id);
  if (!closedNow && !readsAgree(it, version)) throw changed();
  const newest = newestReply(it);
  if (newest && shown !== newest) throw changed();
  try { return await api('/api/cards/' + it.card.id + '/close', { version }); } catch (e) { e.shown = shown; throw e; }
}
// Why the desk kept a card open, in the toast's words. A card that changed has just been read again, so the toast
// says what changed: the card back with its agent, an answer or a newer reply, or only that it changed.
function notClosedWhy(it, e, fresh) {
  if (e.code === 'sending') return 'A message is still going out.';
  if (e.code !== 'changed') return e.message.replace(/\.?$/, '.');
  if (fresh && fresh.card && it.stage === 'answered' && fresh.card.state !== 'answered') return refWord(it.card) + ' is back with ' + (target(fresh.card) || 'its agent') + '.';
  const newest = fresh ? [...fresh.thread].reverse().find((x) => x.kind === 'reply') : null;
  if (newest && newest.msgId !== e.shown) return e.shown ? 'A newer reply came in.' : 'An answer came in.';
  return refWord(it.card) + ' changed.';
}
// A refused close leaves the card open and reads it again, so the owner sees what came in before closing again.
async function refused(it, e, word) {
  if (e.code === 'reload') { askReload(word); return; }
  const fresh = e.code === 'changed' || e.code === 'sending' ? await loadThread(it.card.id) : null;
  flash(word + ' ' + notClosedWhy(it, e, fresh), true);
}
function done(it) {
  const next = nextNeeding(it);
  return act(async () => {
    try {
      await closeCard(it);
    } catch (e) {
      if (e.status !== 409) throw e;
      await refused(it, e, 'Not closed.');
      return;
    }
    fly('land');
    if (state.sel !== it.key) return;
    // Keyboard focus follows the selection, so only one row is ever ringed.
    const onRow = document.activeElement instanceof HTMLElement && document.activeElement.classList.contains('fd-row');
    if (next) select(next); else { deselect(); drawAll(); }
    if (next && onRow) { const row = document.querySelector('.fd-row[data-sel="' + next + '"]'); if (row) row.focus({ preventScroll: true }); }
  });
}
const sendDraft = (it) => act(async () => api('/api/cards/' + it.card.id + '/send', await signCard(it.card)));
// Now or Backlog for a card already on the desk. A card no agent holds (a draft, one held or one not yet routed) can be
// parked; a parked card is sent to leave the backlog, signed as it goes. A card an agent has cannot move.
const canPark = (it) => it.type === 'card' && !it.card.backlog && ['draft', 'captured', 'held'].includes(it.card.state);
const canRelease = (it) => it.type === 'card' && !!it.card.backlog && it.card.state === 'draft';
const canMoveWhen = (it) => canPark(it) || canRelease(it);
const parkCard = (it) => act(async () => { await api('/api/cards/' + it.card.id + '/backlog', {}); flash(refWord(it.card) + ' is in Backlog.'); });
const releaseCard = (it) => act(async () => { await api('/api/cards/' + it.card.id + '/send', await signCard(it.card)); flash('Sent ' + refWord(it.card) + '.'); });
const toggleWhen = (it) => { if (canPark(it)) parkCard(it); else if (canRelease(it)) releaseCard(it); };
const assign = (it, project) => act(async () => api('/api/cards/' + it.card.id + '/assign', { project, ...(await signCard(it.card, { project })) }));
function withdraw(it) {
  if (state.armed !== it.key) { state.armed = it.key; drawAll(); setTimeout(() => { if (state.armed === it.key) { state.armed = null; drawAll(); } }, 4000); return; }
  state.armed = null;
  // Arming takes seconds, and an answer can land in them: the desk then refuses, and the card shows the answer.
  act(async () => {
    try { await closeCard(it); draftDrop('edit', it.card.id); } catch (e) { if (e.status !== 409) throw e; await refused(it, e, 'Not withdrawn.'); }
  });
}
async function loadThread(id) {
  try {
    const r = await api('/api/cards/' + id);
    const extras = { links: r.links || [], mentionedBy: r.mentionedBy || [], files: r.files || {} };
    // Each poll reads the open card's thread again; the pane is redrawn only when it changed.
    const same = JSON.stringify([state.threads[id], state.extras[id]]) === JSON.stringify([r.thread, extras]);
    state.threads[id] = r.thread;
    state.threadVersions[id] = r.card ? r.card.version : undefined;
    state.extras[id] = extras;
    if (state.sel === 'card:' + id && !same) paint();
    return r;
  } catch (e) { return null; /* shown on the next refresh */ }
}

// writing with structure: markdown, card numbers, files

const refWord = (card) => 'FD-' + card.ref;
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Row text stays one plain line: a file shows as its name, and the marks are left out.
const plain = (text) => text.replace(/!?\[([^\]]*)\]\(fd-file:[0-9a-f]{64}\)/g, '[$1]').replace(/^\|[\s:|-]+\|\s*$/gm, '').replace(/^(#{1,3}|>|[-*])\s+/gm, '').replace(/[*`]{1,3}/g, '').replace(/\s*\|\s*/g, ' ').replace(/\s*\n\s*/g, ' ').trim();
function inline(s) {
  // Code spans are lifted out first so nothing inside them is read as markup.
  const held = [];
  let t = esc(s).replace(/`([^`\n]+)`/g, (_, c) => { held.push('<code>' + c + '</code>'); return '\u0000' + (held.length - 1) + '\u0000'; });
  t = t.replace(/!\[([^\]]*)\]\(fd-file:([0-9a-f]{64})\)/g, '<a class="fd-md-img" href="/api/files/$2" target="_blank" rel="noopener"><img src="/api/files/$2" alt="$1" loading="lazy"></a>')
    .replace(/\[([^\]]+)\]\(fd-file:([0-9a-f]{64})\)/g, '<a class="fd-md-file" href="/api/files/$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<em>$2</em>')
    .replace(/\bFD-(\d{1,9})\b/g, '<a class="fd-md-ref" href="#FD-$1" data-ref="$1">FD-$1</a>');
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => held[Number(i)]);
}
// A small, strict markdown reader. Everything is escaped first, and only the tags written here can come out.
function mdHtml(text) {
  const out = [];
  const lines = text.replace(/\r/g, '').split('\n');
  let i = 0;
  const para = [];
  const flush = () => { if (para.length) { out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para.length = 0; } };
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flush();
      const code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      i++;
      // Each code block gets a Copy button that takes just the code. It sits beside the block, not inside it,
      // so it stays put when long code scrolls sideways.
      out.push('<div class="fd-code"><button type="button" class="fd-copy" aria-label="Copy this code" data-tip="Copy this code"><svg class="kit-i" aria-hidden="true"><use href="#kit-i-copy"></use></svg>Copy</button><pre><code>' + esc(code.join('\n')) + '</code></pre></div>');
      continue;
    }
    const head = /^(#{1,3})\s+(.*)$/.exec(line);
    if (head) { flush(); out.push('<h' + (head[1].length + 2) + '>' + inline(head[2]) + '</h' + (head[1].length + 2) + '>'); i++; continue; }
    if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      flush();
      const ordered = /^\s*\d/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i])) items.push('<li>' + inline(lines[i++].replace(/^\s*([-*]|\d+[.)])\s+/, '')) + '</li>');
      out.push((ordered ? '<ol>' : '<ul>') + items.join('') + (ordered ? '</ol>' : '</ul>'));
      continue;
    }
    if (/^>\s?/.test(line)) {
      flush();
      const quoted = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) quoted.push(inline(lines[i++].replace(/^>\s?/, '')));
      out.push('<blockquote>' + quoted.join('<br>') + '</blockquote>');
      continue;
    }
    if (/^\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      flush();
      const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      const headRow = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push('<div class="fd-md-table"><table><thead><tr>' + headRow.map((c) => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>' + rows.map((r) => '<tr>' + r.map((c) => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>');
      continue;
    }
    if (line.trim() === '') { flush(); i++; continue; }
    para.push(line);
    i++;
  }
  flush();
  return out.join('');
}
const md = (text) => html`<div class="fd-md" dangerouslySetInnerHTML=${{ __html: mdHtml(text) }}></div>`;
// A code block's Copy button, wherever markdown was drawn.
document.addEventListener('click', (e) => {
  const b = e.target instanceof Element ? e.target.closest('.fd-copy') : null;
  if (!b) return;
  const code = b.parentElement.querySelector('code');
  (navigator.clipboard ? navigator.clipboard.writeText(code.textContent) : Promise.reject()).then(() => flash('Copied the code.'), () => flash('The code could not be copied here.', true));
});
const sizeWord = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
function fileList(files) {
  if (!files || !files.length) return null;
  return html`<div class="fd-files">${files.map((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type)
    ? html`<a class="fd-file is-image" href=${'/api/files/' + f.sha} target="_blank" rel="noopener" data-tip=${f.name}><img src=${'/api/files/' + f.sha} alt=${f.name} loading="lazy"/></a>`
    : html`<a class="fd-file" href=${'/api/files/' + f.sha} target="_blank" rel="noopener">${icon('save')}<span class="fd-file-name">${f.name}</span><span class="fd-file-size">${sizeWord(f.size)}</span></a>`)}</div>`;
}
async function uploadFile(file) {
  const r = await fetch('/api/files', { method: 'POST', headers: { 'x-frontdesk': '1', 'content-type': file.type || 'application/octet-stream', 'x-filename': encodeURIComponent(file.name || 'pasted'), ...(pageBuild ? { 'x-fd-build': pageBuild } : {}) }, body: file });
  const j = await r.json();
  if (!r.ok) {
    // A stale page is stopped before it stores a file, and asked to reload, as for any other write.
    if (r.status === 409 && j.error && j.error.code === 'reload') askReload('Not attached.', 'try again');
    throw new Error((j.error && j.error.message) || 'The file was refused.');
  }
  return j.markdown;
}
function insertAt(area, text) {
  const a = area.selectionStart, b = area.selectionEnd;
  const lead = a > 0 && !/\s$/.test(area.value.slice(0, a)) ? ' ' : '';
  area.setRangeText(lead + text + ' ', a, b, 'end');
  area.dispatchEvent(new Event('input', { bubbles: true }));
}
async function addFiles(area, files) {
  for (const f of files) {
    try { insertAt(area, await uploadFile(f)); } catch (e) { flash('Not attached. ' + e.message, true); }
  }
  area.focus();
}
function copyRef(card) {
  const word = refWord(card);
  (navigator.clipboard ? navigator.clipboard.writeText(word) : Promise.reject()).then(() => flash('Copied ' + word + '.'), () => flash(word + ' could not be copied here.', true));
}
// The chip stays small to read; on a touch screen its button grows around it to a thumb's size.
function openRef(n) {
  const d = state.data;
  const card = d && [...d.cards, ...d.closed].find((c) => c.ref === n);
  if (!card) { flash('FD-' + n + ' is not on this desk.', true); return; }
  if (card.state === 'closed' || card.state === 'expired') state.showDone = true;
  state.filter = null;
  select('card:' + card.id, { scroll: true });
}

// the capture box

// Unsent words are kept with the kind they are being written as, and only that kind comes back with them.
function saveScratch(text) { store('fd-scratch', text.trim() ? { text, kind: state.verb } : ''); }
function setVerb(verb, focus) { state.verb = verb; if ($('fd-text') && $('fd-text').value.trim()) saveScratch($('fd-text').value); drawCapture(); if (focus) $('fd-text').focus(); }
function setPlace(place) { state.place = place; store('fd-place', place); drawCapture(); }

// Typing a mark first picks the kind, and @name aims the card, so neither needs the mouse.
function readMarks() {
  const box = $('fd-text');
  let v = box.value;
  const kind = KINDS.find((k) => k.mark && v.startsWith(k.mark + ' '));
  if (kind) { v = v.slice(2); setVerb(kind.verb, false); }
  const at = v.match(/^@([A-Za-z0-9._-]+)\s/);
  if (at) {
    const want = at[1].toLowerCase();
    const projects = (state.data && state.data.projects) || [];
    const proj = projects.find((p) => p.slug.toLowerCase().startsWith(want));
    const sess = projects.flatMap((p) => p.live.map((s) => ({ project: p.path, session: s.alias }))).find((s) => s.session.toLowerCase().startsWith(want));
    if (proj || sess) { setPlace(proj ? { project: proj.path, session: null } : sess); v = v.slice(at[0].length); }
  }
  if (v !== box.value) box.value = v;
  saveScratch(box.value);
}
// A line of three or more dashes splits what you wrote into separate cards.
// Each piece may start with its own kind mark and @place; one without them takes the box's.
function pieces(text) {
  const projects = (state.data && state.data.projects) || [];
  return text.split(/^[ \t]*-{3,}[ \t]*$/m).map((s) => s.trim()).filter(Boolean).map((s) => {
    let verb = state.verb;
    let place = state.place;
    const kind = KINDS.find((k) => k.mark && s.startsWith(k.mark + ' '));
    if (kind) { verb = kind.verb; s = s.slice(2).trimStart(); }
    const at = s.match(/^@([A-Za-z0-9._-]+)\s/);
    if (at) {
      const want = at[1].toLowerCase();
      const proj = projects.find((p) => p.slug.toLowerCase().startsWith(want));
      const sess = projects.flatMap((p) => p.live.map((x) => ({ project: p.path, session: x.alias }))).find((x) => x.session.toLowerCase().startsWith(want));
      if (proj || sess) { place = proj ? { project: proj.path, session: null } : sess; s = s.slice(at[0].length).trim(); }
    }
    return { verb, place, text: s };
  }).filter((p) => p.text);
}
let sending = false;
// `how` is send (to an agent now), backlog (kept until the owner sends it) or draft (saved for later editing).
const sendHow = () => state.when === 'backlog' ? 'backlog' : 'send';
async function submit(how) {
  const box = $('fd-text');
  const text = box.value.trim();
  if (!text || sending) return;
  sending = true;
  drawCapture();
  // The lane is read once, so a change made while the first card is on its way does not split the batch.
  const lane = laneNow();
  const all = pieces(text);
  const went = how === 'draft' ? 'saved' : how === 'backlog' ? 'added' : 'sent';
  if (all.length > 1) {
    // Several cards go one at a time; whatever did not go stays in the box to try again.
    let done = 0;
    try {
      for (const p of all) {
        await newCard({ verb: p.verb, text: p.text, project: p.place ? p.place.project : null, session: p.place ? p.place.session : null, lane }, how);
        done += 1;
      }
      box.value = '';
      flash(all.length + (how === 'draft' ? ' cards saved as drafts.' : how === 'backlog' ? ' cards added to Backlog.' : ' cards sent.'));
      if (how === 'send') fly('go');
    } catch (e) {
      box.value = all.slice(done).map((p) => p.text).join('\n\n---\n\n');
      // A desk newer than this page refuses with `reload`; with some gone, the toast counts what went and what is still in the box.
      if (e.code === 'reload') { if (done) askReload(done + ' of ' + all.length + ' ' + went + '. ' + (all.length - done) + ' still in the box.', (how === 'draft' ? 'save' : how === 'backlog' ? 'add' : 'send') + ' the rest'); }
      else flash((done ? done + ' of ' + all.length + ' ' + went + '. The rest are still in the box. ' : 'Not sent. ') + e.message, true);
    }
    saveScratch(box.value);
    refresh();
    sending = false;
    drawCapture();
    return;
  }
  try {
    const r = await newCard({ verb: state.verb, text, project: state.place ? state.place.project : null, session: state.place ? state.place.session : null, lane }, how);
    box.value = '';
    saveScratch('');
    const word = kindOf(state.verb).word;
    flash(how === 'draft' ? word + ' saved as a draft.' : how === 'backlog' ? word + ' added to Backlog.' : r.card.state === 'routed' ? word + ' sent to ' + target(r.card) + '.' : word + ' saved' + (whereabouts(r.card) ? ': ' + whereabouts(r.card).toLowerCase() : '') + '.');
    if (how === 'send') fly('go');
    refresh();
  } catch (e) {
    flash('Not sent. ' + e.message, true);
  }
  sending = false;
  drawCapture();
  box.focus();
}

// Typing FD- in the capture box offers the cards it could mean; Enter or Tab writes the number in.
const suggest = { picks: [], at: 0, asked: false };
const numberBeforeCaret = (ta) => /(^|[\s(])FD-(\d*)$/i.exec(ta.value.slice(0, ta.selectionStart));
function findSuggestions() {
  const m = numberBeforeCaret($('fd-text'));
  suggest.picks = m ? buildItems().filter((it) => it.type === 'card' && String(it.card.ref).startsWith(m[2])).sort((a, b) => b.card.ref - a.card.ref).slice(0, 6) : [];
  suggest.at = Math.min(suggest.at, Math.max(0, suggest.picks.length - 1));
  suggest.asked = true;
  drawCapture();
}
function pickSuggest(i) {
  const it = suggest.picks[i];
  const ta = $('fd-text');
  if (!it) return;
  const head = ta.value.slice(0, ta.selectionStart).replace(/FD-\d*$/i, refWord(it.card) + ' ');
  // Picking in the middle of a number replaces the whole number, not just the part before the caret.
  ta.value = head + ta.value.slice(ta.selectionStart).replace(/^\d+\s?/, '');
  ta.setSelectionRange(head.length, head.length);
  suggest.at = 0;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}
const hideSuggest = () => { suggest.picks = []; suggest.asked = true; drawCapture(); };

// The lanes the desk offers, from its own answer, or the usual three before it has said.
const lanesNow = () => (state.data && (state.data.health.lanes || state.data.lanes)) || LANES;
// The owner's default lane, from settings, or the desk's own default.
function defaultLane() { const l = lanesNow(); const want = stored('fd-lane', null); return l.list.includes(want) ? want : l.fallback; }
function laneNow() { return lanesNow().list.includes(state.lane) ? state.lane : defaultLane(); }

// The two-way Now or Backlog choice, in the writing box and on an open card.
function whenControl(value, onPick, o) {
  return html`<div class="fd-when" id=${o.id || null} role="radiogroup" aria-label=${o.label}>${WHENS.map((w) => html`<button type="button" role="radio" class="fd-when-opt" aria-checked=${String(w.id === value)} data-when=${w.id} data-tip=${w.help} disabled=${o.disabled} onClick=${() => onPick(w.id)}>${icon(w.icon)}<span>${w.word}</span></button>`)}</div>`;
}
function setWhen(id) {
  state.when = id;
  store('fd-when', id);
  drawCapture();
  const text = $('fd-text');
  if (text) text.focus();
}

// The writing bar. In Jet age it is one card: the words across its full width, and under them one row of controls
// (kind, place, Now or Backlog, the quiet model and agent on the left; attach, preview, save and Send on the right).
// Writing grows the words upward and moves nothing else. The words are the one element in the grid area "text",
// so a richer editor can take its place without touching the row.
function Capture() {
  const area = useRef(null);
  const writer = useWriter(area);
  useLayoutEffect(() => { area.current.value = scratch().text; }, []);
  const value = area.current ? area.current.value : scratch().text;
  const blank = value.trim() === '';
  const n = blank ? 0 : pieces(value).length;
  const typed = () => { readMarks(); writer.onInput(); findSuggestions(); };
  const keys = (e) => {
    const ta = e.currentTarget;
    if (suggest.picks.length && !e.metaKey && !e.ctrlKey) {
      if (!numberBeforeCaret(ta)) hideSuggest();
      else {
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step) { e.preventDefault(); suggest.at = (suggest.at + step + suggest.picks.length) % suggest.picks.length; findSuggestions(); }
        else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); pickSuggest(suggest.at); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideSuggest(); }
      }
    }
    if (e.repeat) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submit(sendHow()); }
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); submit('draft'); }
  };
  // The caret can leave a number without typing (a click, Home, the arrows); the list follows it.
  const moved = (e) => { if (['Home', 'End', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(e.key)) findSuggestions(); };
  const choosePlace = (e) => placePicker(e.currentTarget, { title: 'Place for this card', unsorted: true, current: state.place ? state.place.project : null, onPick: (pl) => { setPlace(pl); $('fd-text').focus(); } });
  const projects = (state.data && state.data.projects) || [];
  const here = state.place ? projects.find((p) => p.path === state.place.project) : null;
  // The agent menu lists who is live in the chosen place, or everyone live when no place is chosen.
  const agents = here ? here.live.map((s) => ({ ...s, project: here.path })) : projects.flatMap((p) => p.live.map((s) => ({ ...s, project: p.path })));
  const chooseLane = (e) => openMenu(e.currentTarget, { label: 'Lane for this card', items: lanesNow().list.map((l) => ({ id: l, label: l, glyph: 'cpu', checked: l === laneNow(), hint: l === defaultLane() ? 'default' : null, pick: () => { state.lane = l; drawCapture(); $('fd-text').focus(); } })) });
  const chooseAgent = (e) => openMenu(e.currentTarget, { label: 'Agent for this card', items: [
    { id: 'any', label: 'Any agent', glyph: 'user', checked: !(state.place && state.place.session), pick: () => { if (state.place) setPlace({ ...state.place, session: null }); $('fd-text').focus(); } },
    ...agents.map((s) => ({ id: s.alias, label: s.alias, lead: face(s.alias), hint: here ? (s.status === 'live' ? 'working' : s.status) : baseName(s.project), checked: !!(state.place && state.place.session === s.alias), pick: () => { setPlace({ project: s.project, session: s.alias }); $('fd-text').focus(); } })),
  ] });
  // Looking at another place never moves the box; a dashed chip offers it in one press.
  const looking = state.filter && state.filter !== 'unsorted' && (!state.place || state.place.project !== state.filter) ? state.filter : null;
  const lookingName = looking ? (projects.find((p) => p.path === looking) || { slug: baseName(looking) }).slug : '';
  const session = state.place && state.place.session;
  const backlog = state.when === 'backlog';
  // Jet age folds the five kinds into one button that opens them; the other themes keep the row of five.
  const kind = kindOf(state.verb);
  const chooseKind = (e) => openMenu(e.currentTarget, { label: 'Kind of card', items: KINDS.map((k) => ({ id: k.verb, label: k.word, glyph: k.icon, hint: k.mark, checked: k.verb === state.verb, pick: () => setVerb(k.verb, true) })) });
  return [
    html`<div class="fd-capture-top">
      ${jetLook()
        ? html`<button type="button" class="kit-btn fd-chip-btn fd-kindbtn" id="fd-kind" aria-haspopup="menu" aria-expanded="false" aria-label=${'Kind: ' + kind.word} data-tip=${'Kind of card: ' + kind.help} data-tip-start="" onClick=${chooseKind}>${icon(kind.icon)}<span class="fd-chip-name">${kind.word}</span>${icon('chevron', 'fd-chev')}</button>`
        : html`<div class="fd-kinds" role="radiogroup" aria-label="Kind of card" id="fd-kinds">${KINDS.map((k) => html`<button type="button" role="radio" class="kit-btn fd-kind" aria-checked=${String(k.verb === state.verb)} aria-label=${k.word} data-tip=${k.word + (k.mark ? ' (' + k.mark + ')' : '') + ': ' + k.help} data-tip-start="" onClick=${() => setVerb(k.verb, true)}>${icon(k.icon)}<span class="fd-kind-word">${k.word}</span></button>`)}</div>`}
      <div class="fd-chiprow">
      <button type="button" class="kit-btn fd-chip-btn" id="fd-lane" aria-haspopup="menu" aria-expanded="false" aria-label=${'Lane: ' + laneNow()} data-tip="Lane: the model this card asks for" onClick=${chooseLane}>${icon('cpu')}<span>${laneNow()}</span>${icon('chevron', 'fd-chev')}</button>
      <button type="button" class="kit-btn fd-chip-btn" id="fd-agent" aria-haspopup="menu" aria-expanded="false" aria-label=${'Agent: ' + (session || 'any agent')} data-tip="Agent: who takes this card" onClick=${chooseAgent}>${session ? face(session) : icon('user')}<span class="fd-chip-name fd-fade-x">${session || 'Any agent'}</span>${icon('chevron', 'fd-chev')}</button>
      <button type="button" class="kit-btn fd-place fd-chip-btn" id="fd-place" aria-haspopup="dialog" aria-expanded="false" onClick=${choosePlace}><span id="fd-place-tile">${tile(state.place ? state.place.project : null, 'is-small')}</span><span id="fd-place-name" class="fd-chip-name fd-fade-x">${state.place ? baseName(state.place.project) : 'Unsorted'}</span>${icon('chevron', 'fd-chev')}</button>
      ${looking ? html`<button type="button" class="kit-btn fd-usechip" id="fd-use" data-tip=${'Send the next card to ' + lookingName} onClick=${() => { setPlace({ project: looking, session: null }); $('fd-text').focus(); }}>${tile(looking, 'is-small')}<span class="fd-chip-name fd-fade-x">${'Use ' + lookingName}</span></button>` : null}
      ${whenControl(state.when, setWhen, { id: 'fd-when', label: 'When this card is worked on' })}
      </div>
    </div>`,
    // The empty box says what kind of card it will be and where it will go.
    html`<${Words} box=${area} id="fd-text" data-keeps="scratch" aria-label="Card text" placeholder=${'Write a ' + kindOf(state.verb).word.toLowerCase() + (state.place ? ' for ' + placeName(state.place) : ', to sort later')} aria-expanded=${suggest.asked ? String(!!suggest.picks.length) : null} onInput=${typed} onKeyDown=${keys} onKeyUp=${moved} onClick=${findSuggestions} onBlur=${hideSuggest} ...${writer.boxProps}/>`,
    html`<div id="fd-suggest" class="fd-suggest" role="listbox" aria-label="Cards with that number" hidden=${!suggest.picks.length}>${suggest.picks.map((it, i) => html`<div role="option" class="fd-suggest-opt" aria-selected=${String(i === suggest.at)} onPointerDown=${(e) => { e.preventDefault(); pickSuggest(i); }}><span class="fd-ref">${refWord(it.card)}</span><span class="fd-suggest-text">${plain(it.text)}</span></div>`)}</div>`,
    writer.preview,
    html`<div class="fd-capture-foot">
      <div class="fd-aux">
        ${writer.tools}
        <button type="button" class="kit-btn kit-icon-only fd-tool" id="fd-draft" aria-label="Save draft" data-tip="Save as a draft (⌘S)" disabled=${blank || sending} onClick=${() => submit('draft')}>${icon('save')}</button>
      </div>
      <button type="button" class=${'kit-btn fd-send' + (backlog ? ' is-backlog' : '') + (n > 1 ? ' is-many' : '')} id="fd-send" data-tip=${backlog ? 'Add to Backlog' : null} aria-label=${backlog ? (n > 1 ? 'Add ' + n + ' to Backlog' : 'Add to Backlog') : n > 1 ? 'Send ' + n + ' cards' : 'Send'} disabled=${blank || sending} onClick=${() => submit(sendHow())}>${icon(backlog ? 'hangar' : 'send')}<span id="fd-send-word">${backlog ? (n > 1 ? 'Add ' + n + ' to Backlog' : 'Add to Backlog') : n > 1 ? 'Send ' + n + ' cards' : 'Send'}</span>${n > 1 ? html`<span class="fd-send-n" aria-hidden="true">${String(n)}</span>` : null}${kbd('⌘↵')}</button>
    </div>`,
  ];
}
const drawCapture = () => { render(html`<${Capture}/>`, document.querySelector('.fd-capture')); syncCapture(); markClipped(document.querySelector('.fd-capture')); };
// Writing opens the box to its own line; the box carries its place's colour.
function syncCapture() {
  const box = document.querySelector('.fd-capture');
  const text = $('fd-text');
  box.classList.toggle('is-writing', !!(text && text.value.trim()));
  // On a phone the controls show while writing; a menu or picker opened from them keeps them there.
  const anchor = (menu.opts && menu.anchor) || (picker.opts && picker.anchor);
  box.classList.toggle('is-held', !!(anchor && box.contains(anchor)));
  box.style.setProperty('--h', state.place ? hueOf(state.place.project) : 250);
  // The toast stands above the bar, wherever the bar's height has got to.
  if (!syncCapture.watching && window.ResizeObserver) { syncCapture.watching = true; new ResizeObserver(barHeight).observe(box); }
  barHeight();
}
function barHeight() {
  const box = document.querySelector('.fd-capture');
  document.documentElement.style.setProperty('--bar-h', (box && box.getClientRects().length ? Math.round(box.getBoundingClientRect().height) : 0) + 'px');
}

// One small menu for every short choice that is not a place: the lane, the agent, an open card's More.
const menu = { opts: null, anchor: null };
let menuEl = null;
function openMenu(anchor, opts) {
  if (menu.opts && menu.anchor === anchor) { closeMenu(); return; }
  closeMenu(false);
  closePicker();
  menu.opts = opts;
  menu.anchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  drawFloat();
  placeMenu();
  const items = [...menuEl.querySelectorAll('[role^="menuitem"]')];
  (items.find((b) => b.getAttribute('aria-checked') === 'true') || items[0]).focus();
}
function closeMenu(back = true) {
  if (!menu.opts) return;
  const a = menu.anchor;
  menu.opts = null;
  menu.anchor = null;
  if (a) a.setAttribute('aria-expanded', 'false');
  drawFloat();
  if (back && a && document.contains(a)) a.focus({ preventScroll: true });
}
function placeMenu() {
  if (!menu.opts) return;
  const r = menu.anchor.getBoundingClientRect();
  menuEl.style.minWidth = Math.max(menu.opts.min || 180, Math.round(r.width)) + 'px';
  const w = menuEl.offsetWidth;
  // A menu opened from a button at the right edge lines up with that button's right edge.
  menuEl.style.left = Math.max(8, Math.min(menu.opts.end ? r.right - w : r.left, innerWidth - w - 8)) + 'px';
  const h = menuEl.offsetHeight;
  menuEl.style.top = (r.bottom + 6 + h <= innerHeight - 8 ? r.bottom + 6 : Math.max(8, r.top - 6 - h)) + 'px';
}
function Menu() {
  const o = menu.opts;
  const keys = (e) => {
    const items = [...e.currentTarget.querySelectorAll('[role^="menuitem"]')];
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) { e.preventDefault(); items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
    else if (e.key === 'Tab') closeMenu(false);
  };
  return html`<div ref=${(el) => { menuEl = el; }} class=${'fd-menu' + (o && o.cls ? ' ' + o.cls : '')} role="menu" aria-label=${o ? o.label : 'Menu'} hidden=${!o} onKeyDown=${keys}>
    ${o ? o.items.map((it) => html`<button type="button" role=${it.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked=${it.checked === undefined ? null : String(!!it.checked)} class="fd-menu-item" data-pick=${it.id} data-act=${it.act || null} onClick=${() => { closeMenu(false); it.pick(); }}>${it.lead || icon(it.glyph)}<span class="fd-menu-word">${it.label}</span>${it.hint ? html`<span class="fd-menu-hint">${it.hint}</span>` : null}${it.checked === undefined ? null : icon('check', 'fd-check')}</button>`) : null}
  </div>`;
}
document.addEventListener('pointerdown', (e) => { if (menu.opts && e.target instanceof Element && !e.target.closest('.fd-menu') && !(menu.anchor && menu.anchor.contains(e.target))) closeMenu(false); });
window.addEventListener('resize', () => { if (menu.opts) placeMenu(); });

// One floating place picker for every place choice: the capture box, Move, Copy and Merge.
// Typing filters; text that matches no place offers to add it; the pencil renames in place.
const picker = { opts: null, anchor: null, at: 0, on: null, renaming: null, query: '', title: null };
let pickerEl = null;
let pickerInput = null;
function pickerRows() {
  const q = picker.query.trim();
  const low = q.toLowerCase();
  const ordered = railOrder();
  // The picker lists places in the rail's order, busiest first.
  const places = [...ordered.busy, ...ordered.quiet].filter((p) => !(picker.opts.exclude || []).includes(p.path) && (!low || p.slug.toLowerCase().includes(low) || p.path.toLowerCase().includes(low)));
  const rows = [];
  if (picker.opts.unsorted && !low) rows.push({ kind: 'unsorted' });
  for (const p of places) rows.push({ kind: 'place', p });
  const exact = ((state.data && state.data.projects) || []).some((p) => p.slug.toLowerCase() === low || p.path === q);
  if (q && !exact) rows.push({ kind: 'add', path: /^(\/|~\/)/.test(q) ? q : '~/Code/' + q.replace(/\s+/g, '-') });
  return rows;
}
// The highlight is remembered by the place it is on, so a poll that reorders the list cannot move it to another place.
const rowKey = (r) => r.kind === 'place' ? r.p.path : r.kind;
function highlight(i) {
  const rows = pickerRows();
  picker.at = Math.max(0, Math.min(i, rows.length - 1));
  picker.on = rows[picker.at] ? rowKey(rows[picker.at]) : null;
}
// Redraws the picker after one of its own moves, keeping the chosen row in sight.
function drawPicker() {
  drawFloat();
  if (!picker.opts) return;
  markClipped(pickerEl);
  const on = pickerEl.querySelector('.fd-pick-list [aria-selected="true"]');
  if (on) on.scrollIntoView({ block: 'nearest' });
}
// A new name for a place, in the picker and in the place manager alike: typed words are kept under the place until the
// rename is made or the owner gives it up. Words equal to the current name are nothing to keep.
const nameDraft = (p) => { const kept = draftRead('place-name', p.path); return kept && kept !== p.slug ? kept : p.slug; };
const nameTyped = (p) => (e) => draftWrite('place-name', p.path, e.currentTarget.value === p.slug ? '' : e.currentTarget.value);
const renamePlace = (p, name, then) => act(async () => {
  await api('/api/places', { path: p.path, name });
  draftSent('place-name', p.path, name);
  if (then) then();
});
function RenameField({ p }) {
  const field = useRef(null);
  const [saved, setSaved] = useState(() => draftSaved('place-name', p.path));
  useLayoutEffect(() => { field.current.focus(); field.current.select(); }, []);
  const keys = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const name = field.current.value.trim();
      picker.renaming = null;
      if (name && name !== p.slug) renamePlace(p, name).then(() => { if (picker.opts) drawPicker(); });
      else { draftDrop('place-name', p.path); drawPicker(); }
      pickerInput.focus();
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); draftDrop('place-name', p.path); picker.renaming = null; drawPicker(); pickerInput.focus(); }
  };
  return html`<input ref=${field} class="fd-pick-rename" data-keeps="place-name" defaultValue=${nameDraft(p)} aria-label=${'New name for ' + p.slug} onInput=${(e) => setSaved(nameTyped(p)(e))} onKeyDown=${keys}/>${unsavedNote(saved)}`;
}
function Picker() {
  const rows = picker.opts ? pickerRows() : [];
  const kept = picker.on ? rows.findIndex((r) => rowKey(r) === picker.on) : -1;
  // The picker acts only on the place the owner highlighted. If a poll took that place away, the highlight
  // clears, and nothing is chosen until a new pick.
  if (kept >= 0) picker.at = kept;
  else if (picker.on) { picker.on = null; picker.at = -1; }
  picker.at = Math.max(-1, Math.min(picker.at, rows.length - 1));
  const opt = (r, i) => {
    const sel = String(i === picker.at);
    if (r.kind === 'unsorted') return html`<div role="option" class="fd-pick-opt" aria-selected=${sel} data-pick="unsorted" onClick=${() => choose(r)}>${tile(null, 'is-small')}<span class="fd-pick-name">Unsorted</span>${picker.opts.current === null ? icon('check', 'fd-check') : null}</div>`;
    if (r.kind === 'add') return html`<div role="option" class="fd-pick-opt is-add" aria-selected=${sel} data-pick="add" onClick=${() => choose(r)}><span class="fd-tile fd-tile-none is-small" aria-hidden="true">${icon('folder')}</span><span class="fd-pick-name">Add place</span><span class="fd-pick-path">${r.path}</span></div>`;
    const p = r.p;
    if (picker.renaming === p.path) return html`<div role="option" class="fd-pick-opt is-renaming" aria-selected=${sel} key=${'rename:' + p.path}>${tile(p.path, 'is-small')}<${RenameField} p=${p}/></div>`;
    return html`<div role="option" class="fd-pick-opt" aria-selected=${sel} data-pick=${p.path} key=${p.path} onClick=${() => choose(r)}>
      ${tile(p.path, 'is-small')}<span class="fd-pick-name">${p.slug}</span>${agentDots(p)}
      ${p.open ? html`<span class="fd-pick-count" data-tip=${p.open + ' open'} aria-label=${p.open + ' open'}>${String(p.open)}</span>` : null}
      ${picker.opts.current === p.path ? icon('check', 'fd-check') : null}
      <button type="button" class="fd-pick-edit" aria-label=${'Rename ' + p.slug} data-tip="Rename" onClick=${(e) => { e.stopPropagation(); picker.renaming = p.path; drawPicker(); }}>${icon('pencil')}</button>
    </div>`;
  };
  const keys = (e) => {
    const n = rows.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); highlight(picker.at < 0 ? (e.key === 'ArrowDown' ? 0 : n - 1) : (picker.at + (e.key === 'ArrowDown' ? 1 : -1) + n) % Math.max(1, n)); drawPicker(); }
    else if (e.key === 'Enter') { e.preventDefault(); const at = picker.on ? pickerRows().find((r) => rowKey(r) === picker.on) : null; if (at) choose(at); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(); }
  };
  return html`<div ref=${(el) => { pickerEl = el; }} class="fd-picker" role="dialog" aria-label=${picker.title} hidden=${!picker.opts}>
    <input data-find="" ref=${(el) => { pickerInput = el; }} class="fd-pick-find" placeholder="Find or add a place" aria-label="Find or add a place" value=${picker.query} onInput=${(e) => { picker.query = e.currentTarget.value; highlight(0); drawPicker(); }} onKeyDown=${keys}/>
    <div class="fd-pick-list" role="listbox" aria-label="Places">${rows.map(opt)}</div>
  </div>`;
}
async function choose(r) {
  const opts = picker.opts;
  if (!opts) return;
  if (r.kind === 'add') {
    try {
      const made = await api('/api/places', { path: r.path });
      closePicker();
      flash('Added the place ' + baseName(made.place.path) + '.');
      await opts.onPick({ project: made.place.path, session: null });
      refresh();
    } catch (e) { flash('The place was not added. ' + e.message, true); }
    return;
  }
  closePicker();
  await opts.onPick(r.kind === 'unsorted' ? null : { project: r.p.path, session: null });
}
function placePicker(anchor, opts) {
  if (picker.opts && picker.anchor === anchor) { closePicker(); return; }
  picker.opts = opts;
  picker.anchor = anchor;
  picker.renaming = null;
  picker.query = '';
  picker.title = opts.title;
  anchor.setAttribute('aria-expanded', 'true');
  // The cursor starts on the place already chosen, so Enter keeps it and the arrows move from it.
  highlight(Math.max(0, pickerRows().findIndex((r) => (r.kind === 'unsorted' && opts.current === null) || (r.kind === 'place' && r.p.path === opts.current))));
  drawPicker();
  placeAt();
  pickerInput.focus();
}
function placeAt() {
  const r = picker.anchor.getBoundingClientRect();
  const w = Math.min(360, innerWidth - 16);
  pickerEl.style.width = w + 'px';
  const below = innerHeight - r.bottom - 12;
  pickerEl.style.left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + 'px';
  if (below >= 260 || below >= r.top) { pickerEl.style.top = (r.bottom + 6) + 'px'; pickerEl.style.bottom = ''; }
  else { pickerEl.style.top = ''; pickerEl.style.bottom = (innerHeight - r.top + 6) + 'px'; }
  // Names are measured for their fade only once the panel has its final width.
  markClipped(pickerEl);
}
function closePicker() {
  if (!picker.opts) return;
  if (picker.anchor) picker.anchor.setAttribute('aria-expanded', 'false');
  picker.opts = null;
  const back = picker.anchor;
  picker.anchor = null;
  drawFloat();
  if (back && document.contains(back)) back.focus({ preventScroll: true });
}
document.addEventListener('pointerdown', (e) => { if (picker.opts && e.target instanceof Element && !e.target.closest('.fd-picker') && !(picker.anchor && picker.anchor.contains(e.target))) closePicker(); });
window.addEventListener('resize', () => { if (picker.opts) placeAt(); });
// The panel follows its button when the pane under it scrolls; scrolling the list itself is left alone.
document.addEventListener('scroll', (e) => { if (picker.opts && !(e.target instanceof Element && e.target.closest('.fd-picker'))) placeAt(); }, true);

// The toast at the bottom of the window: what just happened, or what went wrong.
// A toast can carry one action, such as Reload; it then stays until it is pressed or another toast replaces it.
const toast = { text: '', bad: false, fresh: false, timer: 0, action: null };
function flash(text, bad, action) {
  // Once the page is known to be out of date, nothing else the failed write reports matters until it is reloaded.
  if (toast.text && toast.action && toast.action.act === 'reload' && !(action && action.act === 'reload')) return;
  clearTimeout(toast.timer);
  // Long enough to read; a failure stays a little longer.
  if (!action) toast.timer = setTimeout(() => { toast.text = ''; drawFloat(); }, bad ? 7000 : 4000);
  Object.assign(toast, { text, bad: !!bad, fresh: true, action: action || null });
  drawFloat();
}
const Toast = () => html`<p class=${'fd-sent' + (toast.bad ? ' is-bad' : '') + (toast.fresh ? ' is-new' : '') + (toast.text && toast.action ? ' has-act' : '')} id="fd-sent" role="status" aria-live="polite" onAnimationEnd=${() => { toast.fresh = false; drawFloat(); }}>${toast.text
  ? [html`<span>${toast.text}</span>`, toast.action ? button(toast.action.label, toast.action.icon, toast.action.run, { cls: 'fd-toast-act', act: toast.action.act }) : null]
  : null}</p>`;
// A desk newer than this page refuses its writes with `reload`; the page says so and offers the reload.
const askReload = (word, then = 'close') => flash(word + ' Reload to ' + then + '.', true,{ label: 'Reload', icon: 'reload', act: 'reload', run: () => location.reload() });

// rows, shared by the list and the board

// The chip stays small to read; on a touch screen its button grows around it to a thumb's size.
const refChip = (card, big) => html`<button type="button" class="fd-refbtn" data-tip=${'Copy ' + refWord(card)} aria-label=${'Copy the number ' + refWord(card)} onClick=${(e) => { e.stopPropagation(); copyRef(card); }}><span class="fd-ref">${refWord(card)}${big ? icon('copy') : null}</span></button>`;
function stagePip(it) {
  const s = stageInfo(it);
  const other = it.type === 'card' ? foreignWriter(it.card) : null;
  if (other) return html`<span class="fd-pip is-warn" data-foreign="1">${icon('alert')}${'Draft by ' + other}</span>`;
  return html`<span class=${'fd-pip' + (s.tone ? ' is-' + s.tone : '')}>${icon(s.icon)}${s.word}</span>`;
}
function rowActions(it, inTile) {
  if (isApproval(it)) return [quick('Approve', 'check', () => decide(it.ask, true)), quick('Reject', 'close', () => decide(it.ask, false))];
  if (it.type === 'ask') return [quick('Answer', 'reply', () => select(it.key, { focus: true }), 'r')];
  const out = [];
  if (it.stage === 'draft') out.push(quick(it.card.backlog ? 'Send now' : 'Send', 'send', () => sendDraft(it), 's'));
  if (it.stage === 'gated') out.push(quick('Answer', 'reply', () => select(it.key, { focus: true }), 'r'));
  if (it.stage === 'answered') out.push(quick('Follow up', 'reply', () => select(it.key, { focus: true }), 'r'));
  if (it.stage === 'answered') out.push(quick('Mark done', 'check', () => done(it), 'e'));
  const hint = hintFor(it);
  if (hint && !inTile) out.push(quick('Send to ' + baseName(hint.project), 'send', () => assign(it, hint.project)));
  return out;
}
// The clerk's guess at a place for an unsorted card. It is only ever offered, never applied.
function hintFor(it) {
  const hints = state.data && state.data.waiting.hints;
  return it.type === 'card' && it.stage === 'unsorted' && hints ? hints[it.card.id] || null : null;
}
// Rows that arrive while the owner is looking settle in; the first full draw does not move.
function useSettle(key) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    if (state.known.has(key)) return;
    state.known.add(key);
    if (!state.settled) return;
    const el = ref.current;
    el.classList.add('is-new');
    el.addEventListener('animationend', () => el.classList.remove('is-new'), { once: true });
  }, []);
  return ref;
}
// Enter on a row, a table row or a timeline event opens its card. It opens nothing while a layer is up, the same as
// every other card key; the hover card is only a preview and goes.
const openByEnter = (key) => (e) => {
  if (e.key !== 'Enter' || e.target !== e.currentTarget) return;
  hideHover();
  if (layerOpen()) return;
  e.preventDefault();
  select(key, { focus: true });
};
// What every row shares: it is picked by a click, opened by Enter, and ringed all round while picked.
function rowProps(it, cls) {
  const sel = state.sel === it.key;
  const open = openByEnter(it.key);
  return { class: cls + (sel ? ' is-sel' : '') + (it.unread ? ' is-unread' : ''), 'data-sel': it.key, 'data-key': it.key, tabindex: '0', 'aria-current': sel ? 'true' : null, onClick: () => select(it.key), onKeyDown: open };
}
const hueStyle = (path) => '--h:' + (path ? hueOf(path) : 250);
const unseenDot = (it) => it.unread ? html`<span class="fd-unseen" role="img" aria-label="Not read yet"></span>` : null;
const timeOf = (ts) => html`<span class="fd-time">${ago(ts)}</span>`;
const refFor = (card) => matchMedia('(pointer: coarse)').matches ? html`<span class="fd-ref is-flat">${refWord(card)}</span>` : refChip(card);
const laneChip = (card) => card.lane ? html`<span class="fd-lanechip" data-tip=${'Lane ' + card.lane} aria-label=${'Lane ' + card.lane}>${icon('cpu')}${card.lane}</span>` : null;
const kindMark = (it) => html`<span class="fd-kindmark">${icon(it.kind.icon)}${it.kind.word}</span>`;
const hintLine = (it, hint) => html`<div class="fd-snippet fd-clip" data-hint="1"><span class="fd-snippet-who">${'The clerk suggests ' + baseName(hint.project) + ': '}</span>${hint.why}${hint.model ? html`<span class="fd-hint-by" data-hint-by="1">${' (' + modelLine(hint) + ')'}</span>` : null}</div>`;

// One card or agent question as a row: where it is, what was said, the latest answer, and its quick actions.
// The board draws this one; the list draws tiles and lines below.
function Row({ it }) {
  const ref = useSettle(it.key);
  const tone = STAGES[it.stage].tone;
  const hint = hintFor(it);
  return html`<article ref=${ref} ...${rowProps(it, 'fd-row' + (tone === 'warn' || tone === 'bad' ? ' is-' + tone : ''))}>
    ${unseenDot(it)}
    <p class="fd-meta">
      ${stagePip(it)}
      ${it.project ? html`<span class="fd-where-chip">${tile(it.project, 'is-small')}${baseName(it.project)}</span>` : null}
      ${it.type === 'ask' ? html`<span class="fd-with">${face(it.ask.from)}${it.ask.from}</span>` : null}
      <span class="fd-time">${ago(it.ts)}</span>
    </p>
    <p class=${it.type === 'ask' ? 'fd-back-body fd-clip' : 'fd-said fd-clip'}>${plain(it.text)}</p>
    ${it.reply ? html`<p class="fd-snippet is-answer fd-clip"><span class="fd-snippet-who">${it.reply.from + ' answered '}</span>${plain(it.reply.body)}</p>` : null}
    ${it.type === 'card' && it.stage === 'gated' ? html`<p class="fd-snippet fd-clip" data-gate="1"><span class="fd-snippet-who">${it.card.needsOwner.by + ' needs you: '}</span>${it.card.needsOwner.why}</p>` : null}
    ${hint ? hintLine(it, hint) : null}
    ${it.type === 'card' ? html`<p class="fd-book">${kindMark(it)}${refFor(it.card)}${it.withWho ? html`<span class="fd-with">${face(it.withWho)}${it.withWho}</span>` : null}</p>` : null}
    <div class="fd-quicks">${rowActions(it)}</div>
  </article>`;
}
const rows = (items) => items.map((it) => html`<${Row} key=${it.key} it=${it}/>`);

// A tile is a card the owner acts on: a question for them, a new answer, a card to sort. It has a head strip
// with who and when, then the words that matter, then the card's kind and number.
function TileRow({ it }) {
  const ref = useSettle(it.key);
  const g = groupOf(it);
  const tone = STAGES[it.stage].tone;
  const card = it.card;
  const cls = 'fd-row fd-tilecard in-' + g + (tone === 'warn' || tone === 'bad' ? ' is-' + tone : '');
  const props = rowProps(it, cls);
  if (isApproval(it)) {
    const pick = (approve) => (e) => { e.stopPropagation(); decide(it.ask, approve); };
    return html`<article ref=${ref} ...${props} style=${hueStyle(null)} data-approval="1">
      <p class="fd-cardhead">${unseenDot(it)}${face(it.ask.from)}<b class="fd-agent">${it.ask.from}</b><span class="fd-verb">asks your approval</span>${timeOf(it.ts)}</p>
      <p class="fd-back-body fd-ask-q fd-clip">${plain(it.text)}</p>
      <div class="fd-tile-acts">
        <button type="button" class="fd-pill is-main" data-act="approve" disabled=${deciding.has(it.ask.msgId)} onClick=${pick(true)}>${icon('check')}<span>Approve</span></button>
        <button type="button" class="fd-pill is-no" data-act="reject" disabled=${deciding.has(it.ask.msgId)} onClick=${pick(false)}>${icon('close')}<span>Reject</span></button>
      </div>
    </article>`;
  }
  if (it.type === 'ask') {
    return html`<article ref=${ref} ...${props} style=${hueStyle(null)}>
      <p class="fd-cardhead">${unseenDot(it)}${face(it.ask.from)}<b class="fd-agent">${it.ask.from}</b><span class="fd-verb">asks you</span>${timeOf(it.ts)}</p>
      <p class="fd-back-body fd-ask-q fd-clip">${plain(it.text)}</p>
      <div class="fd-tile-acts"><button type="button" class="fd-pill is-main" onClick=${(e) => { e.stopPropagation(); select(it.key, { focus: true }); }}>${icon('reply')}<span>Answer</span></button></div>
    </article>`;
  }
  if (g === 'new') {
    // An answer can reach the cards before the waiting list has its words; until it does, the owner's own question shows, labelled as theirs.
    const r = it.reply;
    return html`<article ref=${ref} ...${props} style=${hueStyle(it.project)}>
      <p class="fd-cardhead">${unseenDot(it)}${tile(it.project, 'is-small')}<b class="fd-agent">${r ? r.from : (it.withWho || baseName(it.project) || 'Agent')}</b><span class="fd-verb">answered</span>${laneChip(card)}${timeOf(r ? r.ts : it.ts)}</p>
      <div class="fd-snippet is-answer fd-answer"><p class="fd-answer-text fd-clip3">${r ? plain(r.body) : html`<span class="fd-snippet-who">You asked </span>${plain(it.text)}`}</p></div>
      ${r ? html`<p class="fd-you fd-fade-x"><b>You:</b> ${plain(it.text)}</p>` : null}
      <p class="fd-book">${kindMark(it)}${refFor(card)}</p>
      <div class="fd-quicks">${rowActions(it, true)}</div>
    </article>`;
  }
  const hint = hintFor(it);
  const head = it.stage === 'gated'
    ? html`<p class="fd-cardhead">${stagePip(it)}${tile(it.project, 'is-small')}<span class="fd-place-word">${baseName(it.project)}</span>${timeOf(it.ts)}</p>`
    : html`<p class="fd-cardhead">${tile(it.project, 'is-small')}<b class="fd-agent">${it.project ? baseName(it.project) : 'Unsorted'}</b>${kindMark(it)}${timeOf(it.ts)}</p>`;
  return html`<article ref=${ref} ...${props} style=${hueStyle(it.project)}>
    ${head}
    ${it.stage === 'gated' ? html`<p class="fd-snippet fd-clip" data-gate="1"><span class="fd-snippet-who">${card.needsOwner.by + ' needs you: '}</span>${card.needsOwner.why}</p>` : null}
    <p class="fd-said fd-clip">${plain(it.text)}</p>
    ${hint ? html`<div class="fd-hintline">${hintLine(it, hint)}<button type="button" class="fd-pill" aria-label=${'Send to ' + baseName(hint.project)} onClick=${(e) => { e.stopPropagation(); assign(it, hint.project); }}>${tile(hint.project, 'is-small')}<span>${'Send to ' + baseName(hint.project)}</span></button></div>` : null}
    <p class="fd-book">${it.stage === 'gated' ? kindMark(it) : null}${refFor(card)}</p>
    <div class="fd-quicks">${rowActions(it, true)}</div>
  </article>`;
}

// A line is a card that is quiet for now: read, with an agent, a draft, held or done. Its number, place
// and age sit on top, and two lines of its words below, faded at the end.
function LineRow({ it, inHeld }) {
  const ref = useSettle(it.key);
  const g = groupOf(it);
  const card = it.card;
  const days = stalledDays(it);
  const tone = days ? 'warn' : STAGES[it.stage].tone;
  const cls = 'fd-row fd-line in-' + g + (tone === 'warn' || tone === 'bad' ? ' is-' + tone : '');
  const lead = g === 'read' || g === 'done' ? null
    : g === 'drafts' ? stagePip(it)
    : g === 'held' ? (it.stage === 'waiting' ? null : stagePip(it))
    : it.withWho ? html`<span class="fd-with">${face(it.withWho)}${it.withWho}</span>` : stagePip(it);
  const words = g === 'read' && it.reply ? html`<b>${it.reply.from + ': '}</b>${plain(it.reply.body)}` : plain(it.text);
  return html`<article ref=${ref} ...${rowProps(it, cls)} style=${hueStyle(it.project)}>
    <p class="fd-linetop">${refFor(card)}${inHeld ? null : tile(it.project, 'is-small')}${lead}${days ? html`<span class="fd-stall" data-stall="1">${icon('clock')}${'No answer for ' + days + ' days'}</span>` : null}${timeOf(g === 'read' && it.reply ? it.reply.ts : it.ts)}</p>
    <p class="fd-said fd-clip">${words}</p>
    <div class="fd-quicks">${rowActions(it)}</div>
  </article>`;
}

// Jet age draws every quiet card as a strip on a timetable: a coloured end that says what the card is, the place's stamp,
// and the words with the width. An age is printed once beside the run of strips it covers.
const jetLook = () => lookNow() === 'jet';
function ageParts(ts) {
  const m = Math.max(0, Math.floor((Date.now() / 1000 - ts) / 60));
  if (m < 1) return { n: 'Now', unit: '', short: 'now' };
  if (m < 60) return { n: String(m), unit: 'min', short: m + 'm' };
  const h = Math.floor(m / 60);
  if (h < 24) return { n: String(h), unit: h === 1 ? 'hour' : 'hours', short: h + 'h' };
  const d = Math.floor(h / 24);
  return { n: String(d), unit: d === 1 ? 'day' : 'days', short: d + 'd' };
}
// An unread answer opens with its first statement in bold, so fifteen of them can be skimmed by their first words.
function verdict(text) {
  const ends = [...text.matchAll(/[.;:](?= )/g)].map((m) => m.index + 1).filter((i) => i <= 74);
  const cut = ends.find((i) => i >= 12) ?? ends[0];
  return cut ? html`<b>${text.slice(0, cut)}</b>${text.slice(cut)}` : text;
}
// The moment a strip is about: the answer's, for a card with an answer on it, else the card's own.
const stripTs = (it) => it.reply && (groupOf(it) === 'new' || groupOf(it) === 'read') ? it.reply.ts : it.ts;
function Strip({ it, solo }) {
  const ref = useSettle(it.key);
  const g = groupOf(it);
  const card = it.card;
  const days = stalledDays(it);
  const tone = STAGES[it.stage].tone;
  const warn = !!days || tone === 'warn' || tone === 'bad';
  const answer = !!it.reply && (g === 'new' || g === 'read');
  const main = plain(answer ? it.reply.body : it.text);
  const mine = answer ? plain(it.text) : '';
  const lead = g === 'done' ? null
    : g === 'new' || g === 'read' ? null
    : g === 'drafts' || g === 'backlog' ? stagePip(it)
    : g === 'held' ? (it.stage === 'waiting' ? null : stagePip(it))
    : it.withWho ? html`<span class="fd-with">${face(it.withWho)}${it.withWho}</span>` : stagePip(it);
  const stamp = solo ? null : tile(it.project, 'is-small');
  return html`<article ref=${ref} ...${rowProps(it, 'fd-row fd-strip in-' + g + (warn ? ' is-warn' : '') + (solo ? ' is-solo' : ''))} style=${hueStyle(it.project)}>
    <span class="fd-holder" aria-hidden="true"></span>
    <div class="fd-strip-paper">
      <span class="fd-strip-stamp" title=${it.project ? baseName(it.project) : 'Unsorted'}>${stamp}</span>
      <div class="fd-strip-id">
        <span class="fd-strip-ref">${unseenDot(it)}${refFor(card)}</span>
        ${it.kind.icon === 'task' ? null : html`<span class="fd-strip-kind" aria-hidden="true">${icon(it.kind.icon)}</span>`}
        <span class="fd-strip-state">${days ? html`<span class="fd-stall" data-stall="1">${icon('clock')}${'No answer'}</span>` : lead}</span>
        <span class="fd-time">${ageParts(stripTs(it)).short}</span>
      </div>
      <div class="fd-strip-main">
        <p class=${'fd-l1 fd-clip' + (mine ? '' : ' is-tall')}>${g === 'new' && it.unread ? verdict(main) : main}</p>
        ${mine ? html`<p class="fd-l2"><span>${mine}</span></p>` : null}
      </div>
      <div class="fd-strip-act">${g === 'backlog' ? html`<button type="button" class="kit-btn fd-pill is-main" data-act="send-now" onClick=${(e) => { e.stopPropagation(); sendDraft(it); }}>${icon('send')}<span>Send now</span></button>` : null}</div>
      <div class="fd-quicks">${rowActions(it)}</div>
    </div>
  </article>`;
}
// Strips on the timetable: runs of the same age share one printed age. A solo list (a place's held cards) has no ages.
function strips(list, solo) {
  if (solo) return list.map((it) => html`<${Strip} key=${it.key} it=${it} solo=${true}/>`);
  const runs = [];
  for (const it of list) {
    const t = ageParts(stripTs(it));
    const k = t.n + ' ' + t.unit;
    const last = runs[runs.length - 1];
    if (last && last.k === k) last.items.push(it); else runs.push({ k, t, items: [it] });
  }
  return html`<div class="fd-rack">${runs.map((r) => html`<div class="fd-run" key=${r.k + ':' + r.items[0].key}>
    <div class="fd-runwhen" title=${r.t.n === 'Now' ? 'Now' : r.t.n + ' ' + r.t.unit + ' ago'}><div><b class=${r.t.n === 'Now' ? 'is-word' : null}>${r.t.n}</b><small>${r.t.unit}</small></div></div>
    <div class="fd-runrows">${r.items.map((it) => html`<${Strip} key=${it.key} it=${it}/>`)}</div>
  </div>`)}</div>`;
}

// The list's folded parts show this many rows until "N more" is pressed.
const FOLD = 6;
// Mark all read: every new answer whose reply is on screen counts as read at once, on every screen.
// An answer whose reply has not reached the list stays new: there is no reply to mark yet.
const markable = (it) => it.unread && realMark(it.mark);
function markAllRead(list) {
  const n = markRead(list.filter(markable).map((it) => it.mark));
  if (!n) return;
  flash(n === 1 ? 'Marked 1 answer read.' : 'Marked ' + n + ' answers read.');
  drawAll();
}
// Close all takes two presses: the first arms it and says how many, the second closes them.
// Arming is the exact list of (card, reply) pairs the second press would close, in this place. Every draw rebuilds
// that list from what is on screen, and any difference (a card in or out, a newer reply on one, another place,
// another view) ends the arming for good, as do five seconds. The second press closes only the armed pairs.
// What Close all is armed on: each read card, the reply its row shows, and the version the row drew.
const closePairs = (list) => list.map((it) => [it.card.id, it.reply ? it.reply.msgId : '', it.version]);
const closeScope = (list) => 'close-all:' + (state.filter || '') + ':' + closePairs(list).map(([id, msgId]) => id + '=' + msgId).sort().join(',');
const readShown = () => visible(buildItems()).filter((it) => groupOf(it) === 'read');
const closeArmed = () => typeof state.armed === 'string' && state.armed.startsWith('close-all:');
let armedFor = 0;
let armedPairs = [];
function disarmCloseAll() { if (closeArmed()) state.armed = null; }
function closeAll(list) {
  const scope = closeScope(list);
  if (state.armed !== scope) {
    state.armed = scope;
    armedPairs = closePairs(list);
    const mine = ++armedFor;
    drawAll();
    setTimeout(() => { if (armedFor === mine && state.armed === scope) { state.armed = null; drawAll(); } }, 5000);
    return;
  }
  // The second press always ends the arming, and the label says so at once, whatever the closes then do.
  state.armed = null;
  drawAll();
  // A poll can land between the last draw and this press; what is on screen now must still be what was armed.
  if (closeScope(readShown()) !== scope) return;
  const pairs = armedPairs;
  armedPairs = [];
  const armedItems = new Map(list.map((it) => [it.card.id, it]));
  act(async () => {
    let n = 0;
    const failed = [];
    // Each close names the version its row drew when Close all was armed. A card that changed since, in the page's
    // reads or on the desk, stays open; one closed elsewhere meanwhile closes again quietly and counts as closed.
    for (const [id, msgId, version] of pairs) {
      const it = armedItems.get(id);
      try { await closeCard(it, version); n += 1; } catch (e) { e.shown = msgId || null; failed.push([it, e]); }
    }
    // A card the desk refused is read again, as after a refused Done.
    let why = '';
    for (const [it, e] of failed) { const fresh = e.code === 'changed' || e.code === 'sending' ? await loadThread(it.card.id) : null; why = notClosedWhy(it, e, fresh); }
    // The toast accounts for every armed card: closed, or refused by the desk with why.
    const cards = (k) => k + (k === 1 ? ' card' : ' cards');
    const said = [];
    if (n) said.push('Closed ' + cards(n) + '.');
    // A desk newer than this page refuses with `reload`; then the toast asks for that instead of giving a reason.
    const reload = failed.some(([, e]) => e.code === 'reload');
    if (failed.length) said.push('Not closed: ' + cards(failed.length) + '.' + (reload ? '' : ' ' + why));
    if (reload) askReload(said.join(' '));
    else if (said.length) flash(said.join(' '), !!failed.length);
  });
}
// Held cards of one place go to another place together, through the same picker as Move. `drawn` is each card with
// its version as the owner saw it when the picker opened. Like a close, a card moves only when every read the page
// holds agrees on that version and still shows it held in that place; any other card stays where it is and is read
// again. The desk refuses one that changed or is still going out. The toast gives each skipped card its own reason.
const TOOK = 'an agent took it';
const EXPIRED = 'it expired';
const ELSEWHERE = 'it moved to another place';
const GOING_OUT = 'it is still going out';
const CHANGED = 'it changed';
function moveAll(drawn, to) {
  return act(async () => {
    let moved = 0;
    const left = [];
    // A desk newer than this page refuses with `reload`: the cards from that one on are not moved, and the toast counts both.
    let stale = 0;
    for (const [at, { it, version }] of drawn.entries()) {
      if (stale) break;
      const skip = (why) => left.push(refWord(it.card) + ' (' + why + ')');
      const now = findItem(it.key);
      if (!now || groupOf(now) !== 'held') {
        // The open lists drop an expired card, so the page asks the desk what became of it before blaming an agent.
        const fresh = await loadThread(it.card.id);
        skip((fresh && fresh.card ? fresh.card : now && now.card || {}).state === 'expired' ? EXPIRED : TOOK);
        continue;
      }
      if ((now.card.project || '') !== (it.card.project || '')) { skip(ELSEWHERE); continue; }
      // A card changed since the page last read it may have expired in that time; the follow-up read says which.
      const changed = async () => { const fresh = await loadThread(it.card.id); skip(fresh && fresh.card && fresh.card.state === 'expired' ? EXPIRED : CHANGED); };
      if (!readsAgree(now, version)) { await changed(); continue; }
      try { await api('/api/cards/' + it.card.id + '/move', { project: to.project, version, ...(unsentCard(now.card) ? await signCard(now.card, { project: to.project, session: null }) : {}) }); moved += 1; } catch (e) {
        if (e.code === 'reload') { stale = drawn.length - at; continue; }
        if (e.code !== 'changed' && e.code !== 'sending') throw e;
        if (e.code === 'changed') await changed();
        else { skip(GOING_OUT); await loadThread(it.card.id); }
      }
    }
    const cards = (k) => k + (k === 1 ? ' card' : ' cards');
    const said = [];
    if (moved) said.push('Moved ' + cards(moved) + ' to ' + baseName(to.project) + '.');
    if (stale) { said.push(cards(left.length + stale) + ' not moved.'); askReload(said.join(' '), 'try again'); return; }
    // The toast names five skipped cards at most and counts the rest, so it fits on a phone.
    const named = left.length > 5 ? [...left.slice(0, 5), (left.length - 5) + ' more'] : left;
    if (left.length) said.push('Left ' + cards(left.length) + ' where ' + (left.length === 1 ? 'it is' : 'they are') + ': ' + (named.length > 1 ? named.slice(0, -1).join(', ') + ' and ' + named[named.length - 1] : named[0]) + '.');
    flash(said.join(' '), !!left.length);
  });
}

// the five views

function listView(items) {
  const by = Object.fromEntries(GROUP_ORDER.map((g) => [g, []]));
  for (const it of items) by[groupOf(it)].push(it);
  const rank = (it) => it.stage === 'gated' ? 2 : it.stage === 'asked' ? 1 : 0;
  const answerTs = (it) => it.reply ? it.reply.ts : it.ts;
  by.you.sort((a, b) => rank(b) - rank(a) || byTime(a, b));
  by.new.sort((a, b) => answerTs(b) - answerTs(a));
  by.read.sort((a, b) => answerTs(b) - answerTs(a));
  for (const g of ['sort', 'agents', 'backlog', 'drafts', 'done']) by[g].sort(byTime);
  const slug = (path) => (((state.data && state.data.projects) || []).find((p) => p.path === path) || { slug: baseName(path) }).slug;
  by.held.sort((a, b) => slug(a.project).localeCompare(slug(b.project)) || byTime(a, b));
  // A folded list opens by itself when the picked card is in its hidden part.
  const shown = (g) => {
    const list = by[g];
    if (g === 'done') return state.showDone ? list : [];
    if ((g === 'read' || g === 'agents') && !state.more[g] && list.length > FOLD) {
      if (list.slice(FOLD).some((it) => it.key === state.sel)) state.more[g] = true;
      else return list.slice(0, FOLD);
    }
    return list;
  };
  const lists = Object.fromEntries(GROUP_ORDER.map((g) => [g, shown(g)]));
  state.order = GROUP_ORDER.flatMap((g) => lists[g]).map((it) => it.key);
  const present = new Set();
  const sec = (g, body, extra) => {
    present.add(g);
    return html`<section class=${'fd-group g-' + g} data-group=${g} key=${'group:' + g}>
      <h2 class="fd-ghead"><span class="fd-gicon">${icon(GROUPS[g].icon)}</span><span class="fd-gtitle">${GROUPS[g].title}</span><span class="fd-count">${String(by[g].length)}</span>${extra || null}</h2>
      ${body}
    </section>`;
  };
  // Folding a list while its picked card is in the hidden part first moves the pick to the last row still shown, or the list would open again.
  const toggleMore = (g) => {
    if (state.more[g] && by[g].slice(FOLD).some((it) => it.key === state.sel)) { state.more[g] = false; select(by[g][FOLD - 1].key); return; }
    state.more[g] = !state.more[g];
    drawAll();
  };
  const more = (g) => by[g].length > FOLD ? html`<button type="button" class="kit-btn fd-morerows" aria-expanded=${String(!!state.more[g])} onClick=${() => toggleMore(g)}>${icon('chevron', 'fd-chev')}${state.more[g] ? 'Show fewer' : (by[g].length - FOLD) + ' more'}</button>` : null;
  const jetNow = jetLook();
  const tiles = (list) => list.map((it) => html`<${TileRow} key=${it.key} it=${it}/>`);
  const lines = (list, inHeld) => jetNow ? strips(list, inHeld) : list.map((it) => html`<${LineRow} key=${it.key} it=${it} inHeld=${inHeld}/>`);
  const gact = (label, glyph, fn, o = {}) => html`<button type="button" class=${'kit-btn fd-gact' + (o.armed ? ' is-armed' : '')} data-act=${o.act} onClick=${fn}>${icon(glyph)}<span>${label}</span></button>`;
  const out = [];
  if (by.you.length) out.push(sec('you', html`<div class="fd-gbody">${tiles(lists.you)}</div>`));
  out.push(sec('new', by.new.length ? html`<div class=${'fd-gbody' + (jetNow ? '' : ' fd-answers')}>${jetNow ? strips(lists.new) : tiles(lists.new)}</div>` : empty(GROUPS.new.empty),
    by.new.some(markable) ? gact('Mark all read', 'eye', () => markAllRead(by.new), { act: 'mark-all-read' }) : null));
  if (by.sort.length) out.push(sec('sort', html`<div class="fd-gbody">${tiles(lists.sort)}</div>`));
  if (by.read.length) {
    const armed = state.armed === closeScope(by.read);
    out.push(sec('read', html`<div class="fd-gbody fd-deck">${lines(lists.read)}${more('read')}</div>`,
      gact(armed ? 'Confirm closing ' + by.read.length : 'Close all ' + by.read.length, 'check', () => closeAll(by.read), { act: 'close-all', armed })));
  }
  out.push(sec('agents', by.agents.length ? html`<div class="fd-gbody fd-deck is-one">${lines(lists.agents)}${more('agents')}</div>` : empty(GROUPS.agents.empty)));
  if (by.backlog.length) out.push(sec('backlog', html`<div class="fd-gbody fd-deck is-one">${lines(lists.backlog)}</div>`));
  if (by.drafts.length) out.push(sec('drafts', html`<div class="fd-gbody fd-deck is-one">${lines(lists.drafts)}</div>`));
  if (by.held.length) {
    const places = [...new Set(lists.held.map((it) => it.project || ''))];
    const projects = (state.data && state.data.projects) || [];
    out.push(sec('held', html`<div class="fd-gbody fd-heldgrid">${places.map((path) => {
      const list = lists.held.filter((it) => (it.project || '') === path);
      const p = projects.find((x) => x.path === path);
      return html`<div class="fd-heldplace" data-held=${path} key=${'held:' + path} style=${hueStyle(path)}>
        <p class="fd-heldhead">${tile(path || null, 'is-small')}<b>${path ? slug(path) : 'Unsorted'}</b>${!p || !p.live.length ? html`<span class="fd-nolive">No agent running</span>` : null}</p>
        ${lines(list, true)}
        <button type="button" class="kit-btn fd-pill fd-heldmove" data-act="held-move" onClick=${(e) => { const drawn = list.map((it) => ({ it, version: drawnVersion(it) })); placePicker(e.currentTarget, { title: 'Send ' + (list.length === 1 ? '1 card' : list.length + ' cards') + ' to', exclude: path ? [path] : [], current: null, onPick: (to) => to && moveAll(drawn, to) }); }}>${icon('move')}<span>Send to another place</span></button>
      </div>`;
    })}</div>`));
  }
  if (by.done.length) {
    const toggle = html`<button type="button" class="kit-btn fd-group-toggle fd-gact" aria-expanded=${String(state.showDone)} onClick=${() => { state.showDone = !state.showDone; drawAll(); }}>${state.showDone ? 'Hide' : 'Show'}${icon('chevron', 'fd-chev')}</button>`;
    out.push(sec('done', state.showDone ? html`<div class="fd-gbody fd-deck is-one">${lines(lists.done)}</div>` : null, toggle));
  }
  now.present = present;
  return out;
}

// Where each group sits in the bento grid: what needs the owner gets the wide cells, the quiet
// groups stack in a narrow column beside the read cards, and held places take the bottom row.
function bentoAreas(present) {
  const r = (...cells) => '"' + cells.join(' ') + '"';
  const six = (a) => r(a, a, a, a, a, a);
  const out = [];
  if (present.has('note')) out.push(six('note'));
  const top = ['you', 'sort'].filter((g) => present.has(g));
  if (top.length === 2) out.push(r('you', 'you', 'you', 'sort', 'sort', 'sort'));
  else if (top.length) out.push(six(top[0]));
  out.push(six('new'));
  const main = present.has('read') ? 'read' : 'agents';
  const stack = ['agents', 'backlog', 'drafts', 'done'].filter((g) => present.has(g) && g !== main);
  if (!stack.length) out.push(six(main));
  for (const g of stack) out.push(r(main, main, main, main, g, g));
  if (present.has('held')) out.push(six('held'));
  return out.join(' ');
}

const COLS = [
  { id: 'stage', title: 'State', get: (it) => Object.keys(STAGES).indexOf(it.stage) },
  { id: 'text', title: 'Card', get: (it) => it.text.toLowerCase() },
  { id: 'place', title: 'Place', get: (it) => baseName(it.project) },
  { id: 'updated', title: 'Changed', get: (it) => it.ts },
  { id: 'with', title: 'Agent', get: (it) => it.withWho },
  { id: 'kind', title: 'Kind', get: (it) => it.kind.word },
];
function tableView(items) {
  const col = COLS.find((c) => c.id === state.sort.by) || COLS.find((c) => c.id === 'updated');
  const sorted = [...items].sort((a, b) => { const x = col.get(a), y = col.get(b); return (x < y ? -1 : x > y ? 1 : 0) * state.sort.dir; });
  state.order = sorted.map((it) => it.key);
  if (!sorted.length) return [empty('No cards match. Clear the search or pick another place.')];
  const sortBy = (c) => { state.sort = { by: c.id, dir: state.sort.by === c.id ? -state.sort.dir : 1 }; store('fd-sort', state.sort); drawAll(); };
  const head = COLS.map((c) => html`<th scope="col" aria-sort=${state.sort.by === c.id ? (state.sort.dir === 1 ? 'ascending' : 'descending') : null}>
    <button type="button" class="kit-btn fd-th" onClick=${() => sortBy(c)}>${c.title}${state.sort.by === c.id ? icon('chevron', 'fd-chev' + (state.sort.dir === 1 ? ' is-up' : '')) : icon('sort', 'fd-sort-idle')}</button>
  </th>`);
  const open = (it) => openByEnter(it.key);
  const body = sorted.map((it) => html`<tr key=${it.key} class=${'fd-tr' + (state.sel === it.key ? ' is-sel' : '') + (it.unread ? ' is-unread' : '')} data-sel=${it.key} tabindex="0" onClick=${() => select(it.key)} onKeyDown=${open(it)}>
    <td>${stagePip(it)}</td>
    <td class="fd-td-text"><span class="fd-voice fd-clip">${plain(it.text)}</span></td>
    <td>${it.project ? html`<span class="fd-where-chip">${tile(it.project, 'is-small')}${baseName(it.project)}</span>` : html`<span class="fd-quiet">Unsorted</span>`}</td>
    <td class="fd-time">${ago(it.ts)}</td>
    <td>${it.withWho ? html`<span class="fd-with">${face(it.withWho)}${it.withWho}</span>` : null}</td>
    <td><span class="fd-kindmark">${icon(it.kind.icon)}${it.kind.word}</span></td>
  </tr>`);
  return [html`<div class="fd-table-wrap" key="table"><table class="fd-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`];
}

function boardView(items) {
  const cols = COLUMNS.map((c) => ({ ...c, items: items.filter((it) => STAGES[it.stage].col === c.id).sort(byTime) }));
  state.order = cols.flatMap((c) => c.items.map((it) => it.key));
  // One button per lane, so a lane past the edge of a narrow board is a press away.
  const jump = (id) => { const lane = document.querySelector('.fd-lane[data-lane="' + id + '"]'); if (lane) lane.scrollIntoView({ block: 'nearest', inline: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
  return [
    html`<nav class="fd-lanejumps" aria-label="Jump to a lane" key="jumps">${cols.map((c) => html`<button type="button" class=${'kit-btn fd-lanejump' + (c.id === 'you' && c.items.length ? ' is-you' : '')} onClick=${() => jump(c.id)}>${c.title}<span class="fd-count">${String(c.items.length)}</span></button>`)}</nav>`,
    html`<div class="fd-board" key="board">${cols.map((c) => html`<section class="fd-lane" data-lane=${c.id} key=${c.id}>
      <h2>${c.title}<span class="fd-count">${String(c.items.length)}</span></h2>
      ${c.items.length ? rows(c.items) : empty(c.empty)}
    </section>`)}</div>`,
  ];
}

const HAPPENED = { created: ['pencil', 'You wrote'], sent: ['send', 'Went out'], reply: ['reply', 'answered'], progress: ['work', 'said'], notice: ['clock', 'Reminder'] };
// The words a Recent row shows: the card for what you wrote or a goal filing, the receipt for a proposal, plain words for a broker reminder.
function eventWords(e) {
  if (e.kind === 'sent' || e.kind === 'created' || e.about === 'goal') return e.card.text;
  if (e.kind === 'notice' && e.about !== 'proposal') return 'Still not answered';
  return e.body;
}
// What a Recent row can be found by: the words it shows as they read on screen, plus what was said, except a broker reminder's raw text.
// Each piece stays on its own line, so a phrase never matches across two messages; raw text is kept too, so code like build/*.tgz is found.
const searchable = (e) => [...new Set([eventWords(e), plain(eventWords(e)), e.kind === 'notice' ? '' : e.body, e.kind === 'notice' ? '' : plain(e.body), e.card.text, e.from])].join('\n').toLowerCase();
function recentView() {
  const all = (state.data && state.data.recent) || [];
  const q = state.query.trim().toLowerCase();
  const list = all.filter((e) => (!state.filter || (state.filter === 'unsorted' ? !e.card.project : e.card.project === state.filter)) && (!q || searchable(e).includes(q)));
  state.order = [...new Set(list.map((e) => 'card:' + e.card.id))];
  if (!list.length) return [empty('Nothing has happened yet. Cards and answers are listed here as they come.')];
  const out = [];
  const keys = new Map();
  let day = '';
  for (const e of list) {
    const d = dayWord(e.ts);
    if (d !== day) { day = d; out.push(html`<h2 class="fd-day" key=${'day:' + d}>${d}</h2>`); }
    const [ic, word] = e.about === 'goal' ? ['goal', 'Filed on the goal'] : e.about === 'proposal' ? ['goal', 'gcc proposal'] : HAPPENED[e.kind] || HAPPENED.sent;
    const key = 'card:' + e.card.id;
    const lead = e.kind === 'reply' || e.kind === 'progress' ? e.from + ' ' + word : word;
    // Each event keeps its own element as newer ones arrive above it; two alike in the same second are told apart by count.
    const id = [e.card.id, e.ts, e.kind, e.from].join(':');
    keys.set(id, (keys.get(id) || 0) + 1);
    out.push(html`<article key=${id + ':' + keys.get(id)} class=${'fd-event' + (state.sel === key ? ' is-sel' : '')} data-sel=${key} tabindex="0" onClick=${() => select(key)} onKeyDown=${openByEnter(key)}>
      <span class="fd-event-icon">${icon(ic)}</span>
      <p class="fd-meta">
        <span class="fd-event-lead">${lead}</span>
        <span class="fd-kindmark">${icon(kindOf(e.card.verb).icon)}${kindOf(e.card.verb).word}</span>
        ${e.card.project ? html`<span class="fd-where-chip">${tile(e.card.project, 'is-small')}${baseName(e.card.project)}</span>` : null}
        <span class="fd-time">${clock(new Date(e.ts * 1000))}</span>
      </p>
      <p class=${(e.kind === 'reply' || e.kind === 'progress' ? 'fd-back-body' : 'fd-said') + ' fd-clip'}>${plain(eventWords(e))}</p>
    </article>`);
  }
  return out;
}

// One block per place: four short lists nobody writes by hand, each line showing where it came from.
function journalView() {
  const d = state.data;
  state.order = [];
  const places = d.projects.filter((p) => !state.filter || p.path === state.filter);
  if (state.filter === 'unsorted' || !places.length) return [empty('A journal belongs to a place. Pick one on the left, or wait for an agent to start working in a folder.')];
  const line = (l) => {
    const kind = l.src.split(':')[0];
    const [ic, word] = JOURNAL_SOURCE[kind] || JOURNAL_SOURCE.card;
    const ref = l.src.slice(kind.length + 1);
    const text = kind === 'card'
      ? html`<button type="button" class="fd-jtext fd-jlink" data-tip="Open this card" onClick=${() => select('card:' + ref)}><span>${l.text}</span>${icon('chevron', 'fd-jgo')}</button>`
      : html`<span class="fd-jtext">${l.text}</span>`;
    return html`<li class="fd-jline" data-src=${l.src}><span class="fd-jsrc" data-tip=${word + ' ' + ref} aria-label=${word + ' ' + ref}>${icon(ic)}</span>${text}<span class="fd-time">${ago(l.ts)}</span></li>`;
  };
  const retry = (p) => { state.journalFailed[p.slug] = false; drawAll(); loadJournals(true); };
  return places.map((p) => {
    const j = state.journals[p.slug];
    const head = html`<h2 class="fd-journal-head">
      ${tile(p.path, 'is-small')}<span>${p.slug}</span>
      ${p.live.length ? html`<span class="fd-journal-who">${agentDots(p)}${p.live.map((s) => s.alias).join(', ')}</span>` : null}
    </h2>`;
    const total = j ? JOURNAL_PARTS.reduce((n, part) => n + j.sections[part.id].lines.length, 0) : 0;
    const body = !j
      ? (state.journalFailed[p.slug] ? html`<div class="fd-empty fd-retry"><span>The journal for this place could not be read.</span>${button('Try again', 'clock', () => retry(p))}</div>` : loading())
      : !total ? empty('Nothing recorded here this week: no commits, goal rows or cards.')
      : html`<div class="fd-journal-grid">${JOURNAL_PARTS.map((part) => {
        const s = j.sections[part.id];
        return html`<div class="fd-jpart" data-part=${part.id}>
          <h3>${icon(part.icon)}${part.title}${s.lines.length ? html`<span class="fd-count" data-tip=${s.more ? 'The latest ' + s.lines.length + ' of ' + (s.lines.length + s.more) : null}>${s.more ? s.lines.length + ' of ' + (s.lines.length + s.more) : String(s.lines.length)}</span>` : null}</h3>
          ${s.lines.length ? html`<ul>${s.lines.map(line)}</ul>` : html`<p class="fd-jnone">Nothing</p>`}
        </div>`;
      })}</div>`;
    return html`<section class="fd-journal" data-journal=${p.slug} key=${p.slug}>${head}${body}</section>`;
  });
}
// A journal costs a few commands to build, so it is read when the view opens and then twice a minute.
let journalAt = 0;
async function loadJournals(force) {
  if (state.view !== 'journal' || !state.data) return;
  if (!force && Date.now() - journalAt < 30000) return;
  journalAt = Date.now();
  const before = JSON.stringify([state.journals, state.journalFailed]);
  await Promise.all(state.data.projects.map(async (p) => {
    try { state.journals[p.slug] = (await api('/api/projects/' + encodeURIComponent(p.slug) + '/journal')).journal; state.journalFailed[p.slug] = false; }
    catch (e) { state.journalFailed[p.slug] = true; }
  }));
  if (JSON.stringify([state.journals, state.journalFailed]) !== before) drawAll();
}

// The middle of the page: a note when a filter hides cards, then the chosen view of them.
function View() {
  const d = state.data;
  if (!d) return state.failed ? empty('Not loaded yet.') : loading();
  const items = now.items;
  const shown = now.shown;
  // A filter is always said out loud, with what it hides and a way out.
  const hidden = items.filter(needsYou).length - shown.filter(needsYou).length;
  const where = state.filter === 'unsorted' ? 'unsorted cards' : state.filter ? baseName(state.filter) : '';
  const clear = () => { state.filter = null; state.query = ''; $('fd-search').value = ''; drawAll(); };
  const note = state.filter || state.query.trim() ? html`<p class="fd-filter" key="filter">
    <span>${where ? html`Showing only <span class="fd-filter-name fd-fade-x" title=${where}>${where}</span>.` : 'Showing only cards that match your search.'}${hidden > 0 ? ' ' + hidden + (hidden === 1 ? ' more needs you elsewhere.' : ' more need you elsewhere.') : ''}</span>
    ${button('Show everything', 'all', clear)}
  </p>` : null;
  const view = state.view === 'table' ? tableView(shown) : state.view === 'board' ? boardView(shown) : state.view === 'recent' ? recentView() : state.view === 'journal' ? journalView() : listView(shown);
  if (state.view === 'list') { if (note) now.present.add('note'); now.areas = bentoAreas(now.present); }
  return [note, ...view];
}


// the rail of places

// Every place as a card with its counts, Everything first and Unsorted last. A press shows only that place.
function Rail() {
  const d = state.data;
  const items = now.items;
  // Two counts, the same everywhere: new answers in bold, and the rest still open, muted.
  const counts = (f) => {
    const fresh = items.filter((it) => f(it) && isNew(it)).length;
    const open = items.filter((it) => f(it) && it.stage !== 'done' && !isNew(it)).length;
    return [{ n: fresh, icon: 'reply', label: fresh === 1 ? 'new answer' : 'new answers', tone: 'you' }, { n: open, icon: 'send', label: 'open' }];
  };
  const entry = (id, glyph, name, dot, list, hue) => html`<button type="button" key=${id === null ? 'all' : id} class="kit-btn fd-placecard" aria-pressed=${String(state.filter === id)} data-place=${id === null ? 'all' : id} style=${hue} onClick=${() => pickPlace(id)}>
    ${glyph}<span class="fd-placecard-text"><span class="fd-placecard-name"><span class="fd-fade-x">${name}</span>${dot}</span></span>
    <span class="fd-badges">${list.map((c) => c.n
      ? html`<span class=${'fd-badge' + (c.tone ? ' is-' + c.tone : '')} data-tip=${c.n + ' ' + c.label} aria-label=${c.n + ' ' + c.label}>
      ${c.tone === 'you' ? html`<span class="fd-badge-dot" aria-hidden="true"></span>` : null}${icon(c.icon)}${String(c.n)}
    </span>`
      // Jet age lists the two counts in columns under their heads, so a place with none keeps its column.
      : jetLook() ? html`<span class="fd-badge is-none" aria-hidden="true"></span>` : null)}</span>
  </button>`;
  // One dot for a place where someone is live; its tooltip names who.
  const live = (p) => {
    if (!p.live.length) return null;
    const words = p.live.map((s) => s.alias + ', ' + (s.status === 'live' ? 'working' : s.status)).join('; ');
    return html`<span class=${'fd-livedot' + (p.live.some((s) => s.status === 'live') ? ' is-live' : '')} data-tip=${words} aria-label=${words}></span>`;
  };
  const manage = () => { state.showPlaces = !state.showPlaces; state.showKeys = false; if (state.showPlaces) deselect(); drawAll(); };
  const { busy, quiet, unsorted } = railOrder();
  const place = (p) => entry(p.path, tile(p.path), p.slug, live(p), counts((it) => it.project === p.path), hueStyle(p.path));
  return [
    html`<div class="fd-rail-head" key="head"><h2>Places</h2><button type="button" class="kit-btn kit-icon-only fd-manage" aria-label="Add, rename or merge places" data-tip="Add, rename or merge places" aria-pressed=${String(state.showPlaces)} onClick=${manage}>${icon('pencil')}</button></div>`,
    ...(jetLook() && d ? dial() : []),
    ...(jetLook() && d ? [html`<p class="fd-railcols" key="cols" aria-hidden="true"><span>New</span><span>Open</span></p>`] : []),
    entry(null, html`<span class="fd-tile fd-tile-none" aria-hidden="true">${icon('all')}</span>`, 'Everything', null, counts(() => true), hueStyle(null)),
    ...(!d ? [html`<p class="fd-empty fd-loading" key="loading"><span class="kit-spin" role="img" aria-label="Loading"></span>Loading</p>`] : [
      ...busy.map(place),
      unsorted ? entry('unsorted', tile(null), 'Unsorted', null, counts((it) => !it.project), hueStyle(null)) : null,
      quiet.length && foldQuiet() ? html`<button type="button" key="quiet" class="kit-btn fd-quietplaces" aria-expanded=${String(state.showQuiet)} onClick=${() => { state.showQuiet = !state.showQuiet; drawAll(); }}>${icon('chevron', 'fd-chev')}${quiet.length === 1 ? '1 quiet place' : quiet.length + ' quiet places'}</button>` : null,
      ...(state.showQuiet || !foldQuiet() ? quiet.map(place) : []),
      d.projects.length ? null : html`<div class="fd-empty" key="none"><span>No places yet.</span>${addPlace('rail')}</div>`,
    ]),
  ];
}
// The route dial: the tower in the middle, a route to each place, every open card a dot set out by its age, and the
// agents at work in a place as jets on its route. It is a picture of the same counts the list below gives in words,
// so it is hidden from a screen reader, and a press on a route shows that place as pressing its row does.
function dial() {
  const { busy, quiet } = railOrder();
  const places = [...busy, ...quiet].slice(0, 12);
  if (!places.length) return [];
  const R = 78;
  const step = 360 / places.length;
  const pol = (r, deg) => { const t = deg * Math.PI / 180; return [+(r * Math.cos(t)).toFixed(1), +(r * Math.sin(t)).toFixed(1)]; };
  const open = now.items.filter((it) => it.stage !== 'done');
  const routes = places.map((p, i) => {
    const mid = -90 + i * step;
    const [x1, y1] = pol(R, mid - step / 2);
    const [x2, y2] = pol(R, mid + step / 2);
    const [ex, ey] = pol(R, mid);
    const [sx, sy] = pol(R + 17, mid);
    const mine = open.filter((it) => it.project === p.path);
    const dots = mine.map((it, k) => {
      const frac = 0.26 + 0.64 * Math.log(1 + Math.max(0, Date.now() / 1000 - it.ts) / 3600) / Math.log(1 + 24 * 30);
      const [x, y] = pol(R * Math.min(0.92, frac), mid + (mine.length > 1 ? (((k * 5) % mine.length) / (mine.length - 1) - 0.5) * 16 : 0));
      const you = groupOf(it) === 'you';
      return html`<g key=${it.key}>${you ? html`<circle class="d-halo" cx=${x} cy=${y} r="7"/>` : null}<circle class=${'d-dot' + (you ? ' is-you' : isNew(it) ? ' is-new' : '')} cx=${x} cy=${y} r=${you ? 3.8 : isNew(it) ? 3 : 1.8}/></g>`;
    });
    const jets = p.live.map((s, k) => { const [x, y] = pol(R * (0.78 - k * 0.2), mid); return html`<path key=${s.alias} class="d-jet" transform=${'translate(' + x + ' ' + y + ') rotate(' + (mid + 90) + ') scale(0.7)'} d="M0-10C1.6-10 2-7 2-4L11 3V5.5L2 3V8L5 10.5V12L0 11-5 12V10.5L-2 8V3L-11 5.5V3L-2-4C-2-7-1.6-10 0-10Z"/>`; });
    return html`<g class=${'d-sec' + (state.filter === p.path ? ' is-on' : '')} key=${p.path} data-sec=${p.path} onClick=${() => pickPlace(p.path)}>
      <path class="d-hit" d=${'M0 0L' + x1 + ' ' + y1 + 'A' + R + ' ' + R + ' 0 0 1 ' + x2 + ' ' + y2 + 'Z'}/>
      <path class="d-route" d=${'M0 0L' + ex + ' ' + ey}/>
      <g style=${'--h:' + hueOf(p.path)}><circle class="d-stamp" cx=${sx} cy=${sy} r="9" style=${'fill: oklch(var(--stamp-l) 0.085 ' + hueOf(p.path) + ')'}/><text class="d-letters" x=${sx} y=${sy + 2.6} text-anchor="middle" style=${'fill: oklch(var(--stamp-ink-l) 0.09 ' + hueOf(p.path) + ')'}>${stampLetters(p.path)}</text></g>
      ${dots}${jets}
    </g>`;
  });
  return [
    html`<div class="fd-dial" key="dial" aria-hidden="true"><svg viewBox="-112 -112 224 224">
      <circle class="d-rim" r=${R + 4}/><circle class="d-sea" r=${R}/>
      <circle class="d-ring" r="26"/><circle class="d-ring" r="52"/>
      ${routes}
      <circle r="10" class="d-tower"/><path d="M-4-6h8l-1.6 4h-4.8zM-1.6-1h3.2l.8 6h-4.8z" style="fill: var(--bar)"/>
    </svg></div>`,
    html`<p class="fd-dial-key" key="dialkey" aria-hidden="true"><span><i></i>Open</span><span class="is-new"><i></i>New</span><span class="is-you"><i></i>Waiting</span></p>`,
  ];
}
// The places the rail lists: those with open cards, new answers first, then by how much is open.
// A place with nothing open folds away under "quiet places", unless it is the one being looked at.
function railOrder() {
  const d = state.data;
  if (!d) return { busy: [], quiet: [], unsorted: false };
  const items = now.items;
  const stat = (p) => ({ p, fresh: items.filter((it) => it.project === p.path && isNew(it)).length, open: items.filter((it) => it.project === p.path && it.stage !== 'done').length });
  const all = d.projects.map(stat);
  const busy = all.filter((s) => s.open > 0 || state.filter === s.p.path).sort((a, b) => b.fresh - a.fresh || b.open - a.open || a.p.slug.localeCompare(b.p.slug));
  const quiet = all.filter((s) => !busy.includes(s));
  const unsorted = state.filter === 'unsorted' || items.some((it) => !it.project && it.stage !== 'done');
  return { busy: busy.map((s) => s.p), quiet: quiet.map((s) => s.p), unsorted };
}
function pickPlace(id) {
  state.filter = state.filter === id ? null : id;
  drawAll();
}
function stepPlace(dir) {
  const { busy, quiet, unsorted } = railOrder();
  const ids = [null, ...busy.map((p) => p.path), ...(unsorted ? ["unsorted"] : []), ...(state.showQuiet || !foldQuiet() ? quiet.map((p) => p.path) : [])];
  const next = ids[(ids.indexOf(state.filter) + dir + ids.length) % ids.length];
  state.filter = next;
  drawAll();
}

// the detail pane: one card, its thread, and what can be done with it

// A button that shows a place the rich way and opens the picker to change it.
const placeButton = (path, label, opts) => html`<button type="button" class="kit-btn fd-place fd-place-btn" aria-haspopup="dialog" aria-expanded="false" aria-label=${label + ': ' + (path ? baseName(path) : 'Unsorted')} onClick=${(e) => placePicker(e.currentTarget, { title: label, current: path, ...opts })}>
  ${tile(path, 'is-small')}<span>${path ? (((state.data && state.data.projects) || []).find((p) => p.path === path) || { slug: baseName(path) }).slug : 'Unsorted'}</span>${icon('chevron', 'fd-chev')}
</button>`;
const addPlace = () => button('Add a place', 'folder', (e) => placePicker(e.currentTarget, { title: 'Add a place', current: undefined, onPick: () => {} }));

// A box to write in that shows its markdown as you write. `box` is a ref that then holds it, and it answers like a textarea.
function Words({ box, start, ...props }) {
  const hold = useRef((el) => { if (el) { rich(el); if (start) el.value = start; } box.current = el || box.current; }).current;
  return html`<div ref=${hold} ...${props}></div>`;
}

// The tools any writing box carries: Attach (or paste, or drop) a file, and a Preview of how it will read.
// `area` is a ref to the box; call `onInput` from the box's input handler so an open preview follows the words.
function useWriter(area) {
  const [open, setOpen] = useState(false);
  const [, redraw] = useState(0);
  const pick = useRef(null);
  const text = open && area.current ? area.current.value : '';
  const tools = html`<div class="fd-tools">
    <button type="button" class="kit-btn fd-tool" aria-label="Attach" data-tip="Attach a file, or paste or drop one" onClick=${() => pick.current.click()}>${icon('clip')}<span>Attach</span></button>
    <button type="button" class="kit-btn fd-tool" aria-pressed=${String(open)} aria-label="Preview" data-tip="Preview how it will read" onClick=${() => setOpen(!open)}>${icon('eye')}<span>Preview</span></button>
    <input ref=${pick} type="file" multiple hidden aria-hidden="true" tabindex="-1" onChange=${() => { addFiles(area.current, [...pick.current.files]); pick.current.value = ''; }}/>
  </div>`;
  const preview = html`<div class="fd-preview" hidden=${!open} aria-live="polite">${open ? (text.trim() ? md(text) : html`<p class="fd-quiet">Nothing written yet.</p>`) : null}</div>`;
  const files = (list) => [...(list ? list.files : [])];
  const boxProps = {
    onPaste: (e) => { const fs = files(e.clipboardData); if (fs.length) { e.preventDefault(); addFiles(area.current, fs); } },
    onDragOver: (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); area.current.classList.add('is-drop'); } },
    onDragLeave: () => area.current.classList.remove('is-drop'),
    onDrop: (e) => { area.current.classList.remove('is-drop'); const fs = files(e.dataTransfer); if (fs.length) { e.preventDefault(); addFiles(area.current, fs); } },
  };
  return { tools, preview, boxProps, onInput: () => { if (open) redraw((n) => n + 1); } };
}

// A reply or follow-up box under a card (`box` says which, `id` is the card or question it belongs to). What is
// written stays in its draft until it is sent.
function ReplyBox({ box, id, placeholder, label, send }) {
  const area = useRef(null);
  const [blank, setBlank] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(() => draftSaved(box, id));
  const writer = useWriter(area);
  useLayoutEffect(() => {
    const kept = draftRead(box, id);
    area.current.value = kept;
    setBlank(kept.trim() === '');
  }, []);
  const typed = () => { setSaved(draftWrite(box, id, area.current.value)); setBlank(area.current.value.trim() === ''); writer.onInput(); };
  const go = async () => {
    if (blank || busy) return;
    setBusy(true);
    setErr('');
    const sent = area.current.value;
    try { await send(sent.trim()); } catch (e) { setErr('Not sent. ' + e.message); setBusy(false); return; }
    // Only what was sent is cleared: a newer message written while this one was out stays.
    draftSent(box, id, sent);
    setSaved(draftSaved(box, id));
    if (area.current && area.current.value === sent) { area.current.value = ''; setBlank(true); }
    // The box may have closed while the message was out; the desk still reads the change straight away.
    refresh();
    setBusy(false);
  };
  const keys = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !blank && !busy) { e.preventDefault(); go(); } };
  return html`<div class="fd-reply-box">
    <${Words} box=${area} class="fd-draft" data-keeps=${box} aria-label=${placeholder} placeholder=${placeholder} data-draft="detail" onInput=${typed} onKeyDown=${keys} ...${writer.boxProps}/>
    ${writer.preview}
    <div class="fd-reply-foot">
      ${writer.tools}
      ${unsavedNote(saved)}
      <p class="fd-err" role="alert">${err || null}</p>
      ${signChip(box === 'answer' ? 'answers' : 'followups')}
      <button type="button" class="kit-btn fd-send" disabled=${blank || busy} onClick=${go}>${icon('send')}<span>${label}</span>${kbd('⌘↵')}</button>
    </div>
  </div>`;
}

// Approve or Reject an agent's request, with an optional comment carried in the answer.
function ApprovalBox({ ask }) {
  const area = useRef(null);
  const [err, setErr] = useState('');
  const busy = deciding.has(ask.msgId);
  const go = async (approve) => {
    if (busy) return;
    setErr('');
    try {
      if (await decideOnce(ask, approve, area.current.value)) refresh();
    } catch (e) { setErr('Not sent. ' + e.message); }
  };
  // Said as the comment is typed, before Approve or Reject is pressed: the longer of the two lines counts.
  const typed = () => { draftWrite('answer', ask.msgId, area.current.value); setErr(overLimit(false, area.current.value) || overLimit(true, area.current.value)); };
  // The same draft an answer to this request kept, so words written before it showed as an approval come back.
  useLayoutEffect(() => { area.current.value = draftRead('answer', ask.msgId); typed(); }, []);
  return html`<div class="fd-approval">
    <textarea ref=${area} class="fd-draft" data-keeps="answer" rows="1" aria-label="Comment, optional" placeholder="Comment, optional" data-draft="detail" onInput=${typed}></textarea>
    <div class="fd-approval-foot">
      <p class="fd-err" role="alert">${err || null}</p>
      ${signChip('answers')}
      <button type="button" class="kit-btn fd-reject" data-act="reject" disabled=${busy} onClick=${() => go(false)}>${icon('close')}<span>Reject</span></button>
      <button type="button" class="kit-btn fd-send fd-approve" data-act="approve" disabled=${busy} onClick=${() => go(true)}>${icon('check')}<span>Approve</span></button>
    </div>
  </div>`;
}

function KeysSheet() {
  return [
    html`<div class="fd-detail-head"><h2>Keyboard</h2>${quick('Close', 'close', () => { state.showKeys = false; drawAll(); }, 'Esc')}</div>`,
    html`<dl class="fd-keys">${KEYS.map(([k, what]) => [html`<dt>${k.split(' ').map((x) => kbd(x))}</dt>`, html`<dd>${what}</dd>`])}</dl>`,
  ];
}

// The place manager: every place as one row. The name renames on a click; Merge folds it into another through the picker.
function PlacesSheet() {
  const places = (state.data && state.data.projects) || [];
  const [renaming, setRenaming] = useState(null);
  const [nameSaved, setNameSaved] = useState(true);
  const field = useRef(null);
  const finished = useRef(false);
  useLayoutEffect(() => { if (renaming && field.current) { finished.current = false; field.current.focus(); field.current.select(); setNameSaved(draftSaved('place-name', renaming)); } }, [renaming]);
  const rename = (p) => {
    if (finished.current) return;
    finished.current = true;
    const name = field.current.value.trim();
    if (!name || name === p.slug) { draftDrop('place-name', p.path); setRenaming(null); return; }
    renamePlace(p, name, () => flash('Renamed to ' + name + '.')).then(() => setRenaming(null));
  };
  const nameCell = (p) => renaming === p.path
    ? html`<input ref=${field} class="fd-pick-rename" data-keeps="place-name" defaultValue=${nameDraft(p)} aria-label=${'New name for ' + p.slug} onInput=${(e) => setNameSaved(nameTyped(p)(e))} onKeyDown=${(e) => {
      if (e.key === 'Enter') { e.preventDefault(); rename(p); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finished.current = true; draftDrop('place-name', p.path); setRenaming(null); }
    }} onBlur=${() => rename(p)}/>${unsavedNote(nameSaved)}`
    : html`<button type="button" class="fd-placerow-name" data-tip="Rename" aria-label=${'Rename ' + p.slug} onClick=${() => setRenaming(p.path)}>${p.slug}${icon('pencil', 'fd-placerow-pen')}</button>`;
  const merge = (p) => button('Merge into', 'folder', (e) => placePicker(e.currentTarget, { title: 'Merge ' + p.slug + ' into', exclude: [p.path], current: null, onPick: (to) => to && act(async () => {
    const r = await api('/api/places/merge', { from: p.path, into: to.project });
    flash('Moved ' + r.moved + (r.moved === 1 ? ' card' : ' cards') + ' from ' + p.slug + ' to ' + baseName(to.project) + '.');
  }) }), { cls: 'fd-placerow-merge' });
  const rows = places.map((p) => html`<section class="fd-placerow" data-place-row=${p.path} key=${p.path}>
    ${tile(p.path)}<div class="fd-placerow-text">${nameCell(p)}<span class="fd-placerow-path">${homePath(p.path)}</span></div>
    ${agentDots(p)}${p.open ? html`<span class="fd-pick-count" data-tip=${p.open + ' open'}>${String(p.open)}</span>` : null}${places.length > 1 ? merge(p) : null}
  </section>`);
  return [
    html`<div class="fd-detail-head"><h2>Places</h2><div class="fd-sheet-tools">${addPlace()}${quick('Close', 'close', () => { state.showPlaces = false; drawAll(); }, 'Esc')}</div></div>`,
    rows.length ? html`<div class="fd-placerows">${rows}</div>` : empty('No places yet.'),
  ];
}

// Move, Copy and a gcc proposal are rare, so they sit under one More menu in the open card, named in words.
// The menu opens in the page's floating layer, like every other menu, so the open card behind it is inert.
function moreMenu(card) {
  const go = (how, to) => to && act(async () => {
    const copyId = newId();
    const copySigned = how === 'copy' ? await signing({ id: copyId, verb: card.verb, project: to.project, session: null, text: card.text + '\n\nCopied from FD-' + card.ref + '.' }) : {};
    const r = await api('/api/cards/' + card.id + '/' + how, { project: to.project, ...(how === 'move' && unsentCard(card) ? await signCard(card, { project: to.project, session: null }) : {}), ...(copySigned.sig ? { id: copyId, ...copySigned } : {}) });
    flash((how === 'move' ? 'Moved ' + refWord(card) : 'Copied ' + refWord(card) + ' as ' + refWord(r.card)) + ' to ' + baseName(to.project) + '.');
  });
  const anchor = () => document.querySelector('#fd-detail .fd-morebtn');
  const opener = (how, word, glyph) => ({ id: how, act: how, label: word + ' to another place', glyph,
    pick: () => placePicker(anchor(), { title: word + ' ' + refWord(card) + ' to', exclude: card.project ? [card.project] : [], current: null, onPick: (to) => go(how, to) }) });
  const items = [opener('move', 'Move', 'folder'), opener('copy', 'Copy', 'copy'), { id: 'proposal', act: 'proposal', label: 'Draft a gcc proposal', glyph: 'goal', pick: () => openProposal(card) }];
  const open = !!(menu.opts && menu.opts.card === card.id);
  return html`<span class="fd-morewrap">
    <button type="button" class="kit-btn fd-morebtn" aria-haspopup="menu" aria-expanded=${String(open)} onClick=${(e) => openMenu(e.currentTarget, { label: 'More for this card', cls: 'fd-more-menu', end: true, min: 230, card: card.id, items })}><span>More</span>${icon('chevron', 'fd-chev')}</button>
  </span>`;
}
// The open card's More menu belongs to that card: leaving the card closes it.
function closeCardMenu() { if (menu.opts && menu.opts.card) closeMenu(false); }

// A card not yet sent opens as something to rewrite: its kind, its words, its place, and Save, Send or Discard.
function Editor({ it }) {
  const card = it.card;
  const area = useRef(null);
  // Words keeps the box after this pane closes, so a save that finishes later (a place added through the
  // picker, say) still sends this draft's own words.
  const writer = useWriter(area);
  const [saved, setSaved] = useState(() => draftSaved('edit', card.id));
  // Words not yet saved come back into the box; the box keeps them as they are typed, and only a save, a send or a
  // discard ends them. Words equal to what the card holds are nothing to keep.
  useLayoutEffect(() => {
    const kept = draftRead('edit', card.id);
    if (kept && kept !== card.text && area.current) { area.current.value = kept; writer.onInput(); }
    else if (kept) draftDrop('edit', card.id);
  }, []);
  const typed = () => { setSaved(draftWrite('edit', card.id, area.current.value === card.text ? '' : area.current.value)); writer.onInput(); };
  // A card waiting to go out is signed again over its new words or place; a draft is signed when it is sent.
  const save = (patch) => act(async () => { await api('/api/cards/' + card.id + '/edit', { ...patch, ...(it.stage === 'draft' ? {} : await signCard(card, patch)) }); if ('text' in patch) draftSent('edit', card.id, patch.text); });
  const sendNow = () => act(async () => {
    const text = area.current.value;
    await api('/api/cards/' + card.id + '/edit', { text });
    await api('/api/cards/' + card.id + '/send', await signCard(card, { text }));
    draftSent('edit', card.id, text);
  });
  const keys = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save({ text: area.current.value }); }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && it.stage === 'draft') { e.preventDefault(); sendNow(); }
  };
  const armed = state.armed === it.key;
  return [
    html`<div class="fd-kinds" role="radiogroup" aria-label="Kind of card">${KINDS.map((k) => html`<button type="button" role="radio" class="kit-btn fd-kind" aria-checked=${String(k.verb === card.verb)} onClick=${() => save({ verb: k.verb, text: area.current.value })}>${icon(k.icon)}<span>${k.word}</span></button>`)}</div>`,
    html`<div class="fd-reply-box">
      <${Words} box=${area} start=${card.text} class="fd-draft fd-edit" aria-label="Card text" data-keeps="edit" data-draft=${'edit:' + card.id} onInput=${typed} onKeyDown=${keys} ...${writer.boxProps}/>
      ${writer.preview}
      ${writer.tools}
      ${unsavedNote(saved)}
    </div>`,
    html`<p class="fd-label">Place</p>`,
    html`<div class="fd-chips">${placeButton(card.project || null, 'Place for ' + refWord(card), { unsorted: true, onPick: (to) => save({ project: to ? to.project : null, session: null, text: area.current.value }) })}</div>`,
    html`<p class="fd-err" role="alert"></p>`,
    html`<div class="fd-actions">
      ${button('Save', 'save', () => save({ text: area.current.value }), { key: '⌘S' })}
      ${it.stage === 'draft' ? button(card.backlog ? 'Send now' : 'Send', 'send', sendNow, { cls: 'fd-send', key: '⌘↵' }) : null}
      ${button(armed ? 'Confirm discard' : 'Discard', 'close', () => withdraw(it), { cls: armed ? 'is-armed' : '', key: 'x' })}
    </div>`,
  ];
}

// A card becomes a gcc proposal in steps the owner drives: pick a model, read the draft, change it, file it.
const PROPOSAL_KINDS = ['hooks', 'scripts', 'skills', 'config', 'docs', 'other'];
const PROPOSAL_EFFORTS = ['small', 'medium', 'large'];
function setProposal(patch) { state.proposal = patch && { ...state.proposal, ...patch }; drawAll(); }
// The proposal's fields are kept as one draft under the card, from the moment the model hands them over, so what the
// owner wrote or changed (and what the model cost) is there when the proposal opens again, even after a reload.
function proposalKept(id) {
  try {
    const d = JSON.parse(draftRead('proposal', id));
    return d && typeof d.title === 'string' && typeof d.body === 'string' && Array.isArray(d.tags) ? d : null;
  } catch (e) { return null; }
}
const proposalFields = (id, patch) => {
  const read = (name) => { const el = document.querySelector('[data-draft="prop-' + name + ':' + id + '"]'); return el ? el.value : ''; };
  return { title: read('title'), body: read('body'), category: read('category'), effort: read('effort'), tags: read('tags').split(/[\s,]+/).filter(Boolean), ...patch };
};
const proposalKeep = (id, patch) => {
  const f = proposalFields(id, patch);
  const p = state.proposal && state.proposal.id === id ? state.proposal : {};
  return draftWrite('proposal', id, JSON.stringify({ ...f, by: p.by || null, model: p.model || null }));
};
async function openProposal(card) {
  const kept = proposalKept(card.id);
  state.proposal = { id: card.id, phase: 'pick', models: [], model: null, draft: null, error: null };
  // Words kept from before open the editor at once; the models are read behind it for Write it again.
  if (kept) { const { by, model, ...draft } = kept; setProposal({ phase: 'edit', draft, by: by || null, model: model || null }); }
  try {
    const { models } = await api('/api/proposals/models');
    if (!state.proposal || state.proposal.id !== card.id) return;
    setProposal(models.length ? { models, model: kept && models.includes(kept.model) ? kept.model : models[0] } : kept ? {} : { error: 'Drafting proposals is not set up on this desk.' });
  } catch (e) { if (state.proposal && state.proposal.id === card.id) setProposal({ error: e.message }); }
}
// Which model answered, at what effort and for how much, as one short line.
function modelLine(by, fallback) {
  if (!by || !by.model) return fallback || 'the model';
  return by.model + ', ' + by.effort + ' effort' + (typeof by.costUsd === 'number' ? ', $' + by.costUsd.toFixed(4) : '');
}
async function draftIt(card) {
  const p = state.proposal;
  setProposal({ phase: 'drafting', error: null });
  try {
    const { draft, by } = await api('/api/cards/' + card.id + '/proposal/draft', { model: p.model });
    if (state.proposal && state.proposal.id === card.id) {
      draftWrite('proposal', card.id, JSON.stringify({ ...draft, by: by || null, model: p.model }));
      setProposal({ phase: 'edit', draft, by: by || null });
    }
  } catch (e) { if (state.proposal) setProposal({ phase: 'pick', error: e.message }); }
}
async function fileIt(card) {
  // What the fields hold now is the kept draft, so it is what goes out and what a later change is told apart from.
  proposalKeep(card.id);
  const sent = draftRead('proposal', card.id);
  const draft = proposalFields(card.id);
  setProposal({ phase: 'filing', error: null, draft });
  try {
    const r = await api('/api/cards/' + card.id + '/proposal/file', draft);
    draftSent('proposal', card.id, sent);
    state.proposal = null;
    flash(r.said);
    drawAll();
  } catch (e) {
    if (state.proposal) setProposal({ phase: 'edit', error: e.message });
  }
}
// A short fixed choice is a row of chips, the same as the model choice above it, never a plain select.
function Choice({ name, label, options, value, picked }) {
  const [now, setNow] = useState(value);
  return html`<div class="fd-prop-field">
    <span class="fd-label">${label}</span>
    <div class="fd-chips" role="radiogroup" aria-label=${label}>${options.map((o) => html`<button type="button" role="radio" class="kit-btn fd-chip" aria-checked=${String(o === now)} onClick=${() => { setNow(o); picked(o); }}>${o}</button>`)}</div>
    <input type="hidden" data-draft=${name} value=${now}/>
  </div>`;
}
function ProposalPanel({ card }) {
  const [saved, setSaved] = useState(() => draftSaved('proposal', card.id));
  const p = state.proposal && state.proposal.id === card.id ? state.proposal : null;
  if (!p) return null;
  const head = html`<div class="fd-detail-head"><p class="fd-label">gcc proposal from this card</p>${quick('Close the proposal', 'close', () => setProposal(null))}</div>`;
  const err = p.error ? html`<p class="fd-err" role="alert">${p.error}</p>` : null;
  if (p.phase === 'pick' || p.phase === 'drafting') {
    return html`<section class="fd-proposal" data-proposal=${p.phase} key="pick">
      ${head}
      <p class="fd-quiet">Pick the model that writes the draft. Nothing is filed until you approve it.</p>
      ${p.models.length ? html`<div class="fd-chips" role="radiogroup" aria-label="Model">${p.models.map((m) => html`<button type="button" role="radio" class="kit-btn fd-chip" aria-checked=${String(m === p.model)} disabled=${p.phase === 'drafting'} onClick=${() => setProposal({ model: m })}>${m}</button>`)}</div>` : null}
      ${err}
      ${p.model ? html`<div class="fd-actions">${p.phase === 'drafting'
        ? html`<p class="fd-quiet" role="status">${'Writing the draft with ' + p.model + '. This can take a minute.'}</p>`
        : button('Write the draft with ' + p.model, 'pencil', () => draftIt(card), { cls: 'fd-send', act: 'proposal-draft' })}</div>` : null}
    </section>`;
  }
  const f = p.draft;
  const key = (name) => 'prop-' + name + ':' + card.id;
  const keep = (patch) => setSaved(proposalKeep(card.id, patch));
  return html`<section class="fd-proposal" data-proposal=${p.phase} key="edit" onInput=${() => keep()}>
    ${head}
    <p class="fd-quiet" data-by="1">${'Written by ' + modelLine(p.by, p.model) + '. Change anything that is wrong, then file it.'}</p>
    <label class="fd-prop-field"><span class="fd-label">Title</span><input class="fd-prop-input" data-keeps="proposal" data-draft=${key('title')} defaultValue=${f.title}/></label>
    <label class="fd-prop-field"><span class="fd-label">What to change and why</span><textarea class="fd-prop-input" data-keeps="proposal" rows="6" data-draft=${key('body')}>${f.body}</textarea></label>
    <div class="fd-prop-pair">
      <${Choice} name=${key('category')} label="Part of the gcc" options=${PROPOSAL_KINDS} value=${f.category} picked=${(o) => keep({ category: o })}/>
      <${Choice} name=${key('effort')} label="Effort" options=${PROPOSAL_EFFORTS} value=${f.effort} picked=${(o) => keep({ effort: o })}/>
    </div>
    <label class="fd-prop-field"><span class="fd-label">Tags, separated by spaces</span><input class="fd-prop-input" data-keeps="proposal" data-draft=${key('tags')} defaultValue=${f.tags.join(' ')}/></label>
    ${err}
    <div class="fd-actions">
      ${button(p.phase === 'filing' ? 'Filing the proposal' : 'File the proposal', 'check', () => fileIt(card), { cls: 'fd-send', disabled: p.phase === 'filing', act: 'proposal-file' })}
      ${button('Write it again', 'pencil', () => { setSaved(draftDrop('proposal', card.id)); setProposal({ phase: 'pick', error: null }); }, { disabled: p.phase === 'filing' })}
      ${unsavedNote(saved && draftSaved('proposal', card.id))}
    </div>
  </section>`;
}

// The open card's head: its number (a copy button), its words as the title and Close. Under it, for an
// answer, the three things the owner does next, each with its key.
function detailHead(it) {
  const close = quick('Close', 'close', () => { deselect(); drawAll(); }, 'Esc');
  if (it.type !== 'card') return html`<div class="fd-detail-head"><div class="fd-detail-id">${stagePip(it)}</div>${close}</div>`;
  const first = plain(it.card.text).split('\n')[0];
  const answered = it.stage === 'answered';
  // A card no agent holds can be moved between Now and Backlog from here, or with b.
  const when = canMoveWhen(it) ? whenControl(it.card.backlog ? 'backlog' : 'now', (id) => { if ((id === 'backlog') !== !!it.card.backlog) toggleWhen(it); }, { id: 'fd-card-when', label: 'When this card is worked on' }) : null;
  return html`<div class="fd-detail-head">
    <div class="fd-detail-id">${refChip(it.card, true)}<h2 class="fd-detail-title" title=${first}><span class="fd-fade-x">${first}</span></h2></div>
    <div class="fd-detail-tools">${when}${close}</div>
    ${answered ? html`<div class="fd-pane-acts">
      ${button('Done', 'check', () => done(it), { cls: 'fd-act-done', key: 'e', act: 'done' })}
      ${button('Reply', 'reply', () => focusDraft('detail'), { key: 'r', act: 'reply' })}
      ${it.unread ? button('Keep unread', 'unread', () => keepUnread(it), { key: 'u', act: 'keep-unread' }) : null}
      ${moreMenu(it.card)}
    </div>` : null}
  </div>`;
}
// An answer that was only a receipt goes back to the agent, which is asked for the real answer.
// A newer reply may have come in meanwhile; the desk refuses then, and the card is read again.
function notAnswer(it, msgId) {
  return act(async () => {
    try {
      await api('/api/cards/' + it.card.id + '/not-answer', { msgId });
      flash(refWord(it.card) + ' is back with ' + (target(it.card) || 'its agent') + '.');
    } catch (e) {
      if (e.status !== 409) throw e;
      flash('Not set aside: a newer answer came in.', true);
      await loadThread(it.card.id);
    }
  });
}
// One message of the thread with who sent it and when. The newest is drawn whole; earlier ones fold
// to two lines and open on a press.
function turnWho(e) {
  if (e.kind === 'sent') return html`<p class="fd-turn-who">${icon('user')}<b>You sent</b>${e.ts ? html`<span class="fd-time">${ago(e.ts)}</span>` : null}</p>`;
  return html`<p class="fd-turn-who">${face(e.from)}<b class="fd-back-name">${e.from}</b><span>${e.kind === 'progress' ? 'said' : 'answered'}</span>${e.ts ? html`<span class="fd-time">${ago(e.ts)}</span>` : null}</p>`;
}
function detailBody(it) {
  if (isApproval(it)) {
    return [
      html`<div class="fd-back fd-newest fd-approval-ask">
        <p class="fd-back-who">${face(it.ask.from)}<span class="fd-back-name">${it.ask.from}</span>asks your approval<span class="fd-time">${ago(it.ts)}</span></p>
        <p class="fd-back-body">${it.ask.body}</p>
      </div>`,
      html`<${ApprovalBox} key=${it.ask.msgId} ask=${it.ask}/>`,
    ];
  }
  if (it.type === 'ask') {
    return [
      html`<div class="fd-back fd-newest">
        <p class="fd-back-who">${face(it.ask.from)}<span class="fd-back-name">${it.ask.from}</span>asks you<span class="fd-time">${ago(it.ts)}</span></p>
        <p class="fd-back-body">${it.ask.body}</p>
      </div>`,
      html`<${ReplyBox} box="answer" id=${it.ask.msgId} placeholder="Write your answer" label="Answer" send=${(text) => sendAnswer(it.ask, text)}/>`,
    ];
  }
  const card = it.card;
  const s = stageInfo(it);
  const days = stalledDays(it);
  const meta = html`<div class="fd-detail-meta">
    <span class="fd-kindmark">${icon(it.kind.icon)}${it.kind.word}</span>
    ${card.project ? html`<span class="fd-where-chip">${tile(card.project, 'is-small')}${baseName(card.project)}</span>` : null}
    ${laneChip(card)}
    ${card.backlog || (it.stage === 'answered' && jetLook()) ? null : html`<span class=${'fd-statechip' + (s.tone ? ' is-' + s.tone : '')}>${icon(s.icon)}${s.word}</span>`}
    ${it.stage === 'answered' ? null : moreMenu(card)}
  </div>`;
  const where = it.stage === 'gated'
    ? html`<div class="fd-where is-warn is-gate" data-gate="1">
      <div class="fd-gate-row">${icon('alert')}<span><b>${card.needsOwner.by + ' needs you: '}</b>${card.needsOwner.why}</span></div>
      <div class="fd-gate-act">${button('Not needed', 'check', () => act(() => api('/api/cards/' + card.id + '/ungate', {})))}</div>
    </div>`
    : foreignWriter(card) ? html`<p class="fd-where is-warn" data-foreign="1">${icon('alert')}<b>${s.word}</b><span>${whereabouts(card)}</span></p>`
    // An answer needs no line saying so: the answer itself comes next. A card in the backlog says it in its own control above.
    : it.stage === 'answered' || card.backlog ? null
    : days ? html`<p class="fd-where is-warn" data-stall="1">${icon('clock')}<b>${'No answer for ' + days + ' days'}</b>${whereabouts(card) ? html`<span class="fd-where-more">${whereabouts(card)}</span>` : null}</p>`
    : html`<p class=${'fd-where' + (s.tone ? ' is-' + s.tone : '')}>${icon(s.icon)}<b>${s.word}</b>${whereabouts(card) ? html`<span class="fd-where-more">${whereabouts(card)}</span>` : null}</p>`;
  // An answer goes straight under the actions; its kind, place and state wait below it.
  const head = it.stage === 'answered' ? [] : [meta, where];
  const held = groupOf(it) === 'held';
  // The version is taken when the picker opens: that is the card the owner was looking at.
  const elsewhere = (e) => {
    const drawn = [{ it, version: drawnVersion(it) }];
    placePicker(e.currentTarget, { title: 'Send ' + refWord(card) + ' to', exclude: card.project ? [card.project] : [], current: null, onPick: (to) => to && moveAll(drawn, to) });
  };
  // A card never sent can still be rewritten: a draft, an unsorted card, or one held for want of a live agent. Its
  // Place chip and Save change the place with the words, as on main; there is no second way to send it elsewhere.
  const unsent = it.stage === 'draft' || ((it.stage === 'unsorted' || it.stage === 'waiting') && card.attempts === 0);
  if (unsent) return [...head, html`<${Editor} it=${it}/>`, html`<${ProposalPanel} card=${card}/>`, html`<${Neighbours} it=${it}/>`];
  const thread = (state.threads[card.id] || []).filter((e) => e.kind !== 'notice');
  // Until the full thread arrives, show what the list already knows: the card and its latest answer.
  const said = thread.length ? thread : [{ kind: 'sent', from: 'user', body: card.text }, ...(it.reply ? [it.reply] : [])];
  const extra = state.extras[card.id] || { links: [], mentionedBy: [], files: {} };
  // Quoting puts the agent's words into the follow-up box, marked as a quote, ready to answer under.
  const quote = (e) => { const area = document.querySelector('[data-draft="detail"]'); if (!area) return; area.value = (area.value ? area.value.trimEnd() + '\n\n' : '') + e.body.split('\n').map((l) => '> ' + l).join('\n') + '\n\n'; area.dispatchEvent(new Event('input', { bubbles: true })); area.focus(); };
  // The newest reply leads, so nothing said after it (a progress note, a follow-up) can fold an answer away; those sit
  // under it, newest first. With no reply yet the agent's newest word leads, and with none, what the owner sent.
  const at = said.findLastIndex((e) => e.kind === 'reply');
  const lead = at >= 0 ? said[at] : said.findLast((e) => e.kind !== 'sent') || said[said.length - 1];
  const earlier = said.filter((e) => e !== lead).reverse();
  const open = it.stage !== 'done';
  // The record keeps the newest reply this pane has drawn, whole in the lead or opened under Earlier on this card.
  // A progress note or a follow-up that takes the lead does not unsee it; only leaving the card clears it.
  const drew = said.filter((e) => e.kind === 'reply' && e.msgId && (e === lead || state.earlier.has(e.msgId))).pop();
  if (drew && said.findIndex((e) => e.msgId === drawn.get(it.key)) < said.indexOf(drew)) drawn.set(it.key, drew.msgId);
  const receipt = it.stage === 'answered' && lead.kind === 'reply' && lead.msgId && it.reply && lead.msgId === it.reply.msgId;
  const newest = lead.kind === 'sent'
    ? html`<div class="fd-turn-you fd-newest">${turnWho(lead)}<div class="fd-said">${md(lead.body)}</div></div>`
    : html`<div class="fd-back fd-newest">
      <div class="fd-back-who">
        ${face(lead.from)}<span class="fd-back-name">${lead.from}</span>${lead.kind === 'progress' ? 'said' : 'answered'}${lead.ts ? html`<span class="fd-time">${ago(lead.ts)}</span>` : null}
      </div>
      <div class="fd-back-body">${md(lead.body)}</div>
      ${fileList(extra.files[lead.msgId])}
      ${receipt || (open && card.routedTo) ? html`<div class="fd-back-tools">
        ${receipt ? html`<button type="button" class="fd-notanswer" data-act="not-answer" data-tip="Only a receipt: put the card back with the agent" onClick=${() => notAnswer(it, lead.msgId)}>${icon('clock')}Not an answer yet</button>` : null}
        ${open && card.routedTo ? html`<button type="button" class="fd-quote" data-tip="Quote this in your follow-up" onClick=${() => quote(lead)}>${icon('reply')}Quote</button>` : null}
      </div>` : null}
    </div>`;
  const fold = (e, i) => {
    const id = e.msgId || 'turn:' + i;
    const shown = state.earlier.has(id);
    const flip = () => { if (shown) state.earlier.delete(id); else state.earlier.add(id); drawAll(); };
    return html`<div class=${'fd-earlier-item' + (e.kind === 'sent' ? ' is-you' : '') + (shown ? ' is-open' : '')} key=${id}>
      <button type="button" class="fd-earlier-head" aria-expanded=${String(shown)} onClick=${flip}>${turnWho(e)}${icon('chevron', 'fd-chev')}</button>
      ${shown ? html`<div class=${e.kind === 'sent' ? 'fd-said' : 'fd-back-body'}>${md(e.body)}</div>${fileList(extra.files[e.msgId])}`
        : html`<p class="fd-earlier-text fd-clip" onClick=${flip}>${plain(e.body)}</p>`}
    </div>`;
  };
  const related = [...extra.links.map((c) => ({ c, word: 'Mentions' })), ...extra.mentionedBy.map((c) => ({ c, word: 'Mentioned by' }))];
  const about = () => { const area = $('fd-text'); area.value = 'Re ' + refWord(card) + ': '; area.dispatchEvent(new Event('input', { bubbles: true })); if (card.project) setPlace({ project: card.project, session: null }); area.focus(); };
  const armed = state.armed === it.key;
  return [...head, html`<div class="fd-thread">${newest}</div>`,
    it.stage === 'answered' ? meta : null,
    earlier.length ? html`<div class="fd-earlier"><p class="fd-label">Earlier on this card<span class="fd-count">${String(earlier.length)}</span></p>${earlier.map(fold)}</div>` : null,
    related.length ? html`<div class="fd-related"><p class="fd-label">Linked cards</p>${related.map(({ c, word }) => html`<button type="button" class="kit-btn fd-relcard" onClick=${() => openRef(c.ref)}><span class="fd-ref is-flat">${'FD-' + c.ref}</span><span class="fd-relcard-word">${word}</span><span class="fd-relcard-text">${plain(c.text)}</span></button>`)}</div>` : null,
    !open ? html`<div class="fd-actions">${button('New card about this', 'pencil', about)}</div>` : null,
    it.stage === 'unsorted' ? html`<div class="fd-actions">${button('Send to', 'send', (e) => placePicker(e.currentTarget, { title: 'Send ' + refWord(card) + ' to', current: null, onPick: (to) => to && assign(it, to.project) }), { cls: 'fd-send', act: 'send-to' })}</div>` : null,
    // A held card has nobody to write to, so the way out is another place.
    held ? html`<div class="fd-actions">${button('Send to another place', 'move', elsewhere, { cls: 'fd-send', act: 'send-elsewhere' })}</div>` : null,
    html`<${ProposalPanel} card=${card}/>`,
    html`<${Neighbours} it=${it}/>`,
    // The follow-up box and the card's actions stay pinned at the bottom of a long thread.
    open ? html`<div class="fd-detail-foot">
      ${card.routedTo && !held ? html`<${ReplyBox} box="followup" id=${card.id} placeholder="Write a follow-up" label="Send" send=${(text) => sendFollowUp(card, text)}/>` : null}
      ${it.stage !== 'answered' ? html`<div class="fd-actions">${button(armed ? 'Confirm withdraw' : 'Withdraw', 'close', () => withdraw(it), { cls: armed ? 'is-armed' : '', key: 'x' })}</div>` : null}
    </div>` : null];
}
// Other open cards from the same place, listed in the room a short thread leaves in the open card. The box takes only
// the spare height (it has none when the thread needs the room), and the rows that do not fit are hidden whole.
function Neighbours({ it }) {
  if (!jetLook() || it.type !== 'card' || !it.project) return null;
  const rank = (x) => needsYou(x) ? 0 : 1;
  const all = now.items.filter((x) => x.type === 'card' && x.project === it.project && x.key !== it.key && x.stage !== 'done');
  if (!all.length) return null;
  const list = [...all].sort((a, b) => rank(a) - rank(b) || b.ts - a.ts).slice(0, 12);
  const name = (((state.data && state.data.projects) || []).find((p) => p.path === it.project) || { slug: baseName(it.project) }).slug;
  return html`<section class="fd-neighbours" aria-label=${'Also in ' + name}>
    <p class="fd-label">${'Also in ' + name}<span class="fd-count">${String(all.length)}</span></p>
    ${list.map((x) => html`<button type="button" class=${'fd-nrow in-' + groupOf(x)} key=${x.key} data-neighbour=${x.key} onClick=${() => select(x.key)}><span class="fd-nrow-mark" aria-hidden="true"></span><span class="fd-ref">${refWord(x.card)}</span><span class="fd-nrow-text">${plain(x.text)}</span><span class="fd-time">${ageParts(x.ts).short}</span></button>`)}
  </section>`;
}
function fitNeighbours() {
  const box = document.querySelector('#fd-detail .fd-neighbours');
  if (!box) return;
  const rows = [...box.querySelectorAll('.fd-nrow')];
  box.hidden = false;
  rows.forEach((r) => { r.hidden = false; });
  const head = box.querySelector('.fd-label').offsetHeight + 8;
  const per = rows.length ? rows[0].offsetHeight + 1 : 30;
  const fit = Math.max(0, Math.floor((box.clientHeight - head - 6) / per));
  rows.forEach((r, i) => { r.hidden = i >= fit; });
  // With no room for two rows the whole list steps aside, and takes none of the pane's gaps with it.
  box.hidden = fit < 2;
}
// What the pane beside the list shows: the keys, the place manager, or the picked card. Each one is keyed,
// so moving to another card starts its pane fresh while a poll only updates what changed.
function Detail() {
  if (state.showKeys) return html`<${KeysSheet} key="keys"/>`;
  if (state.showPlaces) return html`<${PlacesSheet} key="places"/>`;
  const it = state.sel ? findItem(state.sel) : null;
  if (!it) return null;
  return html`<${CardPane} key=${it.key} it=${it}/>`;
}
const CardPane = ({ it }) => [detailHead(it), ...detailBody(it)];
// The pane's frame around its contents: shown or not, with the dimmed work behind it on a narrow screen.
let paneShows = '';
function framePane() {
  const pane = $('fd-detail');
  const picked = state.sel ? findItem(state.sel) : null;
  const show = state.showKeys || state.showPlaces || !!picked;
  pane.style.setProperty('--h', picked && picked.project ? hueOf(picked.project) : 250);
  pane.hidden = !show;
  $('fd-scrim').hidden = !show;
  $('fd-shell').classList.toggle('has-detail', show);
  $('fd-keys').setAttribute('aria-expanded', String(state.showKeys));
  const shows = !show ? '' : state.showKeys ? 'keys' : state.showPlaces ? 'places' : String(state.sel);
  // Moving from one open card to the next slides the new one in; the first open uses the pane's own entrance.
  if (shows && paneShows && shows !== paneShows) moveIn(pane, 14);
  paneShows = shows;
}

// drawing

// Long text in a dense row is faded at the bottom, and a long name or path at its end, instead of being cut with dots.
function markClipped(root) {
  root.querySelectorAll('.fd-clip, .fd-clip3').forEach((p) => p.classList.toggle('is-long', p.scrollHeight > p.clientHeight + 1));
  root.querySelectorAll('.fd-pick-name, .fd-pick-path, .fd-placerow-path, .fd-fade-x, .fd-detail-title, .fd-linetop > .fd-pip, .fd-linetop > .fd-with, .fd-cardhead > :is(.fd-agent, .fd-verb, .fd-place-word, .fd-kindmark, .fd-pip)').forEach((p) => p.classList.toggle('is-long', p.scrollWidth > p.clientWidth + 1));
}
function focusDraft(key) { const a = document.querySelector('[data-draft="' + key + '"]'); if (a) a.focus(); }

// What the regions draw from on this pass: every item, and the ones the place and the search let through.
const now = { items: [], shown: [], present: new Set(), areas: "" };
// The parts of the page drawn from `state`, each into its own fixed element. Drawing is synchronous,
// so code that changes the state can focus or measure what it just drew on the next line.
const REGIONS = [['#fd-views', ViewTabs], ['#fd-rail', Rail], ['#fd-view', View], ['#fd-detail', Detail], ['.fd-capture', Capture], ['#fd-float', Float], ['#fd-modal', Settings]];
if (far) {
  const bar = document.createElement('section');
  bar.className = 'fd-lock';
  bar.setAttribute('aria-label', 'Lock');
  document.querySelector('.fd-capture').before(bar);
  REGIONS.push(['.fd-lock', LockBar]);
  // A part can redraw itself without the whole page drawing, so new controls are caught as they appear.
  new MutationObserver(syncLock).observe(document.body, { childList: true, subtree: true });
}
function paint() {
  now.items = buildItems();
  now.shown = visible(now.items);
  if (closeArmed() && state.armed !== closeScope(now.shown.filter((it) => groupOf(it) === 'read'))) disarmCloseAll();
  if (state.data) $('fd-view').dataset.view = state.view;
  framePane();
  // Reordering rows moves their elements, and a row that changes group is a new element in its new
  // group; either way the browser drops focus, so the keyboard is put back on the same card.
  const was = document.activeElement;
  const sel = was && was.closest && was.closest('#fd-view') && was.dataset.sel;
  for (const [where, Region] of REGIONS) render(html`<${Region}/>`, document.querySelector(where));
  syncInert();
  if (far) syncLock();
  // The bento grid places each group by name; the areas follow which groups are on the desk.
  $('fd-view').style.setProperty('--fd-areas', state.view === 'list' && now.areas ? now.areas : 'none');
  syncCapture();
  // The card pane may have just become a column, so the list column's room is checked again.
  applyWidths();
  if (sel && (!document.activeElement || document.activeElement === document.body)) {
    const again = was.isConnected ? was : document.querySelector('#fd-view [data-sel="' + CSS.escape(sel) + '"]');
    if (again) again.focus({ preventScroll: true });
  }
  fitBar();
  markClipped(document);
  fitNeighbours();
}

// One jet crosses the header when a card leaves (climbing) or one is finished (landing). Nothing moves when motion is off.
function fly(how) {
  const jet = $('fd-jet');
  if (!jet || !jetLook() || !motionOn() || !jet.animate) return;
  jet.getAnimations().forEach((a) => a.cancel());
  const w = innerWidth;
  jet.animate(how === 'go'
    ? [{ transform: 'translate(' + w * 0.12 + 'px, 30px) rotate(0deg)', opacity: 0 }, { transform: 'translate(' + w * 0.3 + 'px, 24px) rotate(-4deg)', opacity: 1, offset: 0.25 }, { transform: 'translate(' + w * 0.9 + 'px, -34px) rotate(-9deg)', opacity: 1 }]
    : [{ transform: 'translate(' + w * 0.02 + 'px, -30px) rotate(8deg)', opacity: 1 }, { transform: 'translate(' + w * 0.5 + 'px, 8px) rotate(3deg)', opacity: 1, offset: 0.65 }, { transform: 'translate(' + w * 0.68 + 'px, 14px) rotate(0deg)', opacity: 0 }],
  { duration: 1150, easing: how === 'go' ? 'cubic-bezier(.5,0,.8,.7)' : 'cubic-bezier(.2,.5,.4,1)' });
}
(() => {
  const bar = document.querySelector('.kit-bar');
  if (bar && !$('fd-jet')) bar.insertAdjacentHTML('afterbegin', '<svg id="fd-jet" class="fd-jet" viewBox="0 0 92 30" aria-hidden="true"><path d="M2 13C18 9 60 8 76 10c8 1 14 4 14 6s-6 4-14 4H30C18 20 8 18 2 13Z" fill="#fff3e6"/><path d="M3 13 0 1h7l10 10zM52 17 34 29h-8l10-12zM44 10 34 4h-6l6 6z" fill="#fff3e6"/></svg>');
})();

// The view tabs in the bar, each with its number key.
function ViewTabs() {
  return VIEWS.map((v) => html`<button type="button" role="tab" class="kit-btn fd-viewtab" aria-selected=${String(state.view === v.id)} data-tip=${v.word + ' (' + v.key + ')'} data-view=${v.id} onClick=${() => setView(v.id)}>${icon(v.icon)}<span>${v.word}</span></button>`);
}
function setView(id) {
  const dir = Math.sign(VIEWS.findIndex((v) => v.id === id) - VIEWS.findIndex((v) => v.id === state.view));
  state.view = id; store('fd-view', id); disarmCloseAll(); drawAll(); loadJournals(true);
  if (dir) moveIn($('fd-view'), dir * 16);
}

// A healthy connection is a quiet green dot named on hover; trouble is said in words.
function health(tone, words) {
  const el = $('fd-health');
  el.className = 'fd-health is-' + tone;
  el.dataset.tip = words;
  el.setAttribute('aria-label', words);
  // A broken broker is already the banner at the top, so the bar shows only its red dot.
  $('fd-health-text').textContent = tone === 'ok' || tone === 'bad' ? '' : words;
  fitBar();
}
function drawAll() {
  paint();
  showStatus();
}
// The connection dot and the banner at the top, from the last read.
function showStatus() {
  const d = state.data;
  if (d) {
    state.settled = true;
    const down = d.health.broker !== 'up';
    // A broker that is down is one loud fact at the top, said once.
    if (!state.failed) {
      $('fd-notice').hidden = !down;
      if (down) $('fd-notice-text').textContent = 'Message broker unreachable. Cards are held until it is back.';
    }
    health(down ? 'bad' : 'ok', down ? 'Message broker unreachable' : 'Connected');
  }
}

// loading

let busy = false;
// What the last good read returned, so a poll that brings nothing new draws nothing and measures nothing.
let lastRead = '';
async function refresh() {
  if (busy) return;
  busy = true;
  let unchanged = false;
  try {
    const [waiting, cards, projects, health, closed, recent] = await Promise.all([
      api('/api/waiting'), api('/api/cards?open=1'), api('/api/projects'), api('/api/health'), api('/api/cards?state=closed'), api('/api/recent'), loadTrust().catch(() => {}), loadLock().catch(() => {}),
    ]);
    const read = JSON.stringify([waiting, cards, projects, health, closed, recent, trust.installed, trust.signs, locked(), lock.devices]);
    unchanged = read === lastRead;
    lastRead = read;
    syncReads(waiting.reads || []);
    state.data = { waiting, cards: cards.cards, projects: projects.projects, lanes: projects.lanes || null, health, closed: closed.cards, recent: recent.recent };
    state.loadedAt = new Date();
    state.failed = false;
    // Until a place has ever been chosen, aim at the one place where an agent is working.
    if (state.place === undefined) {
      const busy = projects.projects.filter((p) => p.live.length);
      state.place = busy.length === 1 ? { project: busy[0].path, session: null } : null;
    }
    $('fd-notice').hidden = true;
    // On a desktop the pane opens on the newest answer at the first load, so it can be read straight away.
    if (!state.opened) {
      state.opened = true;
      const fresh = buildItems().filter((it) => isNew(it) && it.reply).sort((a, b) => b.reply.ts - a.reply.ts)[0];
      if (fresh && !state.sel && !state.showKeys && !state.showPlaces && matchMedia('(min-width: 1181px)').matches) state.sel = fresh.key;
    }
    if (state.sel && state.sel.startsWith('card:')) loadThread(state.sel.slice(5));
  } catch (e) {
    state.failed = true;
    $('fd-notice-text').textContent = state.loadedAt
      ? 'Frontdesk is not answering. This is what it showed at ' + clock(state.loadedAt) + '. It reconnects by itself.'
      : 'Frontdesk is not answering, so nothing can be shown yet. It reconnects by itself.';
    $('fd-notice').hidden = false;
    health('bad', 'Not connected');
    busy = false;
    if (!state.data) drawAll();
    return;
  }
  busy = false;
  if (unchanged) showStatus(); else drawAll();
  loadJournals(false);
}

// keys

// The small popups that take the keyboard while open: the menus, the place picker, the text size menu, the bar's
// More and an open card's More. No page shortcut fires under one.
const popupOpen = () => !!(menu.opts || picker.opts || !$('fd-size-menu').hidden || barEl().classList.contains('is-low-open'));
// Every layer that can sit over the open card: the popups, the settings window, the keys and places sheets that
// take the card's pane, and the hover card. Card shortcuts check this one thing, so none can act on a card
// the owner cannot see.
const layerOpen = () => !!(popupOpen() || state.settings || state.showKeys || state.showPlaces || hover.key !== null);
// While any menu, picker, sheet or window is open, the parts of the page behind it are inert: no key, click or native
// button press reaches a card the owner cannot see. The part that holds the open layer stays live, and so do the
// toasts and the scrim that closes a sheet (but not one under a menu or picker). The hover card is only a preview, so
// it leaves the page live.
const INERT_PARTS = ['.kit-bar', '#fd-rail', '#fd-main', '#fd-detail', '#fd-modal'];
function syncInert() {
  const open = [
    menu.opts && menuEl, picker.opts && pickerEl,
    !$('fd-size-menu').hidden && $('fd-size-menu'), barEl().classList.contains('is-low-open') && $('fd-bar-low'),
    state.settings && $('fd-modal'), (state.showKeys || state.showPlaces) && $('fd-detail'),
  ].filter(Boolean);
  for (const sel of INERT_PARTS) {
    const part = document.querySelector(sel);
    if (part) part.inert = open.length > 0 && !open.some((layer) => part.contains(layer));
  }
  // The dimmed work behind an open card closes the card on a click. Under a menu or picker a click there only closes
  // that, so the card is not closed and marked read by the same click.
  $('fd-scrim').inert = popupOpen();
}
function move(dir) {
  if (!state.order.length) return;
  const i = state.order.indexOf(state.sel);
  const next = state.order[Math.max(0, Math.min(state.order.length - 1, i === -1 ? (dir > 0 ? 0 : state.order.length - 1) : i + dir))];
  select(next, { scroll: true });
}
document.addEventListener('keydown', (e) => {
  // The settings window answers its own keys while it is open.
  if (state.settings) return;
  const t = e.target;
  const typing = t instanceof HTMLElement && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable);
  if (e.key === 'Escape') {
    if (typing) {
      // Closing an empty search hands focus back to the button that opened it, when there is one.
      if (t.id === 'fd-search' && !t.value) { searchOpen(false); if ($('fd-find').offsetParent) { $('fd-find').focus(); return; } }
      t.blur();
      return;
    }
    if (!$('fd-size-menu').hidden) { sizeMenu(false); $('fd-size').focus(); return; }
    if (barEl().classList.contains('is-low-open')) { lowOpen(false); $('fd-bar-more').focus(); return; }
    if (menu.opts) { closeMenu(); return; }
    if (picker.opts) { closePicker(); return; }
    if (state.showKeys || state.showPlaces) { state.showKeys = false; state.showPlaces = false; drawAll(); return; }
    if (state.sel) { deselect(); drawAll(); }
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  // Inside the text size menu the arrows move between sizes.
  if (t instanceof Element && t.closest('#fd-size-menu')) {
    const items = [...$('fd-size-menu').querySelectorAll('[role^="menuitem"]')];
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) { e.preventDefault(); items[(items.indexOf(t) + step + items.length) % items.length].focus(); }
    return;
  }
  // While any menu, picker or popover is open, keys belong to it, wherever focus is: no page shortcut fires.
  if (popupOpen() || (t instanceof Element && t.closest('.fd-menu, .fd-more-menu'))) return;
  const it = state.sel ? findItem(state.sel) : null;
  const k = e.key;
  // A sheet in the card's place answers only ? to close it: moving or switching behind it would act on what it covers.
  if ((state.showKeys || state.showPlaces) && k !== '?') return;
  // A held key must not work through several cards: the owner reads each one first.
  if (e.repeat && 'esxb'.includes(k)) return;
  if (k === 'c' || k === 'n') { e.preventDefault(); $('fd-text').focus(); }
  else if (k === '/') { e.preventDefault(); $('fd-search-wrap').classList.add('is-open'); $('fd-find').setAttribute('aria-expanded', 'true'); $('fd-search').focus(); }
  else if (k === '?') { state.showKeys = !state.showKeys; drawAll(); }
  else if ('12345'.includes(k)) setView(VIEWS['12345'.indexOf(k)].id);
  else if (k === 'j' || k === 'ArrowDown') { e.preventDefault(); move(1); }
  else if (k === 'k' || k === 'ArrowUp') { e.preventDefault(); move(-1); }
  else if (k === '[') stepPlace(-1);
  else if (k === ']') stepPlace(1);
  else if (k === ',' || (k === 's' && !(it && it.stage === 'draft'))) { e.preventDefault(); openSettings(); }
  else if (!it || layerOpen() || (locked() && 'esxb'.includes(k))) return;
  // Enter on a focused button or link presses it; only Enter on a row or the page itself jumps to the follow-up box.
  else if (k === 'Enter' && t instanceof Element && t.closest('button, a[href], select, summary, [role=button], [role=menuitem], [role=tab]')) return;
  else if (k === 'Enter' || k === 'r' || k === 'o') { e.preventDefault(); focusDraft(document.querySelector('[data-draft^="edit:"]') ? 'edit:' + it.card.id : 'detail'); }
  else if (k === 'e' && it.type === 'card' && it.stage === 'answered') done(it);
  else if (k === 's' && it.stage === 'draft') sendDraft(it);
  else if (k === 'u' && it.unread) keepUnread(it);
  else if (k === 'b' && it.type === 'card') toggleWhen(it);
  else if (k === 'x' && it.type === 'card' && it.stage !== 'done' && it.stage !== 'answered') withdraw(it);
});


// the settings window: every setting the page has, in tabs, with one search across them all

const LOOKS = [
  { id: 'jet', word: 'Jet age', help: 'Flat colour and a timetable of strips. Orange waits on you, green is new.' },
  { id: 'bento', word: 'Bento', help: 'Each group is its own tile, sized by how much it needs you.' },
  { id: 'deck', word: 'Dense deck', help: 'One column of tight tiles, so more answers fit the first screen.' },
  { id: 'strips', word: 'Place strips', help: 'Each card head is painted in its place colour.' },
];
const lookNow = () => document.documentElement.dataset.look || 'jet';
// The colours of the Jet age theme. Each is a few numbers in app.css (the palettes list); the other themes keep their own colours.
const PALETTES = [
  { id: 'plum', word: 'Plum', help: 'Aubergine and pink.' },
  { id: 'slate', word: 'Slate', help: 'Quiet grey-blue.' },
  { id: 'harbour', word: 'Harbour', help: 'Navy and sky blue.' },
  { id: 'dusk', word: 'Dusk', help: 'Twilight violet.' },
  { id: 'sand', word: 'Sand', help: 'Paper and ink blue.' },
  { id: 'mono', word: 'Mono', help: 'Black and white.' },
];
const paletteNow = () => document.documentElement.dataset.palette || 'plum';
function setPalette(id) {
  if (!PALETTES.some((p) => p.id === id)) return;
  document.documentElement.dataset.palette = id;
  try { localStorage.setItem('fd-palette', id); } catch (e) { /* private mode */ }
  drawAll();
}
function setLook(id) {
  if (!LOOKS.some((l) => l.id === id)) return;
  document.documentElement.dataset.look = id;
  try { localStorage.setItem('fd-look', id); } catch (e) { /* private mode */ }
  drawAll();
}
const MODES = [{ id: 'system', word: 'System' }, { id: 'dark', word: 'Dark' }, { id: 'light', word: 'Light' }];
function modeNow() { try { return localStorage.getItem('kit-theme') || 'system'; } catch (e) { return 'system'; } }
// The colour mode is the kit's own: a stored choice, or the system's when none is stored.
function setMode(mode) {
  try { if (mode === 'system') localStorage.removeItem('kit-theme'); else localStorage.setItem('kit-theme', mode); } catch (e) { /* private mode */ }
  const t = mode === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : mode;
  document.documentElement.dataset.theme = t;
  document.body.classList.toggle('light', t === 'light');
  for (const b of document.querySelectorAll('[data-kit-theme]')) { const label = 'Switch to ' + (t === 'light' ? 'dark' : 'light') + ' theme'; b.setAttribute('aria-label', label); b.dataset.tip = label; }
  drawAll();
}
const foldQuiet = () => stored('fd-fold-quiet', true) !== false;

// A small drawing of each theme, in the page's own colours, so the choice is seen before it is made.
function lookDrawing(id) {
  const cell = (x, y, w, h, cls) => html`<rect x=${x} y=${y} width=${w} height=${h} rx="3" class=${cls}/>`;
  const strip = (x, y, w, hue) => html`<rect x=${x} y=${y} width=${w} height="4" rx="2" style=${'fill: oklch(0.6 0.13 ' + hue + ')'}/>`;
  const parts = id === 'jet' ? [
    cell(6, 6, 108, 9, 'd-bar'),
    cell(6, 19, 108, 14, 'd-wait'),
    ...[37, 47, 57].map((y) => [cell(6, y, 108, 8, 'd-cell'), cell(6, y, 7, 8, 'd-new'), cell(17, y + 3, 80, 2.5, 'd-hero')]).flat(),
  ] : id === 'bento' ? [
    cell(6, 6, 108, 8, 'd-cap'),
    cell(6, 18, 70, 18, 'd-tint'), cell(80, 18, 34, 18, 'd-cell'),
    cell(6, 40, 108, 14, 'd-tint'), cell(10, 44, 100, 6, 'd-hero'),
    cell(6, 58, 70, 10, 'd-cell'), cell(80, 58, 34, 10, 'd-cell'),
  ] : id === 'deck' ? [
    cell(6, 6, 108, 8, 'd-cap'),
    ...[18, 30, 42].map((y) => [cell(6, y, 108, 10, 'd-cell'), cell(6, y, 108, 3, 'd-sub'), cell(10, y + 5, 70, 3, 'd-hero')]).flat(),
    cell(6, 56, 34, 12, 'd-cell'), cell(43, 56, 34, 12, 'd-cell'), cell(80, 56, 34, 12, 'd-cell'),
  ] : [
    cell(6, 6, 108, 8, 'd-cap'),
    ...[[18, 220], [33, 270], [48, 320]].map(([y, hue]) => [cell(6, y, 108, 12, 'd-cell'), strip(6, y, 108, hue), cell(10, y + 6, 76, 3, 'd-hero')]).flat(),
    cell(6, 63, 108, 6, 'd-cell'),
  ];
  return html`<svg class="fd-look-draw" viewBox="0 0 120 74" aria-hidden="true"><rect x="0" y="0" width="120" height="74" rx="6" class="d-desk"/>${parts}</svg>`;
}

// One row of choices that act at once, like the theme switch.
function Segments({ label, options, value, onPick }) {
  return html`<div class="fd-segments" role="radiogroup" aria-label=${label}>${options.map((o) => html`<button type="button" role="radio" class="fd-segment" aria-checked=${String(o.id === value)} data-pick=${o.id} onClick=${() => onPick(o.id)}>${o.lead || null}<span>${o.word}</span></button>`)}</div>`;
}
const Switch = ({ label, on, onFlip }) => html`<button type="button" role="switch" class="fd-switch" aria-checked=${String(on)} aria-label=${label} onClick=${() => onFlip(!on)}><span class="fd-switch-knob"></span><span class="fd-switch-word">${on ? 'On' : 'Off'}</span></button>`;

const SETTING_TABS = [
  { id: 'appearance', word: 'Appearance', icon: 'size' },
  { id: 'cards', word: 'New cards', icon: 'task' },
  { id: 'places', word: 'Places', icon: 'folder' },
  { id: 'signing', word: 'Signing', icon: 'lock' },
  { id: 'devices', word: 'Devices', icon: 'desk' },
  { id: 'keys', word: 'Keys', icon: 'keys' },
  // Signing is set up with the Mac's password, on the Mac; devices only matter on a desk that answers the tailnet.
].filter((t) => t.id === 'devices' ? where : t.id !== 'signing' || !far);
const SETTINGS = [
  { tab: 'appearance', id: 'look', title: 'Theme', help: 'How the list is laid out and drawn.', words: 'look layout bento dense deck place strips tiles', wide: true,
    control: () => html`<div class="fd-looks" role="radiogroup" aria-label="Theme">${LOOKS.map((l) => html`<button type="button" role="radio" class="fd-look" aria-checked=${String(lookNow() === l.id)} data-look-pick=${l.id} onClick=${() => setLook(l.id)}>${lookDrawing(l.id)}<span class="fd-look-word">${l.word}</span><span class="fd-look-help">${l.help}</span></button>`)}</div>` },
  { tab: 'appearance', id: 'palette', title: 'Colours', help: 'The colours of the Jet age theme. The other themes keep their own.', words: 'palette colour color plum slate harbour dusk sand mono black white jet age theme', wide: true,
    control: () => html`<div><div class="fd-palettes" role="radiogroup" aria-label="Colours">${PALETTES.map((p) => html`<button type="button" role="radio" class="fd-palette" data-palette=${p.id} aria-checked=${String(paletteNow() === p.id)} data-palette-pick=${p.id} onClick=${() => setPalette(p.id)}><span class="fd-swatch" aria-hidden="true"><i></i><i></i><i></i></span><span class="fd-palette-text"><span class="fd-palette-word">${p.word}</span><span class="fd-palette-help">${p.help}</span></span></button>`)}</div>${lookNow() === 'jet' ? null : html`<p class="fd-palettes-note" data-palette-note="1">Not used by this theme.</p>`}</div>` },
  { tab: 'appearance', id: 'mode', title: 'Colour mode', help: 'Dark, light, or what the system uses.', words: 'dark light system night day',
    control: () => html`<${Segments} label="Colour mode" options=${MODES} value=${modeNow()} onPick=${setMode}/>` },
  { tab: 'appearance', id: 'size', title: 'Text size', help: 'The same three sizes as the bar.', words: 'font small medium large zoom',
    control: () => html`<${Segments} label="Text size" options=${SIZES.map((s) => ({ id: s, word: SIZE_WORD[s][0].toUpperCase() + SIZE_WORD[s].slice(1), lead: html`<span class=${'fd-size-a is-' + s} aria-hidden="true">A</span>` }))} value=${document.documentElement.dataset.size || 'sm'} onPick=${(s) => { setSize(s); drawAll(); }}/>` },
  { tab: 'appearance', id: 'motion', title: 'Motion', help: 'Animate changes. The system setting for less motion always wins.', words: 'animation animate reduce movement',
    control: () => html`<${Switch} label="Motion" on=${document.documentElement.dataset.motion !== 'off'} onFlip=${(on) => { setMotion(on); drawAll(); }}/>` },
  { tab: 'cards', id: 'lane', title: 'Default lane', help: 'The model a new card asks for, unless you pick another in the box.', words: 'model opus fable sonnet',
    control: () => html`<${Segments} label="Default lane" options=${lanesNow().list.map((l) => ({ id: l, word: l }))} value=${defaultLane()} onPick=${(l) => { store('fd-lane', l); state.lane = null; drawAll(); }}/>` },
  { tab: 'cards', id: 'kind', title: 'Kind of a new card', help: 'A new card starts as a Task. Type ? ! > or - first to pick another kind.', words: 'note question task steer side start default mark',
    control: () => html`<span class="fd-setting-fact">${icon('task')}Task</span>` },
  { tab: 'places', id: 'quiet', title: 'Fold quiet places', help: 'Places with nothing open fold under one line in the rail.', words: 'rail empty hide show',
    control: () => html`<${Switch} label="Fold quiet places" on=${foldQuiet()} onFlip=${(on) => { store('fd-fold-quiet', on); drawAll(); }}/>` },
  { tab: 'places', id: 'manage', title: 'Places', help: 'Add, rename or merge the places cards go to.', words: 'add rename merge folder project',
    control: () => button('Open places', 'pencil', () => { closeSettings(false); state.showPlaces = true; state.showKeys = false; deselect(); drawAll(); }) },
  { tab: 'places', id: 'widths', title: 'Column widths', help: 'The rail and the card pane keep the width you drag them to.', words: 'resize width rail pane reset',
    control: () => button('Reset widths', 'close', () => { setWidth('rail', null); setWidth('detail', null); flash('Widths reset.'); }) },
  { tab: 'signing', id: 'pair', title: 'Sign as you', help: 'What you send from this browser carries your signature, so agents act on it as your own words.', words: 'pair key password login trust verified owner signature', wide: true,
    control: () => html`<${PairControl}/>` },
  { tab: 'devices', id: 'devices', title: far ? 'This device' : 'Other devices', help: far ? 'Stays open for 12 hours after a fingerprint.' : 'Each one reads the desk over Tailscale, and changes it after a fingerprint.', words: 'phone tailnet tailscale fingerprint passkey lock open code', wide: true,
    control: () => html`<${DevicesControl}/>` },
  { tab: 'keys', id: 'keys', title: 'Keyboard', help: 'Every key the page answers to.', words: KEYS.map(([k, w]) => k + ' ' + w).join(' '), wide: true,
    control: () => html`<dl class="fd-keys">${KEYS.map(([k, what]) => [html`<dt>${k.split(' ').map((x) => kbd(x))}</dt>`, html`<dd>${what}</dd>`])}</dl>` },
].filter((it) => SETTING_TABS.some((t) => t.id === it.tab));
// Pairing in Settings: the browser's key and its state, and the password box that pairs it.
function PairControl() {
  const [asking, setAsking] = useState(!trust.key);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const field = useRef(null);
  const go = async () => {
    const password = field.current.value;
    if (!password || busy) return;
    setBusy(true);
    setErr('');
    try {
      const r = await pairBrowser(password);
      field.current.value = '';
      setAsking(false);
      // The password box goes away, so focus moves to what replaces it and stays inside Settings, where Esc still closes it.
      requestAnimationFrame(() => { const again = document.querySelector('.fd-pair [data-act="pair-again"]'); if (again) again.focus(); });
      flash('Paired as ' + r.keyId + '.');
      refresh();
    } catch (e) {
      setErr(e.status === 401 ? 'Wrong password.' : e.message);
    }
    setBusy(false);
  };
  const status = paired()
    ? html`<p class="fd-pair-state is-ok" data-paired="1">${icon('lock')}<b>Paired</b><span class="fd-pair-key">${trust.keyId}</span></p>`
    : trust.key && trust.installed === false
      ? html`<p class="fd-pair-state is-warn" data-paired="0">${icon('alert')}<b>Key not on the desk</b><span class="fd-pair-key">${trust.keyId}</span></p>`
      : html`<p class="fd-pair-state is-warn" data-paired="0">${icon('alert')}<b>Not paired</b><span>Unsigned</span></p>`;
  const form = html`<form class="fd-pair-form" onSubmit=${(e) => { e.preventDefault(); go(); }}>
    <label class="fd-pair-field">${icon('keys')}<input ref=${field} id="fd-pair-password" type="password" data-secret="" autocomplete="off" placeholder="macOS login password" aria-label="macOS login password" disabled=${busy}/></label>
    <button type="submit" class="kit-btn fd-send" data-act="pair" disabled=${busy}>${icon('lock')}<span>${busy ? 'Pairing' : 'Pair'}</span></button>
    <p class="fd-err" role="alert">${err || null}</p>
  </form>`;
  return html`<div class="fd-pair">${status}${asking || !paired() ? form : button('Pair again', 'reload', () => setAsking(true), { act: 'pair-again' })}</div>`;
}
// Every word of the search has to appear somewhere in the setting: its name, help, tab or hidden words.
const tabWord = (id) => SETTING_TABS.find((t) => t.id === id).word;
function settingHits(it, q) {
  const hay = (it.title + ' ' + it.help + ' ' + it.words + ' ' + tabWord(it.tab)).toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}
// The matched words are marked where they show.
function marked(text, q) {
  const words = q.split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return text;
  return text.split(new RegExp('(' + words.join('|') + ')', 'ig')).map((part, i) => i % 2 ? html`<mark>${part}</mark>` : part);
}
let settingsFrom = null;
function openSettings() {
  if (state.settings) return;
  settingsFrom = document.activeElement;
  closeMenu(false);
  closePicker();
  sizeMenu(false);
  state.settings = { tab: 'appearance', query: '' };
  drawAll();
  const find = $('fd-settings-find');
  if (find) find.focus();
}
function closeSettings(back = true) {
  if (!state.settings) return;
  state.settings = null;
  drawAll();
  if (!back) return;
  // Focus goes back to what opened the window. When that is folded away now (Settings under the bar's More), it goes to More.
  const shown = (el) => el && document.contains(el) && el.getClientRects().length > 0;
  const to = shown(settingsFrom) ? settingsFrom : shown($('fd-bar-more')) ? $('fd-bar-more') : null;
  if (to) to.focus({ preventScroll: true });
}
function Settings() {
  const s = state.settings;
  if (!s) return null;
  const q = s.query.trim().toLowerCase();
  const list = q ? SETTINGS.filter((it) => settingHits(it, q)) : SETTINGS.filter((it) => it.tab === s.tab);
  const count = (tab) => SETTINGS.filter((it) => it.tab === tab && settingHits(it, q)).length;
  const pick = (tab) => { state.settings = { tab, query: '' }; drawAll(); const b = document.querySelector('.fd-settings-tab[data-tab="' + tab + '"]'); if (b) b.focus(); };
  const step = (dir) => { const i = SETTING_TABS.findIndex((t) => t.id === s.tab); pick(SETTING_TABS[(i + dir + SETTING_TABS.length) % SETTING_TABS.length].id); };
  const keys = (e) => {
    e.stopPropagation();
    const t = e.target;
    const typing = t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
    if (e.key === 'Escape') {
      e.preventDefault();
      // Esc clears the search first; a second Esc closes the window.
      if (s.query) { state.settings = { ...s, query: '' }; drawAll(); $('fd-settings-find').focus(); } else closeSettings();
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'f') { e.preventDefault(); $('fd-settings-find').focus(); }
    else if (!typing && (e.key === '[' || e.key === ']')) { e.preventDefault(); step(e.key === ']' ? 1 : -1); }
    else if (t instanceof Element && t.closest('[role="tablist"]') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); step(e.key === 'ArrowDown' ? 1 : -1); }
    else if (e.key === 'Tab') {
      // Focus stays inside the window while it is open.
      const all = [...e.currentTarget.querySelectorAll('button:not([disabled]), input, [tabindex="0"]')].filter((x) => x.offsetParent);
      if (!all.length) return;
      if (e.shiftKey && document.activeElement === all[0]) { e.preventDefault(); all[all.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === all[all.length - 1]) { e.preventDefault(); all[0].focus(); }
    }
  };
  const head = q ? (list.length ? (list.length === 1 ? '1 setting' : list.length + ' settings') : 'No setting matches') : tabWord(s.tab);
  return html`<div class="fd-modal-scrim" onPointerDown=${(e) => { if (e.target === e.currentTarget) closeSettings(); }}>
    <div class="fd-settings" role="dialog" aria-modal="true" aria-labelledby="fd-settings-title" onKeyDown=${keys}>
      <aside class="fd-settings-side">
        <h2 id="fd-settings-title">${icon('gear')}<span>Settings</span></h2>
        <label class="fd-settings-find">${icon('search')}<input id="fd-settings-find" data-find="" type="search" placeholder="Find a setting" aria-label="Find a setting" autocomplete="off" value=${s.query} onInput=${(e) => { state.settings = { ...state.settings, query: e.currentTarget.value }; drawAll(); }}/></label>
        <div class="fd-settings-tabs" role="tablist" aria-orientation="vertical" aria-label="Setting groups">${SETTING_TABS.map((t) => {
          const n = q ? count(t.id) : 0;
          return html`<button type="button" role="tab" class="fd-settings-tab" data-tab=${t.id} aria-selected=${String(!q && s.tab === t.id)} tabindex=${!q && s.tab !== t.id ? '-1' : '0'} onClick=${() => pick(t.id)}>${icon(t.icon)}<span>${t.word}</span>${q ? html`<span class=${'fd-count' + (n ? ' is-hit' : '')} data-tip=${n ? SETTINGS.filter((it) => it.tab === t.id && settingHits(it, q)).map((it) => it.title).join(', ') : null} aria-label=${n + ' matching'}>${String(n)}</span>` : null}</button>`;
        })}</div>
        <p class="fd-settings-legend">${kbd('[')}${kbd(']')}<span>Tabs</span>${kbd('Esc')}<span>Close</span></p>
      </aside>
      <section class="fd-settings-main" aria-label=${head}>
        <header class="fd-settings-head"><h3>${q ? head : html`${icon(SETTING_TABS.find((t) => t.id === s.tab).icon)}${head}`}</h3>${quick('Close settings', 'close', () => closeSettings(), 'Esc')}</header>
        ${q && !list.length ? html`<p class="fd-empty">${'Nothing matches “' + s.query.trim() + '”.'}</p>` : null}
        <div class="fd-settings-list">${list.map((it) => html`<div class=${'fd-setting' + (it.wide ? ' is-wide' : '')} data-setting=${it.id} key=${it.id}>
          <div class="fd-setting-text"><p class="fd-setting-title"><span>${marked(it.title, q)}</span>${q ? html`<span class="fd-setting-tab">${tabWord(it.tab)}</span>` : null}</p><p class="fd-setting-help">${marked(it.help, q)}</p></div>
          <div class="fd-setting-control">${it.control()}</div>
        </div>`)}</div>
      </section>
    </div>
  </div>`;
}
// start

const SIZES = ['sm', 'md', 'lg'];
const SIZE_WORD = { sm: 'small', md: 'medium', lg: 'large' };
function syncSize() {
  const now = document.documentElement.dataset.size || 'sm';
  const tip = 'Display: ' + SIZE_WORD[now].toLowerCase() + ' text';
  $('fd-size').dataset.tip = tip;
  $('fd-size').setAttribute('aria-label', tip + '. Press to choose.');
  for (const b of $('fd-size-menu').querySelectorAll('[data-size]')) b.setAttribute('aria-checked', String(b.dataset.size === now));
}
// The text size, chosen from the bar's menu or from settings; both read the same value.
function setSize(size) {
  if (!SIZES.includes(size)) return;
  document.documentElement.dataset.size = size;
  try { localStorage.setItem('fd-size', size); } catch (err) { /* private mode */ }
  syncSize();
  markClipped(document);
}
// Text size opens a small menu of the three sizes, so the choice is seen, not cycled blind.
function sizeMenu(open) {
  const menu = $('fd-size-menu');
  menu.hidden = !open;
  $('fd-size').setAttribute('aria-expanded', String(open));
  syncInert();
  if (open) (menu.querySelector('[aria-checked="true"]') || menu.querySelector('button')).focus();
}
$('fd-size').addEventListener('click', () => sizeMenu($('fd-size-menu').hidden));
$('fd-size-menu').addEventListener('click', (e) => {
  const b = e.target instanceof Element ? e.target.closest('[data-size]') : null;
  if (!b || !SIZES.includes(b.dataset.size)) return;
  setSize(b.dataset.size);
  sizeMenu(false);
  $('fd-size').focus();
});
// Motion can be switched off for this browser; the OS reduced-motion setting turns it off on its own.
function syncMotion() {
  const on = document.documentElement.dataset.motion !== 'off';
  $('fd-motion').setAttribute('aria-checked', String(on));
  $('fd-motion-state').textContent = on ? 'On' : 'Off';
}
function setMotion(on) {
  if (on) delete document.documentElement.dataset.motion; else document.documentElement.dataset.motion = 'off';
  try { localStorage.setItem('fd-motion', on ? 'on' : 'off'); } catch (err) { /* private mode */ }
  syncMotion();
}
$('fd-motion').addEventListener('click', () => setMotion(document.documentElement.dataset.motion === 'off'));
try { if (localStorage.getItem('fd-motion') === 'off') document.documentElement.dataset.motion = 'off'; } catch (err) { /* private mode */ }
syncMotion();
document.addEventListener('pointerdown', (e) => { if (!$('fd-size-menu').hidden && e.target instanceof Element && !e.target.closest('.fd-size-wrap')) sizeMenu(false); });
// On a phone, search is an icon that opens a full-width field with a way to close it.
function searchOpen(open) {
  $('fd-search-wrap').classList.toggle('is-open', open);
  $('fd-find').setAttribute('aria-expanded', String(open));
  if (open) $('fd-search').focus();
}
$('fd-find').addEventListener('click', () => searchOpen(!$('fd-search-wrap').classList.contains('is-open')));
$('fd-search-close').addEventListener('click', () => {
  if ($('fd-search').value) { $('fd-search').value = ''; $('fd-search').dispatchEvent(new Event('input', { bubbles: true })); }
  searchOpen(false);
  $('fd-find').focus();
});
// The top bar is one row at every width and text size. When its controls do not fit, the rarely used ones
// move under one More button, and then search folds to its icon. The page measures the bar and decides.
function barEl() { return document.querySelector('.fd-bar'); }
function lowOpen(open) {
  barEl().classList.toggle('is-low-open', open);
  $('fd-bar-more').setAttribute('aria-expanded', String(open));
  // Closing More closes the Display menu opened from it, which would otherwise stay open out of sight and hold the keys.
  if (!open &&barEl().classList.contains('is-low') && !$('fd-size-menu').hidden) sizeMenu(false);
  syncInert();
}
// A phone header may wrap, so there "does not fit" also means a control has dropped off the first row.
// The view tabs and the opened search have rows of their own by design.
function offRow(bar) {
  const low = bar.classList.contains('is-low') ? [] : [...$('fd-bar-low').children];
  const mids = [...bar.children, ...low].filter((e) => e.offsetParent && !e.matches('.fd-views, .fd-search')).map((e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; });
  return mids.length > 1 && Math.max(...mids) - Math.min(...mids) > 4;
}
// A bar control the window's new width hid can lose focus before the refit runs, so the one that lost it that way is
// kept until focus lands anywhere again.
let droppedInBar = null;
document.addEventListener('focusout', (e) => { if (e.target instanceof Element && e.target.closest('.fd-bar') && !e.relatedTarget && !e.target.getClientRects().length) droppedInBar = e.target; });
document.addEventListener('focusin', () => { droppedInBar = null; });
function fitBar() {
  const bar = barEl();
  const had = document.activeElement && document.activeElement !== document.body ? document.activeElement : droppedInBar;
  droppedInBar = null;
  bar.classList.remove('is-low', 'is-find');
  const over = () => bar.scrollWidth > bar.clientWidth + 1 || offRow(bar);
  if (over()) bar.classList.add('is-low');
  // On a phone search is already an icon, so only the wider bar has this second step.
  if (matchMedia('(min-width: 821px)').matches && over()) bar.classList.add('is-find');
  if (!bar.classList.contains('is-low')) lowOpen(false);
  const shown = (el) => el.getClientRects().length > 0;
  // The Display menu closes when the refit hides its button under a closed More: open out of sight, it would hold the keys.
  if (!$('fd-size-menu').hidden && !shown($('fd-size'))) sizeMenu(false);
  // Focus on a control the refit hid moves to the one that now holds it, so the keyboard is not dropped on the page:
  // inside Display, to the Display button if it shows, else to More; More itself, gone, to the first control it held;
  // Find, gone because search fits in the bar, to the search field.
  const more = $('fd-bar-more');
  if (!(had instanceof HTMLElement) || !bar.contains(had) || shown(had)) return;
  const holder = had === more ? [...$('fd-bar-low').querySelectorAll('button')].find(shown)
    : had === $('fd-find') && shown($('fd-search')) ? $('fd-search')
    : had.closest('.fd-size-wrap') && shown($('fd-size')) ? $('fd-size')
    : shown(more) ? more : null;
  if (holder) holder.focus();
}
$('fd-bar-more').addEventListener('click', () => lowOpen(!barEl().classList.contains('is-low-open')));
$('fd-bar-low').addEventListener('click', (e) => {
  const b = e.target instanceof Element ? e.target.closest('button') : null;
  if (b && b.id !== 'fd-size' && !b.closest('#fd-size-menu')) lowOpen(false);
});
document.addEventListener('pointerdown', (e) => { if (e.target instanceof Element && !e.target.closest('#fd-bar-low, #fd-bar-more')) lowOpen(false); });
window.addEventListener('resize', fitBar);
if (document.fonts) document.fonts.ready.then(fitBar);
// Text size and colour mode change what fits, from whichever control set them, so either one re-fits the bar at once.
new MutationObserver(() => { applyWidths(); fitBar(); markClipped(document); syncHandles(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-size', 'data-theme'] });
$('fd-keys').addEventListener('click', () => { state.showKeys = !state.showKeys; state.showPlaces = false; drawAll(); });
$('fd-settings-btn').addEventListener('click', openSettings);
// Quiet movement when the owner moves across: a view slides in from the side it lies on, and the next card from the right.
const motionOn = () => document.documentElement.dataset.motion !== 'off' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
function moveIn(el, dx) {
  if (!motionOn() || !el || !el.animate) return;
  el.animate([{ opacity: 0, transform: 'translateX(' + dx + 'px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
}

// Hovering a card on the board, or a clipped row anywhere, shows the whole card with its facts on top.
const hover = { timer: 0, key: null };
let hoverEl = null;
function hoverCard(it) {
  const s = stageInfo(it);
  const chips = html`<p class="fd-hover-chips">
    ${stagePip(it)}
    <span class="fd-kindmark">${icon(it.kind.icon)}${it.kind.word}</span>
    ${it.project ? html`<span class="fd-where-chip">${tile(it.project, 'is-small')}${baseName(it.project)}</span>` : html`<span class="fd-where-chip">${tile(null, 'is-small')}Unsorted</span>`}
    ${it.type === 'ask' ? html`<span class="fd-with">${face(it.ask.from)}${it.ask.from}</span>` : it.withWho ? html`<span class="fd-with">${face(it.withWho)}${it.withWho}</span>` : null}
    ${it.type === 'card' ? html`<span class="fd-ref is-flat">${refWord(it.card)}</span>` : null}
    <span class="fd-time">${ago(it.ts)}</span>
  </p>`;
  const extra = it.type === 'card' && it.stage === 'gated' ? html`<p class="fd-snippet" data-gate="1"><span class="fd-snippet-who">${it.card.needsOwner.by + ' needs you: '}</span>${it.card.needsOwner.why}</p>`
    : it.reply ? html`<div class="fd-snippet is-answer"><span class="fd-snippet-who">${it.reply.from + ' answered'}</span><div class="fd-hover-body">${md(it.reply.body)}</div></div>`
    : it.type === 'card' && whereabouts(it.card) ? html`<p class=${'fd-hover-where' + (s.tone ? ' is-' + s.tone : '')}>${whereabouts(it.card)}</p>` : null;
  return [chips, html`<div class="fd-hover-body fd-said">${md(it.text)}</div>`, extra];
}
function Hover() {
  const it = hover.key ? findItem(hover.key) : null;
  return html`<div ref=${(el) => { hoverEl = el; }} class="fd-hover" role="tooltip" hidden=${!it}>${it ? hoverCard(it) : null}</div>`;
}
function showHover(row) {
  if (state.sel || state.showKeys || state.showPlaces) return;
  const it = findItem(row.dataset.sel);
  if (!it) return;
  hover.key = row.dataset.sel;
  drawFloat();
  const r = row.getBoundingClientRect();
  const w = Math.min(380, innerWidth - 16);
  hoverEl.style.width = w + 'px';
  const right = r.right + 10 + w <= innerWidth;
  hoverEl.style.left = (right ? r.right + 10 : Math.max(8, r.left - 10 - w)) + 'px';
  const hgt = hoverEl.offsetHeight;
  hoverEl.style.top = Math.max(8, Math.min(r.top, innerHeight - hgt - 8)) + 'px';
  moveIn(hoverEl, right ? -6 : 6);
}
function hideHover() { clearTimeout(hover.timer); if (hover.key === null) return; hover.key = null; drawFloat(); }
$('fd-view').addEventListener('pointerover', (e) => {
  if (!matchMedia('(hover: hover)').matches || !(e.target instanceof Element)) return;
  const row = e.target.closest('.fd-lane .fd-row, .fd-row:has(.fd-clip.is-long), .fd-tr');
  // The hover card never covers an open card, nor the row that was just pressed.
  if (!row || hover.quiet === row.dataset.sel) return;
  if (hover.key === row.dataset.sel) return;
  clearTimeout(hover.timer);
  hover.timer = setTimeout(() => showHover(row), hover.key !== null ? 60 : 380);
});
$('fd-view').addEventListener('pointerout', (e) => {
  const to = e.relatedTarget;
  const row = e.target instanceof Element ? e.target.closest('[data-sel]') : null;
  if (row && to instanceof Node && row.contains(to)) return;
  if (row && hover.quiet === row.dataset.sel) hover.quiet = null;
  hideHover();
});
$('fd-view').addEventListener('scroll', hideHover, true);
$('fd-view').addEventListener('pointerdown', (e) => { const row = e.target instanceof Element ? e.target.closest('[data-sel]') : null; if (row) hover.quiet = row.dataset.sel; hideHover(); });
addEventListener('keydown', hideHover);

// The rail and the card pane can be dragged wider or narrower, or moved with the arrow keys; a double click puts one back.
const PANES = {
  rail: { prop: '--fd-rail-w', min: 180, max: 420, el: () => $('fd-rail'), side: 'left', label: 'Places width' },
  detail: { prop: '--fd-detail-w', min: 320, max: 760, el: () => $('fd-detail'), side: 'right', label: 'Card width' },
};
const widths = (() => { try { return JSON.parse(localStorage.getItem('fd-widths') || '{}'); } catch (e) { return {}; } })();
for (const id of Object.keys(widths)) if (!PANES[id]) delete widths[id];
const isColumn = (el) => !!el && !el.hidden && el.getClientRects().length > 0 && getComputedStyle(el).position !== 'fixed' && matchMedia('(min-width: 821px)').matches;
const textScale = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--c')) || 1;
// A pane's narrowest width grows with the text, so its own buttons still fit at Large.
const least = (p) => Math.round(p.min * textScale());
// The width a pane takes in the row, margins included: the stored width is this, not the pane's box.
const outer = (el) => { const cs = getComputedStyle(el); return el.getBoundingClientRect().width + parseFloat(cs.marginLeft) + parseFloat(cs.marginRight); };
// The list column always keeps room for the capture box at the current text size (the widest of its controls
// that cannot wrap: the kinds, each chip, the Send row, plus the box's and the column's own padding), and never
// less than 400px at Small text, scaled with the text, so two tiles still sit side by side and read whole.
function middleNeed() {
  const cap = document.querySelector('.fd-capture');
  if (!cap || !cap.getClientRects().length) return 0;
  const parts = [...cap.querySelectorAll('.fd-kinds, .fd-capture-top > button, .fd-capture-foot')].filter((e) => e.offsetParent);
  const sides = (el) => { const cs = getComputedStyle(el); return parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth); };
  return Math.ceil(Math.max(400 * textScale(), Math.max(160, ...parts.map((e) => e.scrollWidth)) + sides(cap) + sides($('fd-main'))));
}
const middleSpare = () => $('fd-main').getBoundingClientRect().width - middleNeed();
// Puts the chosen widths on the page, then narrows the card pane and then the rail as far as the list column needs,
// for this window and text size. What was chosen stays stored, so a wider window gives it back.
function applyWidths() {
  const root = document.documentElement.style;
  for (const [id, p] of Object.entries(PANES)) { if (widths[id] === undefined) root.removeProperty(p.prop); else root.setProperty(p.prop, Math.max(least(p), widths[id]) + 'px'); }
  for (const id of ['detail', 'rail']) {
    const p = PANES[id];
    const short = -middleSpare();
    if (short <= 0) return;
    if (!isColumn(p.el())) continue;
    root.setProperty(p.prop, Math.max(least(p), Math.floor(outer(p.el()) - short)) + 'px');
  }
}
function setWidth(id, px) {
  const p = PANES[id];
  if (px === null) delete widths[id];
  else {
    // A drag stops where the list column would get too narrow for the capture box.
    const room = isColumn(p.el()) ? outer(p.el()) + middleSpare() : p.max;
    widths[id] = Math.round(Math.max(least(p), Math.min(p.max, room, px)));
  }
  try { localStorage.setItem('fd-widths', JSON.stringify(widths)); } catch (e) { /* private mode */ }
  applyWidths();
  syncHandles();
}
// Each handle sits on its pane's inner edge, and only while that pane is a column beside the list.
const handles = {};
function syncHandles() {
  for (const [id, p] of Object.entries(PANES)) {
    const el = p.el();
    const hd = handles[id];
    if (!hd) continue;
    const r = el && !el.hidden ? el.getBoundingClientRect() : null;
    const show = r && r.width > 0 && getComputedStyle(el).position !== 'fixed' && matchMedia('(min-width: 821px)').matches;
    hd.hidden = !show;
    if (!show) continue;
    hd.style.left = (p.side === 'left' ? r.right : r.left) - 4 + 'px';
    // The range read out is the one a drag or the arrows can reach, in the width setWidth stores: the narrowest
    // grows with the text, and the widest stops where the list column still fits.
    const w = outer(el);
    hd.setAttribute('aria-valuemin', String(least(p)));
    hd.setAttribute('aria-valuemax', String(Math.round(Math.max(least(p), Math.min(p.max, w + middleSpare())))));
    hd.setAttribute('aria-valuenow', String(Math.round(w)));
  }
}
let drag = null;
function Handles() {
  return Object.entries(PANES).map(([id, p]) => {
    const end = (e) => { drag = null; e.currentTarget.classList.remove('is-dragging'); document.body.classList.remove('is-resizing'); };
    const down = (e) => { e.preventDefault(); drag = { id, x: e.clientX, w: outer(p.el()) }; e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.classList.add('is-dragging'); document.body.classList.add('is-resizing'); };
    const keys = (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const grow = (e.key === 'ArrowRight') === (p.side === 'left');
      setWidth(id, outer(p.el()) + (grow ? 1 : -1) * (e.shiftKey ? 48 : 16));
    };
    return html`<div ref=${(el) => { if (el) handles[id] = el; }} key=${id} class="fd-resize" role="separator" tabindex="0" aria-orientation="vertical" aria-label=${p.label} data-tip="Drag to resize, double-click to reset" data-resize=${id}
      onPointerDown=${down} onPointerMove=${(e) => { if (drag && drag.id === id) setWidth(id, drag.w + (p.side === 'left' ? 1 : -1) * (e.clientX - drag.x)); }} onPointerUp=${end} onPointerCancel=${end} onDblClick=${() => setWidth(id, null)} onKeyDown=${keys}></div>`;
  });
}

// Everything that floats over the page: the toast, the pane handles, the place picker and the hover card.
function Float() {
  return [html`<${Toast} key="toast"/>`, html`<${Handles} key="handles"/>`, html`<${Picker} key="picker"/>`, html`<${Menu} key="menu"/>`, html`<${Hover} key="hover"/>`];
}
const drawFloat = () => { render(html`<${Float}/>`, $('fd-float')); syncInert(); syncCapture(); };

// A wheel over any strip of tabs moves along it: the views, the places, and the board's lanes.
(() => {
  let last = 0;
  const step = (e, fn) => {
    const d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(d) < 4) return;
    e.preventDefault();
    if (Date.now() - last < 220) return;
    last = Date.now();
    fn(d > 0 ? 1 : -1);
  };
  $('fd-views').addEventListener('wheel', (e) => step(e, (dir) => {
    const i = VIEWS.findIndex((v) => v.id === state.view);
    setView(VIEWS[(i + dir + VIEWS.length) % VIEWS.length].id);
  }), { passive: false });
  $('fd-rail').addEventListener('wheel', (e) => {
    const rail = $('fd-rail');
    // A rail long enough to scroll keeps its scroll; the wheel steps places only on a rail that fits.
    if (rail.scrollHeight > rail.clientHeight + 2 && rail.scrollWidth <= rail.clientWidth + 2) return;
    if (rail.scrollWidth > rail.clientWidth + 2) { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); rail.scrollLeft += e.deltaY; } return; }
    step(e, stepPlace);
  }, { passive: false });
  $('fd-view').addEventListener('wheel', (e) => {
    if (!(e.target instanceof Element) || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    const board = e.target.closest('.fd-board');
    const strip = e.target.closest('.fd-lanejumps') || (board && e.target.closest('.fd-lane > h2'));
    const target = strip ? document.querySelector('.fd-board') : null;
    if (!target || target.scrollWidth <= target.clientWidth) return;
    e.preventDefault();
    target.scrollLeft += e.deltaY;
  }, { passive: false });
})();

const closePane = () => { deselect(); state.showKeys = false; state.showPlaces = false; drawAll(); };
$('fd-scrim').addEventListener('click', closePane);
// On a phone the card sheet follows a pull on its head, and closes when pulled far enough.
(() => {
  const pane = $('fd-detail');
  let from = null;
  pane.addEventListener('pointerdown', (e) => {
    if (!matchMedia('(max-width: 820px)').matches || !(e.target instanceof Element) || !e.target.closest('.fd-detail-head') || e.target.closest('button, input, textarea, .fd-rich')) return;
    from = e.clientY;
    pane.setPointerCapture(e.pointerId);
  });
  pane.addEventListener('pointermove', (e) => { if (from !== null) pane.style.transform = 'translateY(' + Math.max(0, e.clientY - from) + 'px)'; });
  const end = (e) => {
    if (from === null) return;
    const pulled = e.clientY - from;
    from = null;
    pane.style.transform = '';
    if (pulled > 80) closePane();
  };
  pane.addEventListener('pointerup', end);
  pane.addEventListener('pointercancel', end);
})();
let searchTimer = 0;
$('fd-search').addEventListener('input', (e) => {
  state.query = e.target.value;
  state.found = null;
  drawAll();
  clearTimeout(searchTimer);
  const q = state.query.trim();
  if (q.length < 2) return;
  // The page only holds each card's own words; the desk also reads what agents wrote back.
  searchTimer = setTimeout(async () => {
    try {
      const r = await api('/api/search?q=' + encodeURIComponent(q));
      if (state.query.trim() !== q) return;
      state.found = new Set(r.cards.map((c) => c.id));
      if (r.cards.some((c) => c.state === 'closed' || c.state === 'expired')) state.showDone = true;
      drawAll();
    } catch (err) { /* the rows already show what matches on the page */ }
  }, 200);
});
// A card number written anywhere in a thread opens that card.
document.addEventListener('click', (e) => {
  const link = e.target instanceof Element ? e.target.closest('a[data-ref]') : null;
  if (link) { e.preventDefault(); openRef(Number(link.dataset.ref)); }
});
window.addEventListener('resize', () => { markClipped(document); fitNeighbours(); });

syncSize();
drawAll();
addEventListener('resize', applyWidths);
addEventListener('resize', syncHandles);
new ResizeObserver(syncHandles).observe($('fd-shell'));
new MutationObserver(syncHandles).observe($('fd-detail'), { attributes: true, attributeFilter: ['hidden'] });
syncHandles();
if (matchMedia('(min-width: 821px)').matches) $('fd-text').focus();
refresh();
setInterval(refresh, POLL_MS);
// "5 min ago" has to keep up with the clock even when no card changes.
setInterval(() => drawAll(), 60000);
// A default lane changed in another tab reaches this one's capture box.
window.addEventListener('storage', (e) => { if (!e.key || e.key === 'fd-lane') drawAll(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
