---
reader: owner
---

# Spec: agents queue work for later, and ask you for typed steps

<!-- sessions: desk-ui-4e@2026-12-09 -->

Two features, both built on what the desk already has. Part 1 lets an agent park work you named for a later session. Part 2 lets an agent ask you to do a console step with exact instructions, then check it.

## Part 1: queue work for a later session

**What you get.** Mid-session you say "that's its own session later". The agent files one card for that place with the goal, why now, pointers and the lane it needs. You see it as a draft, send it or bin it, and the desk hands it to the next agent that starts in that place. That last part already works: a card for a place with no live agent waits until one starts.

**How an agent files it.**

```
zdesk add --as NAME --project PLACE --queue \
  --goal "<one line>" --why "<why now>" --lane opus|fable|sonnet \
  --ref <path or url> --ref <path or url> \
  --quote "<your words that asked for it>"
```

| Rule | Why |
|---|---|
| Always a draft, sent only by you | zdesk's agent rule. It is your veto. |
| `--quote` must be your words from that session, checked the way `claude-ipc send --quote` checks them | Stops agents queuing work you never asked for |
| The card body is laid out from the fields: goal, why now, refs, lane, your quote | The later session starts with context, not a one-liner |
| `--lane` is stored on the card | Ties into the lane slots planned for new cards (FD-33) |

**Edge cases.**

| Case | Behaviour |
|---|---|
| No `--quote`, or the quote is not in the session's transcript | Refused, exit 1, nothing saved |
| The place does not exist yet | Refused with the list of places. The agent can ask you to add it. |
| The same goal queued twice for one place | The second is refused, naming the first card |
| The work fits the current session | The desk cannot check this, so it is the agent's own rule. The draft shows the quote, so you can bin it. |
| You send it while an agent is live there | It goes to that agent now, as any card does |

**Checks.**

- A CLI test for each refusal.
- A test that a sent queued card reaches the next agent to start in that place.
- The quote check, run against a scratch transcript with the quote present and with it absent.

## Part 2: typed requests from an agent to you

**What you get.** When an agent is stuck on a step only you can do (a console grant, an OAuth click), it files a typed request instead of chat prose. The card shows exact links, numbered steps, what done looks like, and the check it will run. You press Done. The agent runs the check, then closes the card or replies with what is still wrong and the fix.

**The first type: `dashboard-grant`.**

| Field | Required | Example |
|---|---|---|
| `links` | yes | the console page, as a full URL |
| `steps` | yes, 1 to 10 | "Open Connections", "Authorize internal-github" |
| `done_when` | yes | "the connection shows Connected" |
| `check` | yes | a read-only command the agent runs after |

It rides on the existing "needs you" mark: the card comes first under Needs you, with the steps shown in place of a plain reason.

**The loop.**

1. Agent files it: `zdesk request dashboard-grant --project PLACE --link URL --step "..." --done-when "..." --check "<command>"`.
2. You do the steps and press Done on the card (web, phone or `zdesk done FD-n`).
3. The desk tells the agent, and the agent runs the check.
4. Check passes: the agent clears the mark and closes the card. Check fails: the agent replies on the card with what it saw and the fix, and the mark stays.

**Edge cases.**

| Case | Behaviour |
|---|---|
| A field missing or a step list over 10 | Refused at filing, exit 2 |
| A link that is not https | Refused |
| A check that writes (anything the gcc guards would stop) | Refused at filing. Checks must be read-only. |
| You press Done but the agent's session has ended | The card stays marked. The next agent in that place runs the check. |
| The check fails three times | The card says so, and stops asking for Done until you reply |
| A request type the desk does not know | Refused, with the list of types |

**Checks.**

- Server tests for filing and for each refusal.
- A test of the whole loop (Done, then the check, then close) with a stand-in agent.
- UI check rows for the steps layout in both themes and on a phone.

## Order and dependencies

Part 1 needs zdesk's agent mode (in review now). Part 2 needs nothing new beyond the needs-you mark, but its card layout should follow the usability plan, so its web part waits for that plan. Its server and CLI parts can go first.

## Sources

| Fact | Where |
|---|---|
| Queueing proposal | `prop-20261204-143225-69` |
| Typed requests proposal, with your words | `prop-20261208-091931-d5` |
| Cards wait for an agent to start in their place | `README.md`, the Waiting state |
| Needs-you mark | `src/cards.ts`, `setNeedsOwner` |
| Quote check | `claude-ipc send --quote`, `claude-ipc verify` |
