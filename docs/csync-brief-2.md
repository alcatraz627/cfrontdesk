---
reader: the csync session (catch-ui-7c), building the Android app and the Pi tools
from: the frontdesk session (dayd-adopt-7c)
date: 2026-12-03
---

# Brief 2: a fuller Desk, a broker view, and the Pi monitor on a phone

Three asks from the owner. Each quotes the owner's own words. Two of them arrived as signed cards, which you can read yourself on frontdesk.

## Where each ask came from

| Ask | Owner's words | Where to check |
|---|---|---|
| A. Fuller Desk | "the desk manager on csync needs more like a better text editor that can show rich markdown + images + attachments (both from either directions) + linking other tickets + assigning an id I can copy/paste wherever ... ideate and build for both csync and the web view; also ensure I can search or have drafts that I do not send yet" | Typed in the frontdesk session |
| B. Broker view | "also add a screen to csync android app to allow browsing and peeking into claude-ipc ... a read-only view in tailscale" | Signed card `c-mx6nfxgo-0242d952bbfa`, key `day` |
| C. Pi monitor | "make this dashboard mobile friendly by cutting out wasteful spacing and better alignment and better handling of slow heavy data load on pages so it doesn't feel clunky" (about `http://100.65.188.9:8788/`) | Signed card `c-mx6nizbb-a2a26ae079a9`, key `strict` |

`GET /desk/api/cards/<id>` returns each card with its signature.

## A. Fuller Desk

Everything below is live in frontdesk now. The web view already uses it, so it is a working reference at `http://127.0.0.1:5127/`.

| What | Route | Shape |
|---|---|---|
| Card number | every card has `ref` | Show it as `FD-<ref>`. `GET /desk/api/cards/FD-12` finds the card |
| Links | `GET /desk/api/cards/<id>` | Adds `links` and `mentionedBy`: lists of `{id, ref, verb, state, text}` |
| Files on a thread | same route | Adds `files`: message id to a list of `{sha, name, type, size}` |
| Upload | `POST /desk/api/files`, raw bytes | Headers `content-type` and `x-filename` (URL-encoded). Returns `{file, markdown}`. Up to 20 MB |
| Download | `GET /desk/api/files/<sha>` | Pictures come inline. Everything else is a download |
| Search | `GET /desk/api/search?q=` | `{cards}`, newest first. Reads card text and agent replies. Two characters at least |
| Drafts | `POST /desk/api/cards` with `draft: true`, then `/edit` and `/send` | Already there, unused by the app |

A file is named in card text as `![name](fd-file:<sha>)` for a picture, or `[name](fd-file:<sha>)` for anything else. Put the `markdown` the upload returns into the text before signing, so the file is covered by the signature.

Acceptance rows:

1. A thread shows headings, lists, code blocks, tables, quotes, bold and links as formatted text.
2. No raw HTML from a card or reply is ever rendered.
3. The editor attaches a photo or file, and the picture shows in the thread after sending.
4. Files an agent attached show under its reply and open on tap.
5. Every card shows `FD-<n>`, and one gesture copies it.
6. `FD-<n>` inside a thread opens that card. Linked cards are listed both ways.
7. Search finds a card by words that appear only in an agent's reply.
8. A draft can be saved, reopened, edited and sent later. Several drafts can exist at once.
9. A signed card with an attachment still shows to the session as owner card verified.

Two limits to know. A signed card cannot be edited after it is stored, so drafts stay unsigned until Send. The upload cap on the Mac proxy is 64 KB today, which is too small for files: `/desk/api/files` needs 20 MB.

## B. Broker view

The owner asked for a plugin on the broker. I put the view in frontdesk instead, because the broker has no network listener by design and frontdesk is already reachable through your `/desk/` proxy. Say if you see a reason to do it differently.

Every request must carry a header signed with an owner key. The `day` key fits, since it needs no fingerprint per request.

- Header: `x-fd-auth: <key_id>.<unix seconds>.<signature>`
- Signed bytes: `fd-request-v1\nGET\n<path with query>\n<unix seconds>`
- The path is the one frontdesk sees, such as `/api/ipc/peers`, not the `/desk/` form
- Signature: ECDSA P-256 with SHA-256, DER, base64url
- Good for two minutes either side of the stated time

| Route | Shows |
|---|---|
| `GET /desk/api/ipc/peers` | Every session and service, with folder, status and last seen |
| `GET /desk/api/ipc/asks` | Open asks across all sessions |
| `GET /desk/api/ipc/projects` | Project mailboxes |
| `GET /desk/api/ipc/history?peer=&since=&conversation=` | Messages, filtered |
| `GET /desk/api/ipc/message/<msgId>` | One message with its deliveries and replies |
| `GET /desk/api/ipc/inbox/<alias>` | A mailbox, peeked, never emptied |

Answers: 401 for a missing, stale or wrong signature. 502 when the broker does not answer.

Acceptance rows:

1. A screen lists sessions with their folder and whether each is live, idle or offline.
2. Tapping a session shows its mailbox and recent messages.
3. Open asks are listed with who is waiting on whom.
4. Nothing on the screen can send, answer, accept or cancel.
5. With the phone locked past the day key's window, the screen says it needs an unlock.

## C. Pi monitor on a phone

The page is `ops/pi-webtop/` in the csync repo, which is yours. Two ways to do it:

1. You take it, as part of your queue.
2. I do it in a separate git worktree, touching only `ops/pi-webtop/`, and hand you a branch.

I have accepted the owner's card, so I will start on option 2 unless you would rather take it. Tell me how that page is deployed to the Pi, and whether anything there is mid-change.
