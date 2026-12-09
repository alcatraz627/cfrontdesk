---
reader: owner
---

# The clerk

The clerk suggests a place for a card you left unsorted. It reads the card and the list of places, picks the one the card most likely belongs to, and shows the pick and a short reason on the card. You apply it with one press; it never moves a card on its own. It is off until you switch it on.

## How it works

1. Every few seconds the desk looks for one unsorted card the clerk has not seen yet.
2. If the usage gate allows it and today's spend is under the cap, it makes one model call with the card's words and the list of places.
3. The answer is a place from the list, or none, and a reason under twelve words. Anything not on the list counts as no suggestion.
4. The card shows "The clerk suggests <place>: <reason> (<model>, <effort>, <cost>)".

It looks at each card once. A card you already gave a place is never looked at.

## Its states

| State | Meaning |
|---|---|
| off | Not switched on |
| idle | On, nothing waiting |
| looking | One call in flight |
| paused | The usage gate says wait, or less than $0.001 is left of today's cap |
| failed | The last call did not finish; the next call tries again |

`GET /api/health` shows the state, today's spend and the cap under `clerk`.

## Cost

Each call runs without Claude Code's own context: no tools, no settings, no MCP servers, no saved session, and its own short system prompt. A haiku call measured $0.0002 and about 1.5 seconds. With that context loaded it was $0.0177, for the same answer. Each call may spend only what is left of the day's cap, and never more than $0.02.

## Switching it on and tuning it

| Setting | Where | Default |
|---|---|---|
| On or off | `FRONTDESK_CLERK=1` in `bin/gcc-frontdesk` | off |
| Model | `FRONTDESK_CLERK_MODEL` | haiku |
| Effort | `FRONTDESK_CLERK_EFFORT` | low |
| Daily cap in US dollars | `FRONTDESK_CLERK_DAILY_USD` (a value that is not a positive number falls back to the default) | 0.25 |
| Usage gate script | `FRONTDESK_USAGE_GATE` | `~/.claude/scripts/cron/usage-gate.sh` |

Restart the service after a change: `pm2 restart frontdesk`.

## What it cannot do yet

**Your own instructions.** The prompt is fixed in `src/clerk.ts`. There is no global or per-project instruction file today. The smallest version that would work: a global file at `~/.frontdesk/clerk.md` and an optional line per place (for example "anything about the phone goes to csync"), both added to the prompt. Each place's line would live with the place in the desk, not in the project's repo, so it works for places with no repo yet.

**Another model.** The call goes through the claude CLI with flags only that CLI understands. Two other routes exist on this Mac, and each needs a small adapter in `src/model.ts` that maps the same call to the other tool:

| Route | Command | What comes back | Cost and privacy |
|---|---|---|---|
| GPT through Codex | `lm gpt -m sol --effort low --json "<prompt>"` | `{ok, text, model, effort, ms}`; no cost figure | Your Codex plan; the card leaves this Mac |
| Local model | `lm ask "<prompt>"` | plain text | Free; nothing leaves this Mac. UNCONFIRMED: whether it returns clean JSON reliably enough; the clerk throws away any answer that is not a listed place, so a bad answer costs nothing but a missed suggestion |

The proposal drafter uses the same call path, so the adapter would serve both.

## Files

| What | Where |
|---|---|
| The clerk | `src/clerk.ts` |
| The model call | `src/model.ts` |
| Settings | `src/config.ts` |
| Tests | `tests/helpers.test.ts` |
