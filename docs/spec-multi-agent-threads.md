---
reader: owner
---

# Spec: several agents and you on one card

<!-- sessions: desk-ui-4e@2026-12-10 -->

Today a card has one agent. You send it, that agent answers, and the thread is you and it.

This spec lets a card hold several agents. You add an agent to a card, every agent on it sees the whole thread, and your comment reaches all of them at once.

The first use is the one you asked for on approval cards: a comment you add goes to both the agent that asked and the agent it asked about, as one thread.

## What you get

- **Add an agent to any card.** On the page, a "+ agent" chip in the card's header lists live agents and places. In the CLI: `zdesk with FD-12 csync`. The new agent gets the card and the thread so far, then every new line.
- **One comment, every agent.** Your follow-up goes to everyone on the card. Start it with `@csync` to address one agent; the others still see it, marked as not for them.
- **Agents talk on the card.** An agent's reply is shown to the other agents on the card, so csync can answer clanky-fable's question without you passing it along. You see every line.
- **Who said what.** Each line carries its author's place colour and name, and lines from you carry the "owner, verified" mark the same way they do today.
- **When it's answered.** The card counts as answered when the agent it was sent to (or the one you addressed last) answers. Replies from the other agents show on the thread but don't close it.

## How it works

| Piece | Change |
|---|---|
| Who is on a card | New `participants` table |
| Sending | One send per participant |
| Agent replies | Stored, then forwarded as informs |
| Your signature | Signed over the participant list |
| Trust tier of forwards | Colleague, never owner |
| Approval cards | Asker and subject both on the card |

### Who is on a card

The `participants` table holds the card, the alias, the session id it was added for, who added it, when, and whether it has left. The card's own target is the first participant.

### Sending

Each of your follow-ups goes out once per participant over claude-ipc, on that participant's own conversation with the desk. Each send is recorded, so a resend after a crash never doubles up.

### Agent replies

A reply on any participant's conversation is stored on the card. It is then forwarded to the other participants as an inform from the desk naming the author, such as "csync on FD-12: ...".

Forwarded lines never expect a reply, so they cannot start a ping-pong. An agent that wants another agent to act addresses it with `@alias` in its reply, and only that forward goes out as a query.

### Your signature

The paired page signs your follow-up once, over the card id, the text and the participant list at the moment you press Send. claude-ipc checks that its own alias is on the signed list, so an agent added later cannot reuse an old signature.

### Trust tier of forwards

A line forwarded from another agent is colleague tier, even though the desk sends it. The frame says "relayed by the desk from csync".

### Approval cards

An agent's approval request opens a card with the asker as the first participant. If the request names another agent, that agent is added too. Approve, Reject and your comment reach both.

## Edge cases

| Case | Behaviour |
|---|---|
| A participant is offline when a line is sent | That participant's copy is held and delivered when it comes back, the same way a card waits today. The others are not held up. |
| A participant's alias is taken by a different session | Held for the original session, never given to the newcomer. The header shows "csync (session ended)" with Re-add. |
| You remove an agent | It gets one notice that it was removed and nothing after. Lines already in flight to it are recalled where the broker still holds them. |
| An agent adds another agent | It can only propose it: the desk shows "csync wants to add vb-fable" with Add and No. The agent never adds anyone on its own. |
| Two agents reply at the same moment | Both lines are stored in arrival order and each is forwarded to the other. Neither is dropped. |
| Agents keep replying to each other | Forwards ask no one to answer. After 20 agent-to-agent lines in an hour, forwarding stops and the card is marked "needs you". |
| The card is closed | Every participant gets one closing notice, and late replies land on the thread but are not forwarded. |
| More than 6 agents | Refused, with the count. Six is enough for any real card and keeps fan-out cheap. |
| A participant acknowledges ("on it") | Sent as progress, it shows on the thread and never counts as the answer, as today. |
| Cards sent before this ships | They have one participant, the target they were sent to. Nothing about them changes. |

## Surfaces

- **Page:** a participant strip in the card header with the "+ agent" chip and an × on each, author chips on every thread line, and `@` completion in the reply box. It keeps today's tinted answer blocks and shadows.
- **CLI:** `zdesk with FD-n ALIAS`, `zdesk without FD-n ALIAS`, and `zdesk show` lists participants. An agent running zdesk can only propose an add, as above.
- **Phone:** csync gets the participant list and author fields in the card JSON. The phone shows authors first; adding agents from the phone can follow.

## Checks

- A test for each edge case row above, in `tests/loop.test.ts` and `tests/cards.test.ts`.
- A signing test: a signature made for participants A and B is refused by C.
- A loop test: two stub agents replying to every forward stop at the hourly cap, and the card is marked "needs you".
- Live: one card with frontdesk and one real agent added, a comment from the paired page reaching both as "owner, verified", and the agent's reply showing on the other's frame as colleague tier. Screenshot of the thread in dark and light.

## Order

This builds on the trust fixes now in progress (signed replies bound to a session) and on A10 (owner proof across relays). It comes after typed requests and agent queueing.

## Sources

- Your ask: bfb comment t-ed3716e6 on `/Users/alcatraz627/Code/Claude/claude-ipc/.claude/output/20261210-ipc-trust-spec/claude-spec.md`
- Card model: `src/cards.ts` (states, entries, `scope`)
- Trust model: `/Users/alcatraz627/Code/Claude/claude-ipc/.claude/output/20261210-ipc-trust-spec/phase1-plan.md`
