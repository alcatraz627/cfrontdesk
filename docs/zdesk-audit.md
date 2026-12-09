# zdesk CLI and TUI audit

The numbers follow the 74-row checklist in `~/.claude/conventions/cli-tui-standard.md`. Numbered source references describe the round-1 snapshot at `3dff4d5`. Named tests refer to the current suite. H is `/Users/alcatraz627/Code/Claude/frontdesk-zdesk/cli/desk-helper.py`, B is `/Users/alcatraz627/Code/Claude/frontdesk-zdesk/bin/desk`, T is `/Users/alcatraz627/Code/Claude/frontdesk-zdesk/tests/cli.test.ts`, and R is `/Users/alcatraz627/Code/Claude/frontdesk-zdesk/tests/rig.ts`. The handback contains the smoke and test output. A pass can rest on source inspection where the evidence column cites code.

| Row | Check | Status | Evidence or remaining work |
|---:|---|---|---|
| 1 | Help aliases | pass | The three outputs match byte for byte and exit 0. Run `zdesk -h`, `zdesk --help`, and `zdesk help`. |
| 2 | Purpose first | pass | The first line of `zdesk help` begins with “zdesk: browse the frontdesk board”. |
| 3 | Help length | pass | `zdesk help` prints 37 lines. |
| 4 | Description alignment | pass | H:634 formats command and option descriptions at the same width. H:662 puts example descriptions on separate comment lines. |
| 5 | Examples | pass | `zdesk examples` prints 37 lines. H:634 points to it and H:841 defines the options used. |
| 6 | Version | pass | `zdesk -V` through a temporary PATH link prints `zdesk 0.1.0`. H:33 defines the version. |
| 7 | Per-verb help | pass | The CLI test “both help forms explain each public verb” runs both forms for all 12 verbs and checks matching multiline content, exit 0 and empty stderr. |
| 8 | Help coverage | pass | H:612 lists the flags per verb. H:634 shows shared options, agent naming and the bare-card shortcut. |
| 9 | Name availability | pass | `command -v zdesk` returned 1 before the test link was created. |
| 10 | Hidden callbacks | pass | B:123 dispatches the hidden callbacks. The help probe found zero occurrences of `--__` in top-level help. |
| 11 | Reserved flags | pass | H:841 assigns JSON, plain output, dry run and confirmation their standard meanings. T:228 and T:254 exercise confirmation and dry run. The current plain and JSON comparison is in row 73. |
| 12 | Unknown options | pass | `bin/desk list --bogus` and `bin/desk --bogus` exit 2. B:153 and H:828 handle the two positions. |
| 13 | Every verb rejects bad flags | pass | Ran all 12 public verbs with both `-x` and `--bogus`. Each exited 2 with one stderr line. |
| 14 | Callback dispatch | pass | B:72 and B:123 pair the fzf commands with dispatch arms. Rig smoke exercised rows, header, pane, paging, owner dialogs and the agent refusal footer. |
| 15 | Dash words | fail | H:841 uses argparse. Negative-number operands and text after the explicit option terminator can be literal data. Changing this affects existing text entry. |
| 16 | Output streams | pass | H:309 and H:441 keep listing data and draft JSON on stdout. T:124 checks one draft notice on stderr. |
| 17 | Pipe colour | pass | H:72 checks both streams. H:878 enables colour for screen callbacks. The piped help probe found no escape codes. |
| 18 | Colour overrides | pass | H:72 checks NO_COLOR, TERM and both streams for public commands. |
| 19 | Listing JSON | pass | T:124 compares owner and agent list/show output exactly and parses the JSON. H:341 and H:354 cover search and projects. |
| 20 | Exit codes | pass | T:124, T:152 and T:168 exercise success, refusal and invalid input through the launcher. |
| 21 | Section title colour | pass | H:46 defines bold white. H:634 applies it to the help sections. |
| 22 | Handwritten colour rationale | pass | H:44 records why plain commands supply their own colour codes. |
| 23 | TUI library lint | pass | `python3 ~/.claude/scripts/tui/lint.py cli/desk-helper.py` printed `1 file read, 0 findings`. |
| 24 | Screen smoke | pass | The owner screen opened by path and agent screen by a temporary PATH link named zdesk. Both passed smoke. Permanent installation belongs to the reviewer. |
| 25 | All key-opened screens | pass | Scratch tmux sessions opened the pager, send and close dialogs, plus the edit, new and reply editors. Agent Ctrl-S displayed the owner-only refusal. T:203 separately exercises an editor save conflict. |
| 26 | Helper startup failure | pass | B:28 checks that the helper can be read. B:53 propagates startup errors and diagnoses an empty feed. |
| 27 | Legend and bindings | pass | H:711 and B:72 list Enter and the same five write keys. The agent footer keeps the keys visible after a refusal. |
| 28 | Empty and failed loads | pass | T:351 checks an empty feed. B:53 stops startup and prints the feed error when fetching fails. |
| 29 | Headless fallback | pass | B:112 falls back to list. H:499 and T:216 cover noninteractive confirmation. |
| 30 | 55-column list pane | fail | H:189 and H:699 allow long card text and project names. An unconditional crop would change the owner’s existing wide-screen preview. |
| 31 | Confirm destructive transitions | fail | H:527, H:538 and H:551 prompt on the approved terminal or deny headless writes. T:216 and T:228 exercise the FIFO-compatible prompt. Replacing it with tui_confirm would change the existing owner confirmation path. |
| 32 | Dangerous operations requiring -y | n.a. | B:148 exposes no permanent delete, process kill or comparable destructive operation. |
| 33 | Dry run | pass | H:97 returns before the HTTP write. T:254 checks the proposed request and unchanged rig state. |
| 34 | Trash and process tools | n.a. | H:364 discards only private editor scratch files. B:62 uses fzf and does not manage processes with ps or lsof. |
| 35 | Stored text execution | pass | H:398 runs the configured editor with an argument array. B:90 passes row identifiers to the preview. Card bodies are rendered as text. |
| 36 | Owner configuration updates | n.a. | H:78 and H:398 send changes by HTTP or write editor scratch files. The CLI has no configuration writer. |
| 37 | zcmd state directory | n.a. | H:78 reads card state over HTTP. The CLI has no persistent local store. |
| 38 | Path overrides | fail | H:42 and B:12 use fixed library and interpreter paths. Moving them requires a separate portability decision for the owner’s installation. |
| 39 | Atomic store replacement | n.a. | H:398 writes private editor scratch files. Card persistence is in the server. |
| 40 | Local store locks | n.a. | H:428 re-reads the card before edit/send. The server owns persistence. The client cannot make the GET and POST atomic. |
| 41 | Missing or corrupt local store | n.a. | H:78 handles the service response. The CLI does not open the card database. |
| 42 | Readable errors | pass | H:828 suppresses argparse usage. H:878 catches command failures. T:291 and T:311 cover a stopped desk and bad input. |
| 43 | Recovery hints | pass | T:291 and T:311 check the service-start and command-help errors. H:833 gives an alternative on an agent refusal. |
| 44 | Pipeline failure propagation | pass | B:95 preserves both exit codes and accepts normal early pipe closure. B:53 reports preflight errors. |
| 45 | Interpreter-free help | fail | B:50 launches Python for help, examples and version. Eliminating that launch requires changing the existing single-source help/version implementation. |
| 46 | Bounded startup work | pass | B:64 through B:92 perform a fixed number of helper launches before fzf starts. No startup loop scans card IDs. |
| 47 | Scratch cleanup on interruption | fail | H:364 and H:398 handle normal saves and retain failed edits. An interrupt during editing can leave a temporary file without printing its path. Preserve recoverable text when improving this path. |
| 48 | Manifest description | n.a. | The brief reserves the manifest and installation for Claude after review. |
| 49 | zcmd README and tldr | n.a. | These belong to the installation repository excluded by the brief. |
| 50 | Plain purpose | pass | B:2 and the first line of `zdesk help` describe browsing and writing cards. |
| 51 | zsh completion | n.a. | Completion belongs to the installed command family. This branch builds the CLI before installation. |
| 52 | zcmd doctor and which | n.a. | The brief prohibits installing or editing the manifest. The temporary link exercises lookup only. |
| 53 | Linked launcher | pass | T:297 links into a different folder and checks version, help and errors. The smoke rig also starts zdesk from PATH. |
| 54 | Help without the library | fail | H:634 and H:662 both render without tuikit. Making examples fail when it needs no library would change the existing public command. |
| 55 | Family test registration | fail | T:65 and the Bun suite cover the command. Registration in zcmd’s family suite belongs to installation. |
| 56 | Scratch stores | pass | R:47 and T:34 point the broker, database and CLI at temporary resources. Tests explicitly choose the owner or agent environment. |
| 57 | Edge cases | pass | T:124, T:152, T:168, T:203, T:216, T:291 and T:351 exercise ownership, bad names, concurrent edits, headless use, service failure and empty state. Local file corruption does not apply. |
| 58 | Public entry point | pass | T:15 and T:34 start the launcher. T:297 exercises the linked name. The scratch smoke used both entry points. |
| 59 | Mutation of each guard | fail | The round-2 handback exercises five mutations covering alias text, agent browse bindings, terminal confirmation, writer changes and send refusal. Coverage of every guard remains unconfirmed. |
| 60 | Independent release | n.a. | The CLI is part of frontdesk. The brief reserves the installed distribution for review. |
| 61 | Picker exit and help keys | fail | B:87 retains fzf’s text search and default Esc/Ctrl-C handling. Binding q and ? would take these characters away from search in the owner’s existing screen. |
| 62 | Return to selected card | pass | B:88 sets track and id-nth and B:91 selects the initial row. The pager returns to the same fzf process. |
| 63 | Dark and light themes | fail | The tmux smoke captures text. Colour was not inspected on both backgrounds. H:189 and H:711 also use words for state and availability. |
| 64 | Process deadlines | fail | H:78 sets the HTTP timeout to 20 seconds. H:398 leaves the interactive editor open until the user exits. A universal deadline would interrupt owner edits. |
| 65 | zcmd fresh-clone installation | n.a. | The frontdesk README documents Bun setup. The separate zcmd installation is explicitly outside this run. |
| 66 | Bash compatibility | pass | B:16 through B:156 use indexed arrays, case and Bash 3-compatible operations. The launcher ran with the system Bash. |
| 67 | ShellCheck | pass | `shellcheck --severity=warning bin/desk` exited 0 with no output. |
| 68 | Python dependencies | pass | H:1 through H:32 use system Python and its standard library. H:57 loads the owner’s library for screen display. |
| 69 | Exact-match destructive picker | n.a. | B:92 binds Enter to the read-only pager. |
| 70 | Bulk destruction | n.a. | B:148 dispatches single-card operations. There is no bulk destruction command. |
| 71 | Saveable output | pass | H:309 and H:346 emit plain text or JSON. Screen decoration is confined to the interactive path. |
| 72 | One structured printer | fail | H:309, H:346 and H:354 render their own JSON shapes. A common printer migration spans the owner’s existing output formats. |
| 73 | Plain and JSON listing options | pass | The CLI test “plain and JSON list the same cards and projects” compares ordered card refs and project slugs, checks the shown card, and checks for ANSI escapes in plain output. Both modes must exit 0. |
| 74 | Help order | pass | H:634 prints usage, three examples with aligned descriptions, then commands. The help probe reads the same output from all three help forms. |


## Follow-up order

1. Cover interrupted edits and locate the retained scratch file. These affect whether the owner can recover their words.
2. Check producer failures after the screen opens and mutation-test the remaining agent guards.
3. Review the existing help, screen-width, colour and output conventions with the owner. Run the installation checks after the reviewer links the command.
