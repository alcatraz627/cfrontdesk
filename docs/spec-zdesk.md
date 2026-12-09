---
reader: owner
---

# Spec: zdesk, the desk on your PATH, for you and for agents

<!-- sessions: desk-ui-4e@2026-12-09 -->

## What it is

`zdesk` is today's `desk` CLI installed on your PATH under a z-name, with one new rule: it knows whether you or an agent is typing. You browse, write, reply and close as you do now. An agent can read the desk and write to you, but never as you.

The zterminal inbox bridge is a separate part (part 2). It needs your yes before it is built, because it is automation writing into another tool.

## Part 1: zdesk

### Who is typing

| Who | How zdesk knows | What they can do |
|---|---|---|
| You, at a terminal | No agent marker in the environment | Everything `desk` does today |
| An agent | `CLAUDECODE` or `CODEX_THREAD_ID` set, or `--as <alias>` | Read everything. Write only drafts, which carry the agent's name. Never send, close or reply as you. |

Today every write goes out as `by: "desk"`, and the desk treats "desk" as you, so an agent running it is indistinguishable from you. After this change, an agent's write carries `by: "<agent alias>"`. The page then shows it with the existing "Written by X, not you" warning, and you send it yourself.

### Commands

The verbs stay the same: `list`, `show`, `add`, `edit`, `send`, `reply`, `close`, `assign`, `search`, `projects`, `examples`. Two changes:

- `show` marks the card read once the read-state work lands. Until then it changes nothing.
- An agent calling `send`, `close` or `reply` gets exit 1 and one plain line saying a draft was saved for you instead, where that applies.

### Edge cases

| Case | Behaviour |
|---|---|
| Desk not running | One plain line naming the address and how to start it, exit 1. This exists today; keep it. |
| Unknown flag or verb | Exit 2 with one friendly line. Today raw argparse text prints first; hide it. |
| Agent marker set, but you are typing in a terminal Claude started | Treated as an agent. `--as owner` is refused for agents; you can still open the web page. |
| Two writers edit one draft | `send` already refuses a draft whose words changed after you read them. `edit` gets the same check, shown as one line. |
| Card number that does not exist | "No card FD-n", exit 1. Exists today. |
| No terminal (piped, cron) | Plain text, nothing waits for input; a confirm counts as no unless `-y`. |
| `--json` on every listing | Unchanged, never coloured. |

### gcc guidance it must meet

- **cli-tui standard, 74 rows** (`~/.claude/conventions/cli-tui-standard.md`). Already passing: `-V`, `examples`, exit 2 on an unknown flag. Known failure: raw argparse text on a bad flag (row 42). The rest are audited row by row as a build step, and each failure is fixed or recorded with a reason.
- **Install** (`~/Code/Claude/its-my-config/shell/zcmd/README.md`). A manifest row of kind `ext` (the code stays in frontdesk), plus a link at `~/.local/bin/zdesk`. Both names are free today. `desk` stays as an alias inside the repo only.
- **TUI library** (`conventions/tui-handbook.md`). The browse screen is checked with `lint.py` and `smoke.sh` under the installed name. `smoke.sh` has never run by installed name, because nothing was on PATH.
- **Tests** enter through the installed name and point every store at a scratch desk.

### Checks

- A test with the agent marker set: `add` writes a draft named for the agent, and `send` is refused.
- A test without the marker: unchanged behaviour.
- The bad-flag test reads stderr and finds no argparse text.
- `smoke.sh -- zdesk` passes, and the 74-row audit is written to `docs/zdesk-audit.md`.

## Part 2: bridge into the zterminal inbox (needs your yes)

The inbox is for things that cannot move without you and will still be waiting tomorrow. It is never a feed of desk activity, so most cards never reach it.

| Reaches the inbox | Never reaches the inbox |
|---|---|
| A card an agent marked as needing you, still marked after 2 hours | Answers, even unread ones |
| A question an agent asked you, still unanswered after 2 hours | Progress notes and acknowledgements |
| | Unsorted cards (they are your own notes) |
| | Anything resolved within 2 hours |

Each one becomes one message keyed `fd-<n>`, such as "FD-30 needs you: pick the deploy window". Answering, clearing the mark or closing the card marks the message done. The fixed key stops copies piling up.

| Case | Behaviour |
|---|---|
| zterminal not installed | Bridge stays quiet; the desk works as before |
| You mark the inbox message done first | The card is untouched; the inbox is a reminder, not the record |
| Many cards at once | One message per card, newest first; the inbox already shows three and counts the rest |
| An agent marks and unmarks a card within 2 hours | Nothing reaches the inbox |
| Desk restarts | It re-syncs from the cards, so the inbox never shows a closed card |

It needs no read state: it uses the agent's mark and unanswered questions, which the desk already tracks.

## Sources

| Fact | Where |
|---|---|
| CLI writes as "desk" | `cli/desk-helper.py:35`, `:442` |
| Desk treats "desk" as the owner | `cli/desk-helper.py:199` |
| Install kinds and manifest | `~/Code/Claude/its-my-config/shell/zcmd/README.md:99` |
| 74-row checklist | `~/.claude/conventions/cli-tui-standard.md:460` |
| Inbox keyed messages | `~/Code/Claude/its-my-config/shell/zcmd/tools/zterminal-inbox.py:1` |
| Diagnosis behind this spec | `.claude/output/20261209-fd29/diagnosis.md` |
