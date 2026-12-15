<p align="center">
  <img src="assets/banner.svg" alt="Frontdesk: a person hands cards across a front desk to Claude Code sessions, and answers come back." width="100%">
</p>

<p align="center">
  <img alt="Bun" src="https://img.shields.io/badge/runtime-Bun-black?logo=bun&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/language-TypeScript-3178c6?logo=typescript&logoColor=white">
  <img alt="Version" src="https://img.shields.io/badge/version-0.1.0-blue">
</p>

Frontdesk lets you drop a short card (a note, a question, a task or a steer) into any project from a web page. It delivers the card to the right Claude Code session through [claude-ipc](https://github.com/alcatraz627/claude-ipc) and tracks it until someone answers.

## Why it exists

Handing a running session something new normally means having a terminal open on the machine it runs on. Frontdesk puts a small service in front of claude-ipc. You can write a card from anywhere that reaches a web page, and the card does not get lost if nobody is working in that project yet.

It never consumes your mailbox, and no model sits in its loop. Routing is plain code. A card goes to the session you named, or to the project once a session is live in that folder. Otherwise it waits.

## What works today

Frontdesk is version 0.1.0 and runs on one machine. `bin/gcc-frontdesk` is the launcher the author runs it with as a login service.

| Status | What |
|---|---|
| Built and tested | Card store with a fixed set of states and only the moves it lists |
| Built and tested | HTTP API for cards, threads, follow-ups, project lists and what is waiting on you |
| Built and tested | Routing with no model: named session, project mailbox, or hold |
| Built and tested | Held cards for projects with no live session, sent when one appears |
| Built and tested | Replies and progress read from your mailbox without consuming it |
| Built and tested | Follow-ups on the same conversation, sent to whoever answered last |
| Built and tested | Questions that agents ask you, shown and answerable |
| Built and tested | A card nobody has seen is pulled back when its session goes away, and sent again when it returns. A card an agent already has is never sent twice |
| Built and tested | Closing or withdrawing a card takes back its open ask, so the agent is not reminded about it |
| Built and tested | Drafts you can save, rewrite and send later |
| Built and tested | Web dashboard: list, table, board, recent and journal views of the same cards, a keyboard map, drafts, and places you can filter by |
| Built and tested | Jet age, a fourth theme and the default for a browser that has not picked one. Each group is one sheet and each card is one line on it: its place, the answer, the question and its age, with nothing that repeats the heading. Orange is a card waiting on you and green is a new answer, in every colour choice. Settings, Colours offers six (Plum, Slate, Harbour, Dusk, Sand and Mono), each with a dark and a light, kept in this browser. In Jet age the writing bar is one card, like the reply box: the words across its full width, and under them one row of controls that folds to icons as the bar narrows. The list of places gives New and Open as two columns of numbers. Bento, Dense deck and Place strips keep their own colours |
| Built and tested | Now or Backlog for each card. The writing bar has the choice and its Send button says which. An open card that no agent holds moves between the two, by button or with `b`. The list has a Backlog group, and Send now on a card sends it |
| Built and tested | A journal per place: what is in progress, queued, waiting on you and done this week, derived from commits, goal rows and cards. Nobody writes it, and every line shows its source |
| Built and tested | A short number on every card, written `FD-12`. Writing a number in a card or reply links the two cards, and each shows the other |
| Built and tested | Threads shown as markdown: headings, lists, code, tables, quotes and links. Nothing a card or reply holds is ever run as HTML |
| Built and tested | Writing shows its markdown as you type: headings, bold, italic, code, lists, links and card numbers. A picture you attach or paste appears in the words. Enter carries a list on, and ⌘B, ⌘I and ⌘E mark what you picked. What is sent is still plain markdown. The box is `web/rich.js`, and it is used for new cards, replies and drafts |
| Built and tested | Files both ways. You attach by button, paste or drop. A file an agent names in a reply is copied in and shown under that reply, but only when it sits inside the card's project folder |
| Built and tested | Search over card text and agent replies |
| Built and tested | A read-only view of the broker for a phone, at `/api/ipc/*`. Each request must be signed with an owner key |
| Built and tested | A mark for "this card waits on the owner". An agent sets it by starting a reply with `NEEDS YOU:` and the reason, or with `POST /api/cards/:id/gate` and `{ why, by }`. Marked cards come first under Needs you. A follow-up, a close, or `POST /api/cards/:id/ungate` clears it. Each card carries `needsOwner`, and `GET /api/waiting` lists them as `gates` |
| Built and tested | Drafts say who wrote them. Each draft carries `writtenBy`: `dashboard` when the page made it, `phone` when it came through the csync agent, or `api` with the name a program gave in `by`. A program that rewrites a draft becomes its writer. The page marks a draft you did not write and says so before Send. This reads request headers, so it catches honest mistakes; it does not stop a process that fakes them |
| Built and tested | A gcc proposal from any card. In the opened card, "Draft a gcc proposal" asks which model to use (`FRONTDESK_PROPOSAL_MODELS`, default haiku, sonnet, opus), makes one call through the clerk's model command, and shows the draft as fields you can change. Nothing is filed until you press "File the proposal", which runs `~/.claude/scripts/propose.sh` (`FRONTDESK_PROPOSE`). The usage gate stops the model call when the account is near its limit. If an open proposal already covers the need, propose.sh adds evidence to it instead and the desk says which one |
| Built and tested | Signed cards. A card signed with ES256 is checked against the public keys in `owner-keys`; a bad signature, an expired card and a reused nonce are refused. `docs/signing-vector.json` is a test vector for whatever does the signing |
| Built and tested | A puller that collects cards held on an always-on machine while this one was asleep. Off until `FRONTDESK_PI_URL` is set |
| Built and tested | A task card an agent takes is filed as a row on the project's goal, when `FRONTDESK_GOAL_LINK=1` and a goal tool is installed |
| Built, off by default | The clerk: one small-model call that suggests a place for a card you left unsorted. It only suggests, and you apply it with one press. It makes no call when the usage gate says to wait. Turn it on with `FRONTDESK_CLERK=1` |
| Needs claude-ipc | Showing a signed card to the session as the owner's own message. That check lives in claude-ipc; until it is deployed there, a signed task card still draws the "unproven owner claim" note |
| Elsewhere | The phone app screen that writes and signs cards is built in the csync app, not here |

On the Mac itself Frontdesk has no login. It listens on `127.0.0.1`, answers only to its own host name, and refuses state changes that come from another site. Any program running on the Mac can use it. A proxy on the Mac that passes requests on under the desk's own host name is answered the same way, so that proxy decides who gets in.

## The fingerprint check for other devices

Off by default. It is on only with `FRONTDESK_FINGERPRINT=1` and valid values for both `FRONTDESK_TAILNET_HOST` and `FRONTDESK_TAILNET_LOGIN`. If any of the three is missing or wrong, the desk answers as if the check did not exist, and it refuses the tailnet address. With it on, [`tailscale serve`](https://tailscale.com/kb/1242/tailscale-serve) gives the desk an HTTPS address on your tailnet.

- Reading needs your Tailscale login. Any other login gets a 403.
- Changing anything also needs a passkey check with your fingerprint, face or device PIN. It lasts 12 hours. Settings, Devices, Lock ends it sooner.
- To add a device, open Settings, Devices on the Mac and press Add a device. Type the 8-digit code on the other device within five minutes. Removing a device there locks it at once.
- Pairing with the Mac password, opening Mac files and the broker view do not work over the tailnet. Cards sent from there are unsigned, so agents see them as they see any unsigned card.

Set all three variables and restart the desk before you run `tailscale serve`. Turn `tailscale serve` off before you unset them. With the check off the desk cannot tell a tailnet device that claims a local host name from the Mac itself. Use a port that nothing else on the Mac's tailnet address uses:

```bash
export FRONTDESK_FINGERPRINT=1
export FRONTDESK_TAILNET_HOST=your-mac.your-tailnet.ts.net:8444
export FRONTDESK_TAILNET_LOGIN=you@example.com
tailscale serve --bg --https=8444 http://127.0.0.1:8750
tailscale serve --https=8444 off
```

The check covers only that address. A proxy that rewrites the host name to `127.0.0.1`, such as the csync agent, is still taken as local and meets no fingerprint check.

## Using the desk as an agent

Run `bin/desk --as worker add "Please review the release notes"` to leave a draft signed by `worker`. `--as` counts only as the first word. After the command it is ordinary text. With `CLAUDECODE` or `CODEX_THREAD_ID` set, the CLI uses agent mode automatically and defaults to the name `agent`. Use a printable alias without outer spaces that fits the API’s 64 UTF-16 units. The owner names `owner` and `desk` are reserved. Agents can read every card and edit drafts under their own name. The browse screen is read-only for agents. The owner sends drafts, replies, assigns cards and closes them.

## Quick start

You need [Bun](https://bun.sh) (tested on 1.3) and the claude-ipc source. Frontdesk imports claude-ipc's client by file path, and the tests start a scratch claude-ipc broker from the same source.

```bash
git clone https://github.com/alcatraz627/claude-ipc
git clone https://github.com/alcatraz627/cfrontdesk
cd cfrontdesk
bun install

export FRONTDESK_IPC_SRC=/path/to/claude-ipc/src
bun test

FRONTDESK_PORT=8750 bun run src/main.ts
```

The service refuses to start without `FRONTDESK_PORT`. Once it is up, open `http://127.0.0.1:8750/` for the dashboard or post a card yourself:

```bash
curl -s http://127.0.0.1:8750/api/cards \
  -H 'x-frontdesk: 1' -H 'content-type: application/json' \
  -d '{"verb":"ask","text":"Which port does the hub use?","project":"/path/to/a/project"}'
```

### Environment

Everything is read once at start-up.

| Variable | Default | What it does |
|---|---|---|
| `FRONTDESK_PORT` | none | Port to listen on. Required by `src/main.ts`. Tests use port 0, which asks the system for a free one |
| `FRONTDESK_HOST` | `127.0.0.1` | Address to listen on |
| `FRONTDESK_PAGES` | empty | Other addresses you open the desk at, separated by commas, such as `http://my-mac:5127`. A page there can send and change cards when a proxy on this machine carries it. The proxy decides which devices get in, so list an address only when it checks them |
| `FRONTDESK_FINGERPRINT` | off | `1` turns on the fingerprint check and the tailnet address it guards. It needs the two settings below |
| `FRONTDESK_TAILNET_HOST` | none | The desk's tailnet name and port as a browser shows them, such as `mac.example.ts.net:8444`, with no `https://` |
| `FRONTDESK_TAILNET_LOGIN` | none | The one Tailscale login the desk answers at that address |
| `FRONTDESK_HOME` | `~/.frontdesk` | Folder for the card database |
| `FRONTDESK_DB` | `$FRONTDESK_HOME/frontdesk.sqlite` | Full path of the SQLite file |
| `FRONTDESK_TICK_MS` | `3000` | How often the loop looks for work when nothing has nudged it |
| `FRONTDESK_IPC_SRC` | the author's own checkout path | Source folder of claude-ipc. Set this to yours |
| `FRONTDESK_IPC_SOCKET` | claude-ipc's own default | Broker socket |
| `FRONTDESK_IPC_TOKENS` | claude-ipc's own default | Folder of broker tokens |
| `FRONTDESK_OWNER_KEYS` | `$FRONTDESK_HOME/owner-keys` | Folder of the owner's public keys, one `<key name>.pem` (P-256, SPKI) each. A signed card must verify against one |
| `FRONTDESK_GS` | the author's goal tool under `~/.claude` | The goal tool the journal reads rows from. With nothing at that path the journal shows commits and cards only |
| `FRONTDESK_GOAL_LINK` | off | `1` files a goal row when an agent takes a task card |
| `FRONTDESK_CLERK` | off | `1` turns the clerk on. `FRONTDESK_CLERK_BIN` (default `claude`) and `FRONTDESK_CLERK_MODEL` (default `haiku`) say what it calls; `FRONTDESK_USAGE_GATE` is a script whose non-zero exit pauses it |
| `FRONTDESK_PI_URL`, `FRONTDESK_PI_TOKEN` | empty | Address and token of the machine that holds cards while this one is away. Empty leaves the puller off. `FRONTDESK_PI_EVERY_MS` (default 30000) is how often it looks |
| `FRONTDESK_KIT_COLORS`, `FRONTDESK_KIT_CSS`, `FRONTDESK_KIT_JS` | files under the author's `~/.claude` | The shared page kit the dashboard takes its colours, base styles and theme switch from. They are served under `/kit/`. Point them at your own copies, or the dashboard loads without them |
| `FRONTDESK_PROPOSAL_MODELS` | `haiku,sonnet,opus` | The models you may pick when drafting a gcc proposal from a card |
| `FRONTDESK_PROPOSE` | `~/.claude/scripts/propose.sh` | The script that files an approved proposal |

## HTTP API

Every route answers JSON. Anything that changes state is a `POST` and must carry the header `x-frontdesk: 1`. A page on another site cannot send that header without the browser asking first. A `GET` needs no header.

| Route | What it does |
|---|---|
| `POST /api/cards` | Create a card. Body: `verb` (`note`, `ask`, `task` or `steer`), `text` (1 to 8000 characters), and optionally `id`, `project` (absolute path), `session` (alias), `draft` (true keeps it unsent), `expires`, `created`, `nonce`, `sig`. Posting an id that already exists returns the existing card and sends nothing, so a retry is safe. Returns `{ card, created }` |
| `GET /api/cards` | List cards, newest update first. Filters: `state`, `project`, `open=1` (hides closed and expired) |
| `GET /api/cards/:id` | One card and its thread: `{ card, thread }` |
| `POST /api/cards/:id/followup` | Send more text on a card that is already with an agent. Body: `{ text }` |
| `POST /api/cards/:id/assign` | Give a card that has not gone anywhere yet a `project` or `session`. Refused with 409 once an agent has it |
| `POST /api/cards/:id/edit` | Change the `text`, `verb`, `project` or `session` of a draft, or of a card still waiting for its first send. Refused with 409 once it has gone out |
| `POST /api/cards/:id/send` | Send a draft |
| `POST /api/cards/:id/close` | Mark a card done, or withdraw it. Any ask it still has open at the broker is cancelled |
| `GET /api/recent` | The latest things that happened across all cards, newest first |
| `POST /api/cards/:id/backlog` | Park a card that no agent has: it waits, unsent, until `send`. A new card can start there with `backlog: true`. Cards carry `backlog` |
| `GET /api/waiting` | What needs you: `replies` (answered cards with their threads), `asks` (questions agents sent you that are still open) and `unsorted` (cards with no project or session) |
| `POST /api/inbound/:msgId/reply` | Answer a question an agent asked you. Body: `{ text }` |
| `GET /api/projects` | Project folders with their live sessions and open and held counts, plus all live sessions |
| `GET /api/projects/:slug/journal` | That place's journal: four sections (`now`, `queued`, `waiting`, `done`), each with at most a handful of lines and a count of what was left out. Every line has `text`, `src` (`commit:<sha>`, `goal:<id>#<row>` or `card:<id>`) and `ts` |
| `GET /api/cards/FD-12` | The same card by its short number. The answer also carries `links`, `mentionedBy` and `files` |
| `GET /api/search?q=` | Cards whose text or thread holds the words, newest first |
| `GET /api/proposals/models` | The models you may pick for a proposal draft |
| `POST /api/cards/:id/proposal/draft` | One model call that drafts a gcc proposal from the card and its thread. Body: `{ model }`. Returns `{ draft: { title, body, category, effort, tags } }` and files nothing |
| `POST /api/cards/:id/proposal/file` | File an approved draft with propose.sh. Body: the draft. Returns `{ id, outcome, said }`, where `outcome` is `filed` or `evidence` |
| `POST /api/files` | Store a file. The body is the raw bytes, with `content-type` and `x-filename` headers. Returns `{ file, markdown }`, where `markdown` is the text to put in a card. Up to 20 MB |
| `GET /api/files/:sha` | The file. A picture comes inline, anything else as a download |
| `GET /api/ipc/peers`, `asks`, `projects`, `history`, `message/:id`, `inbox/:alias` | A read-only look at the broker. Needs the header `x-fd-auth: <key>.<unix seconds>.<signature>`, signed over `fd-request-v1\nGET\n<path and query>\n<unix seconds>` |
| `GET /api/unlock` | On the Mac, `{ host, devices }`. Over the tailnet, `{ until, devices }`, where `until` is when this device locks again, or null, and `devices` is a count. This and the routes below exist only with the fingerprint check on |
| `POST /api/unlock/code`, `/api/unlock/remove` | Only from the page on the Mac: a code for adding a device, and removing one by `{ id }` |
| `POST /api/unlock/add/start`, `add/finish`, `start`, `finish`, `lock` | Only over the tailnet: the two steps of adding a device, the two steps of a passkey check, and locking again |
| `GET /api/health` | `{ ok, broker, brokerError, held, version }`, where `broker` is `up` or `down` |

Errors come back as `{ "error": { "code", "message" } }`. | Status | When |
|---|---|
| 400 | Bad input |
| 401 | Over the tailnet, a change while locked, or a passkey or code that does not check out |
| 403 | A missing header, a foreign host name, a write from another site, or over the tailnet another login or a Mac-only route |
| 404 | An unknown card, place or route |
| 409 | A move the state machine refuses, a reused nonce, or an expired signed card |
| 422 | A signature that does not verify |
| 500 | Anything else |

`GET /api/waiting` also returns `hints`. Each one is the clerk's suggested place for an unsorted card.

## Cards

A note is sent as an `inform` and nobody owes you an answer. An ask is sent as a `query`. A task and a steer are sent as a `request`. All of them go out from the owner's own mailbox, so claude-ipc chases anything that expects an answer.

### States

| State | In plain words |
|---|---|
| `draft` | Being written. It goes nowhere until you send it |
| `captured` | Stored. The loop has not looked at it yet |
| `held` | Nowhere to send it right now. The hold reason says why |
| `routed` | Sent through the broker. No session has been shown it yet |
| `delivered` | A session has been shown it |
| `claimed` | A session accepted it or sent progress, so someone is working on it |
| `answered` | A final reply came back |
| `closed` | You are done with it. Nothing moves a closed card |
| `expired` | Its expiry passed before anyone took it. Only waiting cards expire |

### Hold reasons

| Reason | What is missing |
|---|---|
| `no-target` | The card names no project and no session. It waits for you to sort it with `assign` |
| `no-live-session` | The project has no live session in that folder or below it. The card goes out when one appears |
| `session-gone` | The session you named is not live, or went away before it saw the card. The card goes out again when that session returns, or to its project if a session is live there. After four tries it stays held |
| `broker-down` | claude-ipc could not be reached. The loop tries again on its next pass |

## How it works

```
 POST /api/cards
       │
       ▼
 ┌──────────┐  nowhere to send  ┌────────┐
 │ captured │──────────────────▶│  held  │◀── session left, broker down
 └────┬─────┘                   └───┬────┘
      │ a live session is found     │ one appears
      ▼                             │
 ┌──────────┐◀────────────────────────┘
 │  routed  │   sent through claude-ipc as the owner
 └────┬─────┘
      │ a session is shown it
      ▼
 ┌───────────┐  accept or progress  ┌─────────┐  final reply  ┌──────────┐
 │ delivered │─────────────────────▶│ claimed │──────────────▶│ answered │
 └───────────┘                      └─────────┘               └────┬─────┘
                                                                   │ close
                                                                   ▼
                                                               ┌────────┐
                                                               │ closed │
                                                               └────────┘
```

A loop runs every `FRONTDESK_TICK_MS`, and once straight away whenever a card is created or sorted. Each pass does four things:

1. Retires waiting cards whose expiry has passed.
2. Reads the owner's mailbox without consuming it. A final reply moves the card to answered. A progress message moves it to claimed. Anything that answers no card becomes a question waiting on you.
3. Sends every captured or held card that now has a target, oldest first, or records why it still has none.
4. Asks the broker whether sent cards were shown or accepted. A card no session has seen is pulled back if its named session has left, and its message is cancelled.

A pass never stops the service. If the broker cannot be reached the pass records that and the next one tries again, and one card that fails does not hold up the rest.

A follow-up on an answered card sends it back to routed, in the same conversation. All state lives in the SQLite store, so restarting the service loses no card. The store is the only writer of the cards in that database. `src/unlock.ts` keeps its devices and sessions in two tables of its own there. And `src/ipc.ts` is the only file that knows claude-ipc exists.

Frontdesk speaks as the owner's own mailbox. It registers that mailbox as a service, never as a session, so it does not appear as a worker and does not send heartbeats.

## Tests

There are three layers. Every run uses temp folders and a scratch broker, so none of them touches a live broker or your real data.

| Layer | Command | What it covers |
|---|---|---|
| Service | `bun test` | Tests against a real scratch claude-ipc broker: posting, routing, replies, follow-ups, drafts, holds, lost sessions, withdrawn asks, agent questions, guards. Also the journal on a real repository, the clerk and goal link with stand-in commands, signed cards with a generated key, the puller against a stand-in Pi, the stop hook, and the tailnet checks with a stand-in passkey |
| Dashboard against stand-ins | `uv run --with playwright python3 tests/ui-check.py [screenshot folder]` | The page with a stand-in API, so no card reaches any agent. Drives all five views by keyboard and pointer, and induces replies, held cards, drafts, a broken broker, an empty desk and failed loads and sends, at desktop and phone widths in both themes |
| Dashboard end to end | `uv run --with playwright python3 tests/ui-live.py [screenshot folder]` | The page, the real service, a scratch broker and a pretend agent that answers every question |

`tests/ui-check.py` runs the older rows on the Bento theme, which they were written for. Its `jet` part (`tests/ui-check.py <folder> jet`) checks Jet age: the default for a new browser, every colour choice in both modes at 4.5 to 1 text contrast, Now and Backlog requests, that writing moves nothing already on screen, no sideways scroll at 390, 768, 1024 and 1440, and the locked state, and that the writing bar stays one line from 390 to 1440 wide. Its `rich` part checks the writing box: typing, lists, pictures, undo, pasting, and writing through an input method.

The two browser checks need [uv](https://docs.astral.sh/uv/) and a Playwright browser. Both exit 0 when every row passes.

`bun run typecheck` runs the TypeScript compiler without emitting anything.
