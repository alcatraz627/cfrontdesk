# frontdesk: agent instructions

The owner's desk: a Bun and TypeScript server (`src/`) on SQLite at
`~/.frontdesk/frontdesk.sqlite`, a Preact page (`web/`), and the `zdesk` CLI
(`cli/`, `bin/`). It runs under pm2 as `frontdesk` on port 5127.

## Entry-point proof (owner ruling 2026-12-10, enforced)

A claim that a page, screen, `zdesk` verb or button works is true only when
the BUILT thing was launched in the owner's real state, with nothing planted to
make it pass. The UI check's stand-in API, a seeded card or a fixture proves
the code under that setup, not what the owner will meet. So every report that
says an entry point works carries a line:

`Entry-point proof: <command or URL run> · <state it ran in> · <captured output or screenshot path>`

or says `UNCONFIRMED: <entry path> not run`. A seat's claim relayed to the
owner counts as the relayer's own. The Stop and SubagentStop hook in
`.claude/settings.json` holds a reply that breaks this once.

## Verify

`bun test` · `node_modules/.bin/tsc --noEmit` · `uv run --with playwright python3 tests/ui-check.py <dir> [part]` · then the entry-point proof above against the live desk or a built copy.
