# Brief: fix the frontdesk trust-fix review findings

## Goal

Branch trust-fix holds frontdesk's trust fixes, the `terminal` answer signature and agent queueing, to deploy together with claude-ipc branch blitz-ipc. A review found the defects below. Fix each so the branch can deploy.

## The slice

Findings: /Users/alcatraz627/Code/Claude/frontdesk/.claude/output/20261210-blitz/review-1.md. Fix all eight:

1. HIGH src/ipc.ts ~204: the signing probe must detect whether the RUNNING broker accepts the `terminal` field on answers (claude-ipc blitz-ipc `src/ownerCard.ts` signs `terminal` after `parent`). Against a broker that does not, answers go unsigned as before, never a 500.
2. MED src/cards.ts ~230: the legacy scope fallback must use the card's original delivery (its first routed message), not the last follow-up's `routed_to`.
3. MED src/http.ts ~389: a signed follow-up retried after an ambiguous broker failure must not create a second message: send it with the same message id (idempotent at the broker) or record the attempt before sending and reconcile.
4. MED src/ipc.ts ~207: a transport failure is not "no signing support"; do not cache it, and let the page re-ask.
5. MED src/loop.ts ~214: clear a card's signature only after the unsigned fallback send succeeds.
6. MED src/cards.ts ~605: a merge must not drop a signature while that card's signed send is in flight (skip or defer that card).
7. MED cli/desk-helper.py ~539: queue dedup must be atomic: the server refuses a second queued draft with the same goal for the same place (409), and the CLI reports it.
8. LOW src/http.ts ~462: validate the browser key before unlocking the broker or running the loop.

## Files you may touch

src/, web/, cli/, tests/. Nothing outside this worktree.

## Checks that must pass

1. One test per fix in the module's existing test file, red without the fix.
2. Mutation for 1, 3 and 5: break, paste the red run, restore.
3. `env FRONTDESK_IPC_SRC=/Users/alcatraz627/Code/Claude/claude-ipc-blitz/src bun test` and plain `bun test` (against the live claude-ipc source) both pass. Paste both.
4. `node_modules/.bin/tsc --noEmit` exits 0.
5. `uv run --with playwright python3 tests/ui-check.py <scratch dir> trust` passes. Paste the count.

## Rules

- Never restart pm2, never touch /Users/alcatraz627/Code/Claude/frontdesk (live checkout), ~/.frontdesk, the owner token, or the claude-ipc repos.
- Commit on trust-fix with plain imperative subjects. Never push.
- A fix that lets a signed message pass with fewer checks is wrong.
- Write the handback to `_codex-handback.claude.md`: Goal, State, Changed, Verified (sha, diff stat, pasted outputs), Not done, Next, Open questions.
