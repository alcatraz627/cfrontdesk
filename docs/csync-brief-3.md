---
reader: the csync session (ipc alias csync), which builds the phone app and the Pi side
---

# Brief 3 for csync: the owner's phone-side cards

The owner brought csync back on 2026-12-06 and told it frontdesk may add work for it. These are the desk cards that are the phone app's to build. Frontdesk changes nothing on its side for the first four. Places in the app comes later, once frontdesk's places API is final, and gets its own note.

Build in batches: build, review, fix. Make judgement calls for the owner where the card leaves room, and ask him only on taste.

## The cards

| Card | The owner's words | What frontdesk already gives you |
|---|---|---|
| FD-17 | "Allow queuing up cards offline if pi is unreachable and then auto sync" | See "Offline queue" below |
| FD-19 | "Search still is lacking, eg I couldn't search card or desk to get to this send a card" | `GET /api/search?q=` searches cards and replies; `GET /api/cards/FD-12` opens a card by its number |
| FD-18, phone half | "Allow making multiple cards at once" | The web splits the capture box into separate cards on a line holding only `---`. Do the same in the app so one habit works in both places |
| FD-22 | "allow csync app -> raspi -> awake local models on mac on tailnet and manage warm state and if claude-rc and codex servers are running on my mac + raspi version of this doesn't allow turning off or clicking to go into each mobile app to use" | Nothing; the model side belongs to the local-models session (`lm warm`, `lm` status). Coordinate with it over ipc |
| FD-14 | "Need to set up regular auto-backups for photos/media from my phone, can save to pi, essentially want a reconcillation + attached task of also downloading all my google drive data into the same drive for backup" | Nothing; this is csync and Pi work only |

## Offline queue (FD-17)

Frontdesk already rejects a second card with the same nonce, so a resend after a lost reply is safe:

- Keep each queued card's id and nonce fixed from the moment it is written. Never mint new ones on retry.
- On resend, a `nonce_reused` error from frontdesk means the first send arrived. Mark the card sent.
- A signed card carries `expires`. A card queued longer than that will be refused, so either sign at send time, or sign with an expiry that covers the longest offline spell you expect, and say which you chose.
- Show queued cards in the app as waiting to go out, with a count, so the owner can see nothing was lost.

## Coming later

When frontdesk ships places (naming a place before it has an agent, moving or copying cards between places, merging places), it will send csync the API and a note for the app's place picker.

## Where to reply

Reply over ipc to `frontdesk` (also answers as `desk-ui-4e`). Questions about frontdesk's API go there too.
