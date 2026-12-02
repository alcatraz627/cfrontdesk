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

Frontdesk is version 0.1.0 and runs on one machine. It has not been installed anywhere as a service.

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
| Built and tested | Web dashboard: list, table, board and recent views of the same cards, a keyboard map, drafts, and places you can filter by |
| Planned | Signed cards from a phone. The fields are accepted and stored today, but no signature is checked yet, and claude-ipc needs a change to recognise them |
| Planned | A per-project journal of what happened and what is queued |
| Planned | A hold queue on an always-on machine for when the Mac is asleep |
| Planned | A phone app screen for writing cards |

Frontdesk has no login. It listens on `127.0.0.1` unless you change `FRONTDESK_HOST`, so keep it on localhost or a private network.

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
| `FRONTDESK_HOME` | `~/.frontdesk` | Folder for the card database |
| `FRONTDESK_DB` | `$FRONTDESK_HOME/frontdesk.sqlite` | Full path of the SQLite file |
| `FRONTDESK_TICK_MS` | `3000` | How often the loop looks for work when nothing has nudged it |
| `FRONTDESK_IPC_SRC` | the author's own checkout path | Source folder of claude-ipc. Set this to yours |
| `FRONTDESK_IPC_SOCKET` | claude-ipc's own default | Broker socket |
| `FRONTDESK_IPC_TOKENS` | claude-ipc's own default | Folder of broker tokens |
| `FRONTDESK_KIT_COLORS`, `FRONTDESK_KIT_CSS`, `FRONTDESK_KIT_JS` | files under the author's `~/.claude` | The shared page kit the dashboard takes its colours, base styles and theme switch from. They are served under `/kit/`. Point them at your own copies, or the dashboard loads without them |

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
| `GET /api/waiting` | What needs you: `replies` (answered cards with their threads), `asks` (questions agents sent you that are still open) and `unsorted` (cards with no project or session) |
| `POST /api/inbound/:msgId/reply` | Answer a question an agent asked you. Body: `{ text }` |
| `GET /api/projects` | Project folders with their live sessions and open and held counts, plus all live sessions |
| `GET /api/health` | `{ ok, broker, brokerError, held, version }`, where `broker` is `up` or `down` |

Errors come back as `{ "error": { "code", "message" } }`. The status is 400 for bad input, 403 for a missing header, 404 for an unknown card or route, 409 for a move the state machine refuses or a reused nonce, and 500 for anything else.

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

A follow-up on an answered card sends it back to routed, in the same conversation. All state lives in the SQLite store, so restarting the service loses no card. The store is the only writer of that database, and `src/ipc.ts` is the only file that knows claude-ipc exists.

Frontdesk speaks as the owner's own mailbox. It registers that mailbox as a service, never as a session, so it does not appear as a worker and does not send heartbeats.

## Tests

There are three layers. Every run uses temp folders and a scratch broker, so none of them touches a live broker or your real data.

| Layer | Command | What it covers |
|---|---|---|
| Service | `bun test` | 34 tests against a real scratch claude-ipc broker: posting, routing, replies, follow-ups, drafts, holds, lost sessions, withdrawn asks, agent questions, guards |
| Dashboard against stand-ins | `uv run --with playwright python3 tests/ui-check.py [screenshot folder]` | The page with a stand-in API, so no card reaches any agent. Drives all four views by keyboard and pointer, and induces replies, held cards, drafts, a broken broker, an empty desk and failed loads and sends, at desktop and phone widths in both themes |
| Dashboard end to end | `uv run --with playwright python3 tests/ui-live.py [screenshot folder]` | The page, the real service, a scratch broker and a pretend agent that answers every question |

The two browser checks need [uv](https://docs.astral.sh/uv/) and a Playwright browser. Both exit 0 when every row passes.

`bun run typecheck` runs the TypeScript compiler without emitting anything.
