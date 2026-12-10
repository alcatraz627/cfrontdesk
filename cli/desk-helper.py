#!/usr/bin/python3
"""Everything `desk` knows and does, one word per step, so each step runs without a screen.

`desk` is the owner's terminal door onto the frontdesk board: browse the cards, read a thread,
write a card, reply, close. The screen in `bin/desk` only draws and asks; this holds the rows,
the text, the questions and every call to frontdesk.

The owner writes as `desk`. An agent (identified by the environment or a leading
`--as NAME`) can read cards and write or edit only its own drafts.

  Commands the owner types:  list show add edit send close reply assign search projects help
  Steps the screen calls:    ui-rows ui-header ui-keys ui-detail ui-page ui-flow ui-edit ui-new ui-reply
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import textwrap
import time
import urllib.error
import urllib.parse
import urllib.request

VERSION = "0.1.0"
BASE = os.environ.get("FRONTDESK_URL", "http://127.0.0.1:5127").rstrip("/")
PROGRAM = os.environ.get("DESK_PROGRAM", "desk")
# These markers prevent honest mistakes. They are not a security boundary.
AGENT = any(key in os.environ for key in ("CLAUDECODE", "CODEX_THREAD_ID", "DESK_SCREEN_AS"))
BY = os.environ.get("DESK_SCREEN_AS", "agent") if AGENT else "desk"
# Where questions are asked. Only a terminal or a FIFO counts; a test feeds answers through a FIFO.
TTY = os.environ.get("DESK_TTY", "/dev/tty")
# The shared screen-drawing library, loaded from this fixed place whatever folder desk is run from.
TUI = os.path.join(os.path.expanduser("~"), ".claude", "scripts", "tui")

# z-handroll: plain commands also run without the screen library.
GREEN, AMBER, CYAN, RED = "\033[32m", "\033[33m", "\033[36m", "\033[31m"
HEADING_COLOR = "\033[1;37m"
DIM, BOLD, PLAIN = "\033[2m", "\033[1m", "\033[0m"

# Set once in main: colour on for a terminal (both streams) or a screen, off for a pipe.
STATE = {"color": False, "dry": False}


class DeskError(Exception):
    """Something to tell the owner in plain words, then exit 1."""


def load_tuikit():
    """The screen-drawing library, or one plain sentence when it is not installed where it should be."""
    if TUI not in sys.path:
        sys.path.insert(0, TUI)
    try:
        import tuikit
    except ImportError:
        raise DeskError("the screen needs the terminal library at %s, and it is not there." % TUI)
    return tuikit


def paint(code, text):
    return "%s%s%s" % (code, text, PLAIN) if STATE["color"] else text


def want_color():
    return sys.stdout.isatty() and sys.stderr.isatty() and "NO_COLOR" not in os.environ and os.environ.get("TERM") != "dumb"


# talking to frontdesk

def call(method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    headers = {"x-frontdesk": "1"} if method == "POST" else {}
    if data is not None:
        headers["content-type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        try:
            said = json.loads(e.read().decode())["error"]["message"]
        except (ValueError, KeyError, TypeError):
            said = "HTTP %d" % e.code
        raise DeskError(said)
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise DeskError("frontdesk is not answering at %s (%s). Start it, or set FRONTDESK_URL." % (BASE, getattr(e, "reason", e)))


def post(path, body):
    """A change. Under --dry-run it only says what it would send, and returns None."""
    if STATE["dry"]:
        print("would POST %s%s %s" % (BASE, path, json.dumps(body)))
        return None
    return call("POST", path, body)


def ref_of(word):
    """FD-12, fd-12 and 12 all mean the same card; anything else is taken as a long id."""
    m = re.fullmatch(r"(?:fd-)?(\d{1,9})", word.strip(), re.I)
    return "FD-%s" % m.group(1) if m else word.strip()


def card_path(word, tail=""):
    return "/api/cards/%s%s" % (urllib.parse.quote(ref_of(word), safe=""), tail)


def id_path(card, tail):
    """Changes are addressed by the long id: only reads understand FD-12."""
    return "/api/cards/%s%s" % (urllib.parse.quote(card["id"], safe=""), tail)


def fetch_card(word):
    return call("GET", card_path(word))


def place_of(word):
    """A folder from what the owner typed: an absolute path, a path that exists, or a project name from the board."""
    if not word:
        return None
    if word == "none":
        return None
    path = os.path.abspath(os.path.expanduser(word))
    if os.path.isabs(word) or os.path.isdir(path):
        return path.rstrip("/") or "/"
    known = call("GET", "/api/projects")["projects"]
    hit = [p["path"] for p in known if p["slug"] == word]
    if hit:
        return hit[0]
    names = ", ".join(p["slug"] for p in known) or "none yet"
    raise DeskError("no project called %s. Known: %s. A folder path works too." % (word, names))


# what a card looks like to the owner
# Where a card is, in the owner's words. This mirrors stageOf in web/app.js, so the terminal and the page agree.

WORDS = {"draft": "Draft", "unsorted": "Unsorted", "waiting": "Waiting", "pulled": "Pulled back", "blocked": "Blocked",
         "sent": "Sent", "seen": "Seen", "working": "Working", "gated": "Waiting on you", "answered": "Answered", "done": "Done"}
TONE = {"gated": AMBER, "answered": GREEN, "unsorted": AMBER, "pulled": AMBER, "blocked": RED, "draft": DIM, "done": DIM}
KINDS = {"note": "Note", "ask": "Question", "task": "Task", "steer": "Steer", "side": "Side task"}
# What the owner has to act on, shown first and in this order.
NEEDS_YOU = ("gated", "answered", "unsorted")


def stage(card):
    if card.get("needsOwner") and card["state"] not in ("closed", "expired"):
        return "gated"
    fixed = {"draft": "draft", "captured": "sent", "routed": "sent", "delivered": "seen", "claimed": "working",
             "answered": "answered", "closed": "done", "expired": "done"}
    if card["state"] in fixed:
        return fixed[card["state"]]
    return {"no-target": "unsorted", "session-gone": "pulled", "broker-down": "blocked"}.get(card.get("reason") or "", "waiting")


def rank(card):
    s = stage(card)
    group = NEEDS_YOU.index(s) if s in NEEDS_YOU else 3 if s == "draft" else 5 if s == "done" else 4
    return (group, -card["updated"])


def one_line(text):
    """Text as a single line with no control characters, so a card cannot split a row or move the cursor."""
    return re.sub(r"[\s\x00-\x1f\x7f-\x9f]+", " ", text or "").strip()


def base(path):
    return one_line(os.path.basename((path or "").rstrip("/")) or ("/" if path else ""))


def clip(text, width):
    return text if len(text) <= width else text[: max(0, width - 1)] + "…"


def ago(ts):
    s = max(0, int(time.time()) - int(ts))
    for unit, size in (("d", 86400), ("h", 3600), ("m", 60)):
        if s >= size:
            return "%d%s ago" % (s // size, unit)
    return "just now"


def row_text(card):
    """One card on one line: number, where it is, its place, then its words."""
    s = stage(card)
    place = base(card.get("project"))
    mark = paint(DIM, "[%s] " % clip(place, 12)) if place else ""
    return "%s %s %s%s" % (paint(BOLD, "%-6s" % ("FD-%d" % card["ref"])), paint(TONE.get(s, CYAN), "%-14s" % WORDS[s]), mark, clip(one_line(card["text"]), 200))


def whereabouts(card):
    """The one extra fact about where a card is, in the same few words the web page uses."""
    s = stage(card)
    route = card.get("routedTo") or ""
    who = "" if route.startswith("proj:") else route
    if s == "draft":
        w = card.get("writtenBy") or {}
        if AGENT and w.get("by") == BY:
            return f"Written by you ({BY})"
        if w.get("via") == "api" and w.get("by") != "desk":
            return "Written by %s, not you" % (w.get("by") or "a program")
        return "Unsent draft"
    if s == "unsorted":
        return f"No place yet; {PROGRAM} assign sets one"
    if s == "waiting":
        return "No agent in %s yet" % (base(card.get("project")) or "its place")
    if s == "pulled":
        return "%s left" % (card.get("session") or "The session")
    if s == "blocked":
        return "Broker unreachable"
    if s == "sent":
        return "Not opened yet"
    if s in ("seen", "working"):
        return "With %s" % who if who else WORDS[s]
    if s == "gated":
        n = card["needsOwner"]
        return "Needs you (%s): %s" % (n["by"], n["why"])
    if s == "answered":
        return "Answered"
    return "Expired" if card["state"] == "expired" else "Done"


def _title(text):
    if STATE["color"]:
        return load_tuikit().title(text)
    return [text, "-" * min(len(text), 58)]


def _section(text):
    if STATE["color"]:
        return load_tuikit().section(text)
    return ["", "-- %s %s" % (text.upper(), "-" * max(0, 54 - len(text)))]


def wrap(text, width, indent=""):
    out = []
    for para in text.splitlines() or [""]:
        # An escape sequence in a card must show as nothing, not move the cursor or recolour the screen.
        para = re.sub(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", "", para)
        out +=textwrap.wrap(para, width, initial_indent=indent, subsequent_indent=indent, replace_whitespace=False) or [indent.rstrip()]
    return out


def field(label, value):
    return "%s %s" % (paint(DIM, "%-8s" % label), value)


def view(data, full, width=58):
    """A card and its thread as lines: a fixed top, then sections. `full` keeps the whole thread; the screen's pane trims it."""
    card = data["card"]
    # Broker reminders and goal filings are bookkeeping, so the thread shows only what people and agents said, as the web page does.
    thread = [e for e in data["thread"] if e["kind"] != "notice"]
    s = stage(card)
    place = card.get("project") or "none"
    if card.get("session"):
        place += " (session %s)" % card["session"]
    lines = _title("FD-%d  %s" % (card["ref"], KINDS.get(card["verb"], card["verb"])))
    lines += [field("state", paint(TONE.get(s, CYAN), WORDS[s])),
              field("place", place if full else base(card.get("project")) or "none"),
              field("age", "%s, updated %s" % (ago(card["created"]), ago(card["updated"])))]
    note = whereabouts(card)
    if note and s not in ("answered",):
        lines += wrap(note, width)
    lines += _section("text") + wrap(card["text"], width)
    if thread:
        lines += _section("thread")
        shown = thread if full else thread[-5:]
        if len(shown) < len(thread):
            lines.append(paint(DIM, f"({len(thread) - len(shown)} earlier lines: {PROGRAM} show FD-{card['ref']})"))
        for e in shown:
            label = {"sent": "you sent", "reply": "reply from %s" % e["from"], "progress": "progress from %s" % e["from"]}.get(e["kind"], e["kind"])
            lines.append(paint(DIM, "%s  " % time.strftime("%b %d %H:%M", time.localtime(e["ts"]))) + paint(CYAN, label))
            lines += wrap(e["body"], width - 2, "  ")
    links = data.get("links") or []
    if links:
        lines += _section("names")
        lines += ["FD-%d  %s" % (c["ref"], clip(one_line(c["text"]), width - 8)) for c in links]
    if data.get("mentionedBy"):
        lines += _section("named by")
        lines += ["FD-%d  %s" % (c["ref"], clip(one_line(c["text"]), width - 8)) for c in data["mentionedBy"]]
    return lines


# the owner's commands

def term_width():
    try:
        return os.get_terminal_size().columns
    except OSError:
        return 100


def cards_for(args):
    query = []
    if getattr(args, "state", None):
        query.append("state=%s" % urllib.parse.quote(args.state))
    elif not getattr(args, "all", False):
        query.append("open=1")
    project = place_of(getattr(args, "project", None))
    if project:
        query.append("project=%s" % urllib.parse.quote(project))
    return sorted(call("GET", "/api/cards?" + "&".join(query))["cards"], key=rank)


def print_cards(cards, as_json):
    if as_json:
        print(json.dumps([dict(c, stage=stage(c)) for c in cards], indent=2))
        return
    width = term_width() if sys.stdout.isatty() else 160
    for c in cards:
        print(clip_ansi(row_text(c), width))
    if not cards:
        print("Nothing on the desk here.", file=sys.stderr)


def clip_ansi(line, width):
    """Cut a line to the window by its visible characters, leaving colour codes whole."""
    seen, out, i = 0, "", 0
    while i < len(line):
        m = re.match(r"\x1b\[[0-9;]*m", line[i:])
        if m:
            out += m.group(0)
            i += len(m.group(0))
            continue
        if seen >= width - 1 and len(re.sub(r"\x1b\[[0-9;]*m", "", line[i:])) > 1:
            return out + "…" + (PLAIN if STATE["color"] else "")
        out += line[i]
        seen += 1
        i += 1
    return out


def cmd_list(args):
    print_cards(cards_for(args), args.json)


def cmd_search(args):
    q = " ".join(args.words)
    print_cards(call("GET", "/api/search?q=" + urllib.parse.quote(q))["cards"], args.json)


def cmd_show(args):
    data = fetch_card(args.card)
    if args.json:
        print(json.dumps(data, indent=2))
        return
    print("\n".join(view(data, True, min(term_width(), 96) - 2 if sys.stdout.isatty() else 96)))
    if not AGENT:
        # The owner has now read this card's newest answer, on every screen. The mark matches the page's own.
        last = next((e["msgId"] for e in reversed(data.get("thread") or []) if e.get("kind") == "reply"), "")
        if not last:
            return
        try:
            post("/api/reads", {"marks": ["card:%s:%s" % (data["card"]["id"], last)]})
        except DeskError:
            pass


def cmd_projects(args):
    data = call("GET", "/api/projects")
    if args.json:
        print(json.dumps(data, indent=2))
        return
    for p in data["projects"]:
        live = ", ".join(x["alias"] for x in p["live"]) or "no live session"
        print("%-24s %2d open  %s  %s" % (p["slug"], p["open"], paint(DIM, p["path"]), paint(DIM, "(%s)" % live)))


class Words:
    """What the owner wrote. When it came from the editor it sits in a file that stays until the words are saved."""

    def __init__(self, text, path=None):
        self.text, self.path = text, path

    def discard(self):
        """The words are safely stored (or not wanted), so the editor's file can go."""
        if not self.path:
            return
        try:
            os.unlink(self.path)
            os.rmdir(os.path.dirname(self.path))
        except OSError:
            pass
        self.path = None

    def keep(self, err):
        """The save failed: say so, and where the words are, so typing them again is not needed."""
        if not self.path:
            return err
        return DeskError("%s Your words are kept in %s" % (str(err).rstrip(), self.path))


def saving(words, action):
    """Run the step that stores `words`. The editor's file goes only once that step worked."""
    try:
        result = action()
    except DeskError as e:
        raise words.keep(e)
    words.discard()
    return result


def editor_text(seed, name):
    """Open $VISUAL or $EDITOR on some text. Empty or unchanged means the owner backed out, and nothing is kept."""
    editor = shlex.split(os.environ.get("VISUAL") or os.environ.get("EDITOR") or "vi")
    folder = tempfile.mkdtemp(prefix="desk-")
    path = os.path.join(folder, name + ".md")
    with open(path, "w") as f:
        f.write(seed)
    words = Words("", path)
    if subprocess.call(editor + [path]) != 0:
        words.discard()
        raise DeskError("the editor stopped with an error, so nothing was changed")
    with open(path) as f:
        words.text = f.read().strip()
    if not words.text or words.text == seed.strip():
        words.discard()
    return words


def text_from(args, seed, name):
    """The words for a card: those typed after the command, stdin when it is piped or `-`, else the editor."""
    typed = " ".join(args.text).strip()
    if typed == "-" or (not typed and not sys.stdin.isatty()):
        return Words(sys.stdin.read().strip())
    if typed:
        return Words(typed)
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise DeskError("no words given. Type them after the command, or pipe them in.")
    return editor_text(seed, name)


def unchanged(card, what, outcome):
    """Stop if someone else changed the card since `card` was read, so a yes or an edit never lands on words the owner did not see."""
    now = fetch_card("FD-%d" % card["ref"])["card"]
    if any(now.get(field) != card.get(field) for field in ("text", "updated", "state", "writtenBy")):
        raise DeskError(f"FD-{card['ref']} was changed by someone else while you were {what}, so nothing was {outcome}. Look at it again: {PROGRAM} show FD-{card['ref']}")


def verb_of(word):
    if word not in KINDS:
        raise DeskError("a card is one of %s, not %s" % (", ".join(KINDS), word))
    return word


def pick_place():
    """Ask the owner where a new card goes, on an fzf list of the desk's places.

    Returns a folder, "draft", or None for unsorted (also what Esc means). Without fzf, or
    when the desk cannot list its places, nothing is asked and the card goes unsorted.
    """
    if not shutil.which("fzf"):
        print(paint(DIM, f"unsorted. {PROGRAM} add -p PLACE picks a place."), file=sys.stderr)
        return None
    try:
        known = call("GET", "/api/projects")["projects"]
    except DeskError:
        return None
    # Tabs and line breaks are shown escaped, so every row stays one row and two paths never look the same.
    # Any control or separator character (tab, line break, U+2028) is shown as an escape, never passed through.
    shown = lambda text: re.sub(r"[\x00-\x1f\x7f-\x9f  ]", lambda m: "\\u%04x" % ord(m.group()), str(text).replace("\\", "\\\\"))
    # Each row starts with its number, so nothing in a name or path can change what is picked.
    choices = [(p["path"], "%s\t%s\t%s" % (shown(p["slug"]), shown(", ".join(x["alias"] for x in p["live"]) or "no live session"), paint(DIM, shown(p["path"])))) for p in known]
    choices += [(None, "Leave unsorted\t\t"), ("draft", "Keep as a draft\t\t")]
    rows = ["%d\t%s" % (i, label) for i, (_, label) in enumerate(choices)]
    # The owner's own fzf defaults may filter, print the query or change separators; this list needs plain fzf.
    env = {k: v for k, v in os.environ.items() if k not in ("FZF_DEFAULT_OPTS", "FZF_DEFAULT_OPTS_FILE")}
    try:
        picked = subprocess.run(["fzf", "--ansi", "--reverse", "--height=40%", "--no-multi", "--delimiter=\t", "--with-nth=2,3,4", "--prompt=place > ",
                                 "--header=enter: send there   esc: leave unsorted"],
                                input="\n".join(rows), stdout=subprocess.PIPE, text=True, env=env)
    except OSError:
        return None
    # Plain fzf prints the one chosen row; its number is everything before the first tab.
    if picked.returncode != 0 or not picked.stdout.strip():
        return None
    number = picked.stdout.split("\t", 1)[0].strip()
    if not number.isdigit() or int(number) >= len(choices):
        return None
    return choices[int(number)][0]


def known_place(word):
    """A place the desk already knows, by name or folder. A queued card for an unknown place would never reach anyone."""
    known = call("GET", "/api/projects")["projects"]
    folder = os.path.abspath(os.path.expanduser(word)).rstrip("/") or "/"
    for p in known:
        if word in (p["slug"], p["path"]) or folder == p["path"]:
            return p["path"]
    raise DeskError("no place called %s on the desk. Places: %s. Ask the owner to add it." % (word, ", ".join(p["slug"] for p in known) or "none yet"))


def check_owner_quote(quote):
    """Ask claude-ipc's quote rule whether the owner typed these words in this agent's session.

    Returns the owner's whole turn that holds them. Every refusal is a DeskError: nothing is saved without a pass.
    """
    session = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    if not session:
        raise DeskError("--quote needs a Claude Code session to read the owner's words from, and this process is not in one. Nothing was saved.")
    bun = shutil.which("bun") or os.path.join(os.path.expanduser("~"), ".bun", "bin", "bun")
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "owner-quote.ts")
    try:
        ran = subprocess.run([bun, script, session, quote], capture_output=True, text=True, timeout=20)
        verdict = json.loads(ran.stdout.strip().splitlines()[-1])
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        raise DeskError("the owner's words could not be checked, so nothing was saved. Is bun installed?")
    if not verdict.get("ok"):
        raise DeskError("--quote: %s. Nothing was saved. Quote the owner's words exactly, or ask them." % verdict.get("detail", "the check refused it"))
    return verdict["turn"]


def squash(text):
    return " ".join(str(text).split())


def cmd_queue(args):
    """File work for a later session as a draft: the goal, why now, pointers and lane, with the owner's words that asked for it."""
    if not AGENT:
        raise BadArgument("--queue is for agents. At a terminal, write the card yourself with add")
    if " ".join(args.text).strip():
        raise BadArgument("--queue lays the card out from --goal, --why, --ref and --quote, so it takes no words")
    for flag, value in (("--project", args.project), ("--goal", args.goal), ("--why", args.why), ("--lane", args.lane)):
        if not value or not squash(value):
            raise BadArgument("--queue needs %s" % flag)
    goal, why = squash(args.goal), squash(args.why)
    refs = [squash(r) for r in args.ref]
    if not all(refs):
        raise BadArgument("--ref cannot be empty")
    if not args.quote or not args.quote.strip():
        raise DeskError("--queue needs --quote, the owner's own words from this session that asked for it. Nothing was saved.")
    folder = known_place(args.project)
    turn = check_owner_quote(args.quote.strip())
    if STATE["dry"]:
        for card in call("GET", "/api/cards?open=1&project=%s" % urllib.parse.quote(folder))["cards"]:
            said = card.get("text") or ""
            if QUEUED_MARK in said and squash(said.split("\n", 1)[0]).casefold() == goal.casefold():
                raise DeskError("that goal is already queued for %s as FD-%d. Nothing was saved." % (base(folder), card["ref"]))
    lines = [goal, "", "Why now: " + why, "Lane: " + args.lane]
    if refs:
        lines += ["", "References:"] + ["- " + r for r in refs]
    lines += ["", 'The owner asked for this, in their words: "%s"' % squash(args.quote)]
    if squash(turn) != squash(args.quote):
        lines.append('From their whole message: "%s"' % squash(turn)[:600])
    lines += ["", "%s%s." % (QUEUED_MARK, BY)]
    made = post("/api/cards", {"verb": "task", "text": "\n".join(lines), "by": BY, "draft": True, "project": folder, "lane": args.lane})
    if made is None:
        return
    card = made["card"]
    print("Queued FD-%d as a draft for the owner to send." % card["ref"], file=sys.stderr)
    print(json.dumps(card, indent=2) if args.json else "%s\n%s" % (row_text(card), paint(DIM, whereabouts(card))))


# Closes every queued card's text, so a later queue can tell its own kind from a card someone typed.
QUEUED_MARK = "Queued for a later session by "


def cmd_add(args):
    if args.queue:
        return cmd_queue(args)
    for flag in ("goal", "why", "quote"):
        if getattr(args, flag):
            raise BadArgument("--%s belongs to --queue" % flag)
    if args.ref:
        raise BadArgument("--ref belongs to --queue")
    words = text_from(args, "", "new-card")
    if not words.text:
        raise DeskError("nothing written, so no card was made")
    piped = " ".join(args.text).strip() == "-" or not sys.stdin.isatty()
    # A place or session given on the command line, even an empty one, is the owner's answer already.
    if not AGENT and args.project is None and args.session is None and not args.draft and not piped and sys.stdout.isatty() and not STATE["dry"]:
        where = pick_place()
        if where == "draft":
            args.draft = True
        elif where:
            args.project = where

    def save():
        body = {"verb": verb_of(args.verb), "text": words.text, "by": BY, "draft": AGENT or args.draft}
        if args.project:
            body["project"] = place_of(args.project)
        if args.session:
            body["session"] = args.session
        if args.lane is not None:
            body["lane"] = args.lane
        return post("/api/cards", body)

    made = saving(words, save)
    if made is None:
        return
    card = made["card"]
    if AGENT:
        print("Saved FD-%d as a draft for the owner." % card["ref"], file=sys.stderr)
    print(json.dumps(card, indent=2) if args.json else "%s\n%s" % (row_text(card), paint(DIM, whereabouts(card))))


def cmd_edit(args):
    card = fetch_card(args.card)["card"]
    if AGENT and (card["state"] != "draft" or (card.get("writtenBy") or {}).get("by") != BY):
        raise DeskError("You can edit only a draft written by %s." % BY)
    if card["state"] != "draft":
        raise DeskError(f"FD-{card['ref']} is {WORDS[stage(card)].lower()}, not an unsent draft, so its words cannot be rewritten. `{PROGRAM} reply FD-{card['ref']}` adds more.")
    body = {"by": BY}
    if args.verb:
        body["verb"] = verb_of(args.verb)
    if args.project:
        body["project"] = place_of(args.project)
    if args.lane is not None:
        body["lane"] = args.lane
    typed = " ".join(args.text).strip()
    if typed == "-":
        words = Words(sys.stdin.read().strip())
        if not words.text:
            raise DeskError("nothing written, so FD-%d was left as it was" % card["ref"])
    elif typed or len(body) > 1:
        words = Words(typed)
    else:
        words = text_from(args, card["text"], "FD-%d" % card["ref"])
    if words.text and words.text != card["text"]:
        body["text"] = words.text
    if len(body) == 1:
        words.discard()
        print("FD-%d left as it was." % card["ref"])
        return

    def save():
        unchanged(card, "editing it", "saved")
        return post(id_path(card, "/edit"), body)

    done = saving(words, save)
    if done:
        print(row_text(done["card"]))


def tty_ask(prompt):
    """Put a prompt in front of the owner and return the line they answer with, or None when there is nobody to ask.

    The terminal is DESK_TTY, or /dev/tty. Only a terminal or a FIFO counts: a plain file of answers
    could approve every close and send it is asked about. A FIFO has no screen, so the prompt goes to stderr.
    """
    try:
        mode = os.stat(TTY).st_mode
    except OSError:
        return None
    if not (stat.S_ISCHR(mode) or stat.S_ISFIFO(mode)):
        return None
    try:
        out = open(TTY, "a") if stat.S_ISCHR(mode) else sys.stderr
        try:
            out.write(prompt)
            out.flush()
        finally:
            if out is not sys.stderr:
                out.close()
        with open(TTY, "r") as inp:
            return inp.readline()
    except OSError:
        return None


def confirm(question, yes, shown=()):
    """Ask on the terminal, with `shown` (the words in question) above it. With no terminal to ask on, only -y goes ahead."""
    if yes or STATE["dry"]:
        return True
    above = "".join("  %s\n" % line for line in shown)
    answer = tty_ask("\n%s%s [y/N] " % (above, question))
    if answer is None:
        raise DeskError("this needs a yes: ask at a terminal, or pass -y")
    return answer.strip().lower() in ("y", "yes")


def cmd_send(args):
    card = fetch_card(args.card)["card"]
    if card["state"] != "draft":
        raise DeskError("FD-%d is already %s; only a draft can be sent." % (card["ref"], WORDS[stage(card)].lower()))
    if not confirm("Send FD-%d as it reads above?" % card["ref"], args.yes, wrap(card["text"], 76)):
        print("Not sent.")
        return
    unchanged(card, "deciding", "sent")
    done = post(id_path(card, "/send"), {})
    if done:
        print("%s\n%s" % (row_text(done["card"]), paint(DIM, whereabouts(done["card"]))))


def cmd_close(args):
    card = fetch_card(args.card)["card"]
    if card["state"] in ("closed", "expired"):
        # The desk takes the card's questions back again, in case an earlier close could not.
        post(id_path(card, "/close"), {})
        print("FD-%d is already done." % card["ref"])
        return
    if not confirm("Mark FD-%d done (%s)?" % (card["ref"], clip(one_line(card["text"]), 50)), args.yes):
        print("Left open.")
        return
    unchanged(card, "deciding", "closed")
    done = post(id_path(card, "/close"), {})
    if done:
        print(row_text(done["card"]))


def need_agent(card):
    """A reply goes to the agent that has the card, so a draft, a held or a finished card has nobody to hear it."""
    if card["state"] not in ("routed", "delivered", "claimed", "answered") or not card.get("routedTo"):
        raise DeskError("FD-%d is %s, with no agent to reply to." % (card["ref"], WORDS[stage(card)].lower()))


def cmd_reply(args):
    card = fetch_card(args.card)["card"]
    need_agent(card)
    words = text_from(args, "", "reply-FD-%d" % card["ref"])
    if not words.text:
        raise DeskError("nothing written, so nothing was sent")
    done = saving(words, lambda: post(id_path(card, "/followup"), {"text": words.text, "by": BY}))
    if done:
        print("%s\n%s" % (row_text(done["card"]), paint(DIM, whereabouts(done["card"]))))


def cmd_assign(args):
    body = {}
    if args.project:
        body["project"] = place_of(args.project)
    if args.session:
        body["session"] = args.session
    if not body:
        raise DeskError("say where: --project P and/or --session S")
    card = fetch_card(args.card)["card"]
    if card["state"] not in ("captured", "held"):
        raise DeskError("FD-%d is %s, so it cannot be moved. Only a card still waiting to go out can." % (card["ref"], WORDS[stage(card)].lower()))
    done = post(id_path(card, "/assign"), body)
    if done:
        print("%s\n%s" % (row_text(done["card"]), paint(DIM, whereabouts(done["card"]))))


# help

SUMMARY = [
    (PROGRAM, "browse the board on one screen"),
    (f"{PROGRAM} list", "open cards as plain lines (--all --json)"),
    (f"{PROGRAM} show FD-12", "one card with its whole thread (or just FD-12)"),
    (f"{PROGRAM} add [text]", "write a card; no text opens $EDITOR"),
    (f"{PROGRAM} edit FD-12 [text]", "rewrite an unsent draft"),
    (f"{PROGRAM} send FD-12", "send a draft"),
    (f"{PROGRAM} reply FD-12 [text]", "add words to a card an agent has"),
    (f"{PROGRAM} close FD-12", "mark a card done"),
    (f"{PROGRAM} assign FD-12", "put a card in a place"),
    (f"{PROGRAM} search words", "find cards by what they say"),
    (f"{PROGRAM} projects", "the places cards can go"),
]

VERB_HELP = {
    "list": (f"{PROGRAM} list [--project P] [--state S] [--all] [--json | --plain]", "Open cards, the ones that need you first. Without --all, finished cards are left out.",
             [f"{PROGRAM} list", f"{PROGRAM} list --project frontdesk", f"{PROGRAM} list --state draft", f"{PROGRAM} list --all --json"]),
    "show": (f"{PROGRAM} show FD-12 [--json | --plain]", "One card: its place, its words and the whole thread. 12 and FD-12 both work. Reading it marks its answer read on every screen; --json, the form scripts use, does not.",
             [f"{PROGRAM} show FD-12", f"{PROGRAM} show 12 --json"]),
    "add": (f"{PROGRAM} add [-p PLACE] [-s SESSION] [-v KIND] [-l LANE] [-d] [--json] [--dry-run] [text...]\n       {PROGRAM} add --queue -p PLACE --goal G --why W -l LANE [--ref R]... --quote WORDS", "Write a card. KIND is task (default), note, ask, steer or side (a side task the agent hands to a helper). LANE is the kind of model to use, such as opus or fable; the desk's default when left out. Agents always save drafts. At a terminal with no -p or -d, a list opens to pick its place, leave it unsorted, or keep it as a draft. With no text, $EDITOR opens; '-' or a pipe reads stdin. --queue (agents only) parks work the owner asked to do in a later session: the card is laid out from the goal, why now, references and lane, and it is refused unless --quote is the owner's own words typed in this session, checked as claude-ipc send --quote checks them. The place must already be on the desk, and the same goal is not queued twice for one place.",
            [f"{PROGRAM} add -p frontdesk -v task 'fix the search box'", f"{PROGRAM} add -d 'think about the journal'", f"echo 'check the logs' | {PROGRAM} add -v ask -", f"{PROGRAM} add",
             f"{PROGRAM} --as worker add --queue -p frontdesk --goal 'port the page' --why 'needs its own session' -l opus --ref docs/plan.md --quote 'do that in its own session later'"]),
    "edit": (f"{PROGRAM} edit FD-12 [--verb V] [--project P] [--lane L] [--dry-run] [text...]", "Rewrite an unsent draft. With no text, $EDITOR opens on its words.",
             [f"{PROGRAM} edit FD-12", f"{PROGRAM} edit FD-12 'better words'", f"{PROGRAM} edit FD-12 --project frontdesk"]),
    "send": (f"{PROGRAM} send FD-12 [-y] [--dry-run]", "Send a draft. Asks first; -y answers yes when there is no terminal.", [f"{PROGRAM} send FD-12", f"{PROGRAM} send FD-12 -y"]),
    "reply": (f"{PROGRAM} reply FD-12 [--dry-run] [text...]", "Send a follow-up on a card an agent has answered or holds. With no text, $EDITOR opens.",
              [f"{PROGRAM} reply FD-12 'yes, go ahead'", f"{PROGRAM} reply 12"]),
    "close": (f"{PROGRAM} close FD-12 [-y] [--dry-run]", "Mark a card done. Asks first; -y answers yes when there is no terminal.", [f"{PROGRAM} close FD-12", f"{PROGRAM} close FD-12 -y"]),
    "assign": (f"{PROGRAM} assign FD-12 [--project P] [--session S] [--dry-run]", f"Put a card in a place. P is a project name from `{PROGRAM} projects`, or a folder.",
               [f"{PROGRAM} assign FD-12 --project frontdesk", f"{PROGRAM} assign FD-12 --session worker"]),
    "search": (f"{PROGRAM} search words... [--json | --plain]", "Cards whose words or thread mention these words. FD-12 finds that card first.", [f"{PROGRAM} search importer", f"{PROGRAM} search FD-12"]),
    "projects": (f"{PROGRAM} projects [--json | --plain]", "The places a card can go, with how many are open in each.", [f"{PROGRAM} projects"]),
}


def cmd_help(args):
    verb = (args.verb or "").strip()

    if verb == "examples":
        cmd_examples(None)
        return
    if verb == "help":
        verb = ""
    if verb in VERB_HELP:
        use, what, ex = VERB_HELP[verb]
        print("%s\n\n%s\n\n%s\n%s" % (paint(BOLD, use), textwrap.fill(what, 78), paint(HEADING_COLOR, "EXAMPLES"), "\n".join("  " + paint(CYAN, e) for e in ex)))
        if verb in ("add", "edit"):
            print("\n%s\n  %s" % (paint(HEADING_COLOR, "KINDS (-v)"), ", ".join(KINDS)))
        if verb in ("add", "edit", "assign", "list"):
            try:
                known = call("GET", "/api/projects")["projects"]
            except DeskError:
                known = None
            if known is not None:
                print("\n%s\n%s" % (paint(HEADING_COLOR, "PLACES (-p)"), "\n".join("  %-*s %s" % (max(len(k["slug"]) for k in known), p["slug"], paint(DIM, p["path"])) for p in known) or "  none yet"))
        return
    if verb and verb != "all":
        raise BadArgument(f"no command {verb}")
    print("%s %s" % (paint(BOLD, PROGRAM + ":"), "browse the frontdesk board and write, reply to and close its cards"))
    print(f"\n{paint(HEADING_COLOR, 'USAGE')}\n  {PROGRAM} [--all] [--project P]   {PROGRAM} [--as NAME] <command> [options]\n")
    print(paint(HEADING_COLOR, "EXAMPLES"))
    for cmd, what in (("list --json", "read open cards"), ("add --draft idea", "leave a draft"), ("show 12", "read card 12")):
        print("  %-24s %s" % (PROGRAM + " " + cmd, what))
    print("\n" + paint(HEADING_COLOR, "COMMANDS"))
    for cmd, what in SUMMARY:
        print("  %s %s" % (paint(CYAN, "%-24s" % cmd), paint(DIM, what)))
    print("\n%s" % paint(HEADING_COLOR, "OPTIONS"))
    for flag, what in (("--as NAME", "first word only: read as an agent, write your own drafts"), ("-h, --help", f"help; `{PROGRAM} help <command>` for one"), ("-V, --version", "print the version"), ("-y", "answer yes to send and close"),
                       ("--plain", "read without colour"), ("--json", "structured output (list, show, add, search, projects)"), ("--dry-run", "show what a change would send")):
        print("  %s %s" % (paint(GREEN, "%-24s" % flag), paint(DIM, what)))
    print("\n%s\n  FRONTDESK_URL   where frontdesk answers (default %s)\n  VISUAL, EDITOR  used when a card is written with no text" % (paint(HEADING_COLOR, "CONFIGURATION"), BASE))
    print(f"\n`{PROGRAM} examples` shows worked commands.")


def cmd_examples(_args):
    print(paint(BOLD, f"{PROGRAM} examples: every line can be pasted as it is"))
    for verb in ("list", "show", "add", "edit", "send", "reply", "close", "assign", "search"):
        print("\n%s" % paint(DIM, "# " + VERB_HELP[verb][1].split(". ")[0].rstrip(".")))
        for e in VERB_HELP[verb][2][:2]:
            print(paint(CYAN, e))


# the screen's steps

HEADING = "group:"


def scope():
    class Scope:
        all = os.environ.get("DESK_ALL") == "1"
        project = os.environ.get("DESK_PROJECT") or None
        state = None
    return Scope


def ui_rows():
    cards = cards_for(scope())
    if not cards:
        return ["%snone\t%s" % (HEADING, paint(DIM, "  Nothing on the desk." if AGENT else "  Nothing on the desk. ctrl-n writes a card."))]
    out, last = [], None
    for c in cards:
        g = rank(c)[0]
        if g != last:
            name = {0: "NEEDS YOU", 1: "NEEDS YOU", 2: "NEEDS YOU", 3: "DRAFTS", 4: "OPEN", 5: "DONE"}[g]
            if not (last in (0, 1, 2) and g in (0, 1, 2)):
                out.append("%s%s\t%s" % (HEADING, name.lower(), paint(DIM, name)))
            last = g
        out.append("FD-%d\t  %s" % (c["ref"], row_text(c)))
    return out


def ui_header():
    cards = cards_for(scope())
    need = sum(1 for c in cards if stage(c) in NEEDS_YOU)
    drafts = sum(1 for c in cards if stage(c) == "draft")
    bits = ["%d %s" % (len(cards), "shown" if scope().all else "open"), "%d need you" % need]
    if drafts:
        bits.append("%d draft%s" % (drafts, "" if drafts == 1 else "s"))
    if scope().project:
        bits.append(base(scope().project))
    return " · ".join(bits)


def ui_keys():
    legend = load_tuikit().legend
    if AGENT:
        return legend([[("enter", "read", CYAN)]]) + "\nUnavailable to agents:\nctrl-r  ctrl-n  ctrl-e  ctrl-s  ctrl-x"
    return legend([[("enter", "read", CYAN), ("ctrl-r", "reply", GREEN), ("ctrl-n", "new card", GREEN)],
                   [("ctrl-e", "edit draft", CYAN), ("ctrl-s", "send draft", GREEN), ("ctrl-x", "mark done", AMBER)]], key_width=6, words_width=11)


def ui_detail(key):
    if key.startswith(HEADING):
        return [paint(DIM, "A heading, not a card. Move to a row.")]
    return view(fetch_card(key), False)


def ui_page(key):
    return view(fetch_card(key), True, max(40, term_width() - 4))


def on_card(act):
    """Run a screen action on a card row; a heading row is not a card, so it does nothing."""
    def run(key):
        if not key.startswith(HEADING):
            act(key)
    return run


def pause(words):
    """Say something and wait for a key, because the screen redraws the moment this returns."""
    if tty_ask("\n%s\n%s" % (words, paint(DIM, "press enter to go back"))) is None:
        print(words, file=sys.stderr)


# The most lines of a draft the send box shows. A longer one is read in full before it is sent.
BOX_LINES = 12


def ui_flow(step, key):
    """A question in a box over the screen. Answers with what the screen does next: refresh or redraw."""
    kit = load_tuikit()
    if key.startswith(HEADING):
        return "redraw"
    try:
        card = fetch_card(key)["card"]
        label = "FD-%d" % card["ref"]
        snippet = textwrap.wrap(one_line(card["text"]), 50)[:3]
        if step == "close":
            if card["state"] in ("closed", "expired"):
                kit.notice("Already done", ["%s is finished." % label])
            elif kit.dialog("Mark %s done?" % label, snippet, kit.choice(("y", "mark done", AMBER), ("n", "leave it", CYAN))) in ("y", "Y"):
                unchanged(card, "deciding", "closed")
                call("POST", id_path(card, "/close"), {})
        elif step == "send":
            lines = wrap(card["text"], 56)
            if card["state"] != "draft":
                kit.notice("Not a draft", ["%s is %s." % (label, WORDS[stage(card)].lower()), "Only an unsent draft can be sent."])
            elif len(lines) > BOX_LINES:
                kit.notice("Too long to show here", ["%s runs to %d lines." % (label, len(lines)), f"Read it with enter, or run: {PROGRAM} send {label}"])
            elif kit.dialog("Send %s?" % label, lines, kit.choice(("y", "send", GREEN), ("n", "keep it", CYAN))) in ("y", "Y"):
                unchanged(card, "deciding", "sent")
                call("POST", id_path(card, "/send"), {})
    except DeskError as e:
        kit.notice("That did not work", textwrap.wrap(str(e), 56))
    return "refresh"


def ui_edit(key):
    try:
        card = fetch_card(key)["card"]
        if card["state"] != "draft":
            pause("FD-%d is %s, not an unsent draft. Use ctrl-r to add words to it." % (card["ref"], WORDS[stage(card)].lower()))
            return
        words = editor_text(card["text"], "FD-%d" % card["ref"])
        if words.text and words.text != card["text"]:
            def save():
                unchanged(card, "editing it", "saved")
                call("POST", id_path(card, "/edit"), {"text": words.text, "by": BY})

            saving(words, save)
    except DeskError as e:
        pause(str(e))


def ui_new():
    try:
        words = editor_text("", "new-card")
        if not words.text:
            return

        def save():
            body = {"verb": "note", "text": words.text, "by": BY, "draft": True}
            project = scope().project
            if project:
                body["project"] = place_of(project)
            call("POST", "/api/cards", body)

        saving(words, save)
    except DeskError as e:
        pause(str(e))


def ui_reply(key):
    try:
        card = fetch_card(key)["card"]
        need_agent(card)
        words = editor_text("", "reply-FD-%d" % card["ref"])
        if words.text:
            saving(words, lambda: call("POST", id_path(card, "/followup"), {"text": words.text, "by": BY}))
    except DeskError as e:
        pause(str(e))


# dispatch

class BadArgument(ValueError):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise BadArgument(message)


def refusal(verb):
    if verb == "send":
        return "The draft waits for the owner to send."
    if verb in ("add", "edit"):
        return f"Read-only screen. Use {PROGRAM} {verb} for your draft."
    return f"Only the owner can {verb}. Use {PROGRAM} add."


def literal_word(word):
    return word.lstrip("\0")


# Short forms for the options typed most. -V stays the version.
SHORT = {"--project": "-p", "--session": "-s", "--verb": "-v", "--draft": "-d", "--lane": "-l"}


def parsers():
    """One argument parser per command. Each reads options before or after its words (`edit FD-12 --verb task better`)."""
    p = {}

    def verb(name, fn, *flags, text=False, card=False):
        s = Parser(prog=PROGRAM + " " + name, add_help=False, allow_abbrev=False)
        p[name] = s
        if name in ("list", "projects", "show", "search"):
            s.add_argument("--plain", action="store_true")
        if card:
            s.add_argument("card", type=literal_word)
        if text:
            s.add_argument("text", nargs="*", default=[], type=literal_word)
        for flag in flags:
            if flag in ("--all", "--json", "--draft", "-y", "--dry-run"):
                dest = "yes" if flag == "-y" else flag.lstrip("-").replace("-", "_")
                s.add_argument(*([SHORT[flag]] if flag in SHORT else []), flag, action="store_true", dest=dest)
            elif flag in SHORT:
                s.add_argument(SHORT[flag], flag, dest=flag.lstrip("-"), type=literal_word)
            else:
                s.add_argument(flag, dest=flag.lstrip("-"), type=literal_word)
        s.add_argument("-h", "--help", action="store_true", dest="want_help")
        s.set_defaults(fn=fn, verb_name=name)
        return s

    verb("list", cmd_list, "--project", "--state", "--all", "--json")
    verb("show", cmd_show, "--json", card=True)
    add = verb("add", cmd_add, "--project", "--session", "--verb", "--lane", "--draft", "--json", "--dry-run", "--goal", "--why", "--quote", text=True)
    add.set_defaults(verb="task")
    add.add_argument("--queue", action="store_true")
    add.add_argument("--ref", action="append", default=[], type=literal_word)
    verb("edit", cmd_edit, "--verb", "--project", "--lane", "--dry-run", text=True, card=True)
    verb("send", cmd_send, "-y", "--dry-run", card=True)
    verb("close", cmd_close, "-y", "--dry-run", card=True)
    verb("reply", cmd_reply, "--dry-run", text=True, card=True)
    verb("assign", cmd_assign, "--project", "--session", "--dry-run", card=True)
    s = verb("search", cmd_search, "--json")
    s.add_argument("words", nargs="+", type=literal_word)
    verb("projects", cmd_projects, "--json")
    return p


def main(argv):
    word, rest = (argv[0] if argv else ""), argv[1:]
    # Steps the screen calls. They draw for a terminal, so colour is always on.
    STATE["color"] = True
    ui = {"ui-rows": lambda: ui_rows(), "ui-header": lambda: [ui_header()], "ui-keys": lambda: [ui_keys()],
          "ui-detail": lambda: ui_detail(rest[0]), "ui-page": lambda: ui_page(rest[0]), "ui-flow": lambda: [ui_flow(rest[0], rest[1] if len(rest) > 1 else "")]}
    ui_act = {"ui-edit": on_card(ui_edit), "ui-reply": on_card(ui_reply)}
    try:
        if AGENT and (not BY.isprintable() or not 1 <= len(BY) <= 64):
            raise BadArgument("--as needs 1 to 64 printable characters")
        if AGENT and BY == "desk":
            raise BadArgument("desk is the owner's writer name. Choose another name")
        if AGENT and (BY != BY.strip() or len(BY.encode("utf-16-le")) > 128):
            raise BadArgument("use a name the desk can store: no outer spaces and at most 64 UTF-16 units")
        if AGENT and BY.casefold() == "owner":
            raise BadArgument("agents cannot use --as owner")
        if word == "ui-refusal":
            print(ui_keys())
            print(f"{PROGRAM}: {refusal(rest[0])}")
            return 0
        screen_write = {"ui-edit": "edit", "ui-reply": "reply", "ui-new": "add"}
        if AGENT and (word in screen_write or word == "ui-flow"):
            raise DeskError(refusal(rest[0] if word == "ui-flow" else screen_write[word]))
        if word == "version":
            if rest:
                raise BadArgument("unexpected argument")
            print(PROGRAM, VERSION)
            return 0
        if word in ui:
            print("\n".join(ui[word]()))
            return 0
        if word in ui_act and rest:
            ui_act[word](rest[0])
            return 0
        if word == "ui-new":
            ui_new()
            return 0
        STATE["color"] = want_color()
        if word == "help" and rest in (["-h"], ["--help"]):
            rest = []
        if word == "help":
            if len(rest) > 1:
                raise BadArgument("help takes one command")
            cmd_help(argparse.Namespace(verb=rest[0] if rest else ""))
            return 0
        if word == "examples":
            if rest in (["--help"], ["-h"]):
                cmd_help(argparse.Namespace(verb=word))
            elif rest:
                raise BadArgument("examples takes no arguments")
            else:
                cmd_examples(None)
            return 0
        cmd = parsers().get(word)
        if cmd is None:
            raise BadArgument(f"no command {rest[0] if word == 'unknown-command' and rest else word}")
        if rest in (["--help"], ["-h"]):
            cmd_help(argparse.Namespace(verb=word))
            return 0
        if AGENT and word in ("send", "close", "reply", "assign"):
            raise DeskError(refusal(word))
        if word in ("add", "edit", "reply", "search"):
            # argparse parses intermixed arguments twice. Protect literal words on both passes.
            literal = False
            words = []
            for token in rest:
                if literal or token == "--as" or token.startswith("--as="):
                    words.append("\0" + token)
                else:
                    words.append(token)
                    literal = token == "--"
            rest = words
        args = cmd.parse_intermixed_args(rest)
        if args.want_help:
            cmd_help(argparse.Namespace(verb=args.verb_name))
            return 0
        if getattr(args, "plain", False):
            STATE["color"] = False
        STATE["dry"] = bool(getattr(args, "dry_run", False))
        args.fn(args)
        return 0
    except DeskError as e:
        print(f"{PROGRAM}: {one_line(str(e))}", file=sys.stderr)
        return 1
    except (BrokenPipeError, KeyboardInterrupt):
        return 1
    except BadArgument as e:
        print(f"{PROGRAM}: {one_line(str(e))}. Try {PROGRAM} help.", file=sys.stderr)
        return 2
    except Exception as e:
        print(f"{PROGRAM}: {one_line(str(e))}. Check the command and try again.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
