# Frontdesk Reskin Mock and Common Animation Kit

Standalone clickable mock and motion system built for ergonomics, keyboard power usage, and visual polish without modifying `/Users/alcatraz627/Code/Claude/frontdesk/web/` or `src/`.

Open in a browser: `file:///Users/alcatraz627/Code/Claude/frontdesk/neon-mocks/index.html`

## Files in this folder

| File | Purpose |
|---|---|
| `index.html` | Dashboard shell, SVG icon sprite, composer, command palette (`⌘K`), detail pane |
| `colors.css` | Shared page-kit OKLCH color ramps and semantic dark/light tokens |
| `kit.css` | Shared page-kit primitives (`.kit-bar`, `.kit-btn`, tooltips, notes, spinner) |
| `kit.js` | Shared page-kit theme switch (OS-first until explicit user choice) |
| `motion.css` | Common Animation Kit CSS tokens, `@property` sweeps, hover/action/expand/off-state rules |
| `motion.js` | Common Animation Kit JS helpers (`spotlight`, `ripple`, `pulse`, `stagger`, `flipTab`, `reduced`) |
| `app.css` | Frontdesk reskin layout, 2-tier rows, pinned-action detail pane, responsive 390px phone rules |
| `app.js` | In-memory interactive dashboard state, all 5 views, batch triage, `⌘K` palette, proposal flow |
| `verify.py` | Playwright verification script (29 checks covering C1-C20, motion paths, reduced motion, 1440/1024/820/390) |
| `shots/` | Rendered PNG screenshots across desktop dark/light, popover, batch bar, board, table, journal, `⌘K`, broker-down, and phone |

## What changed for ergonomics and power usage

1. **Pinned-action detail pane (`C3` height chain)**
   - `.fd-detail` is split into a pinned top header (stage, click-to-copy `FD-N` badge, previous/next card buttons, close), an independently scrollable thread body (`.fd-detail-scroll`), and a pinned footer (`.fd-detail-foot`) so `Write a follow-up`, `Done [e]`, and `Draft gcc proposal` never scroll off-screen on tall threads.
2. **2-tier compact rows + batch triage**
   - Consolidated 4-line card stacks into a 2-tier layout (`Stage · FD-N · Kind · Place · Agent · Time` on top, prompt below, accented snippet only when present).
   - Added gutter checkboxes and `Space` selection with a contextual batch bar (`Mark done`, `Move to <place>`, `Clear`).
   - Added one-click `Send to <place>` directly on clerk suggestions.
3. **Top bar, sidebar, and floating place popover (`C1`, `C2`, `C6`)**
   - Unified `/` search and `⌘K` command palette into one top-bar control group.
   - Reduced healthy broker status to a green beacon dot with tooltip; broker-down expands to a loud red pill and banner.
   - Preserved Places sidebar icons + counts with tooltips (per owner notes), added live green agent dots, hover `+` quick-compose per project, and `b` to collapse/expand the sidebar.
   - Converted `#fd-place-panel` into an opaque floating popover so opening it never shifts the card list.
   - Compacted Table view timestamps (`4m`, `2h`, `1d`) so all 6 columns fit beside the open detail pane at 1440px without horizontal clipping.
4. **Slim triage strip and 390px phone layout**
   - Replaced double pill strips with a single underline triage bar (`Open · Needs you · Held · Agents`).
   - On 390px phone, collapsed search behind `Find`, kept `Size` and `Connected` dot slim in the top bar, rounded place pills with selection borders, split the bottom capture footer left/right, and enforced `>= 48px` touch targets on every visible button.

## Common Animation Kit summary

- **Tokens and curves:** `--m-fast` (110ms), `--m-mid` (210ms), `--m-slow` (340ms), `--m-ease-out`, `--m-ease-in`, `--m-ease-spring`, and registered `@property` variables (`--m-sweep`, `--m-glow-x`, `--m-glow-y`).
- **Gradients and live beacons:** `.m-spotlight` cursor-tracked radial highlight on composer, `⌘K` dialog, and agent reply cards; `.m-sheen` gradient sweep on `Working` pips; `.m-beacon` ping ring on healthy connection and live agent dots (flatlines when offline).
- **Hover transitions:** Crossfade/glide quick-action dock (`.fd-quicks`), `+` quick-compose reveal, `Send` paper-plane tilt, board card lift, chevron rotation.
- **Action payoffs:** `.m-press` micro-squish + radial click `Motion.ripple`, `⌘↵` plane launch and composer glow sweep (`.m-launch-flash`), staggered multi-card arrival (`.m-enter-item`), green completion glide (`.m-done-exit`), click-to-copy badge spring pop (`.m-pop`), armed withdraw horizontal nudge (`.m-shake`), popover/drawer/dialog/sheet reveals, and `Motion.flipTab` tab settle.
- **Off-states:** Full disablement under `@media (prefers-reduced-motion: reduce)` and `data-motion="off"` (toggleable inside `⌘K`), keeping all elements at `opacity: 1`.

## Verification

Run from this folder:

```bash
uv run --with playwright python3 /Users/alcatraz627/Code/Claude/frontdesk/neon-mocks/verify.py
```

Latest result: **29 of 29 pass** (zero script errors, zero ellipsis/machine tokens, WCAG contrast in dark and light, `C1` opaque popover, `C2` sibling heights, `C3` pinned detail footer and internal board scroll, `C6` zero table clipping, `C11` broker-down flatline, `C12` theme toggle, `C14` `md`/`lg` 3-column layout, `C15` zero overflow across `1440`/`1024`/`820`/`390`, `>= 48px` phone controls, live motion paths, and `prefers-reduced-motion: reduce`).

`UNCONFIRMED: feel not judged, owner to watch` (stills and automated checks verify correctness and timing bounds, not live 60/120 Hz subjective feel).

## Backlog: what can still improve visual and usability experience

1. **Board lane order (`Needs you` first):** `Needs you` currently sits in column 5 (`Drafts`, `Waiting to go out`, `Sent`, `With an agent`, `Needs you`, `Done`), which scrolls off-screen to the right when the detail pane is open. Putting `Needs you` first (or adding quick lane-jump pills) makes urgent items visible immediately.
2. **Inbox-zero cursor advance on `e`:** After marking an answered card done with `e`, selection should jump straight to the next card under `Needs you` instead of dropping focus.
3. **Stronger separation between `Needs you` and background queues in List view:** Giving `Needs you` rows a subtle `--surface` backing (while keeping `Out with agents` flat on `--bg`) separates urgent work from ambient cards at a glance even after unread dots clear.
4. **1-line collapsed follow-up composer in the detail pane:** `.fd-detail-foot` currently keeps `Attach` and `Preview` visible at rest, taking ~140px. Collapsing the toolbar until focus frees ~45px for reading threads on 768px-900px laptop screens.
5. **Unify `/` search and `⌘K` jump:** Having both `Find a card /` and `⌘K` side by side in one pill without explaining their difference creates minor ambiguity; either merge filtering and commands into one bar or label `⌘K` clearly.
6. **Power-user details missing from the mock:** One-click `Copy` button on code blocks inside `.fd-md` answers, `Reopen` button on `Done` cards, `@place` and `FD-` autocomplete popovers while typing, and inline `r` quick-reply expansion in List rows.
7. **Smooth height transitions and cross-view Done exit:** Animate `Done` accordion and inline markdown `.fd-preview` heights smoothly (`grid-template-rows: 0fr -> 1fr`) instead of snapping, and extend `.m-done-exit` to Table, Board, and batch completions.
8. **Light-mode chart/media framing:** Sample SVG attachments should adapt to light theme or sit in a subtle frame rather than looking like a dark patch on a white surface.
