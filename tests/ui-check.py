#!/usr/bin/env python3
"""Checks that the Frontdesk dashboard keeps its promises, in the states people actually meet.

Every /api/ request is answered by a stand-in here, so running this sends no card to any
agent. It drives the page by keyboard and by pointer through all four views, drafts, a
broken broker, an empty desk, a failed load and a failed send, at desktop and phone
widths, in both themes.

Usage: uv run --with playwright python3 tests/ui-check.py [screenshot folder] [part]
The part, when given, runs one group of rows (main, owner, review, read, redesign, edges, drafts, themes, trust, jet, rich) for a quick look.
Exit 0 when every row passes, 1 otherwise.
"""
import copy
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else None
ONLY = sys.argv[2] if len(sys.argv) > 2 else None
NOW = int(time.time())
A = "/Users/someone/Code/alpha"
B = "/Users/someone/Code/billing-service"


REFS = iter(range(1, 1000))


def card(cid, verb, text, state, **kw):
    base = dict(id=cid, verb=verb, text=text, project=A, session=None, state=state, reason=None, routedTo="worker-7c",
                conversationId="conv-1", created=NOW - 900, updated=NOW - 300, expires=None, nonce=None, sig=None, attempts=1, ref=next(REFS))
    got = {**base, **kw}
    # Who the thread belongs to, as the desk reports it: where the card was delivered.
    to = got["routedTo"]
    got.setdefault("scope", None if not to else dict(project=to[5:], session=None) if to.startswith("proj:") else dict(project=None, session=to))
    return got


def entry(cid, mid, kind, who, body, ago):
    return {"cardId": cid, "msgId": mid, "kind": kind, "from": who, "body": body, "ts": NOW - ago}


# Delivered to alpha's project address, as the real desk the trust rows sign against delivers it; worker-7c answered there.
REPLY = card("r1", "ask", "Which port does the service hub listen on, and is it claimed in the ledger?", "answered", scope=dict(project=A, session=None))
ANSWER = "It listens on 3999. The ledger lists it under service-hub, claimed on the first of the month."
FLIGHT = [
    card("f1", "task", "Add a health route to the hub and cover it with a test.", "routed", routedTo=f"proj:{A}", updated=NOW - 60),
    card("f2", "ask", "Is the migration safe to run twice?", "delivered", updated=NOW - 120),
    card("f3", "task", "Write the readme for the billing service, including how to run it locally without the payment sandbox, what each environment variable does, and which of the three seed scripts to run first on a clean machine. Then add a section on the nightly reconciliation job: where its logs go, how to re-run a single day by hand, and what to check before telling finance the numbers are final.", "claimed", project=B, routedTo="ledger-2a"),
    card("f4", "note", "The staging database moves on Friday.", "held", reason="no-live-session", project=B, routedTo=None, attempts=0),
    card("f5", "steer", "Stay out of the build folder.", "held", reason="session-gone", session="worker-7c", routedTo=None),
    card("f6", "ask", "Did the nightly run finish?", "held", reason="broker-down", routedTo=None),
]
UNSORTED = card("u1", "note", "Idea: a weekly digest of what every project shipped.", "held", reason="no-target", project=None, routedTo=None, attempts=0)
DRAFT = card("dr1", "task", "Draft: tidy the docs folder", "draft", routedTo=None, attempts=0, updated=NOW - 30,
             writtenBy=dict(via="api", by="ledger-2a", ts=NOW - 30))
PROPOSAL = dict(title="Show the hub port in the ledger view", body="The owner had to ask which port the hub uses. Show it where the ledger lists services.", category="scripts", effort="small", tags=["hub", "ledger"])
CLOSED = card("d1", "note", "The hub moved to port 3999.", "closed", updated=NOW - 90000)
THREADS = {"r1": [entry("r1", "m1", "sent", "user", REPLY["text"], 320), entry("r1", "m9", "reply", "worker-7c", ANSWER, 280)]}
FULL = dict(
    waiting=dict(replies=[dict(card=REPLY, last=THREADS["r1"][1], thread=THREADS["r1"])],
                 asks=[dict(msgId="m20", **{"from": "ledger-2a"}, kind="query", body="May I delete the old cache folder? It is 4 GB and nothing reads it.", ts=NOW - 100, answered=False)],
                 unsorted=[UNSORTED], hints=dict(u1=dict(ts=NOW - 30, project=B, why="it is about what projects shipped", model="claude-haiku-5-5", effort="low", costUsd=0.0002))),
    cards=dict(cards=[REPLY, *FLIGHT, UNSORTED, DRAFT]),
    projects=dict(projects=[dict(slug="alpha", path=A, live=[dict(alias="worker-7c", status="live")], open=5, held=1),
                            dict(slug="billing-service", path=B, live=[], open=2, held=1)],
                  sessions=[dict(alias="worker-7c", cwd=A, status="live")]),
    health=dict(ok=True, broker="up", brokerError=None, held=3, version="0.1.0"),
    closed=dict(cards=[CLOSED]),
    recent=dict(recent=[dict(card=REPLY, kind="reply", **{"from": "worker-7c"}, body=ANSWER, ts=NOW - 280),
                        # A reminder exactly as the ipc broker writes it, message id and routing word included.
                        dict(card=REPLY, kind="notice", **{"from": "ipc"}, body='NO REPLY YET \u2014 msg-02572b191db24cac to "proj:/Users/someone/Code/alpha" has had no reply for 30m.', ts=NOW - 290),
                        # The goal-row notice exactly as frontdesk writes it, goal id included.
                        dict(card=REPLY, kind="notice", **{"from": "frontdesk"}, body="Filed as a row on goal ca34a3fee86e.", ts=NOW - 300, about="goal"),
                        # A filed proposal, as the desk records it: the receipt is the point, so it shows as written.
                        dict(card=REPLY, kind="notice", **{"from": "frontdesk"}, body="Filed as gcc proposal prop-20261209-120000-ab.", ts=NOW - 305, about="proposal"),
                        dict(card=REPLY, kind="sent", **{"from": "user"}, body=REPLY["text"], ts=NOW - 320),
                        dict(card=CLOSED, kind="created", **{"from": "user"}, body=CLOSED["text"], ts=NOW - 90000)]),
)
# A card that uses everything a thread can hold: marks, a picture, files from the agent, and links to other cards.
SHA_A, SHA_B, SHA_C = "a1" * 32, "b2" * 32, "c3" * 32
PIXEL = __import__("base64").b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
RICH = card("md1", "ask", f"Why does the upload fail at 2 GB? ![shot.png](fd-file:{SHA_A})\n\nIs it the same as FD-{REPLY['ref']}?", "answered", updated=NOW - 200)
RICH_ANSWER = "\n".join([
    "## What I found", "", "The limit is in **two** places:", "", "- the proxy, at `client_max_body_size`", "- the uploader's own check", "",
    "```", "client_max_body_size 2g;", "```", "", "| Layer | Limit |", "|---|---|", "| proxy | 2 GB |", "| uploader | 4 GB |", "",
    f"> not the same bug as FD-{REPLY['ref']}", "", "The marker word is zephyrine. <img src=x onerror=\"window.__pwned=1\"> <script>window.__pwned=2</script>",
])
RICH_THREAD = [entry("md1", "m30", "sent", "user", RICH["text"], 260), entry("md1", "m31", "reply", "worker-7c", RICH_ANSWER, 200)]
THREADS["md1"] = RICH_THREAD
BRIEF = lambda c: dict(id=c["id"], ref=c["ref"], verb=c["verb"], state=c["state"], text=c["text"][:140])
EXTRAS = dict(md1=dict(links=[BRIEF(REPLY)], mentionedBy=[BRIEF(CLOSED)],
                       files=dict(m31=[dict(sha=SHA_B, name="chart.png", type="image/png", size=420), dict(sha=SHA_C, name="proxy-trace.log", type="text/plain", size=48213)])))
RICH_FULL = {**FULL, "waiting": {**FULL["waiting"], "replies": [*FULL["waiting"]["replies"], dict(card=RICH, last=RICH_THREAD[1], thread=RICH_THREAD)]},
             "cards": dict(cards=[RICH, *FULL["cards"]["cards"]])}
EMPTY = dict(waiting=dict(replies=[], asks=[], unsorted=[]), cards=dict(cards=[]), projects=dict(projects=[], sessions=[]),
             health=dict(ok=True, broker="up", brokerError=None, held=0, version="0.1.0"), closed=dict(cards=[]), recent=dict(recent=[]))
SENTENCES = {"f1": "Not opened yet", "f2": "worker-7c", "f3": "ledger-2a", "f4": "No agent in billing-service yet",
             "f5": " left", "f6": "Broker unreachable"}
# Sentences that narrate instead of stating: the owner called these slop, so none may reach the screen.
NARRATION = re.compile(r"whoever is working|Not seen yet|agents? working here|Nobody here|Kept until you choose|New cards go there|so it waits|cannot go on without you|Answering below|show up here|appear here until", re.I)
MACHINE = re.compile(r"no-live-session|session-gone|broker-down|no-target|proj:|\bundefined\b|\bnull\b|\[object |conv-1|\bNaN\b")
# The rows written before the Jet age theme check the theme they were written for; a new visitor's default is checked on its own (jet_notes).
BENTO = "try{if(localStorage.getItem('fd-look')===null)localStorage.setItem('fd-look','bento')}catch(e){}"
BUILD = "b1f2c3d4e5a6"  # the desk's current page build; a run replaces it with the build the served page carries
ELLIPSIS = re.compile(r"…|\.\.\.")
results = []
BAD_MARKS = []
BAD_CLOSES = []


def jline(text, src, ago):
    return dict(text=text, src=src, ts=NOW - ago)


def jsec(*lines, more=0):
    return dict(lines=list(lines), more=more)


EMPTY_JOURNAL = dict(project="", built=NOW, sections=dict(now=jsec(), queued=jsec(), waiting=jsec(), done=jsec()))
JOURNALS = dict(alpha=dict(project="/work/alpha", built=NOW, sections=dict(
    now=jsec(jline("Wire the importer to the new queue", "goal:ca34a3fee86e#3", 600), jline("Sent: Is the hub still on port 3999?", "card:f1", 1200)),
    queued=jsec(jline("Write the operator guide", "goal:ca34a3fee86e#5", 7200), jline("Held: look at the flaky upload test before the release goes out, it failed twice on Tuesday", "card:f4", 9000)),
    waiting=jsec(jline("Ship it: approve the deploy when the change is built and tested", "goal:ca34a3fee86e#4", 3000), jline("Answered: Which port does the hub use?", "card:r1", 400)),
    done=jsec(jline("Refuse other hosts and cross-site writes", "commit:ca2a8ae", 5000), jline("Rebuild the dashboard as a working tool", "commit:3a2b6bd", 40000), jline("Add the README and banner", "commit:480c93c", 90000),
              jline("Card store, routing and replies", "goal:ca34a3fee86e#1", 100000), jline("Closed: rename the tab", "card:d1", 120000), jline("Fix the date column", "commit:1a2b3c4", 200000), more=7),
)))


def row(name, ok, detail=""):
    results.append((name, bool(ok), str(detail)))


def version_of(d, cid):
    """The stand-in desk's version of a card. Like the desk's, it moves with any change to the card, its thread, its
    newest reply or the clerk's suggestion for it, so no row has to remember to bump it."""
    found = next((c for c in d.get("cards", {}).get("cards", []) + d.get("closed", {}).get("cards", []) if c["id"] == cid), None) or {}
    last = next((r["last"] for r in d.get("waiting", {}).get("replies", []) if r["card"]["id"] == cid), None)
    hint = d.get("waiting", {}).get("hints", {}).get(cid)
    held = [{k: v for k, v in found.items() if k != "version"}, THREADS.get(cid, []), last, hint]
    return zlib.crc32(json.dumps(held, sort_keys=True).encode())


def version_with(d, cid, thread):
    """The card's version in d had its thread been the one given."""
    before = THREADS.get(cid)
    THREADS[cid] = thread
    try:
        return version_of(d, cid)
    finally:
        if before is None:
            THREADS.pop(cid, None)
        else:
            THREADS[cid] = before


def stamped(d, value):
    """A copy of what the stand-in sends, with every card in it carrying its version from d."""
    out = copy.deepcopy(value)

    def walk(x):
        if isinstance(x, dict):
            if {"id", "verb", "state"} <= x.keys():
                x["version"] = version_of(d, x["id"])
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    walk(out)
    return out


def serve(page, mode):
    """mode is a dict the test can change while the page runs: data, fail_read, fail_post, posts."""
    def api(route):
        req = route.request
        path = req.url.split("/api/", 1)[1]
        # The desk's build rule (src/http.ts): a write naming a build other than the desk's current one is refused 409
        # `reload` before anything else; a write with no build named (the terminal) passes. A test sets mode["build"]
        # to stand in for a desk upgraded since the page loaded; "upgrade_after" is how many writes the old desk takes first.
        if req.method == "POST" and path != "reads" and mode.get("upgrade_after") is not None:
            if mode["upgrade_after"] <= 0:
                mode["build"] = "c9d8e7f6a5b4"
            else:
                mode["upgrade_after"] -= 1
        if req.method == "POST" and req.headers.get("x-fd-build") not in (None, mode.get("build", BUILD)):
            mode.setdefault("refused_build", []).append(path)
            return route.fulfill(status=409, content_type="application/json", body=json.dumps(dict(error=dict(code="reload", message="the desk was updated; reload the page and try again"))))
        if req.method == "POST" and path == "files":
            name = req.headers.get("x-filename", "file")
            mode["posts"].append((path, dict(name=name, type=req.headers.get("content-type"))))
            return route.fulfill(content_type="application/json", body=json.dumps(dict(file=dict(sha=SHA_A, name=name), markdown=f"![{name}](fd-file:{SHA_A})")))
        if req.method == "GET" and path == "unlock":
            # Over the tailnet the desk says whether it is open; a test sets mode["unlock"] to change the answer.
            return route.fulfill(content_type="application/json", body=json.dumps(mode.get("unlock", dict(until=None, devices=1, host="desk.example"))))
        if req.method == "GET" and path.startswith("files/"):
            return route.fulfill(content_type="image/png", body=PIXEL)
        if req.method == "GET" and path.startswith("search"):
            hit = [c for c in mode["data"]["cards"]["cards"] if "zephyrine" in req.url and c["id"] == "md1"]
            return route.fulfill(content_type="application/json", body=json.dumps(dict(cards=hit)))
        if path == "pair":
            # Pairing, as the desk does it (src/http.ts): the stand-in password installs the key, any other is refused.
            # The key goes on to the real desk this check started, so what the page signs can be checked there.
            if req.method == "GET":
                if mode.get("pair_unavailable"):
                    return route.fulfill(status=503, content_type="application/json", body=json.dumps(dict(error=dict(message="broker unavailable"))))
                return route.fulfill(content_type="application/json", body=json.dumps(dict(keys=mode.setdefault("keys", []), owner="held", signs=mode.get("signs", dict(followups=True, answers=True)))))
            got = json.loads(req.post_data or "{}")
            mode["posts"].append((path, {k: v for k, v in got.items() if k != "password"}))
            if got.get("password") != "right-password":
                return route.fulfill(status=401, content_type="application/json", body=json.dumps(dict(error=dict(code="bad_password", message="that is not the login password"))))
            real = desk_call("api/pair", dict(password="ui-check-password", key=got.get("key"), browser=got.get("browser")))
            mode.setdefault("keys", []).append(real["json"].get("keyId"))
            mode["real_pair"] = real
            return route.fulfill(status=real["status"], content_type="application/json", body=json.dumps(real["json"]))
        if req.method == "GET" and path == "proposals/models":
            return route.fulfill(content_type="application/json", body=json.dumps(dict(models=["haiku", "sonnet"])))
        if req.method == "POST":
            mode["posts"].append((path, json.loads(req.post_data or "{}")))
            # A read mark names an agent's question, or a card and the reply id the owner was shown; anything else is a bug, in any row.
            if path == "reads":
                BAD_MARKS.extend(m for m in json.loads(req.post_data or "{}").get("marks", []) if not re.fullmatch(r"ask:.+|card:[^:]+:.+", m))
            # A test can hold back the answer to one kind of write, to act on the page while it is out.
            if mode.get("hold") and path.endswith(mode["hold"]):
                mode["held"] = (route, json.loads(req.post_data or "{}"))
                return
            if mode.get("conflict") and path.endswith(mode["conflict"]):
                return route.fulfill(status=409, content_type="application/json", body=json.dumps(dict(error=dict(code="bad_move", message="card has a newer reply than the one you read"))))
            if path.endswith("/not-answer"):
                # The desk puts the card back with its agent: it is claimed again and no longer has an answer waiting.
                cid = path.split("/")[1]
                mode["data"] = moved = copy.deepcopy(mode["data"])
                for c in moved["cards"]["cards"]:
                    if c["id"] == cid:
                        c["state"] = "claimed"
                moved["waiting"]["replies"] = [r for r in moved["waiting"]["replies"] if r["card"]["id"] != cid]
                return route.fulfill(content_type="application/json", body=json.dumps(dict(ok=True)))
            if path.endswith("proposal/draft"):
                return route.fulfill(content_type="application/json", body=json.dumps(dict(draft=PROPOSAL)))
            if path == "places":
                got = json.loads(req.post_data or "{}")
                # A test can hold a new place's answer back, to act on the page while the request is out.
                if mode.get("hold_places") and not got.get("name"):
                    mode["held"] = (route, got)
                    return
                return route.fulfill(content_type="application/json", body=json.dumps(dict(place=dict(path=got.get("path"), name=got.get("name")))))
            if path == "places/merge":
                return route.fulfill(content_type="application/json", body=json.dumps(dict(moved=2, into=B)))
            if path.endswith("proposal/file"):
                return route.fulfill(content_type="application/json", body=json.dumps(dict(id="prop-20261206-120000-ab", outcome="filed", said="Filed as gcc proposal prop-20261206-120000-ab.")))
            # The desk's move (src/http.ts): a move that names a version is refused 409 `changed` when the card has changed
            # since (an agent took it). A "desk" the test sets is what the desk holds when it is ahead of the page's last read.
            moving = re.fullmatch(r"cards/([A-Za-z0-9_-]+)/move", path)
            if moving and "version" in json.loads(req.post_data or "{}"):
                desk = mode.get("desk") or mode["data"]
                v = json.loads(req.post_data or "{}")["version"]
                if not isinstance(v, int) or isinstance(v, bool):
                    return route.fulfill(status=400, content_type="application/json", body=json.dumps(dict(error=dict(code="bad_version", message="version must be the card's version number"))))
                if v != version_of(desk, moving.group(1)):
                    mode["data"] = desk
                    return route.fulfill(status=409, content_type="application/json", body=json.dumps(dict(error=dict(code="changed", message="the card changed since you looked; read it again before moving it"))))
                if moving.group(1) in mode.get("sending", ()):
                    return route.fulfill(status=409, content_type="application/json", body=json.dumps(dict(error=dict(code="sending", message="this card is going out to an agent right now and cannot be moved"))))
            closing = re.fullmatch(r"cards/([A-Za-z0-9_-]+)/close", path)
            if closing:
                # The desk's close rules (src/http.ts): version is the card as the owner's screen drew it, and must be
                # an integer. A card already closed closes again; otherwise the close is refused when the card's
                # version differs, or while a message on the card is going out. No version means no check.
                # "desk" is what the desk holds when it is ahead of the page's last read; a refusal hands it to the next
                # read, as the page would see after a poll.
                cid, got = closing.group(1), json.loads(req.post_data or "{}")
                if "version" not in got:
                    BAD_CLOSES.append((path, got))
                desk = mode.get("desk") or mode["data"]
                shut = mode.setdefault("shut", set())
                refuse = lambda status, code: route.fulfill(status=status, content_type="application/json", body=json.dumps(dict(error=dict(code=code, message="refused by the stand-in desk"))))
                closed_now = cid in shut or any(c["id"] == cid and c["state"] == "closed" for c in desk["cards"]["cards"] + desk["closed"]["cards"])
                # A page from before versions sends `seen` and is asked to reload. A test can stand in for a desk newer
                # than this page, which asks the same of it.
                if ("seen" in got and "version" not in got) or mode.get("reload"):
                    return refuse(409, "reload")
                if "version" in got:
                    v = got["version"]
                    if not isinstance(v, int) or isinstance(v, bool):
                        return refuse(400, "bad_version")
                    code = None if closed_now else "changed" if v != version_of(desk, cid) else "sending" if cid in mode.get("sending", ()) else None
                    if code:
                        mode["data"] = desk
                        return refuse(409, code)
                if mode.get("fail_close") and cid in mode["fail_close"]:
                    return route.fulfill(status=500, content_type="application/json", body=json.dumps(dict(error=dict(code="internal", message="The stand-in refused it"))))
                shut.add(cid)
            if mode.get("fail_post"):
                return route.fulfill(status=500, content_type="application/json", body=json.dumps(dict(error=dict(code="internal", message="The stand-in refused it"))))
            body = dict(card=card("new", "note", "x", "held", reason="no-target", project=None, routedTo=None), created=True, ok=True, thread=[])
            return route.fulfill(content_type="application/json", body=json.dumps(stamped(mode["data"], body)))
        if mode.get("fail_read"):
            return route.abort()
        d = mode["data"]
        jr = re.fullmatch(r"projects/([A-Za-z0-9_.-]+)/journal", path)
        if jr:
            if mode.get("fail_journal"):
                return route.fulfill(status=500, content_type="application/json", body=json.dumps(dict(error=dict(code="internal", message="no"))))
            return route.fulfill(content_type="application/json", body=json.dumps(dict(journal=JOURNALS.get(jr.group(1), EMPTY_JOURNAL))))
        one = re.fullmatch(r"cards/([A-Za-z0-9_-]+)", path)
        if one:
            # One card's read comes from the desk as it is now, even while the lists the page last read are behind it.
            d = mode.get("desk") or d
            found = next((c for c in d["cards"]["cards"] + d["closed"]["cards"] if c["id"] == one.group(1)), None)
            body = json.dumps(stamped(d, dict(card=found, thread=THREADS.get(one.group(1), []), **EXTRAS.get(one.group(1), {}))))
            # A test can hold back one card's read, to act on the page while it is out; it is answered as it was asked.
            if mode.get("hold_read") == one.group(1):
                mode["held_read"] = (route, body)
                return
            return route.fulfill(content_type="application/json", body=body)
        key = next((k for k in ("waiting", "projects", "health", "recent") if path.startswith(k)), "closed" if "state=closed" in path else "cards")
        # A test can answer one list from other data, as when the desk changed between two of the page's list reads.
        d = (mode.get("lists") or {}).get(key, d)
        sent = stamped(d, d[key])
        if key == "health":
            sent["build"] = mode.get("build", BUILD)
        route.fulfill(content_type="application/json", body=json.dumps(sent))
    page.route("**/api/**", api)


def open_page(browser, url, width=1440, height=1000, size="sm", scheme="dark", data=FULL, phone=False, view="list", look="bento", init=None, served_build=None, **mode_kw):
    ctx = browser.new_context(viewport=dict(width=width, height=height), color_scheme=scheme, has_touch=phone, is_mobile=phone)
    ctx.add_init_script(f"try{{localStorage.setItem('fd-size','{size}');localStorage.setItem('fd-view','\"{view}\"')}}catch(e){{}}")
    if look:
        # Only for a browser with no pick yet, so a theme chosen in the page survives its reload.
        ctx.add_init_script(f"try{{if(localStorage.getItem('fd-look')===null)localStorage.setItem('fd-look','{look}')}}catch(e){{}}")
    if init:
        ctx.add_init_script(init)
    page = ctx.new_page()
    mode = dict(data=data, posts=[], **mode_kw)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    serve(page, mode)
    # The desk serves each load with its current build in the page's fd-build tag (src/http.ts), so a load after an
    # upgrade (a test sets mode["build"]) carries the new one. served_build is the older build the first load carried.
    older = [served_build] if served_build else []

    def serve_page(route):
        got = route.fetch()
        build = older.pop() if older else mode.get("build", BUILD)
        route.fulfill(response=got, body=re.sub(r'(<meta name="fd-build" content=")[^"]*', lambda m: m.group(1) + build, got.text()))
    page.route(url, serve_page)
    page.goto(url)
    page.wait_for_selector(".fd-row, .fd-tr, .fd-event, .fd-jline, #fd-view .fd-empty:not(.fd-loading)")
    page.wait_for_timeout(80)
    return ctx, page, mode, errors


def second_tab(ctx, url, mode):
    """Another tab of the same browser (it shares local storage with the first, and has its own session storage), on the same stand-in desk."""
    page = ctx.new_page()
    serve(page, mode)
    page.route(url, lambda route: route.fulfill(response=(got := route.fetch()), body=re.sub(r'(<meta name="fd-build" content=")[^"]*', lambda m: m.group(1) + mode.get("build", BUILD), got.text())))
    page.goto(url)
    page.wait_for_selector(".fd-row")
    page.wait_for_timeout(80)
    return page


def shot(page, name, full=True, clean=False):
    """Save a frame. A clean frame is taken with the pointer away from the controls and no toast showing."""
    if OUT:
        OUT.mkdir(parents=True, exist_ok=True)
        if clean:
            try:
                page.wait_for_function("!((document.getElementById('fd-sent') || {}).textContent)", timeout=7000)
            except Exception:
                pass
            width = page.viewport_size["width"]
            page.mouse.move(150 if width < 600 else int(width * 0.6), 26)
        # A frame is taken once colour changes (a button turning on) have finished.
        page.wait_for_timeout(250)
        page.screenshot(path=str(OUT / f"{name}.png"), full_page=full)


ALL_TEXT = "document.body.innerText + ' ' + [...document.querySelectorAll('[aria-label],[data-tip],[title],[placeholder]')].map(e => [e.getAttribute('aria-label'), e.dataset.tip, e.title, e.getAttribute('placeholder')].join(' ')).join(' ')"
# Besides clipped text, an open card's controls must sit inside the pane and the window: a button pushed past the edge clips nothing, so only its position shows it.
OVERFLOW = """() => ({page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    controls: [...document.querySelectorAll('button, summary, h2, th, kbd')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim().slice(0, 40)),
    detail: (() => { const d = document.querySelector('#fd-detail'); if (!d || !d.getClientRects().length) return []; const p = d.getBoundingClientRect();
      return [...d.querySelectorAll('button, summary, a, input, textarea, .fd-rich')].filter(e => e.offsetParent).filter(e => { const r = e.getBoundingClientRect();
        return r.width > 0 && (r.right > Math.min(p.right, innerWidth) + 1 || r.left < Math.max(p.left, 0) - 1); }).map(e => (e.textContent.trim() || e.getAttribute('aria-label') || e.className).slice(0, 40)); })()})"""
# Contrast of every visible piece of text against the background actually behind it, on
# the colours the browser resolved. Disabled controls are left out, as WCAG leaves them out.
CONTRAST = """() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d', {willReadFrequently: true});
  const rgba = c => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const behind = el => { let base = rgba(getComputedStyle(document.body).backgroundColor); const chain = []; for (let e = el; e && e !== document.documentElement; e = e.parentElement) chain.unshift(e);
    for (const e of chain) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) base = [0, 1, 2].map(i => c[i] * c[3] + base[i] * (1 - c[3])).concat(1); } return base; };
  const bad = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!el.offsetParent || el.closest('[disabled], svg')) continue;
    if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    const cs = getComputedStyle(el); const fg = rgba(cs.color); const bg = behind(el);
    const mixed = [0, 1, 2].map(i => fg[i] * fg[3] + bg[i] * (1 - fg[3]));
    const a = lum(mixed), b = lum(bg); const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const px = parseFloat(cs.fontSize); const large = px >= 24 || (px >= 18.66 && parseInt(cs.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) bad.push(el.textContent.trim().slice(0, 30) + ' ' + ratio.toFixed(2));
  }
  return [...new Set(bad)]; }"""
BRAND_FILLED = """() => { const probe = getComputedStyle(document.querySelector('.fd-kind[aria-checked="true"]')).backgroundColor;
    return [...document.querySelectorAll('.fd-capture button')].filter(b => b.offsetParent && !b.disabled && getComputedStyle(b).backgroundColor === probe).map(b => b.textContent.trim()); }"""
OPAQUE = """sel => { const el = document.querySelector(sel); const r = el.getBoundingClientRect(); const hits = [];
    for (let y = r.top + 8; y < Math.min(r.bottom, innerHeight) - 8; y += 14) for (const x of [r.left + 16, r.left + r.width / 2, r.right - 16]) { const e = document.elementFromPoint(x, y); if (e && !e.closest(sel)) hits.push(e.className || e.tagName); }
    const bg = getComputedStyle(el).backgroundColor; return {hits: hits.slice(0, 5), clear: /, 0\\)$|transparent/.test(bg)}; }"""


HEALTH_NAME = "(() => { const h = document.querySelector('#fd-health'); return [h.getAttribute('aria-label'), h.dataset.tip, h.innerText].join(' '); })()"
# A picked row or place must be marked all the way round. A coloured bar on one side
# (a left border, an inset shadow on one edge, or a thin ::before strip) is what the
# owner ruled out.
ONE_SIDED = """sels => { const bad = [];
  for (const el of document.querySelectorAll(sels)) { if (!el.offsetParent) continue;
    const cs = getComputedStyle(el); const l = parseFloat(cs.borderLeftWidth), r = parseFloat(cs.borderRightWidth);
    const lc = cs.borderLeftColor; const seen = c => !/, 0\\)$|transparent/.test(c);
    if (l > r + 0.5 && seen(lc)) bad.push((el.dataset.sel || el.className) + ' border-left ' + l);
    for (const s of cs.boxShadow.split(/,(?![^(]*\\))/)) { if (!s.includes('inset')) continue;
      const [x, y, blur] = (s.replace(/rgba?\\([^)]*\\)/, '').match(/-?[\\d.]+px/g) || []).map(parseFloat);
      if (x && !y && !blur) bad.push((el.dataset.sel || el.className) + ' inset edge shadow ' + x); }
    const b = getComputedStyle(el, '::before'); if (b.content !== 'none' && parseFloat(b.width) <= 5 && parseFloat(b.height) > 20 && seen(b.backgroundColor)) bad.push((el.dataset.sel || el.className) + ' ::before strip');
  } return bad; }"""
# Every capture control that starts or ends outside the capture box or the window, or that something else covers.
HUGE_CONTROLS = """() => { const box = document.querySelector('.fd-capture').getBoundingClientRect();
  return [...document.querySelectorAll('.fd-capture button')].filter(b => b.offsetParent).map(b => { const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint(Math.min(r.left + r.width / 2, innerWidth - 1), r.top + r.height / 2);
    return {name: (b.id || b.getAttribute('aria-label') || b.textContent.trim()).slice(0, 24), out: r.left < box.left - 1 || r.right > box.right + 1 || r.right > innerWidth, blocked: !(hit && b.contains(hit))}; })
    .filter(c => c.out || c.blocked); }"""
IN_VIEW = "sel => { const e = document.querySelector(sel); if (!e || !e.offsetParent) return false; const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1; }"


REAL = {"base": ""}


def desk_call(path, body):
    """A write to the real desk this check started (tests/serve-web.ts), not the stand-in the page talks to."""
    req = urllib.request.Request(REAL["base"] + "/" + path, data=json.dumps(body).encode(), method="POST",
                                 headers={"content-type": "application/json", "x-frontdesk": "1"})
    try:
        with urllib.request.urlopen(req) as r:
            return dict(status=r.status, json=json.loads(r.read() or b"{}"))
    except urllib.error.HTTPError as e:
        return dict(status=e.code, json=json.loads(e.read() or b"{}"))


def posts_to(mode, path):
    return [p for p in mode["posts"] if p[0] == path]


def owner_notes(url, browser):
    """The owner's notes from the 2026-12-06 UI trial and the misses of the hydrogen mock, as rows."""
    ctx, page, mode, errors = open_page(browser, url)
    ctx.grant_permissions(["clipboard-read", "clipboard-write"])
    # Counts must agree with what they count.
    label = " ".join(page.locator(".fd-placecard").first.locator(".fd-badge").evaluate_all("els => els.map(e => e.getAttribute('aria-label'))"))
    said = re.search(r"(\d+) new answers?", label)
    listed = page.locator("#fd-view .fd-group[data-group='new'] .fd-row").count()
    row("Everything's new-answer count matches the rows under New answers", said and int(said.group(1)) == listed, (label, listed))
    words = page.evaluate("[...document.querySelectorAll('.fd-placecard .fd-badge')].filter(b => b.offsetParent).map(b => b.innerText.replace(/[0-9\\s]/g, '')).filter(Boolean)")
    icons = page.evaluate("[...document.querySelectorAll('.fd-placecard .fd-badge')].filter(b => b.offsetParent).every(b => b.querySelector('svg') && (b.dataset.tip || b.getAttribute('aria-label')))")
    row("place counts are icons with numbers, each named on hover", not words and icons, words)
    healthy = page.evaluate(HEALTH_NAME)
    row("a healthy connection is a green dot, named on hover", page.locator("#fd-health").inner_text().strip() == "" and "Connected" in healthy, healthy)
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.locator(".fd-placecard[data-place$='alpha']").hover()
    bad = page.evaluate(ONE_SIDED, ".fd-row, .fd-placecard, .fd-lane .fd-row")
    row("a picked row or place is marked all round, never by a bar on one side", not bad, bad)
    page.locator("#fd-detail .fd-ref").first.click()
    page.wait_for_timeout(150)
    row("the number at the top of an open card copies on a click", "Copied FD-" in page.locator("#fd-sent").inner_text(), page.locator("#fd-sent").inner_text())
    page.keyboard.press("e")
    page.wait_for_timeout(200)
    nxt = page.evaluate("document.querySelector('.fd-row.is-sel')?.dataset.sel")
    row("Done moves straight to the next card that needs you", nxt is not None and nxt != "card:r1" and page.locator("#fd-detail").is_visible(), nxt)
    page.locator("#fd-text").fill("same as FD-")
    page.wait_for_timeout(150)
    opts = page.locator("[role=listbox].fd-suggest [role=option]").all_inner_texts()
    row("typing FD- offers the cards it could mean", any("FD-" in o for o in opts), opts)
    page.keyboard.press("Enter")
    row("picking a suggestion writes its number into the card", re.search(r"same as FD-\d+", page.locator("#fd-text").evaluate("e => e.value")), page.locator("#fd-text").evaluate("e => e.value"))
    page.locator("#fd-text").fill("")
    shot(page, "notes-list-dark-1440", full=False)
    ctx.close()

    # A long thread keeps its actions in reach, and code can be copied.
    ctx, page, mode, errors = open_page(browser, url, data=RICH_FULL, height=760)
    ctx.grant_permissions(["clipboard-read", "clipboard-write"])
    page.locator(".fd-row[data-sel='card:md1']").click()
    page.wait_for_selector("#fd-detail .fd-md table")
    row("on a long thread the follow-up box and Done stay in view", page.evaluate(IN_VIEW, "#fd-detail [data-draft='detail']") and page.evaluate(IN_VIEW, "#fd-detail [data-act='done']"))
    copy = page.locator("#fd-detail .fd-code .fd-copy")
    ok = copy.count() == 1
    if ok:
        copy.click()
        page.wait_for_timeout(150)
        ok = page.evaluate("navigator.clipboard.readText()").strip() == "client_max_body_size 2g;"
    row("a code block in an answer has a Copy button that copies just the code", ok)
    # A half-written follow-up stays with its card when the owner looks at another one.
    page.locator("#fd-detail [data-draft='detail']").fill("half a thought for md1")
    page.locator(".fd-row[data-sel='card:r1']").click()
    other = page.locator("#fd-detail [data-draft='detail']").evaluate("e => e.value")
    page.locator(".fd-row[data-sel='card:md1']").click()
    back = page.locator("#fd-detail [data-draft='detail']").evaluate("e => e.value")
    row("a half-written follow-up stays with its own card", other == "" and back == "half a thought for md1", (other, back))
    page.locator("#fd-detail [data-draft='detail']").fill("")
    page.locator(".fd-row[data-sel='card:md1']").focus()
    before = len([p for p in mode["posts"] if p[0].endswith("/close")])
    # A held key repeats every few dozen milliseconds, long after the first close has come back.
    for i in range(3):
        page.evaluate(f"document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {{key: 'e', repeat: {'true' if i else 'false'}, bubbles: true}}))")
        page.wait_for_timeout(250)
    closed = len([p for p in mode["posts"] if p[0].endswith("/close")]) - before
    row("holding e closes one card, not every card after it", closed == 1, closed)
    shot(page, "notes-thread-dark-1440-760", full=False)
    ctx.close()

    ctx, page, mode, errors = open_page(browser, url, view="journal", fail_journal=True)
    retry = page.locator(".fd-journal[data-journal='alpha'] button", has_text="Try again")
    ok = retry.count() == 1
    if ok:
        mode["fail_journal"] = False
        retry.click()
        page.wait_for_selector(".fd-journal[data-journal='alpha'] .fd-jline")
    row("a journal that could not be read has Try again, and it works", ok)
    ctx.close()

    # Phone: the bar is icons, search and size open in place, and the capture box splits its buttons.
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, width=390, height=844, scheme=scheme, phone=True)
        find = page.locator("button[aria-label='Find a card']")
        row(f"on a phone, search is an icon until opened ({scheme})", find.count() == 1 and find.is_visible() and find.inner_text().strip() == "" and not page.locator("#fd-search").is_visible())
        size = page.locator("#fd-size")
        row(f"on a phone, text size is an icon ({scheme})", size.is_visible() and size.inner_text().strip() == "")
        row(f"on a phone, a healthy connection is only a green dot ({scheme})", page.locator("#fd-health").inner_text().strip() == "")
        foot = page.evaluate("""(() => { const c = document.querySelector('.fd-capture').getBoundingClientRect();
            const bs = [...document.querySelectorAll('.fd-capture-foot button')].filter(b => b.offsetParent).map(b => b.getBoundingClientRect());
            const s = document.querySelector('#fd-send').getBoundingClientRect();
            return {left: Math.min(...bs.map(b => b.left)) - c.left, right: c.right - s.right}; })()""")
        row(f"on a phone, the capture box puts its tools at the left and Send at the right ({scheme})", foot["left"] <= 24 and foot["right"] <= 24, foot)
        picked = page.evaluate("""(() => { const e = document.querySelector('.fd-placecard[aria-pressed="true"]'); const cs = getComputedStyle(e);
            const w = ['Top', 'Right', 'Bottom', 'Left'].map(s => parseFloat(cs['border' + s + 'Width'])); return {w, radius: parseFloat(cs.borderTopLeftRadius)}; })()""")
        row(f"on a phone, the picked place tab is rounded with a border all round ({scheme})", min(picked["w"]) > 0 and max(picked["w"]) - min(picked["w"]) < 0.5 and picked["radius"] >= 8, picked)
        strip = page.evaluate("(() => { const r = document.querySelector('.fd-rail'); return r.scrollWidth <= r.clientWidth + 1 || getComputedStyle(r).maskImage.includes('gradient') || getComputedStyle(r).webkitMaskImage.includes('gradient'); })()")
        row(f"on a phone, a place strip wider than the screen fades at its edge instead of cutting a tab ({scheme})", strip)
        shot(page, f"notes-phone-{scheme}-390", full=False)
        if find.count():
            find.tap()
            page.wait_for_timeout(150)
            box = page.locator("#fd-search")
            row(f"on a phone, opened search is a wide field with the cursor in it and a way to close ({scheme})", box.is_visible() and page.evaluate("document.activeElement.id") == "fd-search" and box.bounding_box()["width"] >= 240 and page.locator("button[aria-label='Close search']").is_visible())
            shot(page, f"notes-phone-search-open-{scheme}-390", full=False)
            if page.locator("button[aria-label='Close search']").is_visible():
                page.locator("button[aria-label='Close search']").tap()
            else:
                page.keyboard.press("Escape")
        size.tap()
        page.wait_for_timeout(150)
        opts = page.locator("[role=menu] [role=menuitemradio]")
        row(f"on a phone, text size opens a choice of three sizes ({scheme})", opts.count() == 3 and opts.first.is_visible(), opts.all_inner_texts())
        shot(page, f"notes-phone-size-open-{scheme}-390", full=False)
        page.keyboard.press("Escape")
        page.locator(".fd-row[data-sel='card:r1']").tap()
        page.wait_for_timeout(150)
        chip = page.evaluate("(() => { const e = document.querySelector('#fd-detail .fd-ref'); return e ? e.getBoundingClientRect().height : 0; })()")
        row(f"on a phone, the number chip in an open card is no taller than its line ({scheme})", 0 < chip <= 28, chip)
        row(f"no script errors on the phone notes ({scheme})", not errors, errors)
        ctx.close()

    # Places: add one by its folder, merge one into another, and move or copy an open card.
    ctx, page, mode, errors = open_page(browser, url)
    page.locator(".fd-manage").click()
    page.wait_for_selector("#fd-detail [data-place-row]")
    row("the place manager is a list of places, not a form", page.locator("#fd-detail input, #fd-detail select").count() == 0 and page.locator("#fd-detail [data-place-row]").count() == 2)
    page.locator("#fd-detail button", has_text="Add a place").click()
    page.locator(".fd-pick-find").fill("~/Code/gamma")
    page.keyboard.press("Enter")
    page.wait_for_timeout(150)
    page.locator(f"#fd-detail [data-place-row='{B}'] .fd-placerow-name").click()
    page.locator("#fd-detail .fd-pick-rename").fill("billing")
    page.keyboard.press("Enter")
    page.wait_for_timeout(150)
    row("clicking a place's name renames it there, once", [p for p in posts_to(mode, "places") if p[1].get("name")] == [("places", {"path": B, "name": "billing"})], posts_to(mode, "places"))
    page.locator(f"#fd-detail [data-place-row='{A}']").hover()
    added = posts_to(mode, "places")
    page.locator(f"#fd-detail [data-place-row='{A}'] button", has_text="Merge into").click()
    page.locator(f".fd-picker [data-pick='{B}']").click()
    page.wait_for_timeout(150)
    merged = posts_to(mode, "places/merge")
    row("the place manager adds a place by its folder and merges one into another", added and added[0][1] == {"path": "~/Code/gamma"} and merged and merged[-1][1] == {"from": A, "into": B} and "Moved 2 cards" in page.locator("#fd-sent").inner_text(), (added, merged))
    shot(page, "places-sheet-dark-1440", full=False)
    page.keyboard.press("Escape")
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.locator("#fd-detail .fd-morebtn").click()
    page.locator(".fd-more-menu [data-act='move']").click()
    offered = page.locator(".fd-picker .fd-pick-opt").evaluate_all("els => els.map(e => e.dataset.pick)")
    page.locator(f".fd-picker [data-pick='{B}']").click()
    page.wait_for_timeout(150)
    page.locator("#fd-detail .fd-morebtn").click()
    page.locator(".fd-more-menu [data-act='copy']").click()
    page.locator(f".fd-picker [data-pick='{B}']").click()
    page.wait_for_timeout(150)
    row("Move and Copy open the place picker, without the card's own place, and no page has a plain select", offered == [B] and page.locator("select").count() == 0, offered)
    row("an open card can be moved or copied to another place", posts_to(mode, "cards/r1/move")[-1:] == [("cards/r1/move", {"project": B})] and posts_to(mode, "cards/r1/copy")[-1:] == [("cards/r1/copy", {"project": B})], mode["posts"][-2:])
    row("no script errors with places", not errors, errors)
    shot(page, "movecopy-dark-1440", full=False)
    ctx.close()

    # The adversarial review's findings, each as the state the owner meets.
    ctx, page, mode, errors = open_page(browser, url)
    page.locator(".fd-row[data-sel='card:r1']").click()
    head = page.locator("#fd-detail .fd-detail-head")
    top_gap = page.evaluate("(() => { const t = document.querySelector('#fd-detail .fd-detail-title'); const r = document.createRange(); r.selectNodeContents(t); return r.getClientRects()[0].top - t.getBoundingClientRect().top; })()")
    row("the open card's title starts with its first words, not cut at the top", -1 <= top_gap <= 4, top_gap)
    row("an open card's head carries its number and its words as the title", head.locator(".fd-detail-title").count() == 1 and head.locator(".fd-detail-title").inner_text().startswith("Which port") and head.locator(".fd-refbtn .kit-i").count() == 1, head.inner_text())
    before = page.evaluate("getComputedStyle(document.querySelector('#fd-detail .fd-ref')).borderColor")
    head.locator(".fd-refbtn").hover()
    page.wait_for_timeout(200)
    after = page.evaluate("getComputedStyle(document.querySelector('#fd-detail .fd-ref')).borderColor")
    row("the number chip in an open card changes when hovered", before != after, (before, after))
    shot(page, "card-head-hover-dark-1440", full=False)
    page.evaluate("document.querySelector('#fd-detail .fd-refbtn').click()")
    page.wait_for_timeout(100)
    toast = page.evaluate("(() => { const t = document.getElementById('fd-sent'); const r = t.getBoundingClientRect(); return { text: t.textContent, pos: getComputedStyle(t).position, bottom: innerHeight - r.bottom, w: r.width }; })()")
    row("feedback shows as a toast at the bottom of the window, not in the capture box", toast["text"] != "" and toast["pos"] == "fixed" and 0 <= toast["bottom"] < 60, toast)
    page.wait_for_timeout(300)
    shot(page, "toast-dark-1440", full=False)
    # A copy the headless browser refuses is a failure, which stays a little longer than a success.
    page.wait_for_timeout(7000)
    row("the toast clears itself after a few seconds", page.locator("#fd-sent").inner_text() == "")
    bars = page.evaluate("""(() => [...document.querySelectorAll('.fd-back, .fd-snippet, .fd-lane, .fd-notice')].filter((el) => { const s = getComputedStyle(el); const w = ['Top', 'Right', 'Bottom', 'Left'].map((k) => parseFloat(s['border' + k + 'Width'])); const c = ['Top', 'Right', 'Bottom', 'Left'].map((k) => s['border' + k + 'Color']); return new Set(w).size > 1 || new Set(c).size > 1; }).map((el) => el.className))()""")
    row("no answer, snippet, lane or notice has a coloured bar on one side", not bars, bars)
    # The place manager makes the page behind it inert, so the picker is opened once it is closed.
    DOTS = """(() => [...document.querySelectorAll('body *')].filter((el) => el.offsetParent && getComputedStyle(el).textOverflow === 'ellipsis').map((el) => el.className))()"""
    page.locator(".fd-manage").click()
    page.wait_for_timeout(250)
    dots = page.evaluate(DOTS)
    page.keyboard.press("Escape")
    page.locator("#fd-place").click()
    page.wait_for_timeout(250)
    dots += page.evaluate(DOTS)
    row("nothing on the page or in the place manager and picker is cut with dots", not dots, dots)
    faded = page.evaluate("""(() => [...document.querySelectorAll('.fd-pick-name, .fd-pick-path')].filter((el) => el.scrollWidth <= el.clientWidth + 1 && getComputedStyle(el).maskImage !== 'none').map((el) => el.textContent))()""")
    row("a place name that fits in the picker is not faded", not faded, faded)
    page.keyboard.press("Escape")
    page.keyboard.press("Escape")
    page.keyboard.press("3")
    page.wait_for_timeout(200)
    hues = page.evaluate("""(() => { const c = document.createElement('canvas').getContext('2d'); const rgb = (sel) => { const el = document.querySelector(sel); if (!el) return null; c.fillStyle = getComputedStyle(el).backgroundColor; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); }; return { warn: rgb('.fd-row.is-warn'), bad: rgb('.fd-row.is-bad') }; })()""")
    greenish = lambda c: c and c[1] > c[0] + 4
    row("a careful card is tinted amber and a broken one red, never green, and the two differ", hues["warn"] and hues["bad"] and not greenish(hues["warn"]) and not greenish(hues["bad"]) and hues["warn"] != hues["bad"], hues)
    row("no script errors with the review fixes", not errors, errors)
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url, scheme="light", view="board")
    page.wait_for_timeout(200)
    hues = page.evaluate("""(() => { const c = document.createElement('canvas').getContext('2d'); const rgb = (sel) => { const el = document.querySelector(sel); c.fillStyle = getComputedStyle(el).backgroundColor; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); }; return { warn: rgb('.fd-row.is-warn'), bad: rgb('.fd-row.is-bad') }; })()""")
    row("in light, careful and broken tints are told apart by more than a shade", sum(abs(a - b) for a, b in zip(hues["warn"], hues["bad"])) > 24, hues)
    shot(page, "board-tints-light-1440", full=False)
    page.evaluate("document.documentElement.dataset.size = 'lg'")
    page.wait_for_timeout(100)
    ratio = page.evaluate("(() => { const i = document.querySelector('#fd-views .kit-i'); return i ? i.getBoundingClientRect().width : 0; })()")
    row("at Large text, icons grow with their words", ratio >= 20, ratio)
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url, width=1024, height=800)
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.wait_for_timeout(250)
    row("at 1024 an open card dims the work behind it", page.locator("#fd-scrim").is_visible())
    shot(page, "open-card-dark-1024", full=False)
    page.mouse.click(60, 500)
    page.wait_for_timeout(150)
    row("a click on the dimmed work closes the card", page.locator("#fd-detail").is_hidden())
    ctx.close()

    # Panes resize, wheels move along tab strips, moves animate, and the board shows a hover card.
    ctx, page, mode, errors = open_page(browser, url)
    rail_w = lambda: page.evaluate("document.getElementById('fd-rail').getBoundingClientRect().width")
    w0 = rail_w()
    hd = page.locator(".fd-resize[data-resize='rail']")
    box = hd.bounding_box()
    page.mouse.move(box["x"] + 4, 300)
    page.mouse.down()
    page.mouse.move(box["x"] + 84, 300, steps=6)
    page.mouse.up()
    w1 = rail_w()
    row("the places rail can be dragged wider", w1 - w0 > 60, (w0, w1))
    shot(page, "rail-resized-dark-1440", full=False)
    page.reload()
    page.wait_for_selector(".fd-row")
    row("a resized rail keeps its width after a reload", abs(rail_w() - w1) < 2, (w1, rail_w()))
    page.locator(".fd-resize[data-resize='rail']").dblclick()
    row("double-clicking the handle puts the rail back", abs(rail_w() - w0) < 2, (w0, rail_w()))
    page.locator(".fd-resize[data-resize='rail']").focus()
    page.keyboard.press("ArrowRight")
    row("the rail handle moves with the arrow keys", rail_w() - w0 >= 15, rail_w())
    page.locator(".fd-resize[data-resize='rail']").dblclick()
    page.locator(".fd-row[data-sel='card:r1']").click()
    det_w = lambda: page.evaluate("document.getElementById('fd-detail').getBoundingClientRect().width")
    d0 = det_w()
    box = page.locator(".fd-resize[data-resize='detail']").bounding_box()
    page.mouse.move(box["x"] + 4, 400)
    page.mouse.down()
    page.mouse.move(box["x"] - 156, 400, steps=6)
    page.mouse.up()
    row("the card pane can be dragged wider", det_w() - d0 > 120, (d0, det_w()))
    shot(page, "detail-resized-dark-1440", full=False)
    page.locator(".fd-resize[data-resize='detail']").dblclick()
    page.locator(".fd-row[data-sel='card:f2']").click()
    moving = page.evaluate("document.getElementById('fd-detail').getAnimations().length")
    row("moving from one open card to the next animates", moving > 0, moving)
    page.locator("#fd-views").hover()
    page.mouse.wheel(0, 120)
    page.wait_for_timeout(150)
    row("a wheel over the view tabs moves to the next view", page.locator(".fd-viewtab[aria-selected='true']").get_attribute("data-view") == "table")
    row("switching views animates", page.evaluate("document.getElementById('fd-view').getAnimations().length") > 0)
    page.wait_for_timeout(260)
    page.mouse.wheel(0, 120)
    page.wait_for_timeout(260)
    page.mouse.wheel(0, -120)
    page.wait_for_timeout(150)
    row("the wheel moves back up the tabs too", page.locator(".fd-viewtab[aria-selected='true']").get_attribute("data-view") == "table")
    page.keyboard.press("Escape")
    page.keyboard.press("3")
    page.wait_for_timeout(250)
    page.locator(".fd-lane .fd-row[data-sel='card:r1']").hover()
    page.wait_for_timeout(600)
    hc = page.locator(".fd-hover")
    hov = hc.inner_text() if hc.count() and hc.is_visible() else ""
    row("hovering a board card shows the whole card with chips for its state, kind, place, number and time", "Answered" in hov and "Question" in hov and "alpha" in hov and "FD-1" in hov and "3999" in hov, hov[:200])
    shot(page, "board-hover-dark-1440", full=False)
    page.mouse.move(5, 5)
    page.wait_for_timeout(100)
    row("the hover card goes when the pointer leaves", not hc.is_visible())
    sel_vs_unread = page.evaluate("""(() => { const u = document.querySelector('.fd-lane .fd-row.is-unread:not(.is-sel)'); return u ? getComputedStyle(u).boxShadow : 'none'; })()""")
    row("on the board an unread card is not ringed like a picked one", "inset" not in sel_vs_unread or "2px" not in sel_vs_unread, sel_vs_unread)
    row("no script errors with resize, wheel and hover", not errors, errors)
    ctx.close()

    # Motion: on by default, off from the text size menu and remembered, and never when the OS asks for less.
    ctx, page, mode, errors = open_page(browser, url)
    page.locator(".fd-row[data-sel='card:r1']").click()
    moving = page.evaluate("getComputedStyle(document.querySelector('#fd-detail')).animationName")
    page.locator("#fd-size").click()
    page.locator("#fd-motion").click()
    page.reload()
    page.wait_for_selector(".fd-row")
    page.locator(".fd-row[data-sel='card:r1']").click()
    still = page.evaluate("[document.documentElement.dataset.motion, getComputedStyle(document.querySelector('#fd-detail')).animationName, getComputedStyle(document.querySelector('.kit-btn')).transitionDuration]")
    row("motion can be turned off from the text size menu, and stays off after a reload", moving != "none" and still[0] == "off" and still[1] == "none" and still[2] in ("0s", ""), (moving, still))
    ctx.close()
    ctx = browser.new_context(viewport=dict(width=1440, height=1000), color_scheme="dark", reduced_motion="reduce")
    ctx.add_init_script(BENTO)
    page = ctx.new_page()
    mode = dict(data=FULL, posts=[])
    serve(page, mode)
    page.goto(url)
    page.wait_for_selector(".fd-row")
    page.locator(".fd-row[data-sel='card:r1']").click()
    calm = page.evaluate("[getComputedStyle(document.querySelector('#fd-detail')).animationName, getComputedStyle(document.querySelector('.fd-health .fd-dot'), '::after').animationName]")
    row("when the OS asks for reduced motion, nothing animates", all(v in ("none", "") for v in calm), calm)
    ctx.close()

    # The board with a card open must not hide a lane past the edge with no cue.
    ctx, page, mode, errors = open_page(browser, url, view="board")
    page.locator(".fd-lane .fd-row").first.click()
    cue = page.evaluate("(() => { const b = document.querySelector('.fd-board'); return b.scrollWidth <= b.clientWidth + 1 || getComputedStyle(b).maskImage.includes('gradient') || getComputedStyle(b).webkitMaskImage.includes('gradient') || !!document.querySelector('.fd-lanejump'); })()")
    row("a board wider than its box shows a cue or lane jumps, not a cut lane", cue)
    shot(page, "notes-board-open-dark-1440", full=False)
    ctx.close()


def review_notes(url, browser):
    """Findings from the review of the Preact port, each as the state where it bit."""
    # A poll that moves a card the keyboard is on into another group keeps the keyboard on that card.
    ctx, page, mode, errors = open_page(browser, url)
    page.locator(".fd-row[data-sel='card:f2']").focus()
    answered = json.loads(json.dumps(FULL))
    f2 = next(c for c in answered["cards"]["cards"] if c["id"] == "f2")
    f2["state"] = "answered"
    said = [entry("f2", "m40", "sent", "user", f2["text"], 200), entry("f2", "m41", "reply", "worker-7c", "Yes, every step checks before it writes.", 5)]
    answered["waiting"]["replies"].append(dict(card=f2, last=said[1], thread=said))
    mode["data"] = answered
    page.wait_for_selector(".fd-group[data-group='new'] .fd-row[data-sel='card:f2']", timeout=9000)
    held = page.evaluate("document.activeElement.dataset.sel || document.activeElement.tagName")
    page.keyboard.press("Enter")
    page.wait_for_timeout(150)
    row("a poll that moves the focused card to New answers keeps the keyboard on it", held == "card:f2" and page.locator("#fd-detail .fd-detail-title").inner_text().startswith("Is the migration"), held)
    ctx.close()

    # A place added from a draft lands on that draft, even if another card is opened while it is being made.
    ctx, page, mode, errors = open_page(browser, url, hold_places=True)
    page.locator(".fd-row[data-sel='card:dr1']").click()
    page.locator("#fd-detail .fd-place-btn").click()
    page.locator(".fd-pick-find").fill("delta")
    page.keyboard.press("Enter")
    for _ in range(40):
        if "held" in mode:
            break
        page.wait_for_timeout(50)
    # The page behind the open picker is inert, so a click outside it closes the picker first and the next opens the card.
    page.mouse.click(700, 980)
    page.locator(".fd-row[data-sel='card:r1']").click()
    route, got = mode.pop("held")
    route.fulfill(content_type="application/json", body=json.dumps(dict(place=dict(path=got.get("path"), name=None))))
    page.wait_for_timeout(300)
    edits = posts_to(mode, "cards/dr1/edit")
    toast = page.locator("#fd-sent").inner_text()
    row("a place added from a draft goes on that draft after another card is opened", edits[-1:] and edits[-1][1].get("project") == "~/Code/delta" and edits[-1][1].get("text") == DRAFT["text"] and "Added the place delta." in toast, (edits, toast))
    ctx.close()

    # A follow-up that comes back late clears only what it sent, never a newer message written meanwhile.
    ctx, page, mode, errors = open_page(browser, url, hold="/followup")
    box = "#fd-detail [data-draft='detail']"
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.locator(box).fill("first thought")
    page.locator("#fd-detail .fd-reply-foot .fd-send").click()
    for _ in range(40):
        if "held" in mode:
            break
        page.wait_for_timeout(50)
    page.locator(".fd-row[data-sel='card:f2']").click()
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.locator(box).fill("second thought")
    page.locator(".fd-row[data-sel='card:f2']").click()
    route, _ = mode.pop("held")
    route.fulfill(content_type="application/json", body=json.dumps(dict(ok=True)))
    page.wait_for_timeout(300)
    page.locator(".fd-row[data-sel='card:r1']").click()
    kept = page.locator(box).evaluate("e => e.value")
    row("a late follow-up leaves a newer unsent message in its card's box", kept == "second thought", kept)
    row("no script errors in the review findings", not errors, errors)
    ctx.close()


def read_notes(url, browser):
    """What the owner has read is kept on the desk, so a fresh browser or another device agrees."""
    last = next(r for r in FULL["waiting"]["replies"] if r["card"]["id"] == "r1")["last"]["msgId"]
    mark = f"card:r1:{last}"
    ctx, page, mode, errors = open_page(browser, url)
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.wait_for_timeout(200)
    early = [m for p in posts_to(mode, "reads") for m in p[1].get("marks", [])]
    row("opening an answer does not count it as read yet", mark not in early, early)
    page.locator(".fd-row[data-sel='card:f2']").click()
    page.wait_for_timeout(200)
    sent = [m for p in posts_to(mode, "reads") for m in p[1].get("marks", [])]
    row("leaving an opened answer tells the desk it was read, so every screen agrees", mark in sent, sent)
    ctx.close()
    # The desk refuses the first send; the mark must still reach it on the next load.
    pending = "() => Object.keys(localStorage).filter(k => k.startsWith('fd-read:')).map(k => k.slice(8))"
    ctx, page, mode, errors = open_page(browser, url, fail_post=True)
    # Another tab keeps its own unsent mark in the same browser storage.
    page.evaluate("localStorage.setItem('fd-read:card:other:m9', '1')")
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.locator(".fd-row[data-sel='card:f2']").click()
    page.wait_for_timeout(200)
    both = page.evaluate(pending)
    row("reading here keeps another tab's unsent mark", "card:other:m9" in both and mark in both, both)
    mode["fail_post"] = False
    mode["posts"].clear()
    page.reload()
    page.wait_for_selector(".fd-row")
    page.wait_for_timeout(200)
    resent = [m for p in posts_to(mode, "reads") for m in p[1].get("marks", [])]
    row("a read mark the desk refused is sent again on the next load", mark in resent, resent)
    # The desk refuses sends now, so only its own list of reads can clear the mark here.
    page.evaluate(f"localStorage.setItem('fd-read:{mark}', '1')")
    mode["fail_post"] = True
    mode["data"] = copy.deepcopy(FULL)
    mode["data"]["waiting"]["reads"] = [mark]
    page.reload()
    page.wait_for_selector(".fd-row")
    page.wait_for_timeout(200)
    row("once the desk holds a mark, this browser stops keeping it", mark not in page.evaluate(pending), page.evaluate(pending))
    ctx.close()

    # Reads kept by an older page as one shared list are sent to the desk and the list is retired.
    ctx, page, mode, errors = open_page(browser, url)
    page.evaluate("localStorage.setItem('fd-seen', JSON.stringify(['card:old:m1']))")
    mode["posts"].clear()
    page.reload()
    page.wait_for_selector(".fd-row")
    page.wait_for_timeout(300)
    carried = [m for p in posts_to(mode, "reads") for m in p[1].get("marks", [])]
    gone = page.evaluate("localStorage.getItem('fd-seen')")
    row("reads an older page kept are sent to the desk once", "card:old:m1" in carried and gone is None, (carried, gone))
    ctx.close()

    # A resend that hangs is given up, so the next load tries again.
    ctx, page, mode, errors = open_page(browser, url, fail_post=True)
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.locator(".fd-row[data-sel='card:f2']").click()
    page.wait_for_timeout(200)
    mode["fail_post"] = False
    mode["hold"] = "reads"
    page.reload()
    page.wait_for_selector(".fd-row")
    mode["posts"].clear()
    page.wait_for_timeout(15000)
    tries = len(posts_to(mode, "reads"))
    row("a read send that hangs is given up and tried again", tries >= 1, tries)
    ctx.close()

    # Words left in the box as a note come back as a note after a reload.
    ctx, page, mode, errors = open_page(browser, url)
    page.locator(".fd-kind", has_text="Note").click()
    page.locator("#fd-text").fill("an FYI for later")
    page.wait_for_timeout(100)
    page.reload()
    page.wait_for_selector(".fd-row")
    row("unsent words keep the kind they were written as after a reload", page.locator(".fd-kind[aria-checked='true']").inner_text().strip() == "Note", page.locator(".fd-kind[aria-checked='true']").inner_text())
    # After that note is sent, words typed into the fresh Task box come back as a task, not as the note before them.
    page.locator("#fd-text").focus()
    page.keyboard.press("Meta+Enter")
    page.wait_for_timeout(200)
    page.reload()
    page.wait_for_selector(".fd-row")
    page.locator("#fd-text").fill("a task for later")
    page.wait_for_timeout(100)
    page.reload()
    page.wait_for_selector(".fd-row")
    kind = page.locator(".fd-kind[aria-checked='true']").inner_text().strip()
    row("words typed after a sent note come back as the kind they were typed as", kind == "Task", kind)
    # Another tab's unsent note keeps its kind when this empty tab picks a different kind.
    page.locator("#fd-text").fill("")
    page.wait_for_timeout(100)
    page.evaluate("localStorage.setItem('fd-scratch', JSON.stringify({text: 'a note from the other tab', kind: 'note'}))")
    page.locator(".fd-kind", has_text="Steer").click()
    other = page.evaluate("JSON.parse(localStorage.getItem('fd-scratch'))")
    row("picking a kind in an empty box leaves another tab's unsent words and kind alone", other == {"text": "a note from the other tab", "kind": "note"}, other)
    # A tab with words of its own saves them with its kind together, so a reload never pairs other words with it.
    page.locator("#fd-text").fill("this tab's words")
    page.locator(".fd-kind", has_text="Question").click()
    pair = page.evaluate("JSON.parse(localStorage.getItem('fd-scratch'))")
    row("unsent words are saved together with their kind", pair == {"text": "this tab's words", "kind": "ask"}, pair)
    # Words the older page left, with no kind saved, come back as a note: it always started as one.
    page.evaluate("localStorage.setItem('fd-scratch', JSON.stringify('FYI, the deploy finished'))")
    page.reload()
    page.wait_for_selector(".fd-row")
    kind = page.locator(".fd-kind[aria-checked='true']").inner_text().strip()
    row("words the older page left come back as a note", kind == "Note", kind)
    ctx.close()

    read_elsewhere = copy.deepcopy(FULL)
    read_elsewhere["waiting"]["reads"] = [mark]
    ctx, page, mode, errors = open_page(browser, url, data=read_elsewhere)
    row("an answer read on another screen has no unread mark here", page.locator(".fd-row[data-sel='card:r1'] .fd-unseen").count() == 0)
    row("a new card starts as a task", page.locator("#fd-text").get_attribute("placeholder").startswith("Write a task"))
    row("no script errors with read state", not errors, errors)
    ctx.close()


def main(url, browser):
    # The full desk as a list, dark, at laptop width.
    ctx, page, mode, errors = open_page(browser, url)
    text = page.evaluate(ALL_TEXT)
    row("no script errors on load", not errors, errors)
    found = ELLIPSIS.search(text)
    row("no three dots or ellipsis anywhere", not found, text[max(0, found.start() - 30):found.end() + 10] if found else "")
    found = MACHINE.search(text)
    row("no machine word reaches the screen", not found, text[max(0, found.start() - 30):found.end() + 10] if found else "")
    found = NARRATION.search(text)
    row("no narrating sentence reaches the screen", not found, text[max(0, found.start() - 30):found.end() + 10] if found else "")
    heads = page.locator("#fd-view h2").all_inner_texts()
    row("the list groups cards by what the owner must do, in reading order", [h.split("\n")[0] for h in heads] == ["Waiting on you", "New answers", "To sort", "With agents", "Drafts", "Waiting for an agent to start", "Done"], heads)
    row("an answer shows in its row with no interaction", ANSWER[:20] in page.locator(".fd-row[data-sel='card:r1']").inner_text())
    row("an unread answer carries a mark", page.locator(".fd-row[data-sel='card:r1'] .fd-unseen").count() == 1)
    row("only the chosen kind is filled in the capture box while Send is empty", page.evaluate(BRAND_FILLED) == ["Task"], page.evaluate(BRAND_FILLED))
    row("the text box has focus on a laptop", page.evaluate("document.activeElement.id") == "fd-text")
    row("with one place busy, a new card is aimed there and the box says so", page.locator("#fd-place-name").inner_text() == "alpha" and page.locator("#fd-text").get_attribute("placeholder") == "Write a task for alpha" and page.locator("#fd-send-word").inner_text() == "Send")
    over = page.evaluate(OVERFLOW)
    row("nothing overflows at 1440", over["page"] <= 0 and not over["controls"], over)
    row("text contrast holds in dark", not (bad := page.evaluate(CONTRAST)), bad)
    faded = page.evaluate("[...document.querySelectorAll('.fd-row')].filter(r => getComputedStyle(r).opacity !== '1' || r.getAnimations().length).length")
    row("rows already on the desk at load are drawn at full strength", faded == 0, faded)
    tiles = page.evaluate("""() => { const c = s => [...document.querySelectorAll(s)].map(e => getComputedStyle(e).backgroundColor);
        return {rail: c(".fd-placecard[data-place$='alpha'] .fd-tile"), row: c(".fd-row[data-sel='card:f2'] .fd-tile"), other: c(".fd-placecard[data-place$='billing-service'] .fd-tile")}; }""")
    row("a place has one colour everywhere and differs from its neighbour", tiles["rail"] and tiles["rail"][0] == tiles["row"][0] and tiles["rail"][0] != tiles["other"][0], tiles)
    badge = page.locator(".fd-placecard[data-place$='alpha'] .fd-badge").evaluate_all("els => els.map(e => e.getAttribute('aria-label'))")
    row("a place shows its new answers and the rest still open, with a name on each count", "1 new answer" in badge and any(b.endswith(" open") for b in badge), badge)
    long_row = page.locator(".fd-row[data-sel='card:f3'] .fd-said")
    row("long text in a row fades out instead of being cut", "is-long" in long_row.get_attribute("class") and "gradient" in long_row.evaluate("e => getComputedStyle(e).maskImage || getComputedStyle(e).webkitMaskImage"))
    shot(page, "list-dark-1440-sm")

    # Keyboard: move, open, switch views, find, show the keys.
    opened = page.evaluate("document.querySelector('.fd-row.is-sel')?.dataset.sel")
    row("on a laptop the pane opens on the newest answer at load", opened == "card:r1" and page.locator("#fd-detail").is_visible() and ANSWER in page.locator("#fd-detail").inner_text(), opened)
    row("an answer stays new while it is open", page.locator(".fd-group[data-group='new'] .fd-row[data-sel='card:r1'] .fd-unseen").count() == 1)
    shot(page, "list-detail-open-dark-1440", full=False)
    page.keyboard.press("Escape")
    page.keyboard.press("j")
    first = page.evaluate("document.querySelector('.fd-row.is-sel')?.dataset.sel")
    row("j walks on from the open card to the next one", first == "card:u1" and page.locator("#fd-detail").is_visible(), first)
    row("an answer counts as read once left, and moves to Read, still open", page.locator(".fd-group[data-group='read'] .fd-row[data-sel='card:r1']").count() == 1 and page.locator(".fd-row[data-sel='card:r1'] .fd-unseen").count() == 0)
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.keyboard.press("r")
    row("r puts the cursor in the reply box", page.evaluate("document.activeElement.dataset.draft") == "detail")
    page.keyboard.type("And the staging one?")
    page.keyboard.press("Meta+Enter")
    page.wait_for_timeout(150)
    fu = posts_to(mode, "cards/r1/followup")
    row("Cmd+Enter sends the follow-up", len(fu) == 1 and fu[0][1]["text"] == "And the staging one?", mode["posts"])
    page.keyboard.press("Escape")
    page.keyboard.press("e")
    page.wait_for_timeout(150)
    row("e marks the picked card done", len(posts_to(mode, "cards/r1/close")) == 1, mode["posts"])

    seen = {}
    for cid in SENTENCES:
        page.locator(f".fd-row[data-sel='card:{cid}']").click()
        seen[cid] = page.locator("#fd-detail").inner_text()
    missing = [cid for cid, s in SENTENCES.items() if s not in seen[cid]]
    row("each of the six states says its one extra fact in a few words", not missing, missing)
    narr = [cid for cid in SENTENCES if NARRATION.search(seen[cid])]
    row("no open card narrates where it is", not narr, narr)

    page.locator(".fd-row[data-sel='card:f2']").click()
    before = len(mode["posts"])
    page.keyboard.press("x")
    armed = len(mode["posts"]) == before and page.locator("#fd-detail button", has_text="Confirm withdraw").count() == 1
    page.keyboard.press("x")
    page.wait_for_timeout(150)
    row("withdrawing takes two presses", armed and len(posts_to(mode, "cards/f2/close")) == 1, mode["posts"][-2:])

    pip = page.locator(".fd-row[data-sel='card:dr1'] [data-foreign]")
    row("a draft a program wrote names its writer in the row", pip.count() == 1 and "ledger-2a" in pip.inner_text(), pip.all_inner_texts())
    page.locator(".fd-row[data-sel='card:dr1']").click()
    warn = page.locator("#fd-detail p.fd-where[data-foreign]")
    row("the opened draft says it is not yours before you send it", warn.count() == 1 and "Written by ledger-2a, not you" in warn.inner_text(), warn.all_inner_texts())
    shot(page, "draft-foreign-dark-1440", full=False)
    ed = page.locator("#fd-detail .fd-edit")
    row("a draft opens as something you can rewrite", ed.count() == 1 and ed.evaluate("e => e.value") == DRAFT["text"])
    ed.fill("Tidy the docs folder and fix the links")
    page.keyboard.press("Meta+s")
    page.wait_for_timeout(150)
    saved = posts_to(mode, "cards/dr1/edit")
    row("Cmd+S saves the rewritten draft", saved and saved[-1][1]["text"] == "Tidy the docs folder and fix the links", saved)
    page.wait_for_timeout(600)
    page.keyboard.press("Escape")
    page.keyboard.press("s")
    page.wait_for_timeout(150)
    row("s sends the picked draft", len(posts_to(mode, "cards/dr1/send")) == 1, mode["posts"][-2:])
    shot(page, "draft-editor-dark-1440", full=False)

    page.keyboard.press("2")
    row("2 shows the table", page.locator("table.fd-table tbody tr").count() == 11, page.locator("table.fd-table tbody tr").count())
    page.locator(".fd-th", has_text="Place").click()
    cells = page.locator("table.fd-table tbody").inner_text()
    row("the table shows card text as words, with no markdown or file hash", "fd-file:" not in cells and "![" not in cells and "**" not in cells, cells[:200])
    heads_t = page.locator("table.fd-table th").all_inner_texts()
    row("the table leads with the card's state", heads_t[0].strip() == "State", heads_t)
    places = page.locator("table.fd-table tbody tr td:nth-child(3)").all_inner_texts()
    row("pressing a column heading sorts by it and says so", page.locator("th[aria-sort='ascending']").count() == 1 and places == sorted(places), places)
    shot(page, "table-dark-1440")
    page.keyboard.press("Escape")
    page.keyboard.press("3")
    lanes = page.locator(".fd-lane h2").all_inner_texts()
    row("3 shows the board with Needs you first, then a lane for each place a card can be", [l.split("\n")[0] for l in lanes] == ["Needs you", "Drafts", "Held", "Sent", "With an agent", "Done"], lanes)
    board_new = page.locator(".fd-lane[data-lane='you'] .fd-row.is-unread[data-sel^='card:']").count()
    rail_badge = page.locator(".fd-placecard[data-place='all'] .fd-badge.is-you")
    rail_new = rail_badge.inner_text().strip() if rail_badge.count() else "0"
    row("the board's unread answers match the rail's new-answer count", str(board_new) == rail_new, (board_new, rail_new))
    in_wait = page.locator(".fd-lane[data-lane='waiting'] .fd-row").evaluate_all("els => els.map(e => e.dataset.sel).sort()")
    row("held cards sit in the Held lane with their reason, and an unsorted card waits on you", in_wait == ["card:f4", "card:f5", "card:f6"] and page.locator(".fd-lane[data-lane='you'] .fd-row[data-sel='card:u1']").count() == 1 and "Pulled back" in page.locator(".fd-lane[data-lane='waiting']").inner_text(), in_wait)
    over = page.evaluate(OVERFLOW)
    row("the board scrolls inside its own box, not the page", over["page"] <= 0, over)
    shot(page, "board-dark-1440")
    page.keyboard.press("4")
    rtext = page.locator("#fd-view").inner_text()
    row("a broker reminder in Recent reads as words, with no message id or routing word", "Still not answered" in rtext and "msg-" not in rtext and "proj:" not in rtext and "NO REPLY" not in rtext, rtext[:200])
    row("a goal filing in Recent shows the card's words, not the goal's id", "Filed on the goal" in rtext and "ca34a3fee86e" not in rtext, rtext[:300])
    row("a filed proposal in Recent says so and keeps its receipt", "gcc proposal\n" in rtext and "prop-20261209-120000-ab" in rtext, rtext[:400])
    page.keyboard.press("/")
    page.keyboard.type("Still not answered")
    page.wait_for_timeout(150)
    found = page.locator("#fd-view").inner_text()
    row("searching Recent for the words a row shows finds that row", "Still not answered" in found and "Reminder" in found, found[:200])
    page.locator("#fd-search").fill("")
    page.keyboard.press("Escape")
    page.wait_for_timeout(100)
    row("4 shows what happened, newest first, under a day", page.locator(".fd-day").first.inner_text() == "Today" and "worker-7c answered" in page.locator(".fd-event").first.inner_text())
    shot(page, "recent-dark-1440")
    page.keyboard.press("1")
    hinted = page.locator(".fd-row[data-sel='card:u1']")
    row("an unsorted card shows the clerk's suggested place and why", "The clerk suggests billing-service: it is about what projects shipped" in hinted.inner_text(), hinted.inner_text())
    row("the clerk's suggestion names the model, effort and cost that wrote it", "claude-haiku-5-5, low effort, $0.0002" in hinted.inner_text(), hinted.inner_text())
    hinted.hover()
    hinted.get_by_role("button", name="Send to billing-service").click()
    sent_to = posts_to(mode, "cards/u1/assign")
    row("one press sends it to the suggested place", len(sent_to) == 1 and sent_to[0][1]["project"] == B, mode["posts"][-2:])
    page.wait_for_timeout(700)
    page.keyboard.press("5")
    page.wait_for_selector(".fd-jline")
    alpha = page.locator(".fd-journal[data-journal='alpha']")
    parts = alpha.locator(".fd-jpart h3").all_inner_texts()
    row("5 shows a journal with four parts for a place", [p.split("\n")[0].strip() for p in parts] == ["Now", "Queued", "Needs you", "Done this week"], parts)
    tips = alpha.locator(".fd-jsrc").evaluate_all("els => els.map(e => e.dataset.tip)")
    row("every journal line says where it came from", len(tips) == alpha.locator(".fd-jline").count() == 12 and all(re.match(r"From (commit|goal row|card) \S+", t or "") for t in tips), tips)
    row("lines left out of a part are counted, not hidden", alpha.locator(".fd-jpart[data-part='done'] .fd-count").inner_text() == "6 of 13" and "not shown" not in alpha.inner_text())
    row("a place with nothing recorded says so in one sentence", "Nothing recorded here this week" in page.locator(".fd-journal[data-journal='billing-service']").inner_text())
    over = page.evaluate(OVERFLOW)
    row("the journal overflows nothing at 1440", over["page"] <= 0 and not over["controls"], over)
    shot(page, "journal-dark-1440")
    alpha.locator(".fd-jlink", has_text="Which port").click()
    row("a journal line about a card opens that card", ANSWER in page.locator("#fd-detail").inner_text())
    shot(page, "journal-card-open-dark-1440", full=False)
    page.keyboard.press("Escape")
    page.keyboard.press("1")
    page.keyboard.press("?")
    row("? lists the keys in the page, the card marks among them", all(w in page.locator("#fd-detail").inner_text() for w in ["Next and previous card", "Start a card with one to pick", "Start a card with a place name", "starts the next card"]), page.locator("#fd-detail").inner_text()[-300:])
    shot(page, "keys-dark-1440", full=False)
    page.keyboard.press("Escape")
    page.keyboard.press("/")
    page.keyboard.type("migration")
    row("/ finds cards by their words", page.locator("#fd-view .fd-row").count() == 1, page.locator("#fd-view .fd-row").count())
    page.locator("#fd-search").fill("")
    page.keyboard.press("Escape")
    page.keyboard.press("]")
    note = page.locator(".fd-filter").inner_text() if page.locator(".fd-filter").count() else ""
    row("a filter says what it shows, what it hides, and how to leave it", "Showing only alpha." in note and "2 more need you elsewhere." in note and "Show everything" in note, note)
    row("] steps to the next place and shows only its cards",page.locator(".fd-placecard[aria-pressed='true'] .fd-placecard-name").inner_text() == "alpha" and page.locator(".fd-row[data-sel='card:f3']").count() == 0)
    aimed = page.locator("#fd-place-name").inner_text()
    page.locator(".fd-placecard[data-place$='billing-service']").click()
    page.locator(".fd-placecard[data-place='all']").click()
    row("looking at a place in the rail never changes where the next card goes", page.locator("#fd-place-name").inner_text() == aimed, (aimed, page.locator("#fd-place-name").inner_text()))
    page.keyboard.press("[")

    # Writing: marks pick the kind and the place, keys send and save.
    page.keyboard.press("c")
    page.keyboard.type("? @bill Is the sandbox key rotated")
    kind = page.locator(".fd-capture .fd-kind[aria-checked='true']").inner_text()
    row("typing a mark and a place name sets both and leaves only the words", kind == "Question" and page.locator("#fd-place-name").inner_text() == "billing-service" and page.locator("#fd-text").evaluate("e => e.value") == "Is the sandbox key rotated", (kind, page.locator("#fd-place-name").inner_text(), page.locator("#fd-text").evaluate("e => e.value")))
    tips = page.evaluate("[...document.querySelectorAll('#fd-kinds .fd-kind')].map(b => b.dataset.tip).join(' ')")
    row("each kind names its mark in its tooltip, not left to memory", all(m in tips for m in ["(?)", "(!)", "(>)", "(-)"]), tips)
    page.keyboard.press("Meta+Enter")
    page.wait_for_function("document.getElementById('fd-sent').textContent !== ''")
    sent = posts_to(mode, "cards")
    row("Cmd+Enter posts one card with that kind and place", len(sent) == 1 and sent[0][1]["verb"] == "ask" and sent[0][1]["project"] == B and sent[0][1]["draft"] is False, sent)
    row("a new card asks for the default lane", sent and sent[0][1].get("lane") == "opus", sent)
    row("the box is cleared, keeps focus and says what happened", page.locator("#fd-text").evaluate("e => e.value") == "" and page.evaluate("document.activeElement.id") == "fd-text" and "Question saved." in page.locator("#fd-sent").inner_text())
    page.keyboard.type("Half a thought")
    page.keyboard.press("Meta+s")
    page.wait_for_timeout(150)
    row("Cmd+S keeps what you wrote as a draft", posts_to(mode, "cards")[-1][1]["draft"] is True and "saved as a draft" in page.locator("#fd-sent").inner_text())
    mode["fail_post"] = True
    page.locator("#fd-text").fill("This one fails")
    page.locator("#fd-send").click()
    page.wait_for_function("document.getElementById('fd-sent').textContent.startsWith('Not sent')")
    row("a failed send says so and keeps the text", page.locator("#fd-text").evaluate("e => e.value") == "This one fails")
    mode["fail_post"] = False
    before = len(posts_to(mode, "cards"))
    page.locator("#fd-text").fill("Sent in a hurry")
    page.keyboard.press("Meta+Enter")
    page.keyboard.press("Meta+Enter")
    page.wait_for_timeout(300)
    row("two quick presses send one card", len(posts_to(mode, "cards")) == before + 1, posts_to(mode, "cards")[before:])
    before = len(posts_to(mode, "cards"))
    page.locator("#fd-text").fill("! @alpha Fix the flaky login test\n---\nRename the staging bucket\n---\n? Is the cache warm")
    page.wait_for_timeout(100)
    word = page.locator("#fd-send-word").inner_text()
    shot(page, "capture-several-dark-1440", full=False)
    page.keyboard.press("Meta+Enter")
    page.wait_for_function("document.getElementById('fd-sent').textContent.includes('3 cards')")
    many = [p[1] for p in posts_to(mode, "cards")[before:]]
    row("a line of dashes splits the box into several cards, and Send says how many", word == "Send 3 cards" and [m["text"] for m in many] == ["Fix the flaky login test", "Rename the staging bucket", "Is the cache warm"], (word, many))
    # The leading marks set the box itself, so the unmarked middle card takes them; the last one's own mark wins.
    row("each piece keeps its own kind and place, and the rest take the box's", [m["verb"] for m in many] == ["task", "task", "ask"] and all(m["project"] == A for m in many) and page.locator("#fd-text").evaluate("e => e.value") == "", many)
    page.locator("#fd-place").click()
    page.locator(".fd-picker [data-pick='unsorted']").click()
    row("with no place chosen the button still says Send and the box says the card waits to be sorted", page.locator("#fd-send-word").inner_text() == "Send" and "to sort later" in page.locator("#fd-text").get_attribute("placeholder"))
    page.locator("#fd-text").fill("unsent words")
    page.reload()
    page.wait_for_selector(".fd-row")
    row("words you had not sent are still there after a reload", page.locator("#fd-text").evaluate("e => e.value") == "unsent words")
    page.locator("#fd-text").fill("")

    # A refresh must not wipe an answer being written.
    page.locator(".fd-row[data-sel='ask:m20']").click()
    page.locator("#fd-detail .fd-rich").fill("Yes, delete it")
    changed = json.loads(json.dumps(FULL))
    changed["waiting"]["asks"].append(dict(msgId="m21", **{"from": "worker-7c"}, kind="query", body="Second question?", ts=NOW, answered=False))
    mode["data"] = changed
    page.wait_for_selector(".fd-row[data-sel='ask:m21']", timeout=9000)
    row("a refresh keeps a half-written answer", page.locator("#fd-detail .fd-rich").evaluate("e => e.value") == "Yes, delete it")
    mode["data"] = FULL
    page.locator("#fd-place").click()
    pk = page.locator(".fd-picker")
    float_ = page.evaluate("""(() => { const p = document.querySelector('.fd-picker'); const s = getComputedStyle(p); const box = document.querySelector('.fd-capture').getBoundingClientRect(); const r = p.getBoundingClientRect();
      return { pos: s.position, bg: s.backgroundColor, shadow: s.boxShadow !== 'none', captureGrew: box.height, top: r.top }; })()""")
    row("the place picker floats over the page with a solid panel and a shadow", float_["pos"] == "fixed" and "0, 0, 0, 0" not in float_["bg"] and float_["shadow"], float_)
    text = pk.inner_text()
    dots = pk.locator(f"[data-pick='{A}'] .fd-agent-dot")
    row("each place shows its agents as dots named in a tooltip, with no 'Only' rows and no narrating lines", dots.count() == 1 and dots.first.get_attribute("data-tip") == "worker-7c, working" and "Only " not in text and "agent working here" not in text and "Nobody here" not in text, text)
    page.wait_for_timeout(300)
    shot(page, "place-picker-open-dark-1440", full=False)
    page.locator(".fd-pick-find").fill("bil")
    row("typing narrows the places, with Add last", (got := pk.locator(".fd-pick-opt").evaluate_all("els => els.map(e => e.dataset.pick)")) == [B, "add"], got)
    page.locator(".fd-pick-find").fill("newthing")
    add_row = pk.locator("[data-pick='add']")
    row("a name that matches no place offers to add it, with the folder it will use", add_row.count() == 1 and "~/Code/newthing" in add_row.inner_text(), add_row.all_inner_texts())
    shot(page, "place-picker-add-dark-1440", full=False)
    page.keyboard.press("Enter")
    page.wait_for_timeout(150)
    row("adding from the picker makes the place and sets the box to it", posts_to(mode, "places")[-1:] == [("places", {"path": "~/Code/newthing"})] and page.locator(".fd-picker").is_hidden() and page.locator("#fd-place-name").inner_text() == "newthing", mode["posts"][-1:])
    page.locator("#fd-place").click()
    page.locator(f".fd-picker [data-pick='{B}']").hover()
    page.locator(f".fd-picker [data-pick='{B}'] .fd-pick-edit").click()
    page.locator(".fd-pick-rename").fill("billing")
    shot(page, "place-picker-rename-dark-1440", full=False)
    page.keyboard.press("Enter")
    page.wait_for_timeout(150)
    row("the pencil renames a place in the picker", posts_to(mode, "places")[-1:] == [("places", {"path": B, "name": "billing"})] and page.locator(".fd-picker").is_visible(), mode["posts"][-1:])
    page.keyboard.press("Escape")
    row("Escape closes the picker and hands focus back to its button", page.locator(".fd-picker").is_hidden() and page.evaluate("document.activeElement.id") == "fd-place")
    ctx.close()

    # Light theme from the OS, with nothing stored, in each view.
    light_bg = None
    for view in ("list", "table", "board", "recent", "journal"):
        ctx, page, mode, errors = open_page(browser, url, scheme="light", view=view)
        light_bg = page.evaluate("getComputedStyle(document.body).backgroundColor")
        if view == "list":
            # Pressed, checked and hovered surfaces are where quiet text most often drops under the floor.
            page.locator(".fd-row[data-sel='card:r1']").click()
            page.locator(".fd-placecard[data-place$='billing-service']").click()
            page.locator("#fd-place").click()
            page.locator(".fd-picker [data-pick='unsorted']").hover()
        row(f"text contrast holds in light ({view})", not (bad := page.evaluate(CONTRAST)), bad)
        shot(page, f"{view}-light-1440-sm")
        ctx.close()
    for view in ("table", "board", "recent", "journal"):
        ctx, page, mode, errors = open_page(browser, url, view=view)
        row(f"text contrast holds in dark ({view})", not (bad := page.evaluate(CONTRAST)), bad)
        ctx.close()
    # A thread that holds marks, a picture, files and links.
    ctx, page, mode, errors = open_page(browser, url, data=RICH_FULL)
    ctx.grant_permissions(["clipboard-read", "clipboard-write"])
    rich = page.locator(".fd-row[data-sel='card:md1']")
    row("every card row carries its number, and the row text shows a file as its name", rich.locator(".fd-ref").inner_text() == f"FD-{RICH['ref']}" and "fd-file:" not in rich.inner_text() and "[shot.png]" in rich.inner_text(), rich.inner_text())
    snippet = rich.locator(".fd-snippet").inner_text()
    row("a row previews an answer as plain words, with no marks left in", not re.search(r"[#*`|]|```", snippet) and "What I found" in snippet, snippet)
    foot = page.evaluate("(() => { const s = document.querySelector('#fd-send').getBoundingClientRect(), d = document.querySelector('.fd-capture .fd-tools').getBoundingClientRect(); return Math.abs((s.top + s.bottom) / 2 - (d.top + d.bottom) / 2); })()")
    row("the capture box keeps its tools and Send on one line", foot < 8, foot)
    rich.locator(".fd-ref").click()
    page.wait_for_function("document.querySelector('#fd-sent').textContent.includes('FD-')")
    row("pressing the number copies it and says so", f"Copied FD-{RICH['ref']}." in page.locator("#fd-sent").inner_text() and page.evaluate("navigator.clipboard.readText()") == f"FD-{RICH['ref']}", page.locator("#fd-sent").inner_text())
    rich.click()
    page.wait_for_selector("#fd-detail .fd-md table")
    det = page.locator("#fd-detail")
    made = page.evaluate("['h4','ul li','pre code','table th','strong','blockquote','code'].map(s => document.querySelectorAll('#fd-detail .fd-md ' + s).length)")
    row("an answer written with marks reads as headings, lists, code and a table", all(n > 0 for n in made) and "**" not in det.inner_text() and "```" not in det.inner_text() and "|---" not in det.inner_text(), made)
    row("markup an agent writes is shown as words and never runs", page.evaluate("window.__pwned") is None and page.locator("#fd-detail img[src='x']").count() == 0 and "<script>" in det.inner_text())
    det.locator(".fd-earlier-head").first.click()
    page.wait_for_function("[...document.querySelectorAll('#fd-detail img')].every(i => i.complete && i.naturalWidth > 0)")
    row("an attached picture shows once its message is unfolded, and the agent's files sit under its answer", det.locator(".fd-said .fd-md-img img").count() == 1 and det.locator(".fd-files .is-image img").count() == 1 and "proxy-trace.log" in det.locator(".fd-files").inner_text() and "47 KB" in det.locator(".fd-files").inner_text(), det.locator(".fd-files").inner_text())
    rel = det.locator(".fd-relcard").all_inner_texts()
    row("linked cards are listed both ways with their numbers", len(rel) == 2 and f"FD-{REPLY['ref']}" in rel[0] and "Mentions" in rel[0] and "Mentioned by" in rel[1], rel)
    over = page.evaluate(OVERFLOW)
    row("the full thread overflows nothing at 1440", over["page"] <= 0 and not over["controls"], over)
    row("text contrast holds in a full thread (dark)", not (bad := page.evaluate(CONTRAST)), bad)
    shot(page, "thread-rich-dark-1440")
    det.locator(".fd-quote").click()
    quoted = det.locator("[data-draft='detail']").evaluate("e => e.value")
    row("Quote puts the agent's words in the follow-up box as a quote", quoted.startswith("> ## What I found") and page.evaluate("document.activeElement.dataset.draft") == "detail", quoted[:60])
    det.locator(".fd-tool", has_text="Preview").click()
    row("Preview shows a follow-up as it will read", det.locator(".fd-preview blockquote").count() == 1)
    det.locator(".fd-reply-box input[type=file]").set_input_files(dict(name="notes.txt", mimeType="text/plain", buffer=b"hello"))
    page.wait_for_function("document.querySelector(\"#fd-detail [data-draft='detail']\").value.includes('fd-file:')")
    row("Attach uploads a file and writes it into the follow-up", posts_to(mode, "files")[-1][1]["name"] == "notes.txt" and "![notes.txt](fd-file:" in det.locator("[data-draft='detail']").evaluate("e => e.value"), mode["posts"][-1:])
    shot(page, "thread-rich-writing-dark-1440", full=False)
    det.locator(".fd-md-ref").first.click()
    row("a card number inside a thread opens that card", page.locator("#fd-detail .fd-ref").first.inner_text() == f"FD-{REPLY['ref']}" and ANSWER in page.locator("#fd-detail").inner_text())
    det.locator(".fd-morebtn").click()
    page.locator(".fd-more-menu [data-act='proposal']").click()
    page.wait_for_selector("#fd-detail [data-proposal='pick'] [role=radio]")
    det.locator("[data-proposal] [role=radio]", has_text="sonnet").click()
    shot(page, "proposal-pick-dark-1440", full=False)
    det.locator("[data-act='proposal-draft']").click()
    page.wait_for_selector("#fd-detail [data-proposal='edit']")
    drafted = posts_to(mode, f"cards/{REPLY['id']}/proposal/draft")
    title = det.locator(f"[data-draft='prop-title:{REPLY['id']}']")
    row("a proposal is drafted with the model the owner picked, and nothing is filed yet", drafted and drafted[-1][1] == {"model": "sonnet"} and title.evaluate("e => e.value") == PROPOSAL["title"] and not posts_to(mode, f"cards/{REPLY['id']}/proposal/file"), drafted)
    over = page.evaluate(OVERFLOW)
    row("the proposal draft overflows nothing at 1440", over["page"] <= 0 and not over["controls"], over)
    shot(page, "proposal-edit-dark-1440", full=False)
    title.fill("Show the hub port where the ledger lists it")
    det.locator("[role=radiogroup][aria-label='Effort'] button", has_text="medium").click()
    det.locator("[data-act='proposal-file']").click()
    page.wait_for_function("document.querySelector('#fd-sent').textContent.includes('prop-')")
    filed = posts_to(mode, f"cards/{REPLY['id']}/proposal/file")
    row("the owner's edits are what gets filed, and the desk says where it went", filed and filed[-1][1]["title"] == "Show the hub port where the ledger lists it" and filed[-1][1]["effort"] == "medium" and filed[-1][1]["tags"] == ["hub", "ledger"] and "prop-20261206-120000-ab" in page.locator("#fd-sent").inner_text(), filed[-1:])
    page.keyboard.press("Escape")
    page.keyboard.press("Escape")
    page.locator("#fd-text").fill("## Plan\n\n- one\n- two")
    page.locator(".fd-capture .fd-tool[aria-label='Preview']").click()
    row("the capture box previews what you write", page.locator(".fd-capture .fd-preview h4").inner_text() == "Plan" and page.locator(".fd-capture .fd-preview li").count() == 2)
    page.locator(".fd-capture input[type=file]").set_input_files(dict(name="shot.png", mimeType="image/png", buffer=PIXEL))
    page.wait_for_function("document.querySelector('#fd-text').value.includes('fd-file:')")
    row("a picture attached to a new card shows in its preview", page.locator(".fd-capture .fd-preview img").count() == 1)
    shot(page, "capture-preview-dark-1440", full=False)
    page.locator("#fd-text").fill("")
    page.locator("#fd-search").fill("zephyrine")
    page.wait_for_function("document.querySelectorAll('#fd-view .fd-row').length === 1")
    row("search finds a card by words only its answer holds", page.locator("#fd-view .fd-row").get_attribute("data-sel") == "card:md1")
    row("no script errors in the full thread", not errors, errors)
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url, data=RICH_FULL, scheme="light")
    page.locator(".fd-row[data-sel='card:md1']").click()
    page.wait_for_selector("#fd-detail .fd-md table")
    row("text contrast holds in a full thread (light)", not (bad := page.evaluate(CONTRAST)), bad)
    shot(page, "thread-rich-light-1440")
    ctx.close()
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, data=RICH_FULL, width=390, height=844, scheme=scheme, phone=True)
        page.locator(".fd-row[data-sel='card:md1']").click()
        page.wait_for_selector("#fd-detail .fd-md table")
        over = page.evaluate(OVERFLOW)
        row(f"a full thread overflows nothing on a phone ({scheme})", over["page"] <= 0 and not over["controls"], over)
        shot(page, f"thread-rich-{scheme}-390", full=False)
        ctx.close()

    # A card an agent has marked as waiting on the owner.
    gated = {**FLIGHT[2], "needsOwner": dict(why="pick the bucket region, eu or us", by="ledger-2a", since=NOW - 4000)}
    GATED = {**FULL, "cards": dict(cards=[gated if c["id"] == "f3" else c for c in FULL["cards"]["cards"]])}
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, data=GATED, scheme=scheme)
        first = page.locator("#fd-view .fd-group").first.locator(".fd-row").first
        row(f"a card an agent marked comes first under Needs you, with who and why ({scheme})", first.get_attribute("data-sel") == "card:f3" and "ledger-2a needs you: pick the bucket region, eu or us" in first.inner_text() and "Needs you" in first.inner_text(), first.inner_text())
        first.click()
        det = page.locator("#fd-detail")
        row(f"the opened card says what is needed and how to clear it ({scheme})", "ledger-2a needs you: pick the bucket region, eu or us" in det.inner_text() and not NARRATION.search(det.inner_text()) and det.locator("[data-draft='detail']").count() == 1)
        row(f"text contrast holds on a marked card ({scheme})", not (bad := page.evaluate(CONTRAST)), bad)
        shot(page, f"gated-{scheme}-1440", full=False)
        if scheme == "dark":
            det.get_by_role("button", name="Not needed").click()
            row("Not needed lifts the mark without a reply", len(posts_to(mode, "cards/f3/ungate")) == 1, mode["posts"][-1:])
        row(f"no script errors with a marked card ({scheme})", not errors, errors)
        ctx.close()

    ctx, page, mode, errors = open_page(browser, url, view="journal", fail_journal=True)
    row("a journal that cannot be read says so", "could not be read" in page.locator(".fd-journal[data-journal='alpha']").inner_text() and not errors, errors)
    shot(page, "journal-failed-read-dark-1440", full=False)
    ctx.close()
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, width=390, height=844, scheme=scheme, phone=True, view="journal")
        over = page.evaluate(OVERFLOW)
        row(f"the journal overflows nothing on a phone ({scheme})", over["page"] <= 0 and not over["controls"], over)
        shot(page, f"journal-{scheme}-390")
        ctx.close()
    ctx, page, mode, errors = open_page(browser, url, size="lg", view="journal")
    over = page.evaluate(OVERFLOW)
    row("the journal overflows nothing at the large size", over["page"] <= 0 and not over["controls"], over)
    shot(page, "journal-dark-1440-lg")
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url, scheme="dark")
    dark_bg = page.evaluate("getComputedStyle(document.body).backgroundColor")
    page.locator("[data-kit-theme]").click()
    row("the page follows the OS theme and the switch works", light_bg != dark_bg and page.evaluate("getComputedStyle(document.body).backgroundColor") != dark_bg, (light_bg, dark_bg))
    ctx.close()

    # Larger sizes keep the layout.
    for size in ("md", "lg"):
        ctx, page, mode, errors = open_page(browser, url, size=size)
        page.locator(".fd-row[data-sel='card:r1']").click()
        over = page.evaluate(OVERFLOW)
        beside = page.evaluate("document.querySelector('.fd-rail').getBoundingClientRect().right <= document.querySelector('.fd-capture').getBoundingClientRect().left && document.querySelector('.fd-detail').getBoundingClientRect().left >= document.querySelector('.fd-capture').getBoundingClientRect().right")
        row(f"{size} keeps three columns and overflows nothing at 1440", beside and over["page"] <= 0 and not over["controls"], over)
        shot(page, f"list-detail-dark-1440-{size}")
        ctx.close()

    for width in (1024, 820):
        ctx, page, mode, errors = open_page(browser, url, width=width)
        over = page.evaluate(OVERFLOW)
        page.locator(".fd-row[data-sel='card:r1']").click()
        solid = page.evaluate(OPAQUE, "#fd-detail")
        row(f"nothing overflows at {width}, and the picked card covers what is under it", over["page"] <= 0 and not over["controls"] and not solid["hits"] and not solid["clear"], (over, solid))
        shot(page, f"list-detail-dark-{width}", full=False)
        ctx.close()

    # Phone.
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, width=390, height=844, scheme=scheme, phone=True)
        over = page.evaluate(OVERFLOW)
        row(f"nothing overflows on a phone ({scheme})", over["page"] <= 0 and not over["controls"], over)
        small = page.evaluate("[...document.querySelectorAll('button')].filter(b => b.offsetParent && b.getBoundingClientRect().height < 47.5).map(b => (b.textContent.trim() || b.getAttribute('aria-label')) + ' ' + b.getBoundingClientRect().height)")
        row(f"every control is at least 48 tall on a phone ({scheme})", not small, small)
        gap = page.evaluate("window.innerHeight - document.querySelector('.fd-capture').getBoundingClientRect().bottom")
        row(f"the capture box sits at the bottom of a phone ({scheme})", abs(gap) <= 1, gap)
        solid = page.evaluate(OPAQUE, ".fd-capture")
        row(f"nothing shows through the pinned capture box ({scheme})", not solid["hits"] and not solid["clear"], solid)
        strip = page.evaluate("(() => { const r = document.querySelector('.fd-rail'); const t = [...r.querySelectorAll('.fd-placecard')].map(c => Math.round(c.getBoundingClientRect().top)); return new Set(t).size === 1 && r.scrollWidth >= r.clientWidth; })()")
        row(f"places are one strip across the top of a phone ({scheme})", strip)
        row(f"text contrast holds on a phone ({scheme})", not (bad := page.evaluate(CONTRAST)), bad)
        shot(page, f"list-{scheme}-390-phone", full=False)
        page.locator(".fd-row[data-sel='card:r1']").tap()
        page.wait_for_timeout(100)
        solid = page.evaluate(OPAQUE, "#fd-detail")
        named = page.locator("#fd-detail button", has_text="Done").is_visible()
        row(f"tapping a card opens a solid sheet with named actions ({scheme})", not solid["hits"] and not solid["clear"] and named, solid)
        small = page.evaluate("[...document.querySelectorAll('#fd-detail button')].filter(b => b.offsetParent && b.getBoundingClientRect().height < 47.5).map(b => (b.textContent.trim() || b.getAttribute('aria-label')) + ' ' + b.getBoundingClientRect().height)")
        row(f"every control in the sheet is at least 48 tall ({scheme})", not small, small)
        row(f"text contrast holds in the sheet ({scheme})", not (bad := page.evaluate(CONTRAST)), bad)
        shot(page, f"sheet-{scheme}-390-phone", full=False)
        ctx.close()
    for view in ("table", "board", "recent"):
        ctx, page, mode, errors = open_page(browser, url, width=390, height=844, phone=True, view=view)
        over = page.evaluate(OVERFLOW)
        row(f"the {view} view does not widen a phone", over["page"] <= 0, over)
        shot(page, f"{view}-dark-390-phone", full=False)
        ctx.close()

    # An empty desk.
    ctx, page, mode, errors = open_page(browser, url, data=EMPTY)
    t = page.inner_text("#fd-shell")
    row("each empty zone stays and says what belongs there", all(s in t for s in ["Nothing new.", "Nothing is out with an agent.", "No places yet."]), t)
    row("text contrast holds on an empty desk", not (bad := page.evaluate(CONTRAST)), bad)
    shot(page, "empty-dark-1440")
    ctx.close()

    # A broken broker is named in the bar.
    broken = json.loads(json.dumps(FULL))
    broken["health"]["broker"] = "down"
    ctx, page, mode, errors = open_page(browser, url, data=broken)
    row("a broker that is down is named in the bar and said once, loudly, at the top", page.locator("#fd-health.is-bad").count() == 1 and page.locator("#fd-health").get_attribute("data-tip") == "Message broker unreachable" and page.locator("#fd-health-text").inner_text() == "" and "held until it is back" in page.locator("#fd-notice").inner_text())
    shot(page, "broker-down-dark-1440", full=False)
    ctx.close()

    # A failed first load, then recovery.
    ctx = browser.new_context(viewport=dict(width=1440, height=1000), color_scheme="dark")
    ctx.add_init_script(BENTO)
    page = ctx.new_page()
    mode = dict(data=FULL, posts=[], fail_read=True)
    serve(page, mode)
    page.goto(url)
    page.wait_for_selector("#fd-notice:not([hidden])")
    row("a failed load says so in plain words", "Frontdesk is not answering" in page.locator("#fd-notice").inner_text())
    shot(page, "failed-load-dark-1440", full=False)
    mode["fail_read"] = False
    page.wait_for_selector(".fd-row", timeout=9000)
    row("the notice goes away when loading works again", page.locator("#fd-notice").is_hidden() and "Connected" in page.evaluate(HEALTH_NAME))
    mode["fail_read"] = True
    page.wait_for_selector("#fd-notice:not([hidden])", timeout=9000)
    row("a later failure keeps the rows and says when they are from", page.locator(".fd-row").count() > 0 and "This is what it showed at" in page.locator("#fd-notice").inner_text())
    ctx.close()


def redesign_notes(url, browser):
    """The desktop redesign: groups by what to do, the reading pane, bulk clearing, one-line capture, the rail, themes and settings."""
    r1_mark, md_mark = "card:r1:m9", "card:md1:m31"
    marks_sent = lambda mode: [m for p in posts_to(mode, "reads") for m in p[1].get("marks", [])]
    picked = "document.querySelector('.fd-row.is-sel')?.dataset.sel"

    # Clearing in bulk: every new answer read at once, then the read cards closed in two presses.
    ctx, page, mode, errors = open_page(browser, url, data=RICH_FULL)
    page.locator(".fd-group[data-group='new'] [data-act='mark-all-read']").click()
    page.wait_for_timeout(200)
    marks = marks_sent(mode)
    row("Mark all read marks every new answer read at once", r1_mark in marks and md_mark in marks and page.locator(".fd-group[data-group='new'] .fd-row").count() == 0, marks)
    close_all = page.locator(".fd-group[data-group='read'] [data-act='close-all']")
    before = close_all.inner_text()
    close_all.click()
    page.wait_for_timeout(150)
    armed = close_all.inner_text()
    none_yet = not [q for q in mode["posts"] if q[0].endswith("/close")]
    shot(page, "close-all-armed-dark-1440", full=False)
    close_all.click()
    page.wait_for_timeout(300)
    closed = sorted(q[0] for q in mode["posts"] if q[0].endswith("/close"))
    row("Close all clears the read cards in two presses, the first saying how many", "Close all 2" in before and "Confirm closing 2" in armed and none_yet and closed == ["cards/md1/close", "cards/r1/close"], (before, armed, closed))
    ctx.close()

    # An armed Close all belongs to the cards it was armed for: arm it in one place, look at another, and one press closes nothing.
    bill = card("b1", "ask", "Does the invoice job retry on a timeout?", "answered", project=B)
    bill_thread = [entry("b1", "mb1", "sent", "user", bill["text"], 320), entry("b1", "mb2", "reply", "ledger-2a", "Yes, three times with a growing wait.", 280)]
    THREADS["b1"] = bill_thread
    two = copy.deepcopy(FULL)
    two["waiting"]["replies"].append(dict(card=bill, last=bill_thread[1], thread=bill_thread))
    two["cards"]["cards"].append(bill)
    ctx, page, mode, errors = open_page(browser, url, data=two)
    page.locator(".fd-group[data-group='new'] [data-act='mark-all-read']").click()
    page.wait_for_timeout(200)
    page.locator(f".fd-placecard[data-place='{A}']").click()
    page.locator(".fd-group[data-group='read'] [data-act='close-all']").click()
    page.wait_for_timeout(100)
    armed_here = page.locator(".fd-group[data-group='read'] [data-act='close-all']").inner_text()
    page.locator(f".fd-placecard[data-place='{B}']").click()
    page.wait_for_timeout(100)
    other = page.locator(".fd-group[data-group='read'] [data-act='close-all']")
    shown = other.inner_text()
    other.click()
    page.wait_for_timeout(300)
    closed = [q[0] for q in mode["posts"] if q[0].endswith("/close")]
    row("Close all armed in one place does not stay armed for another place", "Confirm closing" in armed_here and shown == "Close all 1" and not closed, (armed_here, shown, closed))
    ctx.close()

    # Arming ends for good: leaving the place and coming back within the five seconds does not bring it back.
    ctx, page, mode, errors = open_page(browser, url, data=two)
    page.locator(".fd-group[data-group='new'] [data-act='mark-all-read']").click()
    page.wait_for_timeout(200)
    close_btn = lambda: page.locator(".fd-group[data-group='read'] [data-act='close-all']")
    page.locator(f".fd-placecard[data-place='{A}']").click()
    close_btn().click()
    page.wait_for_timeout(100)
    armed_a = close_btn().inner_text()
    page.locator(f".fd-placecard[data-place='{B}']").click()
    page.wait_for_timeout(100)
    page.locator(f".fd-placecard[data-place='{A}']").click()
    page.wait_for_timeout(100)
    back_a = close_btn().inner_text()
    close_btn().click()
    page.wait_for_timeout(300)
    after_one = [q[0] for q in mode["posts"] if q[0].endswith("/close")]
    close_btn().click()
    page.wait_for_timeout(300)
    after_two = [q[0] for q in mode["posts"] if q[0].endswith("/close")]
    row("Close all armed in one place, left and returned to within five seconds, needs two fresh presses", "Confirm closing" in armed_a and back_a.startswith("Close all") and not after_one and after_two == ["cards/r1/close"], (armed_a, back_a, after_one, after_two))
    ctx.close()

    # An answer can land between the two snapshots: the card is answered but the waiting list has no reply for it yet.
    lagging = copy.deepcopy(FULL)
    lagging["waiting"]["replies"] = []
    ctx, page, mode, errors = open_page(browser, url, data=lagging)
    tile_r1 = page.locator(".fd-group[data-group='new'] .fd-row[data-sel='card:r1']")
    row("an answered card with no reply in the waiting list still draws as a new answer", tile_r1.count() == 1 and not errors and "Which port" in tile_r1.inner_text(), (errors, tile_r1.all_inner_texts()))
    # The owner's words are never drawn as the agent's: the stand-in text is labelled as the question.
    answer_block = tile_r1.locator(".fd-answer").inner_text() if tile_r1.count() else ""
    row("with no reply yet, the owner's question is labelled as theirs and not read as the agent's answer", answer_block.lower().startswith("you asked") and "Which port" in answer_block and "You:" not in tile_r1.inner_text(), answer_block)
    shot(page, "new-answer-no-reply-dark-1440", full=False)
    ctx.close()

    # Leaving a card marks the reply the pane drew, not a newer one a poll brought in that the pane has not drawn.
    ctx, page, mode, errors = open_page(browser, url)
    page.wait_for_timeout(300)
    newer = copy.deepcopy(FULL)
    newer["waiting"]["replies"][0]["last"] = entry("r1", "m10", "reply", "worker-7c", "A newer answer the pane has not drawn.", 10)
    mode["data"] = newer
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(400)
    page.locator(".fd-row[data-sel='card:f2']").click()
    page.wait_for_timeout(300)
    row("leaving a card marks only the reply its pane drew, not a newer one", marks_sent(mode) == [r1_mark], marks_sent(mode))
    ctx.close()

    # The invariant behind it: a reply never drawn in the pane is never marked, whatever the list learns while the card is open.
    quiet_card = card("q1", "ask", "Does the export keep the column order?", "answered")
    THREADS["q1"] = [entry("q1", "mq1", "sent", "user", quiet_card["text"], 320)]
    unseen = copy.deepcopy(FULL)
    unseen["cards"]["cards"].append(quiet_card)
    ctx, page, mode, errors = open_page(browser, url, data=unseen)
    page.wait_for_timeout(300)
    page.locator(".fd-row[data-sel='card:q1']").click()
    page.wait_for_timeout(300)
    first_reply = entry("q1", "mq2", "reply", "worker-7c", "Yes, in the order of the source table.", 10)
    polled = copy.deepcopy(unseen)
    polled["waiting"]["replies"].append(dict(card=quiet_card, last=first_reply, thread=[*THREADS["q1"], first_reply]))
    mode["data"] = polled
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(400)
    page.locator(".fd-row[data-sel='card:f2']").click()
    page.wait_for_timeout(300)
    q_marks = [m for m in marks_sent(mode) if m.startswith("card:q1")]
    row("an answer the open pane never drew is not marked read when the card is left", not q_marks and page.locator(".fd-group[data-group='new'] .fd-row[data-sel='card:q1']").count() == 1, (q_marks, marks_sent(mode)))
    ctx.close()

    # Enter on a focused button presses it, even while a card is open.
    ctx, page, mode, errors = open_page(browser, url)
    page.wait_for_timeout(300)
    page.locator("#fd-settings-btn").focus()
    page.keyboard.press("Enter")
    page.wait_for_timeout(200)
    row("Enter on the focused Settings button opens settings while a card is open", page.evaluate(picked) == "card:r1" and page.locator(".fd-settings").count() == 1, page.evaluate("document.activeElement.id || document.activeElement.className"))
    ctx.close()

    # A poll that reorders the places under an open picker leaves the highlight on the same place.
    GAMMA = "/Users/someone/Code/gamma"
    before = copy.deepcopy(FULL)
    before["projects"]["projects"].append(dict(slug="gamma", path=GAMMA, live=[], open=1, held=0))
    before["cards"]["cards"].append(card("g0", "task", "Look at the gamma build", "claimed", project=GAMMA))
    ctx, page, mode, errors = open_page(browser, url, data=before)
    page.wait_for_timeout(300)
    page.locator(f".fd-group[data-group='held'] [data-held='{B}'] [data-act='held-move']").click()
    page.keyboard.press("ArrowDown")
    ordered = lambda: page.locator(".fd-picker [role=option]").evaluate_all("els => els.map(e => e.dataset.pick)")
    lit = lambda: page.locator(".fd-picker [aria-selected=true]").get_attribute("data-pick")
    order_before, lit_before = ordered(), lit()
    after = copy.deepcopy(before)
    for n in (1, 2):
        g = card(f"g{n}", "ask", f"Gamma question {n}", "answered", project=GAMMA)
        reply = entry(g["id"], f"mg{n}", "reply", "worker-7c", f"Gamma answer {n}", 20)
        after["cards"]["cards"].append(g)
        after["waiting"]["replies"].append(dict(card=g, last=reply, thread=[reply]))
    mode["data"] = after
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(400)
    order_after, lit_after = ordered(), lit()
    page.keyboard.press("Enter")
    page.wait_for_timeout(300)
    row("a poll that reorders an open place picker keeps the highlight on the same place", order_before == [A, GAMMA] and order_after == [GAMMA, A] and lit_before == GAMMA == lit_after and posts_to(mode, "cards/f4/move") == [("cards/f4/move", {"project": GAMMA, "version": version_of(before, "f4")})], (order_before, lit_before, order_after, lit_after, mode["posts"][-1:]))
    ctx.close()

    # The picker acts only on the place that was highlighted: if a poll takes it away, Enter does nothing until a new pick.
    OMEGA = "/Users/someone/Code/omega"
    crowd = copy.deepcopy(before)
    crowd["projects"]["projects"].append(dict(slug="omega", path=OMEGA, live=[], open=0, held=0))
    ctx, page, mode, errors = open_page(browser, url, data=crowd)
    page.wait_for_timeout(300)
    page.locator(f".fd-group[data-group='held'] [data-held='{B}'] [data-act='held-move']").click()
    page.keyboard.press("ArrowDown")
    lit_gamma = page.locator(".fd-picker [aria-selected=true]").get_attribute("data-pick")
    gone = copy.deepcopy(crowd)
    gone["projects"]["projects"] = [p for p in gone["projects"]["projects"] if p["path"] != GAMMA]
    gone["cards"]["cards"] = [c for c in gone["cards"]["cards"] if c["id"] != "g0"]
    mode["data"] = gone
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(400)
    left = page.locator(".fd-picker [role=option]").evaluate_all("els => els.map(e => e.dataset.pick)")
    lit_after = page.locator(".fd-picker [aria-selected=true]").count()
    page.keyboard.press("Enter")
    page.wait_for_timeout(300)
    row("Enter does nothing when the highlighted place has gone, and the highlight clears", lit_gamma == GAMMA and GAMMA not in left and OMEGA in left and lit_after == 0 and not posts_to(mode, "cards/f4/move") and page.locator(".fd-picker").is_visible(), (lit_gamma, left, lit_after, mode["posts"][-1:]))
    ctx.close()

    # One split send keeps the lane it started with, even when the lane is changed while the first card is out.
    ctx, page, mode, errors = open_page(browser, url, hold="cards")
    page.wait_for_timeout(200)
    page.locator("#fd-text").fill("First of two\n\n---\n\nSecond of two")
    page.keyboard.press("Meta+Enter")
    for _ in range(40):
        if "held" in mode:
            break
        page.wait_for_timeout(50)
    page.locator("#fd-lane").click()
    page.locator(".fd-menu [data-pick='fable']").click()
    for _ in range(2):
        for _ in range(40):
            if "held" in mode:
                break
            page.wait_for_timeout(50)
        route, _ = mode.pop("held")
        route.fulfill(content_type="application/json", body=json.dumps(dict(card=card("new", "task", "x", "held", reason="no-target", project=None, routedTo=None), created=True, ok=True, thread=[])))
        page.wait_for_timeout(150)
    lanes_sent = [p[1].get("lane") for p in posts_to(mode, "cards")]
    row("both cards of a split send ask for the lane the send started with", lanes_sent == ["opus", "opus"], lanes_sent)
    ctx.close()

    # A default lane set in another tab reaches this tab's capture box, and the card it sends.
    ctx, page, mode, errors = open_page(browser, url)
    page.evaluate("localStorage.setItem('fd-lane', JSON.stringify('opus'))")
    page.reload()
    page.wait_for_selector(".fd-row")
    other = ctx.new_page()
    serve(other, dict(data=FULL, posts=[]))
    other.goto(url)
    other.wait_for_selector(".fd-row")
    other.evaluate("localStorage.setItem('fd-lane', JSON.stringify('fable'))")
    page.wait_for_timeout(300)
    chip = page.locator("#fd-lane").get_attribute("aria-label")
    page.locator("#fd-text").fill("Which lane does this one ask for")
    page.keyboard.press("Meta+Enter")
    page.wait_for_function("document.getElementById('fd-sent').textContent !== ''")
    row("a default lane changed in another tab is the lane this tab's capture box asks for", chip == "Lane: fable" and posts_to(mode, "cards")[-1][1].get("lane") == "fable", (chip, posts_to(mode, "cards")[-1:]))
    ctx.close()

    # Settings has a touch entry on a phone: the gear is in the bar and a tap opens the window.
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, width=390, height=844, scheme=scheme, phone=True)
        gear = page.locator("#fd-settings-btn")
        seen_gear = gear.is_visible()
        shot(page, f"settings-gear-bar-{scheme}-390", full=False)
        if seen_gear:
            gear.tap()
            page.wait_for_timeout(350)  # let the window finish fading in
        over = page.evaluate(OVERFLOW)
        row(f"on a phone, a tap on the bar's gear opens settings without overflowing ({scheme})", seen_gear and page.locator(".fd-settings[role=dialog]").is_visible() and over["page"] <= 0 and not over["controls"], (seen_gear, over))
        shot(page, f"settings-open-{scheme}-390", full=False)
        ctx.close()

    # A very long agent alias fades inside its chip, so the Place control after it stays on screen.
    long_alias = "worker-" + "x" * 99
    long_agent = copy.deepcopy(FULL)
    long_agent["projects"]["projects"][0]["live"] = [dict(alias=long_alias, status="live")]
    long_agent["projects"]["sessions"] = [dict(alias=long_alias, cwd=A, status="live")]
    ctx, page, mode, errors = open_page(browser, url, width=1024, height=900, data=long_agent)
    page.wait_for_timeout(300)
    page.locator("#fd-agent").click()
    page.locator(f".fd-menu [data-pick='{long_alias}']").click()
    page.wait_for_timeout(200)
    place_box = page.locator("#fd-place").bounding_box()
    chip_text = page.locator("#fd-agent .fd-chip-name")
    row("a 106-character agent alias leaves the Place control on screen and fades in its chip", len(long_alias) == 106 and place_box["x"] + place_box["width"] <= 1024 and "is-long" in (chip_text.get_attribute("class") or ""), (place_box, chip_text.get_attribute("class")))
    shot(page, "capture-long-alias-dark-1024", full=False)
    ctx.close()

    # No capture control may start outside the capture box, at any width or text size: the control row wraps instead.
    long_place = "/Users/someone/Code/" + "p" * 100
    huge = copy.deepcopy(FULL)
    huge["projects"]["projects"] = [dict(slug="p" * 100, path=long_place, live=[dict(alias=long_alias, status="live")], open=1, held=0), huge["projects"]["projects"][1]]
    huge["projects"]["sessions"] = [dict(alias=long_alias, cwd=long_place, status="live")]
    for width in (821, 1024):
        for scheme in ("dark", "light"):
            ctx, page, mode, errors = open_page(browser, url, width=width, height=900, size="lg", scheme=scheme, data=huge)
            page.wait_for_timeout(300)
            page.locator("#fd-agent").click()
            page.locator(f".fd-menu [data-pick='{long_alias}']").click()
            page.wait_for_timeout(200)
            stray = page.evaluate(HUGE_CONTROLS)
            row(f"at Large text and {width} a 106-character alias and a 100-character place keep every capture control inside the box ({scheme})", not stray and page.locator("#fd-place").is_visible(), stray)
            if scheme == "dark" or width == 821:
                shot(page, f"capture-long-chips-large-{scheme}-{width}", full=False)
            ctx.close()

    # Show fewer folds a list even while one of its hidden rows is the picked card.
    many = copy.deepcopy(FULL)
    for n in range(8):
        many["cards"]["cards"].append(card(f"w{n}", "task", f"Working card {n}", "claimed", project=A, routedTo="ledger-2a", updated=NOW - 1000 - n * 10))
    ctx, page, mode, errors = open_page(browser, url, data=many)
    page.wait_for_timeout(300)
    agents_rows = page.locator(".fd-group[data-group='agents'] .fd-row")
    toggle = page.locator(".fd-group[data-group='agents'] .fd-morerows")
    toggle.click()
    opened = agents_rows.count()
    agents_rows.nth(6).click()
    toggle.click()
    page.wait_for_timeout(200)
    folded = page.locator(".fd-group[data-group='agents'] .fd-morerows").get_attribute("aria-expanded")
    row("Show fewer folds a list while its seventh row is picked, and the pick moves to a visible row", opened > 6 and folded == "false" and agents_rows.count() == 6 and page.locator(".fd-group[data-group='agents'] .fd-row.is-sel").count() == 1, (opened, folded, agents_rows.count()))
    ctx.close()

    # Mark all read sends every mark to the desk, in sends of at most 500 as the desk takes them.
    flood = copy.deepcopy(FULL)
    for n in range(501):
        c = card(f"bulk{n}", "ask", f"Bulk question {n}", "answered", project=A)
        reply = entry(c["id"], f"mbulk{n}", "reply", "worker-7c", f"Bulk answer {n}", 30)
        flood["cards"]["cards"].append(c)
        flood["waiting"]["replies"].append(dict(card=c, last=reply, thread=[reply]))
    ctx, page, mode, errors = open_page(browser, url, data=flood)
    page.wait_for_timeout(500)
    page.locator(".fd-group[data-group='new'] [data-act='mark-all-read']").click()
    page.wait_for_timeout(600)
    batches = [len(p[1].get("marks", [])) for p in posts_to(mode, "reads")]
    got = {m for p in posts_to(mode, "reads") for m in p[1].get("marks", [])}
    # The marks that reach the desk are exactly the unread answers: the original one and all 501 bulk ones, each once.
    unread = {r1_mark, *(f"card:bulk{n}:mbulk{n}" for n in range(501))}
    row("Mark all read sends exactly the 502 unread answers, once each, in sends of at most 500", got == unread and sum(batches) == len(unread) and max(batches) <= 500, (batches, len(got), sorted(unread - got)[:3], sorted(got - unread)[:3]))
    ctx.close()

    # At Large text the open card's action row keeps every button inside the pane, in every theme and colour mode.
    for width in (390, 1024):
        for look in ("bento", "deck", "strips"):
            for scheme in ("dark", "light"):
                ctx, page, mode, errors = open_page(browser, url, width=width, height=844 if width == 390 else 900, size="lg", scheme=scheme, look=look, phone=width == 390)
                page.locator(".fd-row[data-sel='card:r1']").click()
                page.wait_for_timeout(450)  # let the pane finish sliding in
                over = page.evaluate(OVERFLOW)
                acts = page.evaluate("[...document.querySelectorAll('#fd-detail .fd-pane-acts button')].filter(e => e.offsetParent).map(e => e.textContent.trim() || e.getAttribute('aria-label'))")
                row(f"at Large text the open card keeps every action inside the pane ({look}, {scheme}, {width})", len(acts) >= 2 and not over["detail"] and over["page"] <= 0, (acts, over))
                if look == "bento":
                    shot(page, f"pane-large-{look}-{scheme}-{width}", full=False)
                ctx.close()

    # The top bar is one row at Large text, and with a card open every control in it still takes a click: what does not
    # fit moves under More, and search folds to its icon. Phone layout (820 and under) keeps its own tab strip row,
    # and its open card is a full-screen sheet by design, so there the controls are checked with no card open.
    BAR = """() => { const bar = document.querySelector('.kit-bar').getBoundingClientRect();
      const live = [...document.querySelectorAll('.kit-bar button, .kit-bar input')].filter(e => e.offsetParent && !e.closest('.fd-views'));
      const tops = live.map(e => Math.round(e.getBoundingClientRect().top));
      const blocked = live.filter(e => { const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !(hit && e.contains(hit)); }).map(e => e.id || e.className.slice(0, 20));
      const views = [...document.querySelectorAll('.kit-bar .fd-viewtab')].map(e => Math.round(e.getBoundingClientRect().top));
      return {height: Math.round(bar.height), spread: Math.max(...tops) - Math.min(...tops), blocked, viewSpread: Math.max(...views) - Math.min(...views), page: document.documentElement.scrollWidth - document.documentElement.clientWidth}; }"""
    LOW = """() => [document.getElementById('fd-keys'), document.getElementById('fd-size'), document.getElementById('fd-settings-btn'), document.querySelector('[data-kit-theme]')]
      .map(e => { const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return [e.id || 'theme', !!e.offsetParent, !!(hit && e.contains(hit))]; })"""
    for width in (1024, 821, 820):
        for scheme in ("dark", "light"):
            ctx, page, mode, errors = open_page(browser, url, width=width, height=900, size="lg", scheme=scheme)
            if width > 820:
                page.locator(".fd-row[data-sel='card:r1']").click()
                page.wait_for_timeout(450)
            bar = page.evaluate(BAR)
            shot(page, f"bar-large-{scheme}-{width}", full=False)
            ok = bar["spread"] <= 4 and bar["page"] <= 0 and not bar["blocked"] and (bar["height"] <= 70 or width <= 820)
            low = None
            if width > 820 and page.locator("#fd-bar-more").is_visible():
                page.locator("#fd-bar-more").click()
                page.wait_for_timeout(100)
                shot(page, f"bar-more-open-large-{scheme}-{width}", full=False)
                low = page.evaluate(LOW)
                page.locator("#fd-settings-btn").click()
                page.wait_for_timeout(250)
                ok = ok and all(seen and clear for _, seen, clear in low) and page.locator(".fd-settings[role=dialog]").is_visible() and page.locator("#fd-bar-more").get_attribute("aria-expanded") == "false"
            ok = ok and (low is not None or width <= 820)
            row(f"at Large text the top bar is one row and every control in it takes a click ({width}, {scheme})", ok, (bar, low))
            ctx.close()

    # The reading pane: newest answer first, rare tools under More, earlier messages folded.
    ctx, page, mode, errors = open_page(browser, url, data=RICH_FULL)
    page.wait_for_selector("#fd-detail .fd-md table")
    gap = page.evaluate("(() => { const p = document.querySelector('#fd-detail').getBoundingClientRect(); const b = document.querySelector('#fd-detail .fd-newest .fd-back-body'); const r = document.createRange(); r.selectNodeContents(b); return Math.round(r.getClientRects()[0].top - p.top); })()")
    row("the open card's newest answer starts within 150px of the pane's top", 0 < gap <= 150, gap)
    tools = page.locator("#fd-detail .fd-detail-tools button").count()
    page.locator("#fd-detail .fd-morebtn").click()
    items = page.locator(".fd-more-menu [role=menuitem]").all_inner_texts()
    row("Move, Copy and a gcc proposal sit under one More menu, named in words", tools == 1 and [i.strip() for i in items] == ["Move to another place", "Copy to another place", "Draft a gcc proposal"], (tools, items))
    page.wait_for_timeout(400)
    shot(page, "pane-more-open-dark-1440", full=False)
    page.keyboard.press("Escape")
    early = page.locator("#fd-detail .fd-earlier-item")
    folded = early.count() == 1 and early.first.locator(".fd-earlier-text").count() == 1 and early.first.locator(".fd-md").count() == 0
    early.first.locator(".fd-earlier-head").click()
    row("earlier messages fold to a preview under the newest answer and open on a press", folded and early.first.locator(".fd-md").count() == 1, early.count())
    page.locator(".fd-row[data-sel='card:f3']").hover()
    page.wait_for_timeout(700)
    row("the hover card never opens while a card is open", page.locator(".fd-hover").is_hidden())
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.keyboard.press("j")
    focused = page.evaluate("document.activeElement.dataset.sel || ''")
    sel = page.evaluate(picked)
    ringed = page.evaluate("document.querySelectorAll('#fd-view .fd-row.is-sel, #fd-view .fd-row:focus').length")
    row("keyboard focus follows the selection, so one row is ringed", focused == sel and ringed == 1, (focused, sel, ringed))
    ctx.close()

    # Keep unread, and the press for a receipt that was not the answer.
    ctx, page, mode, errors = open_page(browser, url)
    page.wait_for_timeout(300)
    gap = page.evaluate("(() => { const p = document.querySelector('#fd-detail').getBoundingClientRect(); const b = document.querySelector('#fd-detail .fd-newest .fd-back-body'); const r = document.createRange(); r.selectNodeContents(b); return Math.round(r.getClientRects()[0].top - p.top); })()")
    row("on the usual desk too, the newest answer starts within 150px of the pane's top", 0 < gap <= 150, gap)
    page.locator("#fd-detail [data-act='keep-unread']").click()
    page.wait_for_timeout(200)
    row("Keep unread moves on and leaves the answer new", r1_mark not in marks_sent(mode) and page.locator(".fd-row[data-sel='card:r1'] .fd-unseen").count() == 1 and page.evaluate(picked) != "card:r1", (marks_sent(mode), page.evaluate(picked)))
    page.locator(".fd-row[data-sel='card:r1']").click()
    mode["conflict"] = "not-answer"
    page.locator("#fd-detail [data-act='not-answer']").click()
    page.wait_for_timeout(300)
    told = posts_to(mode, "cards/r1/not-answer")
    said = page.locator("#fd-sent").inner_text()
    row("Not an answer yet names the reply that was read, and a newer reply is said plainly", told[-1:] == [("cards/r1/not-answer", {"msgId": "m9"})] and "newer answer" in said, (told, said))
    mode["conflict"] = None
    page.wait_for_timeout(500)
    page.locator("#fd-detail [data-act='not-answer']").click()
    page.wait_for_timeout(300)
    said = page.locator("#fd-sent").inner_text()
    left = page.locator(".fd-group[data-group='new'] .fd-row[data-sel='card:r1']").count() == 0
    # It leaves New answers by going back out: it sits with its agent as a claimed card, and is neither closed nor gone.
    back = page.locator(".fd-group[data-group='agents'] .fd-row[data-sel='card:r1']")
    state_now = next((c["state"] for c in mode["data"]["cards"]["cards"] if c["id"] == "r1"), None)
    row("Not an answer yet puts the card back with its agent, and it leaves New answers", len(posts_to(mode, "cards/r1/not-answer")) == 2 and "back with worker-7c" in said and left and state_now == "claimed" and back.count() == 1 and "worker-7c" in back.inner_text() and page.locator(".fd-group[data-group='done'] .fd-row[data-sel='card:r1']").count() == 0 and not [q for q in mode["posts"] if q[0].endswith("/close")], (said, left, state_now, back.all_inner_texts()))
    shot(page, "not-answer-dark-1440", full=False)
    ctx.close()

    # Stalled and held cards say so, and held ones have a way out.
    stale = copy.deepcopy(FULL)
    next(c for c in stale["cards"]["cards"] if c["id"] == "f2")["updated"] = NOW - 6 * 86400
    ctx, page, mode, errors = open_page(browser, url, data=stale)
    r = page.locator(".fd-row[data-sel='card:f2']")
    row("a card with no answer for days says so in amber in its row", "No answer for 6 days" in r.inner_text() and "is-warn" in (r.get_attribute("class") or ""), r.inner_text())
    shot(page, "stalled-held-dark-1440", full=True)
    r.click()
    row("the open card says how long it has gone unanswered", "No answer for 6 days" in page.locator("#fd-detail").inner_text())
    held = page.locator(".fd-group[data-group='held']")
    places = held.locator(".fd-heldplace").evaluate_all("els => els.map(e => e.dataset.held)")
    row("held cards are grouped by place, and a place with no agent says so", places == [A, B] and "No agent running" in held.locator(f"[data-held='{B}']").inner_text() and "No agent running" not in held.locator(f"[data-held='{A}']").inner_text(), places)
    held.locator(f"[data-held='{B}'] [data-act='held-move']").click()
    page.locator(f".fd-picker [data-pick='{A}']").click()
    page.wait_for_timeout(300)
    row("Send to another place moves a held place's cards together", posts_to(mode, "cards/f4/move") == [("cards/f4/move", {"project": A, "version": version_of(stale, "f4")})], mode["posts"][-2:])
    ctx.close()

    # An open held card that was never sent keeps its editor, exactly as on main: kind, words, Place chip, Save, Discard,
    # and no second way to send it elsewhere, so edits and place are saved together; one an agent already tried has no
    # editor. Y1, Z1.
    ctx, page, mode, errors = open_page(browser, url)
    for cid in ("f4", "u1"):
        page.locator(f".fd-row[data-sel='card:{cid}']").click()
        page.wait_for_timeout(200)
        det = page.locator("#fd-detail")
        row(f"an open unsent card ({cid}) has its editor: kind, words, place, Save and Discard", det.locator(".fd-edit").count() == 1 and det.locator(".fd-kind").count() >= 4 and det.get_by_role("button", name="Save").count() == 1 and det.get_by_role("button", name="Discard").count() == 1, det.inner_text())
    page.locator(".fd-row[data-sel='card:f4']").click()
    page.wait_for_timeout(200)
    det = page.locator("#fd-detail")
    side = det.locator(".fd-actions").evaluate("el => [...el.querySelectorAll('button')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())")
    row("an open held unsent card's editor has Save and Discard and no Send to another place and no Send (Z1)", det.locator("[data-act='send-elsewhere']").count() == 0 and not any("another place" in w for w in side) and any(w.startswith("Save") for w in side) and any(w.startswith("Discard") for w in side) and not any(w == "Send" or w.startswith("Send ⌘") for w in side), side)
    shot(page, "held-editor-dark-1440", full=False)
    area = det.locator(".fd-edit")
    area.fill("The staging database moves on Saturday.")
    det.get_by_role("button", name="Save").click()
    page.wait_for_timeout(300)
    row("saving an open held card's edit sends the new words to the desk", posts_to(mode, "cards/f4/edit") == [("cards/f4/edit", {"text": "The staging database moves on Saturday."})], mode["posts"][-2:])
    # Edit the words, then change the place with the editor's Place chip: the desk gets the new words and the new place
    # in one edit, and no move is sent (the old Send to another place sent the saved words and dropped these).
    for cid, words in (("f4", "The staging database moves on Saturday."), ("u1", "Idea: a monthly digest of what every project shipped.")):
        page.locator(f".fd-row[data-sel='card:{cid}']").click()
        page.wait_for_timeout(200)
        det = page.locator("#fd-detail")
        det.locator(".fd-edit").fill(words)
        det.locator(".fd-place-btn").click()
        page.wait_for_timeout(200)
        page.locator(f".fd-picker [data-pick='{A}']").click()
        page.wait_for_timeout(300)
        edits = posts_to(mode, f"cards/{cid}/edit")
        row(f"an open held card ({cid}) edited then given a new place through the Place chip sends the new words and the new place together, and no move (Z1)",
            edits[-1:] == [(f"cards/{cid}/edit", {"project": A, "session": None, "text": words})] and not posts_to(mode, f"cards/{cid}/move"), (edits[-1:], mode["posts"][-2:]))
    page.locator(".fd-row[data-sel='card:f5']").click()
    page.wait_for_timeout(200)
    row("a held card an agent already tried has no editor", page.locator("#fd-detail .fd-edit").count() == 0 and page.locator("#fd-detail [data-act='send-elsewhere']").count() == 1)
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url, scheme="light")
    page.locator(".fd-row[data-sel='card:f4']").click()
    page.wait_for_timeout(300)
    shot(page, "held-editor-light-1440", full=False)
    ctx.close()

    # Send to another place moves only what is still held in that place when the pick is made, each card on the version
    # the owner saw when the picker opened. An agent can take a card, or the card can change, while the picker is open. Y2.
    two_held = copy.deepcopy(FULL)
    two_held["cards"]["cards"].append(card("f7", "note", "The staging database backup runs at night.", "held", reason="no-live-session", project=B, routedTo=None, attempts=0))
    took = lambda d, cid: [{**c, "state": "claimed", "reason": None, "routedTo": "ledger-2a"} if c["id"] == cid else c for c in d["cards"]["cards"]]
    # The toast names each skipped card by its number, with its own reason beside it.
    ref = lambda d, cid: "FD-%d" % next(c for c in d["cards"]["cards"] if c["id"] == cid)["ref"]

    def picked(d, pane=None):
        """Open the picker over d (a held place's button, or the pane's), return the page and mode, ready to pick A."""
        c, pg, md, errs = open_page(browser, url, data=d)
        pg.wait_for_timeout(300)
        if pane:
            pg.locator(f".fd-row[data-sel='card:{pane}']").click()
            pg.wait_for_timeout(200)
            pg.locator("#fd-detail [data-act='send-elsewhere']").click()
        else:
            pg.locator(f".fd-group[data-group='held'] [data-held='{B}'] [data-act='held-move']").click()
        pg.wait_for_timeout(200)
        return c, pg, md

    def poll(pg, md, d):
        md["data"] = d
        pg.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        pg.wait_for_timeout(400)

    def pick_a(pg):
        pg.locator(f".fd-picker [data-pick='{A}']").click()
        pg.wait_for_timeout(400)

    # An agent takes one of two held cards while the picker is open: only the other moves, with its version.
    ctx, page, mode = picked(two_held)
    gone = copy.deepcopy(two_held)
    gone["cards"]["cards"] = took(gone, "f4")
    poll(page, mode, gone)
    pick_a(page)
    said = page.locator("#fd-sent").inner_text()
    row("Send to another place leaves a card an agent took while the picker was open, and moves the rest on their drawn versions",
        posts_to(mode, "cards/f4/move") == [] and posts_to(mode, "cards/f7/move") == [("cards/f7/move", {"project": A, "version": version_of(two_held, "f7")})] and "Moved 1 card to alpha." in said and f"Left 1 card where it is: {ref(two_held, 'f4')} (an agent took it)." in said, (mode["posts"][-3:], said))
    shot(page, "held-move-partial-dark-1440", full=False)
    ctx.close()

    # Every card taken: nothing moves, and the toast says so instead of claiming a move.
    ctx, page, mode = picked(two_held)
    all_gone = copy.deepcopy(two_held)
    all_gone["cards"]["cards"] = took({**all_gone, "cards": dict(cards=took(all_gone, "f4"))}, "f7")
    poll(page, mode, all_gone)
    pick_a(page)
    said = page.locator("#fd-sent").inner_text()
    row("when every card in the place was taken nothing moves and the toast says none moved", not [q for q in mode["posts"] if q[0].endswith("/move")] and "Moved" not in said and f"Left 2 cards where they are: {ref(two_held, 'f4')} (an agent took it) and {ref(two_held, 'f7')} (an agent took it)." in said, (mode["posts"][-2:], said))
    ctx.close()

    # The card changed on the desk before the page read it again: the desk refuses on the drawn version, and the toast counts it.
    ctx, page, mode = picked(two_held)
    ahead = copy.deepcopy(two_held)
    next(c for c in ahead["cards"]["cards"] if c["id"] == "f7")["text"] = "The staging database backup runs in the morning."
    mode["desk"] = ahead
    pick_a(page)
    said = page.locator("#fd-sent").inner_text()
    row("a held card that changed on the desk while the picker was open is refused on its drawn version and counted as left",
        [q[0] for q in mode["posts"] if q[0].endswith("/move")] == ["cards/f4/move", "cards/f7/move"] and "Moved 1 card to alpha." in said and f"Left 1 card where it is: {ref(two_held, 'f7')} (it changed)." in said, (mode["posts"][-3:], said))
    ctx.close()

    # The open card's own Send to another place has the same guard. An open held card an agent already tried (f8) has no
    # editor, so this is its only way out.
    tried = copy.deepcopy(FULL)
    tried["cards"]["cards"].append(card("f8", "steer", "Hold the deploy until Monday.", "held", reason="session-gone", project=B, session="worker-7c", routedTo=None))
    tried_gone = copy.deepcopy(tried)
    tried_gone["cards"]["cards"] = took(tried_gone, "f8")
    ctx, page, mode = picked(tried, pane="f8")
    poll(page, mode, tried_gone)
    pick_a(page)
    said = page.locator("#fd-sent").inner_text()
    row("an open held card an agent took while its picker was open is not moved", not [q for q in mode["posts"] if q[0].endswith("/move")] and "Moved" not in said and f"Left 1 card where it is: {ref(tried, 'f8')} (an agent took it)." in said, (mode["posts"][-2:], said))
    ctx.close()
    ctx, page, mode = picked(tried, pane="f8")
    pick_a(page)
    row("an open held card that is still held moves on its drawn version", posts_to(mode, "cards/f8/move") == [("cards/f8/move", {"project": A, "version": version_of(tried, "f8")})] and "Moved 1 card to alpha." in page.locator("#fd-sent").inner_text(), mode["posts"][-2:])
    ctx.close()

    # Z2: the move names a version only when every read the page holds agrees on it, as close does. A place dispatched
    # the card after the list loaded, then the card was opened before the next list read: the thread read is newer
    # than the list entry that still says held. Neither the card's own button nor the place's moves it, and the card is
    # read again.
    THREADS["f8"] = [entry("f8", "mf8", "sent", "user", "Hold the deploy until Monday.", 300)]
    try:
        for how in ("its own button", "the place's button"):
            ctx, page, mode, errors = open_page(browser, url, data=tried)
            page.wait_for_timeout(300)
            mode["desk"] = tried_gone
            page.locator(".fd-row[data-sel='card:f8']").click()
            page.wait_for_timeout(300)
            if how == "its own button":
                page.locator("#fd-detail [data-act='send-elsewhere']").click()
            else:
                page.locator(f".fd-group[data-group='held'] [data-held='{B}'] [data-act='held-move']").click()
            page.wait_for_timeout(200)
            pick_a(page)
            said = page.locator("#fd-sent").inner_text()
            row(f"a held card whose thread read is newer than its list entry is not moved from {how}, and the toast says it changed (Z2)",
                not posts_to(mode, "cards/f8/move") and ("Moved" not in said) == (how == "its own button") and f"Left 1 card where it is: {ref(tried, 'f8')} (it changed)." in said, (mode["posts"][-2:], said))
            ctx.close()
    finally:
        THREADS.pop("f8", None)

    # Z3: the desk refuses a move while the card is going out (409 sending); the page counts it as left, with that
    # reason, and moves the rest.
    ctx, page, mode = picked(tried, pane="f8")
    mode["sending"] = {"f8"}
    pick_a(page)
    said = page.locator("#fd-sent").inner_text()
    row("an open held card whose first send is going out is left, the toast says so, and nothing is reported moved (Z3)",
        len(posts_to(mode, "cards/f8/move")) == 1 and "Moved" not in said and f"Left 1 card where it is: {ref(tried, 'f8')} (it is still going out)." in said, (mode["posts"][-2:], said))
    ctx.close()
    ctx, page, mode = picked(two_held)
    mode["sending"] = {"f4"}
    pick_a(page)
    said = page.locator("#fd-sent").inner_text()
    row("in a held place's move one card going out is left and the other still moves (Z3)",
        [q[0] for q in mode["posts"] if q[0].endswith("/move")] == ["cards/f4/move", "cards/f7/move"] and "Moved 1 card to alpha." in said and f"Left 1 card where it is: {ref(two_held, 'f4')} (it is still going out)." in said, (mode["posts"][-3:], said))
    ctx.close()

    # Z4: every skipped card is given its own reason: an agent took it, it was refiled to another place (still held,
    # so no agent took it), or it is still going out. f4 is taken, f7 refiled, f9 going out, f10 moves.
    four = copy.deepcopy(two_held)
    four["cards"]["cards"].append(card("f9", "note", "The staging queue drains at six.", "held", reason="no-live-session", project=B, routedTo=None, attempts=0))
    four["cards"]["cards"].append(card("f10", "note", "The staging cache is warm.", "held", reason="no-live-session", project=B, routedTo=None, attempts=0))
    # f11 expires on the desk: the open lists drop it, and only a read of the card says what became of it.
    four["cards"]["cards"].append(card("f11", "note", "The staging certificate renews on Friday.", "held", reason="no-live-session", project=B, routedTo=None, attempts=0, expires=NOW + 60))
    after = copy.deepcopy(four)
    after["cards"]["cards"] = [{**c, "project": GAMMA} if c["id"] == "f7" else c for c in took(after, "f4") if c["id"] != "f11"]
    desk_after = copy.deepcopy(after)
    desk_after["cards"]["cards"].append({**next(c for c in four["cards"]["cards"] if c["id"] == "f11"), "state": "expired", "reason": None})
    refiled = copy.deepcopy(two_held)
    refiled["cards"]["cards"] = [{**c, "project": GAMMA} if c["id"] == "f7" else c for c in refiled["cards"]["cards"]]
    ctx, page, mode = picked(two_held)
    poll(page, mode, refiled)
    pick_a(page)
    said = page.locator("#fd-sent").inner_text()
    row("a held card refiled to another place while the picker was open is left, and the toast says it moved, not that an agent took it (Z4)",
        posts_to(mode, "cards/f7/move") == [] and f"Left 1 card where it is: {ref(two_held, 'f7')} (it moved to another place)." in said and "an agent took it" not in said and "Moved 1 card to alpha." in said, (mode["posts"][-2:], said))
    ctx.close()
    # A card that expires after the page's last poll still draws as held; the desk refuses its move as changed, and the
    # follow-up read of the card is what says it expired.
    lapsed = copy.deepcopy(two_held)
    lapsed["cards"]["cards"] = [{**c, "state": "expired", "reason": None} if c["id"] == "f7" else c for c in lapsed["cards"]["cards"]]
    ctx, page, mode = picked(two_held)
    mode["desk"] = lapsed
    pick_a(page)
    said = page.locator("#fd-sent").inner_text()
    row("a held card that expired after the last poll is left, and the toast says it expired, not that it changed (Z4)",
        f"Left 1 card where it is: {ref(two_held, 'f7')} (it expired)." in said and "it changed" not in said and "Moved 1 card to alpha." in said, (mode["posts"][-3:], said))
    ctx.close()
    # The desk is upgraded after the first card moves: the toast counts the one moved and the one not, then asks for Reload.
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, data=two_held, scheme=scheme)
        page.wait_for_timeout(300)
        page.locator(f".fd-group[data-group='held'] [data-held='{B}'] [data-act='held-move']").click()
        page.wait_for_timeout(200)
        mode["upgrade_after"] = 1
        pick_a(page)
        said = page.locator("#fd-sent").inner_text()
        row(f"a group move whose second card meets an upgraded desk says how many moved and how many did not, with Reload ({scheme})",
            mode.get("refused_build") == ["cards/f7/move"] and posts_to(mode, "cards/f4/move") and said.split("\n")[0] == "Moved 1 card to alpha. 1 card not moved. Reload to try again." and page.locator("#fd-sent [data-act='reload']").count() == 1, (mode.get("refused_build"), said))
        shot(page, f"held-move-reload-{scheme}-1440", full=False)
        ctx.close()
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, data=four, scheme=scheme)
        page.wait_for_timeout(300)
        page.locator(f".fd-group[data-group='held'] [data-held='{B}'] [data-act='held-move']").click()
        page.wait_for_timeout(200)
        mode["sending"] = {"f9"}
        mode["desk"] = desk_after
        poll(page, mode, after)
        pick_a(page)
        said = page.locator("#fd-sent").inner_text()
        if scheme == "dark":
            fates = [f"{ref(four, 'f4')} (an agent took it)", f"{ref(four, 'f7')} (it moved to another place)", f"{ref(four, 'f9')} (it is still going out)", f"{ref(four, 'f11')} (it expired)"]
            row("a held place's move with five fates names each skipped card with its own reason, an expired card as expired, and moves the fifth (Z4)",
                "Moved 1 card to alpha." in said and "Left 4 cards where they are:" in said and all(f in said for f in fates) and said.count("(") == 4 and posts_to(mode, "cards/f10/move") == [("cards/f10/move", {"project": A, "version": version_of(after, "f10")})] and not posts_to(mode, "cards/f4/move") and not posts_to(mode, "cards/f7/move") and not posts_to(mode, "cards/f11/move"), (mode["posts"][-3:], said))
        shot(page, f"held-move-mixed-{scheme}-1440", full=False)
        ctx.close()

    # The held-group move toast after one card was taken, in the light theme.
    ctx, page, mode, errors = open_page(browser, url, data=two_held, scheme="light")
    page.wait_for_timeout(300)
    page.locator(f".fd-group[data-group='held'] [data-held='{B}'] [data-act='held-move']").click()
    page.wait_for_timeout(200)
    mode["data"] = gone
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(400)
    pick_a(page)
    shot(page, "held-move-partial-light-1440", full=False)
    ctx.close()

    # The rail lists places in use, busiest first, with quiet ones folded and one live dot each.
    C = "/Users/someone/Code/gamma"
    quiet = copy.deepcopy(FULL)
    quiet["projects"]["projects"].append(dict(slug="gamma", path=C, live=[], open=0, held=0))
    ctx, page, mode, errors = open_page(browser, url, data=quiet)
    order = page.locator(".fd-placecard").evaluate_all("els => els.map(e => e.dataset.place)")
    fold = page.locator(".fd-quietplaces")
    row("the rail lists busy places first and folds quiet ones under one line", order == ["all", A, B, "unsorted"] and fold.count() == 1 and fold.inner_text().strip() == "1 quiet place", (order, fold.all_inner_texts()))
    if fold.count():
        fold.click()
    row("the quiet places open on a press", page.locator(f".fd-placecard[data-place='{C}']").count() == 1)
    dot = page.locator(f".fd-placecard[data-place='{A}'] .fd-livedot")
    row("a place where an agent is live has one dot, naming who in its tooltip", dot.count() == 1 and "worker-7c" in (dot.get_attribute("data-tip") or "") and page.locator(f".fd-placecard[data-place='{B}'] .fd-livedot").count() == 0)

    # The one-line capture: lane, agent and kind for the next card, and the Use chip.
    page.locator("#fd-lane").click()
    lanes = page.locator(".fd-menu [role=menuitemradio]").evaluate_all("els => els.map(e => e.dataset.pick)")
    shot(page, "capture-lane-menu-dark-1440", full=False)
    page.locator(".fd-menu [data-pick='fable']").click()
    page.locator("#fd-agent").click()
    agents = page.locator(".fd-menu [role=menuitemradio]").evaluate_all("els => els.map(e => e.dataset.pick)")
    page.locator(".fd-menu [data-pick='worker-7c']").click()
    page.locator(".fd-kind[aria-label='Side task']").click()
    page.locator("#fd-text").fill("Look at the flaky test on the side")
    page.keyboard.press("Meta+Enter")
    page.wait_for_function("document.getElementById('fd-sent').textContent !== ''")
    sent = posts_to(mode, "cards")[-1][1]
    row("the capture box sets the lane, agent and kind of the next card", lanes == ["opus", "fable", "sonnet"] and agents == ["any", "worker-7c"] and sent.get("verb") == "side" and sent.get("lane") == "fable" and sent.get("session") == "worker-7c" and sent.get("project") == A, (lanes, agents, sent))
    page.locator(f".fd-placecard[data-place='{B}']").click()
    use = page.locator("#fd-use")
    offered = use.count() == 1 and "Use billing-service" in use.inner_text() and page.locator("#fd-place-name").inner_text() == "alpha"
    shot(page, "capture-use-chip-dark-1440", full=False)
    if use.count():
        use.click()
    row("looking at another place offers a one-press Use chip, and only that press moves the box", offered and page.locator("#fd-place-name").inner_text() == "billing-service" and page.locator("#fd-use").count() == 0, offered)
    row("no script errors in the redesign rows", not errors, errors)
    ctx.close()

    # Settings: one window for every setting, searched across tabs, closed by Esc in two steps.
    ctx, page, mode, errors = open_page(browser, url)
    page.locator("#fd-settings-btn").click()
    dlg = page.locator(".fd-settings[role=dialog]")
    tabs = dlg.locator("[role=tab]").all_inner_texts()
    row("the settings window opens from the bar with Appearance first and the search ready", dlg.is_visible() and tabs[0].strip().startswith("Appearance") and page.evaluate("document.activeElement.id") == "fd-settings-find", tabs)
    page.wait_for_timeout(300)  # let the window finish fading in
    shot(page, "settings-appearance-dark-1440", full=False)
    page.keyboard.type("place")
    page.wait_for_timeout(100)
    found = dlg.locator("[data-setting]").evaluate_all("els => els.map(e => e.dataset.setting)")
    counts = [c.strip() for c in dlg.locator("[role=tab] .fd-count").all_inner_texts()]
    row("the settings search looks across every tab, counts the matches in each and marks the words", found == ["look", "quiet", "manage", "widths", "keys"] and counts == ["1", "0", "3", "0", "1"] and dlg.locator("mark").count() > 0, (found, counts))
    shot(page, "settings-search-dark-1440", full=False)
    page.keyboard.press("Escape")
    cleared = dlg.count() == 1 and page.locator("#fd-settings-find").evaluate("e => e.value") == ""
    page.keyboard.press("Escape")
    row("Esc clears the settings search first, then closes the window", cleared and page.locator(".fd-settings").count() == 0, cleared)
    page.evaluate("document.activeElement.blur()")
    page.keyboard.press("s")
    dlg.locator("[role=tab][data-tab='appearance']").focus()
    page.keyboard.press("]")
    row("s opens settings when no draft is open, and ] steps to the next tab", page.locator(".fd-settings").count() == 1 and dlg.locator("[role=tab][aria-selected='true']").get_attribute("data-tab") == "cards")
    dlg.locator("[role=tab][data-tab='appearance']").click()
    dlg.locator("[data-look-pick='deck']").click()
    applied = page.evaluate("document.documentElement.dataset.look")
    page.keyboard.press("Escape")
    page.reload()
    page.wait_for_selector(".fd-row")
    row("picking a theme applies it at once, and the choice survives a reload", applied == "deck" and page.evaluate("document.documentElement.dataset.look") == "deck", applied)
    page.locator("#fd-settings-btn").click()
    dlg.locator("[data-setting='mode'] [data-pick='light']").click()
    lit = page.evaluate("document.documentElement.dataset.theme")
    dlg.locator("[role=tab][data-tab='cards']").click()
    dlg.locator("[data-setting='lane'] [data-pick='sonnet']").click()
    page.keyboard.press("Escape")
    page.reload()
    page.wait_for_selector(".fd-row")
    kept = page.evaluate("document.documentElement.dataset.theme")
    page.locator("#fd-lane").click()
    ticked = page.locator(".fd-menu [role=menuitemradio][aria-checked='true']").evaluate_all("els => els.map(e => e.dataset.pick)")
    page.keyboard.press("Escape")
    row("colour mode from settings applies at once and survives a reload", lit == "light" and kept == "light", (lit, kept))
    row("the default lane from settings is the capture box's lane after a reload", ticked == ["sonnet"], ticked)
    row("no script errors in settings", not errors, errors)
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url, scheme="light")
    page.locator("#fd-settings-btn").click()
    row("text contrast holds in the settings window (light)", not (bad := page.evaluate(CONTRAST)), bad)
    page.wait_for_timeout(300)  # let the window finish fading in
    shot(page, "settings-appearance-light-1440", full=False)
    ctx.close()



def edge_notes(url, browser):
    """Where the redesign kept breaking: what a read mark may name, what Close all may close, keys under an open menu, and fit at Large text."""
    marks_sent = lambda mode: [m for p in posts_to(mode, "reads") for m in p[1].get("marks", [])]
    closes = lambda mode: sorted(q[0] for q in mode["posts"] if q[0].endswith("/close"))
    picked = "document.querySelector('.fd-row.is-sel')?.dataset.sel"
    group_of = lambda page, key: page.evaluate(f"document.querySelector(\"#fd-view [data-sel='{key}']\")?.closest('[data-group]')?.dataset.group || ''")
    close_btn = lambda page: page.locator(".fd-group[data-group='read'] [data-act='close-all']")
    mark_all = lambda page: page.locator(".fd-group[data-group='new'] [data-act='mark-all-read']")

    def poll(page):
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_timeout(400)

    bill = card("b1", "ask", "Does the invoice job retry on a timeout?", "answered", project=B)
    bill_thread = [entry("b1", "mb1", "sent", "user", bill["text"], 320), entry("b1", "mb2", "reply", "ledger-2a", "Yes, three times with a growing wait.", 280)]
    THREADS["b1"] = bill_thread
    two = copy.deepcopy(FULL)
    two["waiting"]["replies"].append(dict(card=bill, last=bill_thread[1], thread=bill_thread))
    two["cards"]["cards"].append(bill)
    # The cards say r1 is answered, but the waiting list has no reply for it yet.
    lag = copy.deepcopy(two)
    lag["waiting"]["replies"] = [r for r in lag["waiting"]["replies"] if r["card"]["id"] != "r1"]

    # A read mark always names a real reply id. Three ways one without an id could arrive: Mark all read, the desk, and this browser's queue.
    ctx, page, mode, errors = open_page(browser, url, data=lag)
    mark_all(page).click()
    page.wait_for_timeout(200)
    sent, r1_group = marks_sent(mode), group_of(page, "card:r1")
    label = close_btn(page).inner_text() if close_btn(page).count() else ""
    if close_btn(page).count():
        close_btn(page).click()
        page.wait_for_timeout(150)
        close_btn(page).click()
        page.wait_for_timeout(300)
    row("Mark all read skips an answer whose reply has not arrived: it stays new, and Close all closes only the read one", sent == ["card:b1:mb2"] and r1_group == "new" and label == "Close all 1" and closes(mode) == ["cards/b1/close"], (sent, r1_group, label, closes(mode)))
    ctx.close()
    told = copy.deepcopy(lag)
    told["waiting"]["reads"] = ["card:r1:"]
    ctx, page, mode, errors = open_page(browser, url, data=told)
    page.wait_for_timeout(200)
    row("a read mark from the desk that names no reply leaves the answer new and out of Close all", group_of(page, "card:r1") == "new" and close_btn(page).count() == 0, (group_of(page, "card:r1"), close_btn(page).all_inner_texts()))
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url, data=lag, init="try{localStorage.setItem('fd-read:card:r1:','1')}catch(e){}")
    page.wait_for_timeout(400)
    queued = page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('fd-read:'))")
    row("a queued read with no reply id is dropped, never sent, and the answer stays new", "card:r1:" not in marks_sent(mode) and not queued and group_of(page, "card:r1") == "new", (marks_sent(mode), queued, group_of(page, "card:r1")))
    ctx.close()

    # Close all closes exactly the (card, reply) pairs it was armed on. Any change to that list disarms it.
    ctx, page, mode, errors = open_page(browser, url)
    mark_all(page).click()
    page.wait_for_timeout(200)
    close_btn(page).click()
    page.wait_for_timeout(100)
    armed = close_btn(page).inner_text()
    newer = copy.deepcopy(FULL)
    newer["waiting"]["replies"][0]["last"] = entry("r1", "m10", "reply", "worker-7c", "A newer answer, read on the phone.", 10)
    newer["waiting"]["reads"] = ["card:r1:m10"]
    mode["data"] = newer
    poll(page)
    after = close_btn(page).inner_text()
    close_btn(page).click()
    page.wait_for_timeout(300)
    row("Close all disarms when a newer reply, read on another screen, replaces the one it was armed on", "Confirm closing 1" in armed and after == "Close all 1" and not closes(mode), (armed, after, closes(mode)))
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url, data=two)
    mark_all(page).click()
    page.wait_for_timeout(200)
    close_btn(page).click()
    page.wait_for_timeout(100)
    armed = close_btn(page).inner_text()
    moved = copy.deepcopy(two)
    moved["waiting"]["replies"][1]["last"] = entry("b1", "mb3", "reply", "ledger-2a", "Correction: four times.", 10)
    moved["waiting"]["reads"] = ["card:b1:mb3"]
    mode["data"] = moved
    poll(page)
    after = close_btn(page).inner_text()
    close_btn(page).click()
    page.wait_for_timeout(300)
    none_yet = closes(mode)
    close_btn(page).click()
    page.wait_for_timeout(300)
    row("with two read cards, a newer reply on one disarms Close all; two fresh presses close both", "Confirm closing 2" in armed and after == "Close all 2" and not none_yet and closes(mode) == ["cards/b1/close", "cards/r1/close"], (armed, after, none_yet, closes(mode)))
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url)
    mark_all(page).click()
    page.wait_for_timeout(200)
    close_btn(page).click()
    page.wait_for_timeout(100)
    poll(page)
    still = close_btn(page).inner_text()
    close_btn(page).click()
    page.wait_for_timeout(300)
    row("a poll that changes nothing keeps Close all armed, and the press closes exactly the armed card", "Confirm closing 1" in still and closes(mode) == ["cards/r1/close"], (still, closes(mode)))
    ctx.close()

    # Every close from an answer names the reply the owner was shown. A correction that landed on the desk after the pane
    # drew the answer is refused: the card stays open, the pane shows the correction, and the next Done closes it.
    close_bodies = lambda mode, cid: [q[1] for q in mode["posts"] if q[0] == f"cards/{cid}/close"]
    # Read without waiting: a card that closed by mistake leaves no pane, and the row says so instead of stopping the check.
    text_of = lambda page, sel: page.locator(sel).first.inner_text() if page.locator(sel).count() else ""
    toast = lambda page: text_of(page, "#fd-sent")
    press_if = lambda loc: loc.first.click(timeout=3000) if loc.count() else None
    saved = THREADS["r1"]
    fix = entry("r1", "m10", "reply", "worker-7c", "Correction: it moved to 4000 this morning.", 5)
    corrected = copy.deepcopy(FULL)
    corrected["waiting"]["replies"][0]["last"] = fix
    # The version each close must name: the card as first drawn, then as the refusal showed it.
    v_old = version_of(FULL, "r1")
    triggers = {
        "the pane's Done": (lambda page: press_if(page.locator("#fd-detail [data-act='done']")), "dark"),
        "e": (lambda page: (page.evaluate("document.activeElement.blur()"), page.keyboard.press("e")), "light"),
    }
    for how, (press, scheme) in triggers.items():
        ctx, page, mode, errors = open_page(browser, url, scheme=scheme)
        page.wait_for_timeout(300)
        THREADS["r1"] = [*saved, fix]
        try:
            mode["desk"] = corrected
            press(page)
            page.wait_for_timeout(500)
            first = close_bodies(mode, "r1")
            kept, said, pane = page.evaluate(picked), toast(page), text_of(page, "#fd-detail .fd-newest")
            shot(page, f"done-newer-reply-toast-open-card-{scheme}-1440", full=False)
            press(page)
            page.wait_for_timeout(500)
            both = close_bodies(mode, "r1")
        finally:
            THREADS["r1"] = saved
        row(f"{how} on an answer whose correction landed after the pane drew it is refused: the card stays open showing the correction, and the next press closes it",
            first == [dict(version=v_old)] and kept == "card:r1" and "newer reply" in said and "Correction" in pane and both == [dict(version=v_old), dict(version=version_with(corrected, "r1", [*saved, fix]))], (first, kept, said, pane[:60], both))
        ctx.close()
    # The same with a progress note after the correction: the refusal puts the correction in the lead, not the note,
    # and the next press names it.
    noted = [*saved, fix, entry("r1", "m11", "progress", "worker-7c", "Checking staging as well.", 2)]
    got = {}
    for how, (press, scheme) in triggers.items():
        ctx, page, mode, errors = open_page(browser, url, scheme=scheme)
        page.wait_for_timeout(300)
        THREADS["r1"] = noted
        try:
            mode["desk"] = corrected
            press(page)
            page.wait_for_timeout(500)
            pane = text_of(page, "#fd-detail .fd-newest")
            press(page)
            page.wait_for_timeout(500)
        finally:
            THREADS["r1"] = saved
        got[how] = (close_bodies(mode, "r1"), pane[:80])
        ctx.close()
    row("after a newer-reply refusal with a progress note behind the correction, the correction leads and the next Done or e names it",
        all(v[0] == [dict(version=v_old), dict(version=version_with(corrected, "r1", noted))] and "Correction" in v[1] and "Checking staging" not in v[1] for v in got.values()), got)
    # From a row, with another card open, the close names the version that row shows.
    THREADS["b1"] = bill_thread
    two_fixed = copy.deepcopy(two)
    bill_fix = entry("b1", "mb3", "reply", "ledger-2a", "Correction: four times.", 5)
    two_fixed["waiting"]["replies"][1]["last"] = bill_fix
    b1_drawn, b1_fixed = version_of(two, "b1"), version_with(two_fixed, "b1", [*bill_thread, bill_fix])
    ctx, page, mode, errors = open_page(browser, url, data=two)
    page.wait_for_timeout(300)
    mode["desk"] = two_fixed
    THREADS["b1"] = [*bill_thread, bill_fix]
    quick_done = lambda: page.locator(".fd-row[data-sel='card:b1']").count() and (page.locator(".fd-row[data-sel='card:b1']").hover(), press_if(page.locator(".fd-row[data-sel='card:b1'] button[aria-label='Mark done']")))
    quick_done()
    page.wait_for_timeout(500)
    first, kept, said, still = close_bodies(mode, "b1"), page.evaluate(picked), toast(page), text_of(page, ".fd-row[data-sel='card:b1']")
    page.wait_for_timeout(500)
    quick_done()
    page.wait_for_timeout(500)
    THREADS["b1"] = bill_thread
    row("a row's Mark done names the version the row shows, and a newer reply on the desk keeps the card open with it",
        first == [dict(version=b1_drawn)] and kept == "card:r1" and "newer reply" in said and "four times" in still and close_bodies(mode, "b1") == [dict(version=b1_drawn), dict(version=b1_fixed)], (first, kept, said, still[:80], close_bodies(mode, "b1")))
    ctx.close()
    # A card that went back to its agent after the pane drew its answer is refused too, and the pane shows it is out again.
    went_back = copy.deepcopy(FULL)
    went_back["cards"]["cards"][0]["state"] = "claimed"
    went_back["waiting"]["replies"] = []
    ctx, page, mode, errors = open_page(browser, url)
    page.wait_for_timeout(300)
    mode["desk"] = went_back
    page.evaluate("document.activeElement.blur()")
    page.keyboard.press("e")
    page.wait_for_timeout(500)
    said, kept = toast(page), page.evaluate(picked)
    no_done = page.locator("#fd-detail [data-act='done']").count() == 0
    # A card with no reply to name closes naming none.
    page.locator(".fd-row[data-sel='card:f2']").click()
    page.keyboard.press("x")
    page.keyboard.press("x")
    page.wait_for_timeout(300)
    row("a close refused because the card went back to its agent leaves it open and out again; a card with no reply closes naming its version",
        close_bodies(mode, "r1") == [dict(version=version_of(FULL, "r1"))] and "back with worker-7c" in said and kept == "card:r1" and no_done and close_bodies(mode, "f2") == [dict(version=version_of(FULL, "f2"))], (close_bodies(mode, "r1"), said, kept, no_done, close_bodies(mode, "f2")))
    ctx.close()

    # A close that names no reply, because none was drawn, is refused once the card has one. Three ways to get there:
    # Mark done on a row whose answer has not reached the list, Withdraw armed before an answer landed, and x x on it.
    answered_now = copy.deepcopy(FULL)
    f2_answer = entry("f2", "mf2", "reply", "worker-7c", "Yes, it checks for the column first.", 5)
    answered_now["cards"]["cards"] = [{**c, "state": "answered"} if c["id"] == "f2" else c for c in answered_now["cards"]["cards"]]
    answered_now["waiting"]["replies"].append(dict(card=next(c for c in answered_now["cards"]["cards"] if c["id"] == "f2"), last=f2_answer, thread=[f2_answer]))
    got = {}
    ctx, page, mode, errors = open_page(browser, url, data=lag)
    page.wait_for_timeout(300)
    page.locator(".fd-row[data-sel='card:f2']").click()
    page.wait_for_timeout(200)
    page.locator(".fd-row[data-sel='card:r1']").hover()
    press_if(page.locator(".fd-row[data-sel='card:r1'] button[aria-label='Mark done']"))
    page.wait_for_timeout(500)
    got["Mark done on an answer the list has not drawn"] = (close_bodies(mode, "r1"), toast(page), group_of(page, "card:r1"))
    ctx.close()
    saved_f2 = THREADS.get("f2", [])
    f2_drawn = version_of(FULL, "f2")
    for how, scheme in (("the pane's Confirm withdraw", "dark"), ("x x", "light")):
        try:
            ctx, page, mode, errors = open_page(browser, url, scheme=scheme)
            page.locator(".fd-row[data-sel='card:f2']").click()
            page.wait_for_timeout(300)
            if how == "x x":
                page.evaluate("document.activeElement.blur()")
                page.keyboard.press("x")
            else:
                page.locator("#fd-detail .fd-actions button", has_text="Withdraw").click()
            page.wait_for_timeout(100)
            # The answer reaches the desk after the arming and before the page reads again.
            THREADS["f2"] = [entry("f2", "mf1", "sent", "user", "Is the migration safe to run twice?", 120), f2_answer]
            mode["desk"] = answered_now
            if how == "x x":
                page.keyboard.press("x")
            else:
                page.locator("#fd-detail .fd-actions button", has_text="Confirm withdraw").click()
            page.wait_for_timeout(600)
            shot(page, f"withdraw-refused-toast-open-card-{scheme}-1440", full=False)
            got[how] = (close_bodies(mode, "f2"), toast(page), page.evaluate(picked), text_of(page, "#fd-detail .fd-newest"), page.locator("#fd-detail [data-act='done']").count())
            ctx.close()
        finally:
            THREADS["f2"] = saved_f2
    mark = got.get("Mark done on an answer the list has not drawn")
    # The answered row has no drawn answer, so no version could name it: nothing is sent. The withdraws name f2 as drawn.
    ok = mark[0] == [] and "Not closed. An answer came in." in mark[1] and mark[2] == "new" and all(
        got[h][0] == [dict(version=f2_drawn)] and "Not withdrawn. An answer came in." in got[h][1] and got[h][2] == "card:f2" and "checks for the column" in got[h][3] and got[h][4] == 1
        for h in ("the pane's Confirm withdraw", "x x"))
    row("a close over an answer never drawn is refused, by Mark done on an undrawn answer, Confirm withdraw or x x: the card stays open and shows the answer", ok, got)

    # The open pane always leads with the newest reply. Replies and progress notes that land together between two reads
    # never put a note in the lead: the reply leads, the notes sit under it newest first, and Done or e closes naming
    # the version that drew that reply. A correction under one note or two, and a first answer under a note.
    fd_note = lambda cid, mid, words, ago: entry(cid, mid, "progress", "worker-7c", words, ago)
    asked_f2 = entry("f2", "mf1", "sent", "user", "Is the migration safe to run twice?", 120)
    lead_cases = (
        ("a correction then a note", "r1", corrected, [*saved, fix, fd_note("r1", "m11", "Checking staging as well.", 2)], "Correction"),
        ("a correction then two notes", "r1", corrected, [*saved, fix, fd_note("r1", "m11", "Checking staging as well.", 3), fd_note("r1", "m12", "Staging agrees.", 1)], "Correction"),
        ("a first answer then a note", "f2", answered_now, [asked_f2, f2_answer, fd_note("f2", "m13", "Running it a second time to be sure.", 2)], "checks for the column"),
    )
    got = {}
    for case, cid, data, thread, words in lead_cases:
        for how, (press, scheme) in triggers.items():
            before = THREADS.get(cid, [])
            THREADS[cid] = [asked_f2] if cid == "f2" else saved
            try:
                ctx, page, mode, errors = open_page(browser, url, scheme=scheme)
                page.locator(f".fd-row[data-sel='card:{cid}']").click()
                page.wait_for_timeout(300)
                THREADS[cid] = thread
                mode["data"] = data
                poll(page)
                lead = text_of(page, "#fd-detail .fd-newest")
                under = text_of(page, "#fd-detail .fd-earlier-item")
                shot(page, f"pane-reply-leads-{case.replace(' ', '-')}-{scheme}-1440", full=False)
                press(page)
                page.wait_for_timeout(500)
                got[(case, how)] = (words in lead, thread[-1]["body"][:20] not in lead, thread[-1]["body"][:20] in under, close_bodies(mode, cid) == [dict(version=version_with(data, cid, thread))], lead[:50])
            finally:
                THREADS[cid] = before
            ctx.close()
    row("the open pane leads with the newest reply over later progress notes, which sit under it newest first, and Done or e closes naming that reply's version",
        len(got) == 6 and all(all(v[:4]) for v in got.values()), {k: v for k, v in got.items() if not all(v[:4])} or got)

    # The lists and the open card's thread are read at different moments. When another screen changes the card between
    # them, the older lists keep Done on screen while the newer thread carries the new version: Done and e then send
    # nothing, the card is read again, and once every read agrees the screen shows the card as it is.
    went_back_r1 = copy.deepcopy(FULL)
    went_back_r1["cards"]["cards"][0]["state"] = "claimed"
    went_back_r1["waiting"]["replies"] = []
    moved_r1 = copy.deepcopy(FULL)
    moved_r1["cards"]["cards"][0]["project"] = B
    moved_r1["waiting"]["replies"][0]["card"]["project"] = B
    split_cases = (
        ("Not an answer yet on the phone", went_back_r1, [*saved, entry("r1", "m16", "sent", "user", "That was a receipt, not the answer.", 5)], "back with worker-7c"),
        ("a follow-up from the phone", went_back_r1, [*saved, entry("r1", "m16", "sent", "user", "And the staging port?", 5)], "back with worker-7c"),
        ("moved on the phone", moved_r1, saved, "changed"),
    )
    got = {}
    for case, desk, thread, why in split_cases:
        for how, (press, scheme) in triggers.items():
            THREADS["r1"] = saved
            try:
                ctx, page, mode, errors = open_page(browser, url, scheme=scheme)
                page.wait_for_timeout(300)
                THREADS["r1"] = thread
                mode["desk"] = desk
                poll(page)
                had_done = page.locator("#fd-detail [data-act='done']").count()
                press(page)
                page.wait_for_timeout(500)
                first, said, kept = close_bodies(mode, "r1"), toast(page), page.evaluate(picked)
                if how == "the pane's Done" and case.startswith("Not"):
                    shot(page, f"done-split-reads-refused-{scheme}-1440", full=False)
                # The lists catch up with the desk; the screen now draws the card as it is.
                mode["data"] = desk
                poll(page)
                done_now = page.locator("#fd-detail [data-act='done']").count()
                if done_now:
                    press(page)
                    page.wait_for_timeout(500)
                got[(case, how)] = (had_done == 1, first == [], "Not closed." in said and why in said, kept == "card:r1",
                                    done_now == (1 if desk is moved_r1 else 0), close_bodies(mode, "r1") == ([dict(version=version_of(desk, "r1"))] if desk is moved_r1 else []), said)
            finally:
                THREADS["r1"] = saved
            ctx.close()
    row("when the lists and the open card's thread disagree, Done and e send no close and the card is read again; once the reads agree, a card back with its agent offers no Done and a moved one closes naming its new version",
        len(got) == 6 and all(all(v[:6]) for v in got.values()), {k: v for k, v in got.items() if not all(v[:6])} or got)

    # The open-cards list and the waiting list are read at different moments too. When the card changes between them,
    # its row draws one read's state beside the other's version: Mark done on the row, Close all and e on the open card
    # send nothing, and once the lists agree the row shows the card as it is.
    gated_r1 = copy.deepcopy(FULL)
    for c in [gated_r1["cards"]["cards"][0], gated_r1["waiting"]["replies"][0]["card"]]:
        c["needsOwner"] = dict(by="worker-7c", why="Approve the port change before it ships.")
    row_cases = (("an owner gate added", gated_r1, saved, "group:you"), ("a correction", corrected, [*saved, fix], "text:Correction"))
    row_triggers = ("a row's Mark done", "Close all", "e on the open card")
    got = {}
    for case, newer, thread, after in row_cases:
        for i, how in enumerate(row_triggers):
            THREADS["r1"] = saved
            try:
                ctx, page, mode, errors = open_page(browser, url, scheme=("dark", "light")[i % 2])
                page.wait_for_timeout(300)
                page.locator(".fd-row[data-sel='card:f2']").click()
                page.wait_for_timeout(300)
                THREADS["r1"] = thread
                mode["lists"] = dict(waiting=newer)
                poll(page)
                if how == "a row's Mark done":
                    page.locator(".fd-row[data-sel='card:r1']").hover()
                    press_if(page.locator(".fd-row[data-sel='card:r1'] button[aria-label='Mark done']"))
                elif how == "Close all":
                    # A correction comes in new; the owner reads it from the row before clearing the read ones.
                    if mark_all(page).count():
                        mark_all(page).click()
                        page.wait_for_timeout(200)
                    press_if(close_btn(page))
                    page.wait_for_timeout(100)
                    press_if(close_btn(page))
                else:
                    page.locator(".fd-row[data-sel='card:r1']").click()
                    page.wait_for_timeout(300)
                    page.evaluate("document.activeElement.blur()")
                    page.keyboard.press("e")
                page.wait_for_timeout(500)
                first, said = close_bodies(mode, "r1"), toast(page)
                if how == "a row's Mark done" and case == "an owner gate added":
                    shot(page, f"row-split-lists-refused-{('dark', 'light')[i % 2]}-1440", full=False)
                mode["lists"], mode["data"] = None, newer
                poll(page)
                where = group_of(page, "card:r1") if after.startswith("group:") else text_of(page, ".fd-row[data-sel='card:r1']")
                got[(case, how)] = (first == [], "Not closed" in said, after.split(":", 1)[1] in where, said, where[:40])
            finally:
                THREADS["r1"] = saved
            ctx.close()
    row("when the open-cards and waiting lists disagree about a card, its row's Mark done, Close all and e send no close, and once they agree the row shows the gate or the correction",
        len(got) == 6 and all(all(v[:3]) for v in got.values()), {k: v for k, v in got.items() if not all(v[:3])} or got)

    # A desk newer than the open page answers its closes with `reload`. Every way to close then says to reload, with a
    # Reload button that stays until pressed, and the card stays open; Reload loads the page again.
    def reload_by(page, how):
        if how in triggers:
            triggers[how][0](page)
        elif how == "a row's Mark done":
            page.locator(".fd-row[data-sel='card:f2']").click()
            page.wait_for_timeout(300)
            page.locator(".fd-row[data-sel='card:r1']").hover()
            press_if(page.locator(".fd-row[data-sel='card:r1'] button[aria-label='Mark done']"))
        elif how == "Close all":
            mark_all(page).click()
            page.wait_for_timeout(200)
            press_if(close_btn(page))
            page.wait_for_timeout(100)
            press_if(close_btn(page))
        else:
            page.locator(".fd-row[data-sel='card:f2']").click()
            page.wait_for_timeout(300)
            page.evaluate("document.activeElement.blur()")
            page.keyboard.press("x")
            page.keyboard.press("x")
    got = {}
    for i, how in enumerate(("the pane's Done", "e", "a row's Mark done", "Close all", "x x")):
        scheme = ("dark", "light")[i % 2]
        ctx, page, mode, errors = open_page(browser, url, scheme=scheme, reload=True)
        page.wait_for_timeout(300)
        before = page.evaluate(picked)
        reload_by(page, how)
        page.wait_for_timeout(500)
        if i < 2:
            shot(page, f"reload-prompt-{scheme}-1440", full=False)
        said = toast(page)
        if how == "the pane's Done":
            page.wait_for_timeout(7500)
        stays = "Reload to close." in toast(page)
        btn = page.locator("#fd-sent [data-act='reload']")
        has_btn = btn.count() == 1 and btn.is_visible() and "Reload" in btn.inner_text()
        kept = page.evaluate(picked)
        page.evaluate("window.__beforeReload = 1")
        if has_btn:
            btn.click()
            page.wait_for_selector(".fd-row")
            page.wait_for_timeout(200)
        reloaded = page.evaluate("window.__beforeReload === undefined")
        got[how] = ("Reload to close." in said and said.startswith("Not "), stays, has_btn, kept in (before, "card:f2"), reloaded, said)
        ctx.close()
    row("when the desk asks the page to reload, Done, e, a row's Mark done, Close all and x x each say Reload to close with a Reload button that stays, and it reloads the page",
        len(got) == 5 and all(all(v[:5]) for v in got.values()), {k: v for k, v in got.items() if not all(v[:5])} or got)

    # A page names the desk build it loaded on every write. After the desk is upgraded, any write is refused 409 `reload`
    # (not only a close), the toast says so with a Reload button that other failures cannot replace, and nothing is
    # sent. A page loaded after the upgrade writes fine.
    upgraded = {}
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, scheme=scheme)
        page.wait_for_timeout(300)
        mode["build"] = "c9d8e7f6a5b4"
        page.locator("#fd-text").fill("Written on an old page")
        page.locator("#fd-send").click()
        page.wait_for_timeout(500)
        said, btn = toast(page), page.locator("#fd-sent [data-act='reload']")
        refused = (mode.get("refused_build", []), posts_to(mode, "cards"), said, btn.count(), page.locator("#fd-text").evaluate("e => e.value"))
        if scheme == "dark":
            shot(page, "reload-write-dark-1440", full=False)
        else:
            shot(page, "reload-write-light-1440", full=False)
        if btn.count():
            btn.click()
        else:
            page.reload()
        page.wait_for_selector(".fd-row")
        page.wait_for_timeout(300)
        page.locator("#fd-text").fill("Written on a fresh page")
        page.locator("#fd-send").click()
        page.wait_for_timeout(500)
        fresh = (posts_to(mode, "cards"), toast(page))
        upgraded[scheme] = (refused[0] == ["cards"] and refused[1] == [] and said.split("\n")[0] == "Not saved. Reload to try again." and refused[3] == 1 and refused[4] == "Written on an old page",
                            len(fresh[0]) == 1 and fresh[0][0][1]["text"] == "Written on a fresh page" and "Not saved" not in fresh[1], refused, fresh)
        ctx.close()
    row("a write from a page older than the desk is refused with Reload to try again and sends nothing, and a freshly loaded page writes",
        all(v[0] and v[1] for v in upgraded.values()), {k: v for k, v in upgraded.items() if not (v[0] and v[1])} or upgraded)

    # A page names the build the desk served it with (the fd-build tag), not the build the desk reports now, so a page
    # left open across an upgrade is stopped at its first write. The stand-in's health still reports the current build.
    ctx, page, mode, errors = open_page(browser, url, served_build="a0a0a0a0a0a0")
    page.wait_for_timeout(300)
    page.locator("#fd-text").fill("Written on a page served before the upgrade")
    page.locator("#fd-send").click()
    page.wait_for_timeout(500)
    row("a page served with an older build is refused at its first write and shows Reload",
        mode.get("refused_build") == ["cards"] and not posts_to(mode, "cards") and "Reload to try again." in toast(page) and page.locator("#fd-sent [data-act='reload']").count() == 1,
        (mode.get("refused_build"), posts_to(mode, "cards"), toast(page)))
    ctx.close()

    # An upload is a write too: a stale page is stopped before it stores an image.
    ctx, page, mode, errors = open_page(browser, url, served_build="a0a0a0a0a0a0")
    page.wait_for_timeout(300)
    page.locator(".fd-capture input[type=file]").set_input_files(dict(name="shot.png", mimeType="image/png", buffer=PIXEL))
    page.wait_for_timeout(500)
    row("an upload from a page served with an older build is refused and shows Reload",
        mode.get("refused_build") == ["files"] and not posts_to(mode, "files") and "Reload to try again." in toast(page) and page.locator("#fd-sent [data-act='reload']").count() == 1 and "fd-file:" not in page.locator("#fd-text").evaluate("e => e.value"),
        (mode.get("refused_build"), posts_to(mode, "files"), toast(page)))
    ctx.close()

    # Several cards written in the box go one at a time. The desk is upgraded after the first: the toast counts what went
    # and what is still in the box, and the rest wait in the box (and in storage) for the reload.
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, scheme=scheme)
        page.wait_for_timeout(300)
        mode["upgrade_after"] = 1
        page.locator("#fd-text").fill("One\n---\nTwo\n---\nThree")
        page.locator("#fd-send").click()
        page.wait_for_timeout(500)
        said = toast(page)
        left = page.locator("#fd-text").evaluate("e => e.value")
        row(f"a batch of cards sent while the desk is upgraded says how many went and how many are still in the box, with Reload ({scheme})",
            len(posts_to(mode, "cards")) == 1 and said.split("\n")[0] == "1 of 3 sent. 2 still in the box. Reload to send the rest." and left == "Two\n\n---\n\nThree" and page.locator("#fd-sent [data-act='reload']").count() == 1, (posts_to(mode, "cards"), said, left))
        shot(page, f"batch-send-reload-{scheme}-1440", full=False)
        ctx.close()

    # Every box the owner writes in keeps its words in storage as they are typed and gives them back when it opens for
    # the same card or place: after a reload, and after a second reload with the box never opened in between. Only
    # sending, saving or discarding ends them. One row walks every box; a second row holds the list to the page's source,
    # so a box added without a place in this walk fails there.
    def reload_page(page):
        page.reload()
        page.wait_for_selector(".fd-row")
        page.wait_for_timeout(300)

    def open_row(sel):
        def go(page):
            page.locator(f".fd-row[data-sel='{sel}']").click()
            page.wait_for_timeout(250)
        return go

    def open_proposal(page):
        open_row("card:r1")(page)
        page.locator("#fd-detail .fd-morebtn").click()
        page.locator(".fd-more-menu [data-act='proposal']").click()
        page.wait_for_selector("#fd-detail [data-proposal]")
        page.wait_for_timeout(300)
        if page.locator("#fd-detail [data-proposal='pick']").count():
            page.wait_for_selector("#fd-detail [data-proposal='pick'] [role=radio]")
            page.locator("#fd-detail [data-proposal] [role=radio]", has_text="sonnet").click()
            page.locator("#fd-detail [data-act='proposal-draft']").click()
            page.wait_for_selector("#fd-detail [data-proposal='edit']")

    def open_manager_name(page):
        page.locator(".fd-manage").click()
        page.wait_for_selector("#fd-detail [data-place-row]")
        page.locator(f"#fd-detail [data-place-row='{B}'] .fd-placerow-name").click()

    def open_picker_name(page):
        page.locator("#fd-place").click()
        page.locator(f".fd-picker [data-pick='{B}']").hover()
        page.locator(f".fd-picker [data-pick='{B}'] .fd-pick-edit").click()

    def open_capture(page):
        pass

    boxes = [
        dict(name="scratch", key="fd-scratch", open=open_capture, fields=[("#fd-text", "A card written before the page was reloaded")], clear=lambda p: p.locator("#fd-send").click()),
        dict(name="answer", key="fd-draft:answer:m20", open=open_row("ask:m20"), fields=[("#fd-detail [data-keeps='answer']", "Yes, delete it, nothing reads that folder")], clear=lambda p: p.locator("#fd-detail .fd-reply-foot .fd-send").click()),
        dict(name="followup", key="fd-draft:followup:f2", open=open_row("card:f2"), fields=[("#fd-detail [data-keeps='followup']", "A follow-up written before the page was reloaded")], clear=lambda p: p.locator("#fd-detail .fd-reply-foot .fd-send").click()),
        dict(name="edit", key="fd-draft:edit:f4", open=open_row("card:f4"), fields=[("#fd-detail [data-keeps='edit']", "An edit made before the page was reloaded")], clear=lambda p: p.locator("#fd-detail .fd-actions button", has_text="Save").click(), frame="editor"),
        dict(name="proposal", key="fd-draft:proposal:r1", open=open_proposal, fields=[("[data-draft='prop-title:r1']", "A title changed before the page was reloaded"), ("[data-draft='prop-body:r1']", "A body changed before the page was reloaded")], clear=lambda p: p.locator("#fd-detail [data-act='proposal-file']").click(), frame="proposal"),
        dict(name="place-name (manager)", key=f"fd-draft:place-name:{B}", open=open_manager_name, fields=[("#fd-detail .fd-pick-rename", "billing-renamed-before-reload")], clear=lambda p: p.keyboard.press("Enter")),
        dict(name="place-name (picker)", key=f"fd-draft:place-name:{B}", open=open_picker_name, fields=[(".fd-picker .fd-pick-rename", "billing-renamed-before-reload")], clear=lambda p: p.keyboard.press("Enter")),
        dict(name="answer (approval)", key="fd-draft:answer:m21", open=open_row("ask:m21"), data=APPROVALS, fields=[("#fd-detail .fd-approval textarea[data-keeps='answer']", "A comment written before the page was reloaded")], clear=lambda p: p.locator("#fd-detail .fd-approval [data-act='approve']").click()),
    ]
    kept = {}
    for scheme in ("dark", "light"):
        for box in boxes:
            ctx, page, mode, errors = open_page(browser, url, scheme=scheme, data=box.get("data", FULL))
            page.wait_for_timeout(300)
            # A draft is kept in the tab's own session storage under its key; only the capture box uses shared storage.
            stored_raw = lambda: page.evaluate("k => (k.startsWith('fd-draft:') ? sessionStorage : localStorage).getItem(k)", box["key"]) or ""
            shared = lambda: page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('fd-draft:'))")
            words = box["fields"][0][1]
            want = [t for _, t in box["fields"]]
            try:
                box["open"](page)
                for sel, text in box["fields"]:
                    page.locator(sel).fill(text)
                wrote = words in stored_raw() and not shared()
                reload_page(page)
                box["open"](page)
                once = [page.locator(sel).evaluate("e => e.value") for sel, _ in box["fields"]]
                reload_page(page)
                reload_page(page)
                box["open"](page)
                twice = [page.locator(sel).evaluate("e => e.value") for sel, _ in box["fields"]]
                if box.get("frame"):
                    shot(page, f"drafts-{box['frame']}-after-two-reloads-{scheme}-1440", full=False)
                # A box that comes back empty has nothing to send, so its own button is not pressed.
                if twice == want:
                    box["clear"](page)
                    page.wait_for_timeout(400)
                gone = words not in stored_raw()
                kept[f"{box['name']} ({scheme})"] = (wrote and once == want and twice == want and gone, wrote, once, twice, gone)
            except Exception as e:
                kept[f"{box['name']} ({scheme})"] = (False, repr(e)[:160])
            ctx.close()
    row("every box keeps typed words through a reload and a second reload, gives them back when it opens, and loses them only when they are sent, saved or discarded",
        all(v[0] for v in kept.values()), {k: v for k, v in kept.items() if not v[0]} or sorted(kept))

    # The list of boxes above is the page's list: every box in the source is on the drafts store (data-keeps) or is a
    # find field (data-find), and the names it keeps are exactly the ones walked above.
    source = (ROOT / "web" / "app.js").read_text() + (ROOT / "web" / "index.html").read_text()
    tags = [t for t in re.findall(r"<(?:textarea|input)\b[^>]*", source) if not re.search(r'type="(?:file|hidden)"', t)]
    # The login password box is the one box never kept anywhere: it is marked secret and is a password field.
    unnamed = [t[:60] for t in tags if "data-keeps" not in t and "data-find" not in t and not ("data-secret" in t and 'type="password"' in t)]
    named = set(re.findall(r'data-keeps="([^"]+)"', source)) | set(re.findall(r'<\$\{ReplyBox\} box="([^"]+)"', source))
    row("every text box in the page is on the drafts store or is a find field, and the walk above covers each one it keeps",
        len(tags) >= 10 and not unnamed and named == {b["name"].split(" ")[0] for b in boxes}, (unnamed, sorted(named), len(tags)))

    follow_box = "#fd-detail [data-keeps='followup']"
    send_btn = "#fd-detail .fd-reply-foot .fd-send"
    # A save or a send clears the draft only for the words it carried: words written while it was out stay, in the page
    # and after a reload. Three boxes: the card editor's Save, a follow-up, and filing a proposal.
    late = {}
    for name, hold, open_box, field, first, then in (
        ("editor", "/edit", open_row("card:f4"), "#fd-detail [data-keeps='edit']", "Original", "Original, then a revision"),
        ("follow-up", "/followup", open_row("card:f2"), follow_box, "Original", "Original, then a revision"),
        ("proposal", "/file", open_proposal, "[data-draft='prop-title:r1']", "Original title", "Original title, then a revision"),
    ):
        ctx, page, mode, errors = open_page(browser, url, hold=hold)
        page.wait_for_timeout(300)
        try:
            open_box(page)
            page.locator(field).fill(first)
            {"editor": lambda: page.locator("#fd-detail .fd-actions button", has_text="Save").click(),
             "follow-up": lambda: page.locator(send_btn).click(),
             "proposal": lambda: page.locator("#fd-detail [data-act='proposal-file']").click()}[name]()
            for _ in range(40):
                if "held" in mode:
                    break
                page.wait_for_timeout(50)
            page.locator(field).fill(then)
            route, _ = mode.pop("held")
            route.fulfill(content_type="application/json", body=json.dumps(dict(ok=True, said="Filed.")))
            page.wait_for_timeout(400)
            reload_page(page)
            open_box(page)
            late[name] = (page.locator(field).evaluate("e => e.value") == then, page.locator(field).evaluate("e => e.value"))
        except Exception as e:
            late[name] = (False, repr(e)[:160])
        ctx.close()
    row("a save, a send or a filing that comes back late clears only the words it carried, and newer words survive a reload",
        all(v[0] for v in late.values()), late)

    # Cards saved as drafts in a batch cut short by the upgrade are counted as saved, not sent.
    ctx, page, mode, errors = open_page(browser, url)
    page.wait_for_timeout(300)
    mode["upgrade_after"] = 1
    page.locator("#fd-text").fill("One\n---\nTwo\n---\nThree")
    page.locator("#fd-draft").click()
    page.wait_for_timeout(500)
    said = toast(page)
    row("a batch saved as drafts and cut short says how many were saved, not sent",
        said.split("\n")[0] == "1 of 3 saved. 2 still in the box. Reload to save the rest.", said)
    ctx.close()

    # A close while a message on the card is still going out is refused, and the card stays open.
    ctx, page, mode, errors = open_page(browser, url, sending={"r1"})
    page.wait_for_timeout(300)
    page.locator("#fd-detail [data-act='done']").click()
    page.wait_for_timeout(500)
    row("Done while a follow-up is still going out is refused with that reason, and the card stays open",
        close_bodies(mode, "r1") == [dict(version=version_of(FULL, "r1"))] and "Not closed. A message is still going out." in toast(page) and page.evaluate(picked) == "card:r1" and page.locator("#fd-detail [data-act='done']").count() == 1,
        (close_bodies(mode, "r1"), toast(page), page.evaluate(picked)))
    ctx.close()

    # A card answered and then followed up is back with its agent; withdrawing it names the version drawn, and closes.
    followed = copy.deepcopy(went_back)
    got = {}
    for how in ("the pane's Withdraw", "x x"):
        THREADS["r1"] = [*saved, entry("r1", "m15", "sent", "user", "And the staging port?", 30)]
        try:
            ctx, page, mode, errors = open_page(browser, url, data=followed)
            page.locator(".fd-row[data-sel='card:r1']").click()
            page.wait_for_timeout(400)
            if how == "x x":
                page.evaluate("document.activeElement.blur()")
                page.keyboard.press("x")
                page.keyboard.press("x")
            else:
                page.locator("#fd-detail .fd-actions button", has_text="Withdraw").click()
                page.locator("#fd-detail .fd-actions button", has_text="Confirm withdraw").click()
            page.wait_for_timeout(500)
            got[how] = (close_bodies(mode, "r1"), toast(page), version_of(followed, "r1"))
            ctx.close()
        finally:
            THREADS["r1"] = saved
    row("withdrawing a card that was answered and then followed up names the version drawn, and closes",
        all(v[0] == [dict(version=v[2])] and "Not" not in v[1] for v in got.values()), got)

    # The open pane is drawn from its last thread read, so a close from it names that read's version, never a newer list's.
    # Two ways the list gets ahead while the pane's next read is still out: the first answer to a question, and a
    # correction to an answer the pane drew. Each by the pane's Done and by e.
    got = {}
    for how, (press, scheme) in triggers.items():
        for case in ("first answer", "correction"):
            cid = "f2" if case == "first answer" else "r1"
            asked = entry("f2", "mf1", "sent", "user", "Is the migration safe to run twice?", 120)
            if case == "first answer":
                THREADS["f2"] = [asked]
            ctx, page, mode, errors = open_page(browser, url, scheme=scheme)
            page.locator(f".fd-row[data-sel='card:{cid}']").click()
            page.wait_for_timeout(400)
            drew = version_of(FULL, cid)
            THREADS[cid] = [asked, f2_answer] if case == "first answer" else [*saved, fix]
            try:
                ahead = answered_now if case == "first answer" else corrected
                listed = version_of(ahead, cid)
                mode["data"], mode["hold_read"] = ahead, cid
                poll(page)
                held = mode.pop("held_read", None)
                mode["hold_read"] = None
                press(page)
                page.wait_for_timeout(500)
                first, kept, said = close_bodies(mode, cid), page.evaluate(picked), toast(page)
                if held:
                    held[0].fulfill(content_type="application/json", body=held[1])
                page.wait_for_timeout(300)
                press(page)
                page.wait_for_timeout(500)
                got[(how, case)] = (first, kept, said, close_bodies(mode, cid), drew, listed)
            finally:
                THREADS[cid] = saved_f2 if case == "first answer" else saved
            ctx.close()
    # The first answer was never drawn, so nothing may be sent for it; the correction's close names the pane's read.
    ok = all(v[0] in ([], [dict(version=v[4])]) and v[1] == f"card:{'f2' if c == 'first answer' else 'r1'}" and "Not closed." in v[2]
             and ("An answer came in." if c == "first answer" else "A newer reply came in.") in v[2] and v[3][-1:] == [dict(version=v[5])]
             for (h, c), v in got.items())
    row("a close from the open pane names the version its thread read drew, while a newer list waits on the next read, by Done or e", ok and len(got) == 4, got)

    # A row left stale by Not an answer yet on another screen closes nothing: the card is back with its agent and the
    # re-ask is out. Once with the list's answer gone but the card still answered, once with both lists stale.
    re_asked = [*saved, entry("r1", "m15", "sent", "user", "That is not it; which port in staging?", 20)]
    got = {}
    for case, data in (("answer gone from the list", lag), ("both lists stale", two)):
        ctx, page, mode, errors = open_page(browser, url, data=data)
        page.locator(".fd-row[data-sel='card:f2']").click()
        page.wait_for_timeout(300)
        drew = version_of(data, "r1")
        THREADS["r1"] = re_asked
        try:
            mode["desk"] = {**copy.deepcopy(went_back), "cards": dict(cards=[*went_back["cards"]["cards"], bill])}
            page.locator(".fd-row[data-sel='card:r1']").hover()
            press_if(page.locator(".fd-row[data-sel='card:r1'] button[aria-label='Mark done']"))
            page.wait_for_timeout(500)
            got[case] = (close_bodies(mode, "r1"), toast(page), sorted(mode.get("shut", ())), drew)
        finally:
            THREADS["r1"] = saved
        ctx.close()
    ok = (got["answer gone from the list"][0] == [] and got["both lists stale"][0] == [dict(version=got["both lists stale"][3])]
          and all("Not closed. FD-" in v[1] and "back with worker-7c" in v[1] and "r1" not in v[2] for v in got.values()))
    row("Mark done on a row left stale by Not an answer yet closes nothing, whether the list lost the answer or both lists are stale", ok, got)

    # Close all always disarms on its second press, and any close that fails says how many did, with why.
    def close_all_twice(page):
        mark_all(page).click()
        page.wait_for_timeout(200)
        close_btn(page).click()
        page.wait_for_timeout(100)
        close_btn(page).click()
        page.wait_for_timeout(400)
    ctx, page, mode, errors = open_page(browser, url, fail_close={"r1"})
    close_all_twice(page)
    at_once, said = text_of(page, ".fd-group[data-group='read'] [data-act='close-all']"), toast(page)
    page.wait_for_timeout(5200)
    poll(page)
    later = text_of(page, ".fd-group[data-group='read'] [data-act='close-all']")
    row("when the only close fails, Close all disarms at once, stays disarmed past five seconds, and the toast counts the failure",
        closes(mode) == ["cards/r1/close"] and at_once == "Close all 1" and later == "Close all 1" and "Not closed: 1 card" in said and "refused" in said, (closes(mode), at_once, later, said))
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url, data=two, fail_close={"b1"})
    close_all_twice(page)
    said, left = toast(page), text_of(page, ".fd-group[data-group='read'] [data-act='close-all']")
    # The stand-in keeps a closed card in its list, so the label is read for being disarmed, not for its count.
    row("when one of two closes fails, the toast says one closed and one did not, and Close all is disarmed",
        closes(mode) == ["cards/b1/close", "cards/r1/close"] and "Closed 1 card." in said and "Not closed: 1 card" in said and left.startswith("Close all"), (closes(mode), said, left))
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url, data=two)
    mode["desk"] = two_fixed
    THREADS["b1"] = [*bill_thread, bill_fix]
    try:
        close_all_twice(page)
    finally:
        THREADS["b1"] = bill_thread
    said, b1_group = toast(page), group_of(page, "card:b1")
    row("a Close all close refused for a newer reply counts as not closed, and that card comes back new",
        "Closed 1 card." in said and "Not closed: 1 card" in said and "newer reply" in said and b1_group == "new", (said, b1_group))
    ctx.close()
    # When Close all is refused for the card open in the pane because a correction and then a progress note came in,
    # the pane leads with the correction, not the note: alone, and beside a card that closes.
    got = {}
    for scheme in ("dark", "light"):
        for case, data, cid, desk, thread in (("alone", FULL, "r1", corrected, [*saved, fix, entry("r1", "m11", "progress", "worker-7c", "Checking staging as well.", 2)]),
                                             ("beside one that closes", two, "b1", two_fixed, [*bill_thread, bill_fix, entry("b1", "mb4", "progress", "ledger-2a", "Checking the retry log too.", 2)])):
            ctx, page, mode, errors = open_page(browser, url, scheme=scheme, data=data)
            page.locator(f".fd-row[data-sel='card:{cid}']").click()
            page.wait_for_timeout(300)
            mark_all(page).click()
            page.wait_for_timeout(200)
            close_btn(page).click()
            page.wait_for_timeout(100)
            before = THREADS[cid]
            THREADS[cid] = thread
            try:
                mode["desk"] = desk
                close_btn(page).click()
                page.wait_for_timeout(700)
                got[(scheme, case)] = (toast(page), page.evaluate(picked), text_of(page, "#fd-detail .fd-newest")[:80], closes(mode))
                shot(page, f"close-all-refused-open-card-{case.split()[0]}-{scheme}-1440", full=False)
            finally:
                THREADS[cid] = before
            ctx.close()
    ok = all("Not closed: 1 card. A newer reply came in." in v[0] and v[1] == f"card:{'r1' if c == 'alone' else 'b1'}" and "Correction" in v[2]
             and ("Closed 1 card." in v[0]) == (c != "alone") for (s_, c), v in got.items())
    row("after Close all is refused for the open card, its correction leads the pane ahead of a later progress note", ok and len(got) == 4, got)
    # A card that changes while the first close is out: a correction on it reaches the page's reads, which no longer
    # agree with the version Close all was armed on, so no close is sent for it and it is counted as not closed; closed
    # on the phone meanwhile, it closes again quietly and counts as closed. Each case in both colour modes.
    got = {}
    for how in ("a correction", "closed elsewhere"):
        for scheme in ("dark", "light"):
            ctx, page, mode, errors = open_page(browser, url, data=two, scheme=scheme, hold="/close")
            mark_all(page).click()
            page.wait_for_timeout(200)
            close_btn(page).click()
            page.wait_for_timeout(100)
            close_btn(page).click()
            for _ in range(40):
                if "held" in mode:
                    break
                page.wait_for_timeout(50)
            held = mode.get("held")
            held_first = held[0].request.url.split("/api/cards/", 1)[1].split("/")[0] if held else ""
            other = "b1" if held_first == "r1" else "r1"
            changed = copy.deepcopy(two)
            before = THREADS[other]
            fixed = entry(other, "mfix", "reply", "worker-7c", "Correction: it changed.", 5)
            if how == "a correction":
                THREADS[other] = [*before, fixed]
                for r in changed["waiting"]["replies"]:
                    if r["card"]["id"] == other:
                        r["last"] = fixed
            else:
                gone = next(c for c in changed["cards"]["cards"] if c["id"] == other)
                changed["cards"]["cards"] = [c for c in changed["cards"]["cards"] if c["id"] != other]
                changed["waiting"]["replies"] = [r for r in changed["waiting"]["replies"] if r["card"]["id"] != other]
                changed["closed"]["cards"].append({**gone, "state": "closed"})
            try:
                mode["data"] = changed
                poll(page)
                mode["hold"] = None
                if held:
                    held[0].fulfill(content_type="application/json", body=json.dumps(dict(card=dict(id=held_first, state="closed"))))
                page.wait_for_timeout(600)
            finally:
                THREADS[other] = before
            got[(how, scheme)] = (bool(held), closes(mode), toast(page))
            ctx.close()
    ok = all(v[0] and (
        len(v[1]) == 1 and "Closed 1 card. Not closed: 1 card. A newer reply came in." in v[2] if h == "a correction"
        else v[1] == ["cards/b1/close", "cards/r1/close"] and "Closed 2 cards." in v[2] and "Not closed" not in v[2])
        for (h, _), v in got.items())
    row("a card that changes while Close all is out is counted as not closed after a correction, and as closed when it was closed elsewhere", ok and len(got) == 4, got)

    # While any menu, popover or dialog is open, card keys do nothing. Each surface is tried on a fresh page with r1 open,
    # so one key that slips through cannot hide what the next surface does.
    def blur(page):
        page.evaluate("document.activeElement.blur()")

    def more_on_keys(page):
        page.locator("#fd-bar-more").click()
        page.locator("#fd-keys").focus()
    surfaces = [
        ("bar More, focus on More", 1024, lambda page: page.locator("#fd-bar-more").click()),
        ("bar More, focus on Keyboard shortcuts", 1024, more_on_keys),
        ("card More, focus on the page", 1024, lambda page: (page.locator("#fd-detail .fd-morebtn").click(), blur(page))),
        ("lane menu, focus on the page", 1440, lambda page: (page.locator("#fd-lane").click(), blur(page))),
        ("place picker, focus on the page", 1440, lambda page: (page.locator("#fd-place").click(), blur(page))),
    ]
    tried = []
    for where, width, open_it in surfaces:
        ctx, page, mode, errors = open_page(browser, url, width=width, height=900, size="lg" if width == 1024 else "sm")
        page.locator(".fd-row[data-sel='card:r1']").click()
        page.wait_for_timeout(450)
        open_it(page)
        for k in ("e", "u", "j"):
            page.keyboard.press(k)
        page.wait_for_timeout(150)
        tried.append((where, page.evaluate(picked), closes(mode)))
        ctx.close()
    bad = [t for t in tried if t[1] != "card:r1" or t[2]]
    row("with any menu or picker open, e, u and j leave the open card alone", len(tried) == 5 and not bad, bad or tried)

    # The open card's More menu opens in the page's floating layer, so the card behind it is inert: Shift+Tab never
    # reaches its buttons while the menu is open, a button cannot take focus, and a click only closes the menu. On an
    # answer the button behind is Done; on a card out with an agent it is Withdraw.
    MENU_STATE = """(sel) => { const m = document.querySelector('.fd-more-menu:not([hidden])'); const a = document.activeElement;
        return {open: !!m, inMenu: !!(m && m.contains(a)), onTarget: !!(a && a.matches(sel)), inert: document.querySelector('#fd-detail').inert}; }"""
    more_targets = (("an answer", "card:r1", "#fd-detail [data-act='done']"), ("a card with an agent", "card:f2", "#fd-detail .fd-actions button"))
    got = {}
    for i, (case, key, target) in enumerate(more_targets):
        for j, how in enumerate(("Shift+Tab then Enter", "focus then Enter", "a click")):
            scheme = ("dark", "light")[(i + j) % 2]
            ctx, page, mode, errors = open_page(browser, url, scheme=scheme)
            page.locator(f".fd-row[data-sel='{key}']").click()
            page.wait_for_timeout(300)
            page.locator("#fd-detail .fd-morebtn").click()
            page.wait_for_timeout(100)
            opened = page.evaluate(MENU_STATE, target)
            if how == "Shift+Tab then Enter":
                page.wait_for_timeout(400)
                shot(page, f"card-more-open-inert-{case.split()[1]}-{scheme}-1440", full=False)
            strays = []
            if how == "Shift+Tab then Enter":
                for _ in range(12):
                    page.keyboard.press("Shift+Tab")
                    now_ = page.evaluate(MENU_STATE, target)
                    if not now_["open"]:
                        break
                    if not now_["inMenu"]:
                        strays.append(page.evaluate("document.activeElement.textContent.trim().slice(0, 20)"))
                    if now_["onTarget"]:
                        page.keyboard.press("Enter")
                        break
            elif how == "focus then Enter":
                page.evaluate(f"document.querySelector(\"{target}\").focus()")
                strays = [1] if page.evaluate(MENU_STATE, target)["onTarget"] else []
                page.keyboard.press("Enter")
            else:
                box = page.locator(target).first.bounding_box()
                page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            page.wait_for_timeout(400)
            after = page.evaluate(MENU_STATE, target)
            armed_now = page.locator("#fd-detail .fd-actions button", has_text="Confirm withdraw").count()
            got[(case, how)] = (opened["open"] and opened["inert"] and opened["inMenu"], not strays, closes(mode) == [], armed_now == 0, page.evaluate(picked) == key, not after["open"] or after["inert"], strays)
            ctx.close()
    # At 1024 an open card dims the work behind it, and a click on that dimmed work closes the card. While a menu or the
    # place picker is open over the card, the dimmed work is inert: the click closes only the menu or picker, the card
    # stays open and its answer unread, and the next click closes the card.
    scrim_opens = (
        ("the Move picker", lambda page: (page.locator("#fd-detail .fd-morebtn").click(), page.locator(".fd-more-menu [data-act='move']").click())),
        ("the Copy picker", lambda page: (page.locator("#fd-detail .fd-morebtn").click(), page.locator(".fd-more-menu [data-act='copy']").click())),
        ("the More menu", lambda page: page.locator("#fd-detail .fd-morebtn").click()),
    )
    scrim_got = {}
    for i, (case, open_it) in enumerate(scrim_opens):
        scheme = ("dark", "light")[i % 2]
        ctx, page, mode, errors = open_page(browser, url, width=1024, height=800, scheme=scheme)
        page.locator(".fd-row[data-sel='card:r1']").click()
        page.wait_for_timeout(300)
        open_it(page)
        page.wait_for_timeout(400)
        up = page.locator(".fd-picker:not([hidden]), .fd-more-menu:not([hidden])").count()
        if case == "the Move picker":
            shot(page, f"move-picker-over-dimmed-work-{scheme}-1024", full=False)
        page.mouse.click(60, 500)
        page.wait_for_timeout(300)
        first = (page.locator(".fd-picker:not([hidden]), .fd-more-menu:not([hidden])").count(), page.locator("#fd-detail").is_visible(), page.evaluate(picked),
                 [m for m in marks_sent(mode) if m.startswith("card:r1")])
        page.mouse.click(60, 500)
        page.wait_for_timeout(300)
        scrim_got[case] = (up == 1, first[0] == 0, first[1], first[2] == "card:r1", first[3] == [], page.locator("#fd-detail").is_hidden(), first)
        ctx.close()
    row("at 1024 a click on the dimmed work under the Move or Copy picker or the More menu closes only that layer; the card stays open and unread, and the next click closes it",
        len(scrim_got) == 3 and all(all(v[:6]) for v in scrim_got.values()), scrim_got)
    row("with the open card's More menu open, the card behind is inert: Shift+Tab, focus and Enter, or a click never reach its Done or Withdraw",
        len(got) == 6 and all(all(v[:6]) for v in got.values()), {k: v for k, v in got.items() if not all(v[:6])} or got)

    # The same holds for a layer that takes the card's place: the keys sheet, however it was opened and wherever focus
    # sits, and the settings window. The card stays picked behind it, so a key that slipped through would close it.
    def keys_by_button(page):
        page.locator("#fd-keys").click()
        page.locator("#fd-detail .fd-detail-head button[aria-label='Close']").focus()

    def keys_from_more(page):
        page.locator("#fd-bar-more").click()
        page.locator("#fd-keys").click()
    layers = [
        ("keys sheet from ?, focus on the page", 1440, lambda page: (blur(page), page.keyboard.press("?"))),
        ("keys sheet from its button, focus on the sheet's Close", 1440, keys_by_button),
        ("keys sheet from the bar's More", 1024, keys_from_more),
        ("settings window", 1440, lambda page: (blur(page), page.keyboard.press(","))),
    ]
    tried = []
    for where, width, open_it in layers:
        ctx, page, mode, errors = open_page(browser, url, width=width, height=900, size="lg" if width == 1024 else "sm")
        page.locator(".fd-row[data-sel='card:r1']").click()
        page.wait_for_timeout(450)
        open_it(page)
        page.wait_for_timeout(150)
        up = page.locator("#fd-detail .fd-keys").count() + page.locator(".fd-settings[role=dialog]").count()
        for k in ("e", "u", "x"):
            page.keyboard.press(k)
        page.wait_for_timeout(300)
        tried.append((where, up, page.evaluate(picked), closes(mode)))
        ctx.close()
    bad = [t for t in tried if t[1] != 1 or t[2] != "card:r1" or t[3]]
    row("with the keys sheet or settings over a picked card, e, u and x leave it alone", len(tried) == 4 and not bad, bad or tried)

    # Enter on another card's row, table row or timeline event opens nothing under the keys sheet, so the open answer
    # is neither left nor marked read behind it.
    tried = []
    for view, mine, other in (("list", ".fd-row[data-sel='card:r1']", ".fd-row[data-sel='card:f2']"), ("table", ".fd-tr[data-sel='card:r1']", ".fd-tr[data-sel='card:f2']"),
                              ("recent", ".fd-event[data-sel='card:r1']", ".fd-event[data-sel='card:d1']")):
        ctx, page, mode, errors = open_page(browser, url, view=view)
        page.locator(mine).first.click()
        page.wait_for_timeout(400)
        page.locator(other).first.focus()
        page.keyboard.press("?")
        page.wait_for_timeout(150)
        page.keyboard.press("Enter")
        page.wait_for_timeout(300)
        tried.append((view, page.locator("#fd-detail .fd-keys").count(), page.evaluate("document.querySelector('#fd-view .is-sel')?.dataset.sel"), [m for m in marks_sent(mode) if m.startswith("card:r1")]))
        ctx.close()
    bad = [t for t in tried if t[1] != 1 or t[2] != "card:r1" or t[3]]
    row("under the keys sheet, Enter on another card's row, table row or timeline event opens nothing and marks nothing read", len(tried) == 3 and not bad, bad or tried)

    # Under the keys sheet the page behind is inert, so a button focused before it opened cannot be pressed with Enter
    # or Space, and the arrow keys and j and k move nothing: the open answer is neither closed, left nor marked read.
    # When the sheet closes the page is live again.
    INERT_NOW = "['.kit-bar', '#fd-rail', '#fd-main'].map((s) => document.querySelector(s).inert)"
    tried = []
    for scheme in ("dark", "light"):
        for focus_on, press in (("a row's Mark done", "Enter"), ("a row's Mark done", " "), ("Close all", "Enter"), ("the page", "ArrowDown"), ("the page", "ArrowUp"), ("the page", "j")):
            ctx, page, mode, errors = open_page(browser, url, scheme=scheme, data=two)
            page.locator(".fd-row[data-sel='card:r1']").click()
            page.wait_for_timeout(400)
            if focus_on == "a row's Mark done":
                page.locator(".fd-row[data-sel='card:b1']").hover()
                page.locator(".fd-row[data-sel='card:b1'] button[aria-label='Mark done']").focus()
            elif focus_on == "Close all":
                mark_all(page).click()
                page.wait_for_timeout(200)
                close_btn(page).focus()
            else:
                blur(page)
            page.wait_for_timeout(100)
            marked = len(marks_sent(mode))
            page.keyboard.press("?")
            page.wait_for_timeout(150)
            behind = page.evaluate(INERT_NOW)
            if press == "ArrowDown" and focus_on == "the page":
                shot(page, f"keys-sheet-inert-over-card-{scheme}-1440", full=False)
            page.keyboard.press(press)
            page.keyboard.press(press)
            page.wait_for_timeout(300)
            sheet, sel = page.locator("#fd-detail .fd-keys").count(), page.evaluate(picked)
            page.keyboard.press("Escape")
            page.wait_for_timeout(150)
            tried.append((scheme, focus_on, press, behind, sheet, sel, closes(mode), [m for m in marks_sent(mode)[marked:] if m.startswith("card:r1")], page.evaluate(INERT_NOW)))
            ctx.close()
    bad = [t for t in tried if t[3] != [True, True, True] or t[4] != 1 or t[5] != "card:r1" or t[6] or t[7] or t[8] != [False, False, False]]
    row("under the keys sheet the page is inert: Enter or Space on a focused Mark done or Close all and the arrow keys, j and k do nothing, and it is live once the sheet closes",
        len(tried) == 12 and not bad, bad or tried[:2])

    # The Use chip caps its name and fades it, so it stays inside the capture box.
    long_place = "/Users/someone/Code/" + "p" * 100
    far = copy.deepcopy(FULL)
    far["projects"]["projects"].append(dict(slug="p" * 100, path=long_place, live=[], open=1, held=0))
    far["cards"]["cards"].append(card("lp1", "task", "A card in the long place", "claimed", project=long_place))
    for width in (821, 1024):
        for scheme in ("dark", "light"):
            ctx, page, mode, errors = open_page(browser, url, width=width, height=900, size="lg", scheme=scheme, data=far)
            page.locator(f".fd-placecard[data-place='{long_place}']").click()
            page.wait_for_timeout(200)
            stray = page.evaluate(HUGE_CONTROLS)
            use = page.locator("#fd-use")
            faded = use.count() == 1 and "is-long" in (use.locator(".fd-chip-name").get_attribute("class") or "") if use.locator(".fd-chip-name").count() else False
            row(f"at Large text and {width} a Use chip for a 100-character place stays inside the capture box and fades its name ({scheme})", use.count() == 1 and not stray and faded, (use.count(), stray, faded))
            if width == 821:
                shot(page, f"capture-use-long-large-{scheme}-821", full=False)
            ctx.close()

    # The note that says a place is the only one shown caps a long place name and fades it, so the note stays inside its box.
    NOTE_EDGES = """() => { const n = document.querySelector('.fd-filter'), b = n.getBoundingClientRect();
        const name = n.querySelector('.fd-filter-name');
        const out = [...n.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > b.right + 0.5).map((e) => e.className || e.tagName);
        return { out, right: b.right, noteScroll: n.scrollWidth - n.clientWidth, faded: !!name && name.classList.contains('is-long'), text: n.innerText.split('\\n')[0] }; }"""
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, width=821, height=900, size="lg", scheme=scheme, data=far)
        page.locator(f".fd-placecard[data-place='{long_place}']").click()
        page.wait_for_timeout(250)
        edges = page.evaluate(NOTE_EDGES)
        row(f"at Large text and 821 the Showing only note for a 100-character place stays inside its box and fades the name ({scheme})",
            not edges["out"] and edges["noteScroll"] <= 0 and edges["faded"] and edges["text"].startswith("Showing only ") and page.locator(".fd-filter .kit-btn").is_visible(), edges)
        shot(page, f"filter-note-long-large-{scheme}-821", full=False)
        ctx.close()

    # Widening both panes stops where the middle column still fits the capture box at the current text size.
    def widen(page):
        page.locator("[data-resize='rail']").focus()
        for _ in range(12):
            page.keyboard.press("Shift+ArrowRight")
        page.locator("[data-resize='detail']").focus()
        for _ in range(12):
            page.keyboard.press("Shift+ArrowLeft")
        page.wait_for_timeout(200)
    for width, scheme in ((1181, "dark"), (1181, "light"), (1440, "dark")):
        ctx, page, mode, errors = open_page(browser, url, width=width, height=900, size="lg", scheme=scheme)
        page.wait_for_timeout(300)
        widen(page)
        stray = page.evaluate(HUGE_CONTROLS)
        over = page.evaluate(OVERFLOW)
        row(f"at Large text and {width}, widening both panes leaves every capture control inside the box, and the pane's own inside the pane ({scheme})", not stray and over["page"] <= 0 and not over["detail"] and page.locator("#fd-detail").is_visible(), (stray, over))
        if width == 1181:
            shot(page, f"panes-wide-large-{scheme}-1181", full=False)
        ctx.close()
    ctx, page, mode, errors = open_page(browser, url, width=1181, height=900, size="sm")
    page.wait_for_timeout(300)
    widen(page)
    page.locator("[data-resize='detail']").blur()
    page.keyboard.press(",")
    page.locator(".fd-settings [data-setting='size'] [data-pick='lg']").click()
    page.keyboard.press("Escape")
    page.wait_for_timeout(200)
    stray = page.evaluate(HUGE_CONTROLS)
    row("panes widened at Small text give way when the text goes Large, so the capture box still fits", not stray, stray)
    ctx.close()

    # Each pane separator reads out the range its arrows can reach: pushed all the way, its value is its minimum or maximum.
    SEP = "(id) => { const h = document.querySelector(`[data-resize='${id}']`); return ['aria-valuenow', 'aria-valuemin', 'aria-valuemax'].map((a) => Number(h.getAttribute(a))); }"
    narrow_key = dict(rail="Shift+ArrowLeft", detail="Shift+ArrowRight")
    wide_key = dict(rail="Shift+ArrowRight", detail="Shift+ArrowLeft")
    got = {}
    for size in ("sm", "lg"):
        ctx, page, mode, errors = open_page(browser, url, width=1440, height=900, size=size)
        page.wait_for_timeout(300)
        for pane in ("rail", "detail"):
            page.locator(f"[data-resize='{pane}']").focus()
            for _ in range(20):
                page.keyboard.press(narrow_key[pane])
            low = page.evaluate(SEP, pane)
            for _ in range(20):
                page.keyboard.press(wide_key[pane])
            high = page.evaluate(SEP, pane)
            got[(size, pane)] = (low, high, abs(low[0] - low[1]) <= 1 and abs(high[0] - high[2]) <= 1 and low[1] < high[2])
        if size == "sm":
            # Narrowed at Small, then Large: the minimum read out grows with the text, and the pane is held to it.
            page.locator("[data-resize='detail']").focus()
            for _ in range(20):
                page.keyboard.press(narrow_key["detail"])
            before = page.evaluate(SEP, "detail")
            page.locator("[data-resize='detail']").blur()
            page.keyboard.press(",")
            page.locator(".fd-settings [data-setting='size'] [data-pick='lg']").click()
            page.keyboard.press("Escape")
            page.wait_for_timeout(250)
            after = page.evaluate(SEP, "detail")
            got[("sm then lg", "detail")] = (before, after, after[1] > before[1] and abs(after[0] - after[1]) <= 1)
        ctx.close()
    row("each pane separator, pushed all the way at Small and Large text, reads its real minimum and maximum, and a text size change moves the minimum with it", all(v[2] for v in got.values()), got)

    # A follow-up and a progress note after the answer leave the answer in the lead, and leaving marks it read.
    saved = THREADS["r1"]
    for leave in ("another card", "Escape"):
        ctx, page, mode, errors = open_page(browser, url)
        page.wait_for_timeout(300)
        try:
            THREADS["r1"] = [*saved, entry("r1", "m12", "sent", "user", "And the staging port?", 60), entry("r1", "m13", "progress", "worker-7c", "Looking at staging now.", 5)]
            poll(page)
            lead_now = page.locator("#fd-detail .fd-newest").inner_text()
            if leave == "Escape":
                page.evaluate("document.activeElement.blur()")
                page.keyboard.press("Escape")
            else:
                page.locator(".fd-row[data-sel='card:f2']").click()
            page.wait_for_timeout(300)
        finally:
            THREADS["r1"] = saved
        row(f"after a follow-up and a progress note, the answer still leads, and leaving by {leave} marks it read", "listens on 3999" in lead_now and "Looking at staging" not in lead_now and "card:r1:m9" in marks_sent(mode) and group_of(page, "card:r1") == "read", (lead_now[:40], marks_sent(mode), group_of(page, "card:r1")))
        ctx.close()

    # The newest reply leads and counts read on leaving; opening an older reply under Earlier on this card never takes
    # the place of a newer one already drawn.
    unfold = lambda page, words: page.locator("#fd-detail .fd-earlier-item", has_text=words).locator(".fd-earlier-head").click()
    progress_led = [*saved, entry("r1", "m12", "sent", "user", "And the staging port?", 60), entry("r1", "m13", "progress", "worker-7c", "Looking at staging now.", 5)]
    newer_led = [*saved, entry("r1", "m12", "sent", "user", "And the staging port?", 60), entry("r1", "m14", "reply", "worker-7c", "Staging is on 4100.", 5)]
    newest_led = copy.deepcopy(FULL)
    newest_led["waiting"]["replies"][0]["last"] = newer_led[-1]
    got = {}
    # Keep unread and a reopen in the same tab find the thread already loaded, and the answer still leads over the note.
    for case, thread, data in (("kept, reopened, unopened", progress_led, FULL), ("older opened", newer_led, newest_led)):
        THREADS["r1"] = thread
        try:
            ctx, page, mode, errors = open_page(browser, url, data=data)
            page.wait_for_timeout(300)
            if case.startswith("kept"):
                blur(page)
                page.keyboard.press("u")
                page.wait_for_timeout(200)
                page.locator(".fd-row[data-sel='card:r1']").click()
                page.wait_for_timeout(300)
            if not case.endswith("unopened"):
                unfold(page, "It listens on 3999")
                page.wait_for_timeout(150)
            blur(page)
            page.keyboard.press("Escape")
            page.wait_for_timeout(300)
            got[case] = ([m for m in marks_sent(mode) if m.startswith("card:r1")], group_of(page, "card:r1"))
            ctx.close()
        finally:
            THREADS["r1"] = saved
    row("after Keep unread and a reopen the answer leads over a later note and counts read on leaving; an older one opened never replaces a newer one drawn",
        got == {"kept, reopened, unopened": (["card:r1:m9"], "read"), "older opened": (["card:r1:m14"], "read")}, got)

    # Closing Settings puts focus back on what opened it, or on More when that is now folded away.
    ctx, page, mode, errors = open_page(browser, url, width=1024, height=900, size="lg")
    page.locator("#fd-bar-more").click()
    page.locator("#fd-settings-btn").focus()
    page.keyboard.press("Enter")
    page.wait_for_timeout(300)
    opened = page.locator(".fd-settings[role=dialog]").is_visible()
    page.keyboard.press("Escape")
    page.wait_for_timeout(150)
    via_more = page.evaluate("document.activeElement.id || document.activeElement.tagName")
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url)
    page.locator("#fd-settings-btn").click()
    page.wait_for_timeout(300)
    page.keyboard.press("Escape")
    page.wait_for_timeout(150)
    via_gear = page.evaluate("document.activeElement.id || document.activeElement.tagName")
    page.locator(".fd-row[data-sel='card:f2']").focus()
    page.keyboard.press("s")
    page.wait_for_timeout(300)
    page.keyboard.press("Escape")
    page.wait_for_timeout(150)
    via_row = page.evaluate("document.activeElement.dataset.sel || document.activeElement.tagName")
    row("closing Settings returns focus to More, the gear or the row that opened it", opened and via_more == "fd-bar-more" and via_gear == "fd-settings-btn" and via_row == "card:f2", (opened, via_more, via_gear, via_row))
    ctx.close()

    # Closing the bar's More closes the Display menu opened from it, so nothing invisible is left holding the keys.
    def more_by_enter(page):
        page.locator("#fd-bar-more").focus()
        page.keyboard.press("Enter")
    shut_ways = {"Enter on More": more_by_enter, "a click on More": lambda page: page.locator("#fd-bar-more").click()}
    got = {}
    for how, shut in shut_ways.items():
        ctx, page, mode, errors = open_page(browser, url, width=1024, height=900, size="lg")
        page.wait_for_timeout(200)
        page.locator("#fd-bar-more").click()
        page.locator("#fd-size").click()
        opened = page.locator("#fd-size-menu").is_visible()
        shut(page)
        page.wait_for_timeout(100)
        left_open = page.evaluate("!document.getElementById('fd-size-menu').hidden")
        page.keyboard.press("/")
        page.wait_for_timeout(100)
        got[how] = (opened, left_open, page.evaluate("document.activeElement.id"))
        ctx.close()
    row("closing the bar's More by Enter or by a click closes Display with it, and / then opens Find", all(v == (True, False, "fd-search") for v in got.values()), got)

    # A control that has focus when the bar folds it under More hands focus to More, not to the page.
    def large_by_keys(page):
        page.locator("#fd-size").click()
        page.locator("#fd-size-menu [data-size='lg']").focus()
        page.keyboard.press("Enter")

    def large_by_click(page):
        page.locator("#fd-size").click()
        page.locator("#fd-size-menu [data-size='lg']").click()

    def narrower_window(page):
        page.locator("#fd-keys").focus()
        page.set_viewport_size(dict(width=1024, height=900))
    fold_ways = [("Large chosen by keys at 1024", "sm", 1024, large_by_keys), ("Large chosen by a click at 1024", "sm", 1024, large_by_click),
                 ("the window narrowed to 1024 with focus on Keyboard shortcuts", "lg", 1440, narrower_window)]
    got = {}
    for how, size, width, fold in fold_ways:
        ctx, page, mode, errors = open_page(browser, url, width=width, height=900, size=size)
        page.wait_for_timeout(200)
        wide = page.evaluate("!document.querySelector('.fd-bar').classList.contains('is-low')")
        fold(page)
        page.wait_for_timeout(250)
        got[how] = (wide, page.evaluate("document.querySelector('.fd-bar').classList.contains('is-low')"), page.evaluate("document.activeElement.id || document.activeElement.tagName"))
        ctx.close()
    row("when the bar folds the control that has focus under More, focus moves to More", all(v == (True, True, "fd-bar-more") for v in got.values()), got)

    # A refit that hides the Display button closes its menu, so / still opens Find; focus inside the menu goes to More.
    got = {}
    for how in ("focus in the menu", "focus on the page"):
        ctx, page, mode, errors = open_page(browser, url, width=1440, height=900, size="lg")
        page.wait_for_timeout(200)
        page.locator("#fd-size").click()
        opened = page.locator("#fd-size-menu").is_visible()
        if how == "focus on the page":
            page.evaluate("document.activeElement.blur()")
        page.set_viewport_size(dict(width=1024, height=900))
        page.wait_for_timeout(250)
        low = page.evaluate("document.querySelector('.fd-bar').classList.contains('is-low')")
        shut = page.evaluate("document.getElementById('fd-size-menu').hidden")
        focus = page.evaluate("document.activeElement.id || document.activeElement.tagName")
        page.keyboard.press("/")
        page.wait_for_timeout(100)
        got[how] = (opened, low, shut, focus, page.evaluate("document.activeElement.id"))
        ctx.close()
    row("narrowing the window until Display folds under More closes the Display menu; / then opens Find, and focus from the menu goes to More",
        got.get("focus in the menu") == (True, True, True, "fd-bar-more", "fd-search") and got.get("focus on the page", ())[:3] == (True, True, True) and got["focus on the page"][4] == "fd-search", got)

    # A refit that removes More hands its focus to the first control it held, now in the bar.
    got = {}
    for how in ("More closed", "More open"):
        ctx, page, mode, errors = open_page(browser, url, width=1024, height=900, size="lg")
        page.wait_for_timeout(200)
        if how == "More open":
            page.locator("#fd-bar-more").click()
        page.locator("#fd-bar-more").focus()
        low = page.evaluate("document.querySelector('.fd-bar').classList.contains('is-low')")
        page.set_viewport_size(dict(width=1440, height=900))
        page.wait_for_timeout(250)
        got[how] = (low, page.evaluate("document.querySelector('.fd-bar').classList.contains('is-low')"), page.evaluate("document.activeElement.id || document.activeElement.tagName"))
        ctx.close()
    row("widening the window until More goes hands its focus to Keyboard shortcuts, with More closed or open", all(v == (True, False, "fd-keys") for v in got.values()), got)

    # Find follows the same rule: when a refit swaps the Find button for the search field, focus goes to the field. Going
    # the other way the field being typed in stays open, so focus stays in it. At either text size.
    got = {}
    for size in ("sm", "lg"):
        for start, end, focus_on in ((390, 1440, "fd-find"), (1440, 390, "fd-search")):
            ctx, page, mode, errors = open_page(browser, url, width=start, height=900, size=size)
            page.wait_for_timeout(200)
            page.locator(f"#{focus_on}").focus()
            had = page.evaluate("document.activeElement.id")
            page.set_viewport_size(dict(width=end, height=900))
            page.wait_for_timeout(250)
            got[(size, start, end)] = (had, page.evaluate("document.activeElement.id || document.activeElement.tagName"),
                                      page.evaluate("document.activeElement.getClientRects().length > 0"))
            ctx.close()
    row("a refit that hides Find hands focus to the search field, and narrowing keeps it in the field, at Small and Large text",
        len(got) == 4 and all(v[0] and v[1] == "fd-search" and v[2] for v in got.values()), got)

    # Text size, from the bar's menu, re-fits the bar at once, both ways.
    FIT = """() => { const bar = document.querySelector('.fd-bar'); const t = document.querySelector('[data-kit-theme]'); const r = t.getBoundingClientRect();
      return {over: bar.scrollWidth - bar.clientWidth, right: t.offsetParent ? Math.round(r.right) : 0, low: bar.classList.contains('is-low')}; }"""
    ctx, page, mode, errors = open_page(browser, url, width=1024, height=900, size="sm")
    page.wait_for_timeout(200)
    page.locator("#fd-size").click()
    page.locator("#fd-size-menu [data-size='lg']").click()
    big = page.evaluate(FIT)
    if page.locator("#fd-bar-more").is_visible():
        page.locator("#fd-bar-more").click()
    page.locator("#fd-size").click()
    page.locator("#fd-size-menu [data-size='sm']").click()
    small = page.evaluate(FIT)
    row("changing text size from the bar re-fits it at once: Large folds rare controls under More, Small brings them back", big["over"] <= 1 and big["right"] <= 1024 and big["low"] and small["over"] <= 1 and not small["low"], (big, small))
    ctx.close()

    # The phone header keeps one row: low-use controls go under More when they do not fit.
    PHONE_BAR = """() => { const bar = document.querySelector('.fd-bar');
      const live = [...bar.children, ...document.querySelectorAll('#fd-bar-low > *')].filter(e => e.offsetParent && !e.matches('.fd-views, .fd-search'));
      const mids = live.map(e => { const r = e.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2); });
      const more = document.getElementById('fd-bar-more');
      return {spread: Math.max(...mids) - Math.min(...mids), page: document.documentElement.scrollWidth - document.documentElement.clientWidth, more: !!more.offsetParent}; }"""
    REACH = """() => { const t = document.querySelector('[data-kit-theme]'); if (!t.offsetParent) return false; const r = t.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.right <= innerWidth && !!(hit && t.contains(hit)); }"""
    for width, scheme in ((320, "dark"), (320, "light"), (390, "dark")):
        ctx, page, mode, errors = open_page(browser, url, width=width, height=760, size="lg", scheme=scheme, phone=True)
        page.wait_for_timeout(200)
        bar = page.evaluate(PHONE_BAR)
        shot(page, f"phone-header-large-{scheme}-{width}", full=False)
        reach = page.evaluate(REACH)
        if not reach and bar["more"]:
            page.locator("#fd-bar-more").tap()
            page.wait_for_timeout(150)
            shot(page, f"phone-header-more-open-large-{scheme}-{width}", full=False)
            reach = page.evaluate(REACH)
        row(f"at Large text the {width} phone header is one row, and the theme switch is reachable ({scheme})", bar["spread"] <= 4 and bar["page"] <= 0 and reach, (bar, reach))
        ctx.close()

    # Age labels never wrap; a crowded row head fades instead.
    WRAPS = """() => ({times: [...document.querySelectorAll('#fd-view .fd-time')].filter(e => e.offsetParent).filter(e => e.getBoundingClientRect().height > parseFloat(getComputedStyle(e).fontSize) * 1.9).map(e => e.textContent),
      heads: [...document.querySelectorAll('#fd-view .fd-cardhead, #fd-view .fd-linetop')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.closest('[data-sel]')?.dataset.sel)})"""
    for look, scheme in (("bento", "dark"), ("bento", "light"), ("deck", "dark"), ("strips", "dark")):
        ctx, page, mode, errors = open_page(browser, url, width=821, height=900, size="lg", scheme=scheme, look=look, data=two)
        page.wait_for_timeout(200)
        got = page.evaluate(WRAPS)
        row(f"at Large text and 821 no age label wraps and no row head overflows ({look}, {scheme})", not got["times"] and not got["heads"], got)
        shot(page, f"tile-heads-large-{look}-{scheme}-821", full=False)
        ctx.close()


def draft_tab_notes(url, browser):
    """Drafts belong to one tab: a reload of that tab gives its words back, no other tab ever sees or ends them, and words
    the tab's storage refuses stay on screen with a note that a reload would lose them."""
    follow_box = "#fd-detail [data-keeps='followup']"
    send_btn = "#fd-detail .fd-reply-foot .fd-send"
    rename_box = ".fd-picker .fd-pick-rename"
    note = "#fd-detail .fd-unsaved"
    toast = lambda page: page.locator("#fd-sent").inner_text()
    texts = lambda mode, path: [q[1].get("text") for q in posts_to(mode, path)]

    def open_row(page, sel):
        page.locator(f".fd-row[data-sel='{sel}']").click()
        page.wait_for_timeout(250)

    def reload_page(page):
        page.reload()
        page.wait_for_selector(".fd-row")
        page.wait_for_timeout(300)

    def open_picker_name(page):
        page.locator("#fd-place").click()
        page.locator(f".fd-picker [data-pick='{B}']").hover()
        page.locator(f".fd-picker [data-pick='{B}'] .fd-pick-edit").click()

    # Two tabs on one card each keep their own words. The second tab opens the box empty, a reload of either brings back
    # only its own words, and a send from one leaves the other's words alone; the same for a place's new name. Drafts a
    # test build left in shared storage are cleared on load and never show.
    got = {}
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, scheme=scheme)
        try:
            page.evaluate("""localStorage.setItem('fd-draft:followup:f2', 'Left by a test build');
                localStorage.setItem('fd-draft:followup:f2:abc', JSON.stringify({text: 'Left by a test build', at: 1}));
                localStorage.setItem('fd-words-before-reload', JSON.stringify({replies: {'card:f2': 'Left by a test build'}}))""")
            reload_page(page)
            leftover = page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('fd-draft:') || k === 'fd-words-before-reload')")
            open_row(page, "card:f2")
            fresh = page.locator(follow_box).evaluate("e => e.value")
            page.locator(follow_box).fill("Check billing")
            other = second_tab(ctx, url, mode)
            open_row(other, "card:f2")
            seen = other.locator(follow_box).evaluate("e => e.value")
            shot(other, f"drafts-second-tab-{scheme}-1440", full=False)
            other.locator(follow_box).fill("Check auth")
            reload_page(page)
            open_row(page, "card:f2")
            own = page.locator(follow_box).evaluate("e => e.value")
            shot(page, f"drafts-reload-own-{scheme}-1440", full=False)
            other.locator(send_btn).click()
            other.wait_for_timeout(400)
            after_send = page.locator(follow_box).evaluate("e => e.value")
            reload_page(page)
            open_row(page, "card:f2")
            after_reload = page.locator(follow_box).evaluate("e => e.value")
            reload_page(other)
            open_row(other, "card:f2")
            sender = other.locator(follow_box).evaluate("e => e.value")
            open_picker_name(page)
            page.locator(rename_box).fill("billing-v2")
            open_picker_name(other)
            name_seen = other.locator(rename_box).evaluate("e => e.value")
            other.locator(rename_box).fill("billing-v3")
            page.locator(rename_box).press("Enter")
            page.wait_for_timeout(400)
            reload_page(other)
            open_picker_name(other)
            name_back = other.locator(rename_box).evaluate("e => e.value")
            renamed = [q[1].get("name") for q in posts_to(mode, "places")]
            want = ([], "", "", "Check billing", "Check billing", "Check billing", "", ["Check auth"], "billing-service", "billing-v3", ["billing-v2"])
            have = (leftover, fresh, seen, own, after_send, after_reload, sender, texts(mode, "cards/f2/followup"), name_seen, name_back, renamed)
            got[scheme] = (have == want and not errors, have, errors)
        except Exception as e:
            got[scheme] = (False, repr(e)[:200])
        ctx.close()
    row("two tabs on one card or place each keep their own words: the second opens empty, a reload brings back only its own words, and a send or rename in one leaves the other's",
        all(v[0] for v in got.values()), {k: v for k, v in got.items() if not v[0]} or sorted(got))

    # A write the tab's storage refuses keeps the words on screen and in the tab, and the box says a reload would lose
    # them. The note stays after leaving the card and coming back, and goes once a write is taken.
    got = {}
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, scheme=scheme)
        try:
            page.evaluate("""() => { window.fdSet = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) {
                if (this === sessionStorage) throw new DOMException('full', 'QuotaExceededError'); return window.fdSet.call(this, k, v); }; }""")
            open_row(page, "card:f2")
            before = page.locator(note).count()
            page.locator(follow_box).fill("Words the browser refuses to store")
            told = page.locator(note).inner_text() if page.locator(note).count() else ""
            # The note fits beside the box's own controls: Send stays usable and inside the box, and the box inside the pane.
            fits = page.evaluate("""() => { const b = document.querySelector('#fd-detail .fd-reply-box').getBoundingClientRect();
                const s = document.querySelector('#fd-detail .fd-reply-foot .fd-send'); const r = s.getBoundingClientRect();
                const pane = document.querySelector('#fd-detail').getBoundingClientRect();
                return !s.disabled && r.right <= b.right + 1 && b.right <= Math.min(pane.right, innerWidth) + 1; }""")
            shot(page, f"drafts-not-saved-{scheme}-1440", full=False)
            open_row(page, "card:f4")
            open_row(page, "card:f2")
            back = page.locator(follow_box).evaluate("e => e.value")
            still = page.locator(note).count()
            page.evaluate("() => { Storage.prototype.setItem = window.fdSet; }")
            page.locator(follow_box).press("End")
            page.locator(follow_box).press_sequentially(", now kept")
            gone = page.locator(note).count()
            reload_page(page)
            open_row(page, "card:f2")
            kept = page.locator(follow_box).evaluate("e => e.value")
            have = (before, told, fits, back, still, gone, kept)
            got[scheme] = (have == (0, "Not saved for reload", True, "Words the browser refuses to store", 1, 0, "Words the browser refuses to store, now kept") and not errors, have, errors)
        except Exception as e:
            got[scheme] = (False, repr(e)[:200])
        ctx.close()
    row("a write the tab's storage refuses keeps the words on screen and says Not saved for reload beside the box, until a write is taken",
        all(v[0] for v in got.values()), {k: v for k, v in got.items() if not v[0]} or sorted(got))

    # On a phone with large text, the not-saved note and a refused send's error together still leave Send inside the
    # box and the box inside the screen.
    got = {}
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, width=390, height=844, size="lg", scheme=scheme, phone=True, fail_post=True)
        try:
            page.evaluate("""() => { window.fdSet = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) {
                if (this === sessionStorage) throw new DOMException('full', 'QuotaExceededError'); return window.fdSet.call(this, k, v); }; }""")
            open_row(page, "card:f2")
            page.locator(follow_box).fill("Words the browser refuses to store")
            page.locator(send_btn).click()
            page.wait_for_timeout(400)
            said = page.locator("#fd-detail .fd-reply-foot .fd-err").inner_text()
            fits = page.evaluate("""() => { const b = document.querySelector('#fd-detail .fd-reply-box').getBoundingClientRect();
                const r = document.querySelector('#fd-detail .fd-reply-foot .fd-send').getBoundingClientRect();
                return [Math.round(r.right), Math.round(b.right), innerWidth]; }""")
            shot(page, f"drafts-not-saved-refused-{scheme}-390", full=False)
            ok = said.startswith("Not sent") and fits[0] <= fits[1] + 1 and fits[1] <= fits[2] + 1
            got[scheme] = (ok and not errors, said, fits, errors)
        except Exception as e:
            got[scheme] = (False, repr(e)[:200])
        ctx.close()
    row("on a phone with large text, the not-saved note and a refused send's error leave Send inside the box and the screen",
        all(v[0] for v in got.values()), {k: v for k, v in got.items() if not v[0]} or sorted(got))

    # A read the desk refuses because it was upgraded is tried again on the next load, and says nothing: the count of a
    # batch cut short by the same upgrade stays on screen.
    ctx, page, mode, errors = open_page(browser, url)
    page.wait_for_timeout(300)
    mode["upgrade_after"] = 1
    page.locator("#fd-text").fill("One\n---\nTwo\n---\nThree")
    page.locator("#fd-send").click()
    page.wait_for_timeout(500)
    before = toast(page)
    # Leaving an answer the owner opened marks it read.
    open_row(page, "card:r1")
    open_row(page, "card:f2")
    page.wait_for_timeout(400)
    after = toast(page)
    row("a refused read sent after a batch was cut short keeps the batch's count on screen",
        after.split("\n")[0] == "1 of 3 sent. 2 still in the box. Reload to send the rest." and "reads" in mode.get("refused_build", []), (before, after, mode.get("refused_build")))
    ctx.close()

    # A group move that leaves many cards names the first few and counts the rest, so the toast fits on a phone.
    many = copy.deepcopy(FULL)
    ids = [f"g{i}" for i in range(100)]
    many["cards"]["cards"] += [card(i, "note", f"Held note number {n}.", "held", reason="no-live-session", project=B, routedTo=None, attempts=0) for n, i in enumerate(ids)]
    taken = copy.deepcopy(many)
    taken["cards"]["cards"] = [{**c, "state": "claimed", "reason": None, "routedTo": "ledger-2a"} if c["id"] in ids or c["id"] == "f4" else c for c in taken["cards"]["cards"]]
    fit = {}
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, width=390, height=800, phone=True, data=many, scheme=scheme)
        try:
            page.wait_for_timeout(300)
            page.locator(f".fd-group[data-group='held'] [data-held='{B}'] [data-act='held-move']").click()
            page.wait_for_timeout(300)
            mode["data"] = taken
            page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
            page.wait_for_timeout(400)
            page.locator(f".fd-picker [data-pick='{A}']").click()
            page.wait_for_function("document.getElementById('fd-sent').textContent.startsWith('Left')", timeout=20000)
            said = toast(page)
            box = page.evaluate("(() => { const r = document.getElementById('fd-sent').getBoundingClientRect(); return [r.top, r.bottom, innerHeight]; })()")
            page.wait_for_timeout(500)
            shot(page, f"held-move-many-{scheme}-390", full=False)
            fit[scheme] = (said.startswith("Left 101 cards where they are: ") and said.count("(an agent took it)") == 5 and "and 96 more." in said and box[0] >= 0 and box[1] <= box[2] and not errors, said[:200], box, errors)
        except Exception as e:
            fit[scheme] = (False, repr(e)[:200])
        ctx.close()
    row("a group move that leaves many cards names five and counts the rest, and its toast fits on a phone",
        all(v[0] for v in fit.values()), {k: v for k, v in fit.items() if not v[0]} or sorted(fit))


def theme_notes(url, browser):
    """Each theme in both colour modes, and the frames of the list and an open card the owner reads."""
    # Each theme draws as itself, in both colour modes, with nothing overflowing and text kept readable.
    signs = {"bento": "getComputedStyle(document.getElementById('fd-view')).display === 'grid'",
             "deck": "getComputedStyle(document.querySelector('.fd-deck')).gridTemplateColumns.split(' ').length === 2 && getComputedStyle(document.getElementById('fd-view')).display === 'flex'",
             "strips": "getComputedStyle(document.querySelector('.fd-tilecard[data-sel=\"card:r1\"] .fd-cardhead')).backgroundImage.includes('gradient')"}
    for look in ("bento", "deck", "strips"):
        for scheme in ("dark", "light"):
            ctx, page, mode, errors = open_page(browser, url, scheme=scheme, look=look)
            over = page.evaluate(OVERFLOW)
            ok = page.evaluate(signs[look])
            bad = page.evaluate(CONTRAST)
            row(f"the {look} theme draws as itself, overflows nothing and keeps text readable ({scheme})", ok and over["page"] <= 0 and not over["controls"] and not bad, (ok, over, bad))
            hidden = page.evaluate("""[...document.querySelectorAll('.fd-linetop > .fd-pip, .fd-linetop > .fd-with')]
                .filter((e) => e.scrollWidth <= e.clientWidth + 1 && getComputedStyle(e).maskImage !== 'none').map((e) => e.textContent.trim())""")
            row(f"row-head labels that fit are shown whole, not faded ({look}, {scheme})", not hidden, hidden)
            shot(page, f"theme-{look}-{scheme}-1440", full=False)
            shot(page, f"theme-{look}-{scheme}-1440-full", full=True)
            ctx.close()

    # The frames the owner reads: the list and an open card, dark and light, at 1440 and 1024.
    for width in (1440, 1024):
        for scheme in ("dark", "light"):
            # At 1440 the pane opens on the newest answer by itself; at 1024 it slides over the list when a card is opened.
            ctx, page, mode, errors = open_page(browser, url, width=width, height=900, scheme=scheme)
            page.wait_for_timeout(400)
            if width > 1180:
                shot(page, f"frame-open-{scheme}-{width}", full=False)
                page.evaluate("document.activeElement.blur()")
                page.keyboard.press("Escape")
                page.wait_for_timeout(250)
                shot(page, f"frame-list-{scheme}-{width}", full=False)
            else:
                shot(page, f"frame-list-{scheme}-{width}", full=False)
                page.locator(".fd-row[data-sel='card:r1']").click()
                page.wait_for_timeout(400)
                shot(page, f"frame-open-{scheme}-{width}", full=False)
            ctx.close()


KEY_IN_BROWSER = """() => new Promise((ok) => { const o = indexedDB.open('fd-trust', 1); o.onupgradeneeded = () => o.result.createObjectStore('keys');
    o.onsuccess = () => { const r = o.result.transaction('keys').objectStore('keys').get('owner'); r.onsuccess = () => { const k = r.result; o.result.close();
      ok(k ? {keyId: k.keyId, privateOut: k.key.privateKey.extractable, alg: k.key.privateKey.algorithm.namedCurve} : null); }; }; })"""


APPROVALS = copy.deepcopy(FULL)
APPROVALS["waiting"]["asks"] += [
    dict(msgId="m21", **{"from": "ledger-2a"}, kind="request", body="Push the release branch to main? The checks are green.", ts=NOW - 60, answered=False),
    dict(msgId="m22", **{"from": "ledger-2a"}, kind="request", body="Drop the old sessions table? Nothing has read it since March.", ts=NOW - 70, answered=False),
]


def pair(page):
    """Pair the page's browser through Settings with the stand-in password, then close Settings."""
    open_signing(page)
    page.locator("#fd-pair-password").fill("right-password")
    page.keyboard.press("Enter")
    page.wait_for_selector(".fd-pair-state[data-paired='1']")
    page.wait_for_function("document.activeElement && document.activeElement.dataset.act === 'pair-again'")
    page.keyboard.press("Escape")
    page.wait_for_timeout(150)


def open_signing(page):
    page.locator("#fd-settings-btn").click()
    page.locator(".fd-settings [role=tab][data-tab='signing']").click()
    page.wait_for_timeout(150)


def trust_notes(url, browser):
    """Signing: pairing this browser in Settings with the login password, and what a paired page then signs."""
    ctx, page, mode, errors = open_page(browser, url)
    open_signing(page)
    state = page.locator(".fd-pair-state")
    unpaired = state.get_attribute("data-paired") == "0" and "Not paired" in state.inner_text()
    shot(page, "trust-unpaired-dark-1440", full=False)
    page.locator("#fd-pair-password").fill("not the password")
    page.keyboard.press("Enter")
    page.wait_for_selector(".fd-pair-form .fd-err:not(:empty)")
    refused = page.locator(".fd-pair-form .fd-err").inner_text()
    kept_after_refusal = page.evaluate(KEY_IN_BROWSER)
    row("pairing: a wrong password is refused and keeps no key in the browser", unpaired and refused == "Wrong password." and kept_after_refusal is None, (unpaired, refused, kept_after_refusal))
    shot(page, "trust-wrong-password-dark-1440", full=False)
    page.locator("#fd-pair-password").fill("right-password")
    page.keyboard.press("Enter")
    page.wait_for_selector(".fd-pair-state[data-paired='1']")
    kept = page.evaluate(KEY_IN_BROWSER)
    sent = [b for p, b in mode["posts"] if p == "pair"][-1]
    real = mode.get("real_pair", {})
    row("pairing: the right password installs the key on the real desk, and the browser keeps a private key it cannot read out",
        real.get("status") == 200 and re.fullmatch(r"desk-chrome-\d{8}", real["json"].get("keyId", "")) and kept and kept["keyId"] == real["json"]["keyId"] and kept["privateOut"] is False and kept["alg"] == "P-256"
        and sent.get("browser") == "chrome" and "password" not in sent and page.locator(".fd-pair-state").inner_text().find(kept["keyId"]) >= 0, (real, kept, sent))
    shot(page, "trust-paired-dark-1440", full=False)
    page.keyboard.press("Escape")
    page.reload()
    page.wait_for_selector(".fd-row")
    open_signing(page)
    stored = page.evaluate("JSON.stringify({...localStorage}) + JSON.stringify({...sessionStorage})")
    row("pairing: the password is kept nowhere in the page's storage", "right-password" not in stored and "not the password" not in stored)
    row("pairing: a paired browser is still paired after a reload", page.locator(".fd-pair-state[data-paired='1']").count() == 1)
    page.keyboard.press("Escape")
    page.wait_for_timeout(150)

    # What the paired page sends is signed, and the real desk takes each signature as the owner's.
    page.locator("#fd-text").fill("Check that the nightly backup ran")
    page.keyboard.press("Meta+Enter")
    page.wait_for_function("document.getElementById('fd-sent').textContent !== ''")
    card_body = posts_to(mode, "cards")[-1][1]
    taken = desk_call("api/cards", card_body)
    row("signing: a card sent from a paired page carries a signature the real desk verifies",
        (card_body.get("sig") or {}).get("key_id") == kept["keyId"] and taken["status"] == 200 and taken["json"]["card"]["sig"], (card_body.get("sig"), taken))
    # The real desk holds r1 as the stand-in shows it: an ask for alpha, with the agent there.
    desk_call("api/cards", dict(id="r1", verb="ask", text=REPLY["text"], project=A))
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.wait_for_selector("#fd-detail [data-keeps='followup']")
    page.locator("#fd-detail [data-keeps='followup']").fill("Is it claimed in the ledger too?")
    lock = page.locator("#fd-detail .fd-signed").count()
    shot(page, "trust-followup-signed-dark-1440", full=False)
    mode["fail_post"] = True
    page.locator("#fd-detail .fd-reply-box .fd-send").click()
    page.locator("#fd-detail .fd-err").filter(has_text="refused").wait_for()
    first_followup = posts_to(mode, "cards/r1/followup")[-1][1]
    mode["fail_post"] = False
    page.locator("#fd-detail .fd-reply-box .fd-send").click()
    page.wait_for_function("document.querySelector('#fd-detail [data-keeps=\"followup\"]').value === ''")
    fu_body = posts_to(mode, "cards/r1/followup")[-1][1]
    row("retrying a signed follow-up sends the same envelope", first_followup == fu_body)
    fu_taken = desk_call("api/cards/r1/followup", fu_body)
    row("signing: a follow-up from a paired page is signed for its card, shows the lock, and the real desk verifies it",
        lock == 1 and fu_body.get("id") and (fu_body.get("sig") or {}).get("key_id") == kept["keyId"] and fu_taken["status"] == 200
        and fu_taken["json"]["thread"][-1]["body"] == "Is it claimed in the ledger too?", (lock, fu_body, fu_taken))
    page.locator(".fd-row[data-sel='ask:m20']").click()
    page.wait_for_selector("#fd-detail [data-keeps='answer']")
    page.locator("#fd-detail [data-keeps='answer']").fill("Yes, delete it.")
    page.locator("#fd-detail .fd-reply-box .fd-send").click()
    page.wait_for_function("document.querySelector('#fd-detail [data-keeps=\"answer\"]') === null || document.querySelector('#fd-detail [data-keeps=\"answer\"]').value === ''")
    an_body = posts_to(mode, "inbound/m20/reply")[-1][1]
    an_taken = desk_call("api/inbound/m20/reply", an_body)
    row("signing: an answer from a paired page is signed for the agent who asked, and the real desk verifies it",
        an_body.get("id") and (an_body.get("sig") or {}).get("key_id") == kept["keyId"] and an_taken["status"] == 200, (an_body, an_taken))
    tampered = desk_call("api/inbound/m21/reply", dict(an_body, nonce="another"))
    row("signing: the same signed answer moved onto another question is refused", tampered["status"] == 422, tampered)
    row("no script errors while pairing and signing", not errors, errors)
    ctx.close()

    # An unpaired page sends exactly what it sent before: no signature, no lock.
    ctx, page, mode, errors = open_page(browser, url)
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.wait_for_selector("#fd-detail [data-keeps='followup']")
    page.locator("#fd-detail [data-keeps='followup']").fill("plain words")
    page.locator("#fd-detail .fd-reply-box .fd-send").click()
    page.wait_for_timeout(300)
    row("an unpaired page sends a follow-up unsigned and shows no lock", posts_to(mode, "cards/r1/followup")[-1][1] == {"text": "plain words"} and page.locator("#fd-detail .fd-signed").count() == 0, posts_to(mode, "cards/r1/followup")[-1:])
    ctx.close()

    # Approval cards: an agent's request shows Approve and Reject, and either goes back as the owner's signed answer.
    ctx, page, mode, errors = open_page(browser, url, data=APPROVALS)
    pair(page)
    tile = page.locator(".fd-tilecard[data-sel='ask:m21']")
    shown = tile.get_attribute("data-approval") == "1" and "asks your approval" in tile.inner_text() and tile.locator("[data-act='approve']").count() == 1 and tile.locator("[data-act='reject']").count() == 1
    shot(page, "trust-approval-tiles-dark-1440", full=False)
    tile.click()
    page.wait_for_selector("#fd-detail .fd-approval")
    page.locator("#fd-detail .fd-approval textarea").fill("After the 3pm deploy.")
    shot(page, "trust-approval-open-dark-1440", full=False)
    page.locator("#fd-detail .fd-approval [data-act='approve']").click()
    page.wait_for_function("document.getElementById('fd-sent').textContent.startsWith('Approved')")
    yes = posts_to(mode, "inbound/m21/reply")[-1][1]
    yes_taken = desk_call("api/inbound/m21/reply", yes)
    page.locator(".fd-tilecard[data-sel='ask:m22'] [data-act='reject']").click()
    page.wait_for_function("document.getElementById('fd-sent').textContent.startsWith('Rejected')")
    no = posts_to(mode, "inbound/m22/reply")[-1][1]
    no_taken = desk_call("api/inbound/m22/reply", no)
    row("approval: an agent's request shows as an approval card with Approve and Reject", shown, tile.inner_text())
    row("approval: Approve sends the comment as the owner's signed answer, and the real desk takes it",
        yes.get("text") == "Approved.\n\nAfter the 3pm deploy." and (yes.get("sig") or {}).get("key_id") and yes_taken["status"] == 200, (yes, yes_taken))
    row("approval: Reject from the list sends the owner's signed answer, and the real desk takes it",
        no.get("text") == "Rejected." and (no.get("sig") or {}).get("key_id") and no_taken["status"] == 200, (no, no_taken))
    row("no script errors on approval cards", not errors, errors)
    ctx.close()

    # A comment written in the open card goes with Approve pressed on the tile, and words kept as an answer draft for the
    # same request (before it showed as an approval) come back in the comment box.
    ctx, page, mode, errors = open_page(browser, url, data=APPROVALS, init="try{sessionStorage.setItem('fd-draft:answer:m22','Keep a backup first.')}catch(e){}")
    pair(page)
    page.locator(".fd-row[data-sel='ask:m22']").click()
    page.wait_for_selector("#fd-detail .fd-approval")
    kept = page.locator("#fd-detail .fd-approval textarea").evaluate("e => e.value")
    page.locator("#fd-detail .fd-approval textarea").fill("Only after the backup completes.")
    page.locator(".fd-tilecard[data-sel='ask:m22'] [data-act='approve']").click()
    page.wait_for_function("document.getElementById('fd-sent').textContent.startsWith('Approved')")
    sent = posts_to(mode, "inbound/m22/reply")[-1][1]
    row("approval: an answer draft kept for the request comes back in the comment box", kept == "Keep a backup first.", kept)
    row("approval: Approve on the tile carries the comment written in the open card", sent.get("text") == "Approved.\n\nOnly after the backup completes.", sent)
    ctx.close()

    # One decision per request: while Approve from the pane is out, Approve and Reject on the tile wait too.
    ctx, page, mode, errors = open_page(browser, url, data=APPROVALS, hold="/reply")
    pair(page)
    page.locator(".fd-row[data-sel='ask:m21']").click()
    page.wait_for_selector("#fd-detail .fd-approval")
    page.locator("#fd-detail .fd-approval [data-act='approve']").click()
    for _ in range(40):
        if "held" in mode:
            break
        page.wait_for_timeout(50)
    tile_btns = page.locator(".fd-tilecard[data-sel='ask:m21'] [data-act]")
    waiting = [tile_btns.nth(i).is_disabled() for i in range(tile_btns.count())] + [page.locator("#fd-detail .fd-approval [data-act='reject']").is_disabled()]
    page.locator(".fd-tilecard[data-sel='ask:m21'] [data-act='reject']").click(force=True)
    page.wait_for_timeout(200)
    out = len(posts_to(mode, "inbound/m21/reply"))
    route, _ = mode.pop("held")
    route.fulfill(content_type="application/json", body=json.dumps(dict(ok=True)))
    page.wait_for_function("document.getElementById('fd-sent').textContent.startsWith('Approved')")
    row("approval: while one decision is going out, Approve and Reject wait in the pane and on the tile, and only one is sent",
        waiting == [True, True, True] and out == 1, (waiting, out))

    # A comment that would take the answer past the desk's limit once the Approved line is added is caught before Send.
    mode["posts"].clear()
    page.locator(".fd-row[data-sel='ask:m22']").click()
    page.wait_for_selector("#fd-detail .fd-approval")
    page.locator("#fd-detail .fd-approval textarea").fill("x" * 7995)
    said = page.locator("#fd-detail .fd-approval .fd-err").inner_text()
    page.locator("#fd-detail .fd-approval [data-act='approve']").click()
    page.wait_for_timeout(200)
    row("approval: a comment that the Approved line would push over the limit is named before Send, and nothing goes out",
        said == "Comment 6 characters over the limit." and not posts_to(mode, "inbound/m22/reply"), (said, mode["posts"][-1:]))
    row("no script errors deciding approvals", not errors, errors)
    ctx.close()

    # A paired page on a desk whose claude-ipc cannot check signed answers says Unsigned, never Signed.
    ctx, page, mode, errors = open_page(browser, url, data=APPROVALS, signs=dict(followups=True, answers=False))
    pair(page)
    page.locator(".fd-row[data-sel='ask:m21']").click()
    page.wait_for_selector("#fd-detail .fd-approval")
    page.wait_for_timeout(200)
    shot(page, "trust-approval-unsigned-dark-1440", full=False)
    chip = page.locator("#fd-detail .fd-approval .fd-unsigned")
    row("approval: on the unsigned path the form shows Unsigned and no lock",
        chip.count() == 1 and chip.inner_text() == "Unsigned" and page.locator("#fd-detail .fd-approval .fd-signed").count() == 0 and not page.evaluate(CONTRAST), chip.count())
    mode["pair_unavailable"] = True
    page.reload()
    page.wait_for_selector(".fd-row[data-sel='ask:m21']").click()
    page.wait_for_selector("#fd-detail .fd-approval")
    page.locator("#fd-detail [data-act='approve']").click()
    page.locator("#fd-detail .fd-err").filter(has_text="broker unavailable").wait_for()
    row("an unavailable signing probe keeps the approval unsent", not posts_to(mode, "inbound/m21/reply"))
    mode["signs"]["answers"] = True
    mode["pair_unavailable"] = False
    page.locator("#fd-detail [data-act='approve']").click()
    page.wait_for_timeout(250)
    retried = posts_to(mode, "inbound/m21/reply")
    row("the same tab signs the approval when the broker recovers", len(retried) == 1 and bool(retried[0][1].get("sig")), retried)
    ctx.close()

    # On a desk whose claude-ipc cannot check signed follow-ups and answers, a paired page sends them exactly as before: no signature.
    ctx, page, mode, errors = open_page(browser, url, data=APPROVALS, signs=dict(followups=False, answers=False))
    pair(page)
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.wait_for_selector("#fd-detail [data-keeps='followup']")
    page.locator("#fd-detail [data-keeps='followup']").fill("plain follow-up")
    page.locator("#fd-detail .fd-reply-box .fd-send").click()
    page.wait_for_timeout(300)
    page.locator(".fd-tilecard[data-sel='ask:m21'] [data-act='reject']").click()
    page.wait_for_function("document.getElementById('fd-sent').textContent.startsWith('Rejected')")
    plain_fu = posts_to(mode, "cards/r1/followup")[-1][1]
    plain_an = posts_to(mode, "inbound/m21/reply")[-1][1]
    row("signing: with a claude-ipc that cannot check them, follow-ups and answers from a paired page go unsigned, exactly as before",
        plain_fu == {"text": "plain follow-up"} and plain_an == {"text": "Rejected."}, (plain_fu, plain_an))
    # A card copied from a paired page is signed as a card, whatever claude-ipc checks of follow-ups.
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.locator("#fd-detail .fd-morebtn").click()
    page.locator(".fd-more-menu [data-act='copy']").click()
    page.locator(f".fd-picker [data-pick='{B}']").click()
    page.wait_for_timeout(300)
    copied = posts_to(mode, "cards/r1/copy")[-1][1]
    row("signing: a card copied from a paired page names the copy and signs it", copied.get("id") and (copied.get("sig") or {}).get("key_id") and copied.get("project") == B, copied)
    ctx.close()
    for scheme in ("dark", "light"):
        for width in (1440, 390):
            ctx, page, mode, errors = open_page(browser, url, data=APPROVALS, width=width, height=900, scheme=scheme, phone=width < 500)
            pair(page)
            page.locator(".fd-row[data-sel='ask:m21']").click()
            page.wait_for_selector("#fd-detail .fd-approval")
            page.wait_for_timeout(300)
            over = page.evaluate(OVERFLOW)
            bad = page.evaluate(CONTRAST)
            row(f"an open approval fits and keeps text readable ({scheme}, {width})", over["page"] <= 0 and not over["controls"] and not over["detail"] and not bad, (over, bad))
            shot(page, f"trust-approval-open-{scheme}-{width}", full=False)
            ctx.close()

    # The Signing tab in both colour modes, at the desk's width and a phone's, before and after pairing.
    for scheme in ("dark", "light"):
        for width in (1440, 390):
            for paired in (False, True):
                ctx, page, mode, errors = open_page(browser, url, width=width, height=900, scheme=scheme, phone=width < 500)
                open_signing(page)
                if paired:
                    page.locator("#fd-pair-password").fill("right-password")
                    page.keyboard.press("Enter")
                    page.wait_for_selector(".fd-pair-state[data-paired='1']")
                over = page.evaluate(OVERFLOW)
                bad = page.evaluate(CONTRAST)
                name = f"trust-{'paired' if paired else 'unpaired'}-{scheme}-{width}"
                row(f"the Signing tab fits and keeps text readable ({'paired' if paired else 'unpaired'}, {scheme}, {width})", over["page"] <= 0 and not over["controls"] and not bad, (over, bad))
                shot(page, name, full=False)
                ctx.close()


# ---- Jet age: a busy day. One question for the owner, twelve new answers over eleven days, cards out with agents, a backlog,
# held cards, a draft, and five places of which two have an agent at work.
C_ = "/Users/someone/Code/csync"
D_ = "/Users/someone/Code/frontdesk-tools"
E_ = "/Users/someone/Code/gcc-lab"
NEW_ANSWERS = [
    ("n1", A, "Add a health route to the hub and cover it with a test.", "Done. The route answers 200 with the build id, and a test covers it. The change is on branch health-route, not merged.", 240),
    ("n2", C_, "Why does the phone sync stall after a night idle?", "Found it. The sync token expires after eight hours and the retry never asks for a new one. A fix is ready: ask again on the first 401.", 1500),
    ("n3", B, "Which environment variables does the billing job read?", "Six. DB_URL, QUEUE_URL, SANDBOX, FINANCE_EMAIL, RUN_DAY and LOG_DIR. Only the first two are required.", 5000),
    ("n4", A, "Is the migration safe to run twice?", "Yes. Every step checks for its own result first, so a second run changes nothing. I ran it twice on a copy to be sure.", 9000),
    ("n5", D_, "Draft the release note for 0.4.", "Drafted in RELEASE.md. It names three changes, the new Backlog first. Tell me if the tone is wrong.", 11000),
    ("n6", C_, "Trim the app's start time.", "Start went from 2.4 s to 1.1 s by loading the settings screen late. Measured on the emulator only, not on the phone.", 40000),
    ("n7", E_, "Does the nightly job still need the old queue?", "No. Nothing has written to it since 3 December. I have not deleted it.", 52000),
    ("n8", B, "Write the readme for the billing service.", "Done: README.md covers setup, the seed scripts in order, and the reconciliation job. Not covered: the finance sign-off steps.", 90000),
    ("n9", A, "Can the hub claim a second port?", "It can, but the ledger only holds one claim per service. Either rename the claim or extend the ledger. Which one do you want?", 180000),
    ("n10", D_, "Check the dark theme contrast on the settings page.", "Two pairs fail: the hint text and the disabled Send. Both fixed, measured at 4.5 to 1 and above.", 260000),
    ("n11", C_, "Look at the slow search.", "The search reads every thread each time. An index on the card text brings it from 900 ms to 40 ms. Not built yet.", 330000),
    ("n12", E_, "Tidy the scripts folder.", "Moved 14 scripts into three folders and left a one-line note where each used to be. Nothing was deleted.", 700000),
]
JET_REPLIES = []
JET_NEW = []
for _cid, _place, _text, _answer, _ago in NEW_ANSWERS:
    _c = card(_cid, "task", _text, "answered", project=_place, updated=NOW - _ago)
    _th = [entry(_cid, f"m{_cid}a", "sent", "user", _text, _ago + 900), entry(_cid, f"m{_cid}r", "reply", "worker-7c", _answer, _ago)]
    THREADS[_cid] = _th
    JET_NEW.append(_c)
    JET_REPLIES.append(dict(card=_c, last=_th[1], thread=_th))
BACKLOG = [
    card("bk1", "task", "Add a weekly digest of what every project shipped.", "draft", project=A, routedTo=None, attempts=0, backlog=True, updated=NOW - 90000),
    card("bk2", "note", "Look at moving the phone sync to a background job.", "draft", project=C_, routedTo=None, attempts=0, backlog=True, updated=NOW - 200000),
    card("bk3", "task", "Sort out the old screenshots folder.", "draft", project=None, routedTo=None, attempts=0, backlog=True, updated=NOW - 300000),
]
JET = dict(
    waiting=dict(replies=JET_REPLIES, asks=FULL["waiting"]["asks"], unsorted=[UNSORTED], hints={}),
    cards=dict(cards=[*JET_NEW, *FLIGHT, UNSORTED, DRAFT, *BACKLOG]),
    projects=dict(projects=[dict(slug="alpha", path=A, live=[dict(alias="worker-7c", status="live")], open=5, held=0),
                            dict(slug="billing-service", path=B, live=[], open=3, held=1),
                            dict(slug="csync", path=C_, live=[], open=4, held=0),
                            dict(slug="frontdesk-tools", path=D_, live=[], open=2, held=0),
                            dict(slug="gcc-lab", path=E_, live=[dict(alias="recon-1", status="live")], open=2, held=0)],
                  sessions=[dict(alias="worker-7c", cwd=A, status="live"), dict(alias="recon-1", cwd=E_, status="live")]),
    health=FULL["health"],
    closed=dict(cards=[CLOSED]),
    recent=FULL["recent"],
)



JET_RICH = {**JET, "waiting": {**JET["waiting"], "replies": [*JET["waiting"]["replies"], dict(card=RICH, last=RICH_THREAD[1], thread=RICH_THREAD)]},
            "cards": dict(cards=[RICH, *JET["cards"]["cards"]])}
PALETTES = ["plum", "slate", "harbour", "dusk", "sand", "mono"]
# Distance between two colours in OKLab, in the page, for the rows that keep orange and green apart from an accent.
OKLAB = """() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d', {willReadFrequently: true});
  const rgb = c => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]]; };
  const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lab = ([r, g, b]) => { const [R, G, B] = [lin(r), lin(g), lin(b)];
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B), m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B), s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]; };
  const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
  const paint = v => { const d = document.createElement('i'); d.style.background = v; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; };
  const orange = getComputedStyle(document.querySelector('#fd-view .g-you')).backgroundColor, green = getComputedStyle(document.querySelector('#fd-view .g-new > .fd-ghead .fd-count')).backgroundColor;
  const out = {orange, green, near: []};
  for (const name of ['--brand', '--accent', '--bar']) { const c = paint('var(' + name + ')');
    for (const [what, ref] of [['orange', orange], ['green', green]]) { const d = dist(lab(rgb(c)), lab(rgb(ref))); if (d < 0.1) out.near.push(name + ' ' + c + ' is ' + d.toFixed(3) + ' from ' + what); } }
  return out; }"""
# Where every control of the writing bar sits, and the first few strips of the list, so a change can be seen as a move.
BAR_SPOTS = """() => ({
  bar: [...document.querySelectorAll('.fd-capture button, .fd-capture .fd-when, .fd-capture #fd-text')].filter(e => e.offsetParent).map(e => { const r = e.getBoundingClientRect(); return [(e.id || e.dataset.when || e.getAttribute('aria-label') || e.className).toString().slice(0, 30), Math.round(r.left), Math.round(r.top), Math.round(r.bottom)]; }),
  list: [...document.querySelectorAll('#fd-view .g-you, #fd-view .fd-strip')].slice(0, 6).map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; }),
  top: Math.round(document.querySelector('.fd-capture').getBoundingClientRect().top), bottom: Math.round(document.querySelector('.fd-capture').getBoundingClientRect().bottom)})"""
# What a line of the list draws beyond its paper, its coloured edge and its four parts: a picture, another filled or outlined box, another shadow, or a fifth piece of text.
LINE_MARKS = """() => { const lines = [...document.querySelectorAll('#fd-view .fd-strip.in-new')].filter(e => !e.classList.contains('is-sel')), extra = [];
  const seen = e => { const r = e.getBoundingClientRect(), c = getComputedStyle(e); return r.width > 2 && r.height > 2 && c.visibility !== 'hidden' && c.display !== 'none'; };
  for (const line of lines) { const at = line.dataset.sel, stamp = line.querySelector('.fd-tile');
    const parts = [line, ...line.querySelectorAll('*')].filter(e => seen(e) && !(stamp && stamp.contains(e)));
    for (const e of parts) { const c = getComputedStyle(e);
      if (e === line || e.matches('.fd-strip-paper, .fd-holder')) continue;
      if (e.tagName === 'svg') extra.push(at + ' picture');
      if (c.backgroundColor !== 'rgba(0, 0, 0, 0)') extra.push(at + ' filled ' + e.className);
      if (c.boxShadow !== 'none') extra.push(at + ' shadow ' + e.className);
      if (parseFloat(c.borderLeftWidth) || parseFloat(c.borderRightWidth)) extra.push(at + ' edge ' + e.className); }
    const words = parts.filter(e => ['P', 'SPAN'].includes(e.tagName) && [...e.childNodes].some(n => n.nodeType === 3 && n.data.trim())).filter(e => !e.parentElement.closest('.fd-l1, .fd-l2') || e.matches('.fd-strip-mine'));
    if (words.length > 3) extra.push(at + ' ' + words.length + ' pieces of text: ' + words.map(w => w.className).join()); }
  return {lines: lines.length, extra: extra.slice(0, 8)}; }"""
EARLY = "document.addEventListener('readystatechange',()=>{if(document.readyState==='interactive')window.__early=[document.documentElement.dataset.look,document.documentElement.dataset.palette]})"
FIRST_SCREEN = """() => { const bar = document.querySelector('.fd-capture').getBoundingClientRect().top, you = document.querySelector('#fd-view .g-you');
  const seen = [...document.querySelectorAll('#fd-view .fd-strip.in-new')].filter(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= bar + 1; }).length;
  const r = you ? you.getBoundingClientRect() : null; return {seen, you: !!r && r.top >= 0 && r.bottom <= bar, have: document.querySelectorAll('#fd-view .fd-strip.in-new').length}; }"""
# The colour cards of Settings: how many heights they have, and whether every note stands on one line without being cut.
SWATCH_CARDS = """() => { const cards = [...document.querySelectorAll('.fd-palette')], notes = cards.map(c => c.querySelector('.fd-palette-help'));
  return {heights: new Set(cards.map(c => Math.round(c.getBoundingClientRect().height))).size, oneline: notes.every(n => n.getBoundingClientRect().height < 20 && n.scrollWidth <= n.clientWidth + 1)}; }"""
# The places list: the two column heads, the counts under them, and any icon or dot left on a row.
RAIL_COLUMNS = """() => { const heads = [...document.querySelectorAll('.fd-railcols span')], rows = [...document.querySelectorAll('.fd-placecard')];
  const hr = heads.map(h => h.getBoundingClientRect().right);
  const off = rows.flatMap(r => [...r.querySelectorAll('.fd-badge:not(.is-none)')].map(b => { const i = [...b.parentElement.children].indexOf(b); return Math.abs(b.getBoundingClientRect().right - hr[i]); }));
  const marks = rows.flatMap(r => [...r.querySelectorAll('.fd-badge svg, .fd-badge-dot')]).filter(e => e.getClientRects().length).length;
  return {heads: heads.map(h => h.textContent), cells: rows.every(r => r.querySelectorAll('.fd-badge').length === 2), worst: off.length ? Math.round(Math.max(...off)) : 0, marks, numbers: rows.flatMap(r => [...r.querySelectorAll('.fd-badge:not(.is-none)')].map(b => b.textContent.trim())).every(t => /^[0-9]+$/.test(t))}; }"""
# The bar's controls: are they all in one line, is any cut off by the card, and is the words box as wide as the card.
BAR_ROW = """() => { const cap = document.querySelector('.fd-capture'), c = cap.getBoundingClientRect();
  const ctl = [...cap.querySelectorAll('.fd-capture-top button, .fd-capture-foot button')].filter(e => e.offsetParent);
  const rects = ctl.map(e => e.getBoundingClientRect()), mid = rects.map(r => (r.top + r.bottom) / 2);
  const box = document.querySelector('#fd-text'), t = box.getBoundingClientRect(), cs = getComputedStyle(box);
  return {width: Math.round(c.width), height: Math.round(c.height), foot: Math.round(c.height + parseFloat(getComputedStyle(cap).marginBottom)), n: ctl.length, spread: mid.length ? Math.round(Math.max(...mid) - Math.min(...mid)) : 0,
    cut: rects.filter(r => r.left < c.left - 0.5 || r.right > c.right + 0.5).length, over: Math.max(...['.fd-capture-top', '.fd-capture-foot'].map(q => { const e = cap.querySelector(q); return e.scrollWidth - e.clientWidth; })),
    use: !!cap.querySelector('#fd-use') && !!cap.querySelector('#fd-use').offsetParent, text: {w: Math.round(t.width), card: Math.round(c.width) - 2, bg: cs.backgroundColor, shadow: cs.boxShadow}}; }"""
# The phone bar: the rows its visible controls and words stand in, and which buttons show.
PHONE_BAR = """() => { const cap = document.querySelector('.fd-capture'), c = cap.getBoundingClientRect();
  const vis = [...cap.querySelectorAll('button, .fd-rich')].filter(e => e.offsetParent && e.getClientRects().length);
  const mids = vis.map(e => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; }).sort((a, b) => a - b);
  let rows = 0, last = -99; for (const m of mids) { if (m - last > 14) rows += 1; last = m; }
  return {rows, height: Math.round(c.height), buttons: vis.filter(e => e.tagName === 'BUTTON').map(e => e.id || e.getAttribute('aria-label'))}; }"""
# Where a tooltip from a bar control stands, against the bar's other controls.
TIP_OVER = """() => { const b = document.querySelector('.fd-capture [data-tip]:hover'); if (!b) return null; const cs = getComputedStyle(b, '::after'); if (cs.content === 'none') return null;
  const r = b.getBoundingClientRect(), h = parseFloat(cs.height), w = parseFloat(cs.width), bottom = r.bottom - parseFloat(cs.bottom), top = bottom - h;
  const left = cs.left !== 'auto' ? r.left + parseFloat(cs.left) : r.right - parseFloat(cs.right) - w;
  const hit = [...document.querySelectorAll('.fd-capture button')].filter(o => o !== b && o.offsetParent && o.getClientRects().length).filter(o => { const q = o.getBoundingClientRect(); return q.left < left + w && q.right > left && q.top < bottom && q.bottom > top; });
  return {tip: b.dataset.tip.slice(0, 30), hit: hit.map(o => o.id || o.getAttribute('aria-label')), bottom: Math.round(bottom), barTop: Math.round(document.querySelector('.fd-capture').getBoundingClientRect().top)}; }"""
# The resting bar of the first Jet age build was 99px tall, measured on that build.
OLD_BAR_HEIGHT = 99
ONE_SHAPE = """() => { const px = s => { const e = document.querySelector(s); if (!e || !e.offsetParent) return null; const c = getComputedStyle(e); return [c.borderTopLeftRadius, Math.round(e.getBoundingClientRect().height)]; };
  return {kinds: px('.fd-capture #fd-kind'), when: px('.fd-capture .fd-when'), place: px('.fd-capture #fd-place'), lane: px('.fd-capture #fd-lane'), send: px('.fd-capture #fd-send'), text: px('.fd-capture #fd-text'), tool: px('.fd-capture .fd-tool')}; }"""


def readable(page):
    """Whether every piece of text on the page keeps its contrast, and the ones that do not."""
    bad = page.evaluate(CONTRAST)
    return not bad, bad[:6]


def jet_look(url, browser):
    """The Jet age theme: who gets it, its six palettes, the writing bar, Now or Backlog, the backlog group, and the open card's neighbours."""
    # A new visitor gets Jet age in plum, and a browser that had picked another theme keeps its pick.
    ctx, page, mode, errors = open_page(browser, url, look=None, data=JET)
    got = page.evaluate("[document.documentElement.dataset.look, document.documentElement.dataset.palette]")
    row("a new visitor gets the Jet age theme in plum", got == ["jet", "plum"], got)
    ctx.close()
    for pick in ("bento", "deck", "strips"):
        ctx, page, mode, errors = open_page(browser, url, look=pick, data=JET)
        row(f"a browser that picked {pick} keeps it", page.evaluate("document.documentElement.dataset.look") == pick, page.evaluate("document.documentElement.dataset.look"))
        ctx.close()
    ctx, page, mode, errors = open_page(browser, url, look="jet", data=JET, init="try{localStorage.setItem('fd-palette','harbour')}catch(e){}" + EARLY)
    early = page.evaluate("window.__early")
    row("the colours and theme are set before the page script runs, from this browser's storage", early == ["jet", "harbour"], early)
    ctx.close()

    # Every palette in both modes: text stays readable, nothing overflows, and orange and green mean the same in all of them.
    seen = {"dark": {}, "light": {}}
    for scheme in ("dark", "light"):
        for pal in PALETTES:
            ctx, page, mode, errors = open_page(browser, url, look="jet", scheme=scheme, data=JET, init=f"try{{localStorage.setItem('fd-palette','{pal}')}}catch(e){{}}")
            page.wait_for_timeout(300)
            bad = page.evaluate(CONTRAST)
            over = page.evaluate(OVERFLOW)
            row(f"the {pal} palette keeps text at 4.5 to 1 and overflows nothing ({scheme})", not bad and over["page"] <= 0 and not over["controls"], (bad[:6], over))
            hues = page.evaluate(OKLAB)
            seen[scheme][pal] = (hues["orange"], hues["green"])
            row(f"in the {pal} palette orange and green stay apart from the accent ({scheme})", not hues["near"], hues["near"])
            if pal == "mono":
                greys = page.evaluate("(() => { const paint = v => { const d = document.createElement('i'); d.style.background = v; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; }; return ['--brand', '--accent', '--bar', '--bg', '--surface', '--text', '--border'].map(n => paint('var(' + n + ')')); })()")
                def grey(c):
                    nums = [float(x) for x in re.findall(r"[0-9.]+", c)[:3]]
                    return nums[1] <= 0.004 if c.startswith("oklch") else max(nums) - min(nums) <= 4
                row(f"the mono palette is black and white, with no accent hue ({scheme})", all(grey(g) for g in greys), greys)
            shot(page, f"list-{pal}-{scheme}", full=False, clean=True)
            ctx.close()
        row(f"orange and green are the same colours in every palette ({scheme})", len(set(seen[scheme].values())) == 1, seen[scheme])

    # The Colours setting: six swatches, each with a dark and a light, kept in this browser, and said to belong to Jet age.
    ctx, page, mode, errors = open_page(browser, url, look="jet", data=JET)
    page.locator("#fd-settings-btn").click()
    page.wait_for_selector(".fd-palette")
    names = page.locator(".fd-palette .fd-palette-word").all_inner_texts()
    swatches = page.evaluate("[...document.querySelectorAll('.fd-palette')].map(b => [b.querySelectorAll('.fd-swatch i').length, new Set([...b.querySelectorAll('.fd-swatch i')].map(i => getComputedStyle(i).backgroundColor)).size])")
    row("Settings offers six colour choices, each drawn as a swatch of three colours", len(names) == 6 and all(s == [3, 3] for s in swatches), (names, swatches))
    row("the swatch cards are one height and each note is one line", page.evaluate(SWATCH_CARDS) == dict(heights=1, oneline=True), page.evaluate(SWATCH_CARDS))
    row("the Colours setting says the other themes keep their own", "other themes keep their own" in page.locator("[data-setting='palette']").inner_text())
    page.locator(".fd-palette[data-palette-pick='slate']").click()
    row("picking a colour applies it at once and keeps it in this browser", page.evaluate("[document.documentElement.dataset.palette, localStorage.getItem('fd-palette')]") == ["slate", "slate"])
    shot(page, "settings-colours-dark", full=False, clean=True)
    page.keyboard.press("Escape")
    page.reload()
    page.wait_for_selector(".fd-row")
    row("a chosen colour is still there after a reload", page.evaluate("document.documentElement.dataset.palette") == "slate")
    page.locator("#fd-settings-btn").click()
    page.locator("[data-look-pick='bento']").click()
    note = page.locator("[data-palette-note]").inner_text()
    row("under another theme the Colours setting says it is not used", "Not used" in note, note)
    ctx.close()

    # The first screen at 1440 by 900: the card waiting on you and at least eight answers.
    ctx, page, mode, errors = open_page(browser, url, height=900, look="jet", data=JET)
    first = page.evaluate(FIRST_SCREEN)
    row("the first screen at 1440 by 900 shows the waiting card and at least eight answers", first["you"] and first["seen"] >= 8, first)
    cols = page.evaluate(RAIL_COLUMNS)
    row("the places list has two column heads, New and Open, with plain numbers under them", cols["heads"] == ["New", "Open"] and cols["cells"] and cols["worst"] <= 3 and cols["numbers"], cols)
    row("a place row has no dot, arrow or plane beside its counts, and keeps the live-agent mark by its name", cols["marks"] == 0 and page.locator(f".fd-placecard[data-place='{A}'] .fd-placecard-name .fd-livedot").count() == 1, cols)
    dots = page.evaluate("(() => { const all = [...document.querySelectorAll('#fd-view .fd-strip.in-new .fd-unseen')]; return [all.length, all.filter(e => e.getBoundingClientRect().width > 2).length]; })()")
    row("a new answer has no dot on its line", dots[0] > 0 and dots[1] == 0, dots)
    ctx.close()

    # The writing bar: Now and Backlog send what they say, the bar is one piece, and writing moves nothing already on screen.
    ctx, page, mode, errors = open_page(browser, url, look="jet", data=JET)
    page.evaluate("document.activeElement.blur()")
    page.keyboard.press("Escape")
    rest = page.evaluate(BAR_SPOTS)
    page.locator("#fd-text").click()
    page.keyboard.type("x")
    one = page.evaluate(BAR_SPOTS)
    page.keyboard.type("\ny\nz\nw\nv")
    many = page.evaluate(BAR_SPOTS)
    still = lambda a, b: [n for (n, l, t, bt), (n2, l2, t2, bt2) in zip(a["bar"], b["bar"]) if n != "fd-text" and (l, t) != (l2, t2)] + ([] if a["list"] == b["list"] and a["bottom"] == b["bottom"] else ["list or bar edge"])
    moved = still(rest, one) + still(rest, many)
    grew = next(t for n, l, t, b in many["bar"] if n == "fd-text") < next(t for n, l, t, b in rest["bar"] if n == "fd-text")
    row("starting to write moves nothing already on screen, and the words grow upward", not moved and len(rest["bar"]) == len(many["bar"]) and grew, (moved, rest["bar"], many["bar"]))
    shot(page, "writing-dark", full=False, clean=True)
    one_shape = page.evaluate(ONE_SHAPE)
    radii = {v[0] for k, v in one_shape.items() if v and k != "tool"}
    heights = {v[1] for k, v in one_shape.items() if v and k in ("kinds", "when", "place", "lane", "send", "tool")}
    row("the bar has one corner radius and one row height", len(radii) == 1 and len(heights) == 1, one_shape)
    page.locator("#fd-text").fill("")
    send = page.locator("#fd-send-word")
    row("Now sends a card to an agent and the button says Send", send.inner_text() == "Send" and page.locator("#fd-when [data-when='now']").get_attribute("aria-checked") == "true")
    page.keyboard.type("Check the nightly backup")
    page.locator("#fd-send").click()
    page.wait_for_timeout(250)
    sent_card = lambda: (posts_to(mode, "cards") or [("cards", {})])[-1][1]
    now_body = sent_card()
    row("Now sends a card that is neither a draft nor in the backlog", now_body.get("text") == "Check the nightly backup" and now_body.get("draft") is False and "backlog" not in now_body, now_body)
    page.locator("#fd-when [data-when='backlog']").click()
    page.keyboard.type("Look at the old export script when there is time")
    shot(page, "backlog-chosen-dark", full=False, clean=True)
    row("Backlog changes the button to Add to Backlog", send.inner_text() == "Add to Backlog", send.inner_text())
    page.locator("#fd-send").click()
    page.wait_for_timeout(250)
    later = sent_card()
    row("Backlog sends a card marked as backlog, unsigned and not a draft", later.get("backlog") is True and later.get("draft") is False and "sig" not in later and later.get("text", "").startswith("Look at the old export"), later)
    row("Now or Backlog stays where it was left after a card goes", page.locator("#fd-when [data-when='backlog']").get_attribute("aria-checked") == "true" and "added to Backlog" in page.locator("#fd-sent").inner_text(), page.locator("#fd-sent").inner_text())
    page.reload()
    page.wait_for_selector(".fd-row")
    row("Now or Backlog is still where it was left after a reload", page.locator("#fd-when [data-when='backlog']").get_attribute("aria-checked") == "true")
    page.locator("#fd-text").fill("first idea\n---\nsecond idea")
    row("several cards written for the backlog say so on the button", page.locator("#fd-send-word").inner_text() == "Add 2 to Backlog", page.locator("#fd-send-word").inner_text())
    page.keyboard.press("Meta+Enter")
    page.wait_for_timeout(400)
    both = [b for p, b in posts_to(mode, "cards")[-2:]]
    row("Cmd Enter sends each of several cards to the backlog", [b.get("text") for b in both] == ["first idea", "second idea"] and all(b.get("backlog") is True for b in both), both)
    page.locator("#fd-text").fill("keep this for editing")
    page.locator("#fd-draft").click()
    page.wait_for_timeout(250)
    draft = sent_card()
    row("Save draft stays a draft, whichever of Now or Backlog is chosen", draft.get("draft") is True and "backlog" not in draft, draft)
    row("no script errors in the writing bar", not errors, errors)
    ctx.close()

    # The Backlog group: its cards, Send now, and moving an open card there and back.
    ctx, page, mode, errors = open_page(browser, url, look="jet", data=JET)
    page.evaluate("document.activeElement.blur()")
    page.keyboard.press("Escape")
    group = page.locator("#fd-view .fd-group[data-group='backlog']")
    row("the list has a Backlog group after With agents, holding the parked cards", group.count() == 1 and group.locator(".fd-strip").count() == 3 and "agents,backlog" in page.evaluate("[...document.querySelectorAll('#fd-view .fd-group')].map(g => g.dataset.group).join()"), page.evaluate("[...document.querySelectorAll('#fd-view .fd-group')].map(g => g.dataset.group).join()"))
    row("each backlog card says Backlog and carries Send now", all("Backlog" in t for t in group.locator(".fd-strip-state").all_inner_texts()) and group.locator("[data-act='send-now']").count() == 3, group.locator(".fd-strip-state").all_inner_texts())
    group.locator("[data-act='send-now']").first.click()
    page.wait_for_timeout(300)
    sent = [p for p, b in mode["posts"] if p.endswith("/send")]
    row("Send now on a backlog card sends that card", sent and sent[-1].startswith("cards/bk"), sent)
    page.locator(".fd-row[data-sel='card:bk2']").click()
    page.wait_for_selector("#fd-card-when")
    row("an open backlog card shows Backlog chosen", page.locator("#fd-card-when [data-when='backlog']").get_attribute("aria-checked") == "true")
    page.locator("#fd-card-when [data-when='now']").click()
    page.wait_for_timeout(300)
    row("choosing Now on an open backlog card sends it", [p for p, b in mode["posts"] if p == "cards/bk2/send"] != [])
    page.locator(".fd-row[data-sel='card:f4']").click()
    page.wait_for_selector("#fd-card-when")
    page.evaluate("document.activeElement.blur()")
    page.keyboard.press("b")
    page.wait_for_timeout(300)
    row("b moves the open held card to the backlog", [p for p, b in mode["posts"] if p == "cards/f4/backlog"] != [] and "Backlog" in page.locator("#fd-sent").inner_text(), page.locator("#fd-sent").inner_text())
    page.locator(".fd-row[data-sel='card:f3']").click()
    page.wait_for_timeout(300)
    row("a card an agent holds has no Now or Backlog choice", page.locator("#fd-card-when").count() == 0)
    page.evaluate("document.activeElement.blur()")
    page.keyboard.press("?")
    row("the keys sheet lists b for Now or Backlog", "Now and Backlog" in page.locator("#fd-detail").inner_text())
    row("no script errors in the backlog", not errors, errors)
    ctx.close()

    # An open card holds that card and nothing else, so a short one leaves the space empty.
    ctx, page, mode, errors = open_page(browser, url, height=900, look="jet", data=JET_RICH)
    page.locator(".fd-row[data-sel='card:n3']").click()
    page.wait_for_timeout(300)
    beside = page.evaluate("[...document.querySelectorAll('#fd-detail [data-neighbour]')].filter(e => e.offsetParent).map(e => e.dataset.neighbour)")
    row("an open answer does not also say Answered, and lists other cards without itself", "Answered" not in page.locator("#fd-detail").inner_text() and beside and "card:n3" not in beside, (beside, page.locator("#fd-detail").inner_text()[:200]))
    shot(page, "open-card-dark", full=False, clean=True)
    ctx.close()

    # A line of the list holds the place, the answer, the question and the age. Anything more is noise.
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, height=900, scheme=scheme, look="jet", data=JET)
        page.mouse.move(5, 500)
        page.wait_for_timeout(200)
        busy = page.evaluate(LINE_MARKS)
        row(f"a line of the list holds the place, the answer, the question and the age, and no other mark ({scheme})", busy["lines"] >= 8 and not busy["extra"], busy)
        ctx.close()

    # Every view, the sheets and the pickers, in both modes: readable and inside the window.
    for scheme in ("dark", "light"):
        for view in ("table", "board", "recent", "journal"):
            ctx, page, mode, errors = open_page(browser, url, look="jet", scheme=scheme, data=JET, view=view)
            page.wait_for_timeout(300)
            bad = page.evaluate(CONTRAST)
            over = page.evaluate(OVERFLOW)
            row(f"the {view} view in Jet age is readable and inside the window ({scheme})", not bad and over["page"] <= 0 and not over["controls"], (bad[:5], over))
            if view in ("table", "board"):
                shot(page, f"{view}-{scheme}", full=False, clean=True)
            ctx.close()
    ctx, page, mode, errors = open_page(browser, url, look="jet", data=JET)
    page.evaluate("document.activeElement.blur()")
    page.keyboard.press("?")
    page.wait_for_timeout(200)
    row("the keys sheet in Jet age is readable", *readable(page))
    page.keyboard.press("?")
    page.locator("#fd-place").click()
    page.wait_for_selector(".fd-picker:not([hidden])")
    row("the place picker in Jet age is readable", *readable(page))
    page.keyboard.press("Escape")
    page.locator("#fd-lane").click()
    page.wait_for_selector(".fd-menu:not([hidden])")
    row("a menu in Jet age is readable", *readable(page))
    page.keyboard.press("Escape")
    page.locator("#fd-text").fill("a toast follows")
    page.locator("#fd-send").click()
    page.wait_for_function("document.getElementById('fd-sent').textContent !== ''")
    row("a toast in Jet age is readable", *readable(page))
    page.locator(".fd-row[data-sel='card:dr1']").click()
    page.wait_for_timeout(300)
    row("a draft card opens in Jet age and is readable", *readable(page))
    page.locator(".fd-row[data-sel='card:f5']").click()
    page.wait_for_timeout(300)
    row("a held card opens in Jet age and is readable", *readable(page))
    row("no script errors across Jet age", not errors, errors)
    ctx.close()

    # No sideways scroll at four widths, in the list, with a card open and while writing.
    for width in (390, 768, 1024, 1440):
        phone = width == 390
        ctx, page, mode, errors = open_page(browser, url, width=width, height=844 if phone else 900, look="jet", data=JET, phone=phone)
        spots = []
        spots.append(page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth"))
        if phone:
            page.locator(".fd-row[data-sel='card:n3']").first.tap()
        else:
            page.locator(".fd-row[data-sel='card:n3']").first.click()
        page.wait_for_timeout(400)
        spots.append(page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth"))
        over = page.evaluate(OVERFLOW)
        page.keyboard.press("Escape")
        page.locator("#fd-text").click()
        page.keyboard.type("A card written while the window is this wide, with enough words to need a second line of its own.")
        spots.append(page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth"))
        row(f"no sideways scroll at {width}: list, open card and writing, and no control cut off", all(s <= 0 for s in spots) and not over["controls"] and not over["detail"], (spots, over))
        ctx.close()

    # Phone frames, dark and light, in the default colours.
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, width=390, height=844, scheme=scheme, look="jet", data=JET, phone=True)
        page.evaluate("document.activeElement && document.activeElement.blur()")
        shot(page, f"phone-list-{scheme}", full=False, clean=True)
        five = page.evaluate(FIRST_SCREEN)
        resting = page.evaluate(PHONE_BAR)
        row(f"five answers fit the first screen at 390 by 844 ({scheme})", five["seen"] >= 5 and five["you"], five)
        row(f"on a phone the resting bar is one line, the words and Send ({scheme})", resting["rows"] == 1 and resting["buttons"] == ["fd-send"] and resting["height"] <= 64, resting)
        page.locator("#fd-text").tap()
        page.keyboard.type("Phone backup, next steps")
        page.wait_for_timeout(250)
        writing = page.evaluate(PHONE_BAR)
        row(f"on a phone writing opens at most three rows: the words, the controls, and the tools with Send ({scheme})", writing["rows"] <= 3 and {"Attach", "Preview", "fd-draft", "fd-send", "fd-kind", "fd-place"} <= set(writing["buttons"]), writing)
        shot(page, f"phone-writing-{scheme}", full=False, clean=True)
        page.locator("#fd-send").tap()
        page.wait_for_function("document.getElementById('fd-sent').textContent !== ''")
        page.wait_for_timeout(350)
        where = page.evaluate("(() => { const t = document.getElementById('fd-sent').getBoundingClientRect(), b = document.querySelector('.fd-capture').getBoundingClientRect(); return {toast: [Math.round(t.top), Math.round(t.bottom)], bar: [Math.round(b.top), Math.round(b.bottom)]}; })()")
        row(f"on a phone a toast stands above the bar ({scheme})", where["toast"][1] <= where["bar"][0], where)
        page.locator("#fd-text").tap()
        page.keyboard.type("Phone backup, next steps")
        page.wait_for_timeout(350)  # Send fades from greyed out to ready
        bad = page.evaluate(CONTRAST)
        row(f"the phone list and writing bar keep text readable ({scheme})", not bad, bad[:5])
        page.locator("#fd-text").fill("")
        page.evaluate("document.activeElement.blur()")
        page.locator(".fd-row[data-sel='card:n3']").first.tap()
        page.wait_for_timeout(500)
        shot(page, f"phone-open-card-{scheme}", full=False, clean=True)
        row(f"the phone open card keeps text readable ({scheme})", *readable(page))
        ctx.close()
    ctx, page, mode, errors = open_page(browser, url, width=390, height=844, look="jet", data=JET, phone=True)
    page.locator("#fd-settings-btn").tap()
    page.wait_for_selector(".fd-palette")
    page.wait_for_timeout(250)
    row("on a phone the swatch cards are one height and each note is one line", page.evaluate(SWATCH_CARDS) == dict(heights=1, oneline=True), page.evaluate(SWATCH_CARDS))
    shot(page, "phone-settings-colours-dark", full=False, clean=True)
    ctx.close()
    for scheme in ("light",):
        ctx, page, mode, errors = open_page(browser, url, height=900, scheme=scheme, look="jet", data=JET)
        page.wait_for_timeout(300)
        page.locator("#fd-text").click()
        page.keyboard.type("Phone backup, next steps\n- Pick folders to back up")
        shot(page, f"writing-{scheme}", full=False, clean=True)
        page.locator("#fd-when [data-when='backlog']").click()
        shot(page, f"backlog-chosen-{scheme}", full=False, clean=True)
        page.locator("#fd-text").fill("")
        page.evaluate("document.activeElement.blur()")
        page.locator(".fd-row[data-sel='card:n3']").first.click()
        page.wait_for_timeout(500)
        shot(page, f"open-card-{scheme}", full=False, clean=True)
        page.locator("#fd-detail [data-draft='detail']").click()
        page.keyboard.type("Thanks. Please make the two required ones the only ones the job fails on.")
        shot(page, f"reply-writing-{scheme}", full=False, clean=True)
        ctx.close()
    ctx, page, mode, errors = open_page(browser, url, height=900, look="jet", data=JET)
    page.locator(".fd-row[data-sel='card:n3']").first.click()
    page.wait_for_selector("#fd-detail [data-draft='detail']")
    page.locator("#fd-detail [data-draft='detail']").click()
    page.keyboard.type("Thanks. Please make the two required ones the only ones the job fails on.")
    shot(page, "reply-writing-dark", full=False, clean=True)
    PAINT = "(() => { const p = document.createElement('i'); p.style.background = 'var(--brand)'; document.body.append(p); const c = getComputedStyle(p).backgroundColor; p.remove(); return c; })()"
    brand = page.evaluate(PAINT)
    CARD = "(sel) => { const c = getComputedStyle(document.querySelector(sel)); return [c.borderTopLeftRadius, c.borderTopWidth, c.borderTopColor, c.boxShadow, c.backgroundColor]; }"
    reply = page.evaluate(CARD, "#fd-detail .fd-reply-box")
    page.locator("#fd-text").focus()
    bar = page.evaluate(CARD, ".fd-capture")
    row("the writing bar and the reply box are one piece: one radius, border, surface and focus ring round the whole card", reply[:3] == bar[:3] == [bar[0], bar[1], brand] and reply[4] == bar[4] and brand in bar[3] and brand in reply[3], (reply, bar, brand))
    ctx.close()
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, height=900, scheme=scheme, look="jet", data=JET)
        page.locator("#fd-settings-btn").click()
        page.wait_for_selector(".fd-palette")
        page.wait_for_timeout(250)
        shot(page, f"settings-colours-{scheme}", full=False, clean=True)
        row(f"Settings with the colour choices keeps text readable ({scheme})", not page.evaluate(CONTRAST), page.evaluate(CONTRAST)[:5])
        ctx.close()



def jet_bar(url, browser):
    """The writing bar as one card: words as wide as the card, one line of controls at every width, and nothing covering a control."""
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, height=900, scheme=scheme, look="jet", data=JET)
        page.evaluate("document.activeElement.blur()")
        page.keyboard.press("Escape")
        rest = page.evaluate(BAR_ROW)
        shot(page, f"bar-resting-{scheme}", full=False, clean=True)
        page.locator("#fd-text").click()
        page.keyboard.type("Back up the phone photos first\n- pick the folders\n- check the free space\n- start the copy\n- check the copy")
        five = page.evaluate(BAR_ROW)
        shot(page, f"bar-five-lines-{scheme}", full=False, clean=True)
        if scheme == "dark":
            row("the words box is as wide as the card, on the plain surface with no box of its own", abs(rest["text"]["w"] - rest["text"]["card"]) <= 2 and rest["text"]["bg"] == "rgba(0, 0, 0, 0)" and rest["text"]["shadow"] == "none", rest)
            row("five lines of words stay as wide as the card, and the controls stay in one line", abs(five["text"]["w"] - five["text"]["card"]) <= 2 and five["spread"] <= 6 and five["height"] > rest["height"], (rest, five))
            row("the resting bar is one card no taller than the bar it replaced", rest["foot"] <= OLD_BAR_HEIGHT, (rest["foot"], OLD_BAR_HEIGHT))
            page.locator("#fd-text").fill("")
            over = []
            hovered = page.locator(".fd-capture button[data-tip]")
            for i in range(hovered.count()):
                hovered.nth(i).hover()
                page.wait_for_timeout(60)
                got = page.evaluate(TIP_OVER)
                if got and got["hit"]:
                    over.append(got)
            row("a tooltip from the bar never covers one of its controls", not over and hovered.count() >= 8, (over, hovered.count()))
            page.locator("#fd-kind").click()
            page.wait_for_selector(".fd-menu:not([hidden])")
            words = page.locator(".fd-menu [role^='menuitem']").count()
            page.locator(".fd-menu [data-pick='ask']").click()
            page.locator("#fd-text").fill("Does the build pass")
            page.locator("#fd-send").click()
            page.wait_for_timeout(300)
            body = (posts_to(mode, "cards") or [("cards", {})])[-1][1]
            row("one kind button opens the five kinds, and the kind picked is what is sent", words == 5 and body.get("verb") == "ask" and "Question" in page.locator("#fd-kind").inner_text(), (words, body))
            page.locator("#fd-text").fill("A toast follows this one")
            page.locator("#fd-send").click()
            page.wait_for_function("document.getElementById('fd-sent').textContent !== ''")
            page.wait_for_timeout(350)
            where = page.evaluate("(() => { const t = document.getElementById('fd-sent').getBoundingClientRect(), b = document.querySelector('.fd-capture').getBoundingClientRect(); return {toast: [Math.round(t.top), Math.round(t.bottom)], bar: [Math.round(b.top), Math.round(b.bottom)]}; })()")
            row("a toast stands above the bar and covers none of it", where["toast"][1] <= where["bar"][0], where)
        ctx.close()
        # With the card pane open the bar is about 715px wide, and the Use chip shows when the list is on another place.
        ctx, page, mode, errors = open_page(browser, url, height=900, scheme=scheme, look="jet", data=JET)
        page.locator(f".fd-placecard[data-place='{C_}']").click()
        page.locator(".fd-row[data-sel='card:n2']").first.click()
        page.wait_for_selector("#fd-detail")
        page.wait_for_timeout(300)
        page.locator("#fd-text").fill("Look at the retry logic")
        narrow = page.evaluate(BAR_ROW)
        shot(page, f"bar-narrow-use-chip-{scheme}", full=False, clean=True)
        if scheme == "dark":
            row("the bar is one line at about 715px with the Use chip showing", 690 <= narrow["width"] <= 740 and narrow["use"] and narrow["spread"] <= 6 and narrow["cut"] == 0 and narrow["over"] <= 0, narrow)
        ctx.close()
    bad = []
    for width in (1024, 1280, 1440):
        for pane in (False, True):
            ctx, page, mode, errors = open_page(browser, url, width=width, height=900, look="jet", data=JET)
            page.locator(f".fd-placecard[data-place='{C_}']").click()
            if pane:
                page.locator(".fd-row[data-sel='card:n2']").first.click()
                page.wait_for_selector("#fd-detail")
                page.wait_for_timeout(300)
            page.locator("#fd-when [data-when='backlog']").dispatch_event("click")
            page.locator("#fd-text").fill("a\n---\nb\n---\nc")
            got = page.evaluate(BAR_ROW)
            if not (got["use"] and got["spread"] <= 6 and got["cut"] == 0 and got["over"] <= 0):
                bad.append((width, pane, got))
            ctx.close()
    row("the bar is one line at 1024, 1280 and 1440, with and without the card open, the Use chip and the longest Send", not bad, bad)


def jet_locked(url, browser):
    """Over the tailnet, locked: the lock bar stands where the writing bar goes and nothing that changes the desk can be pressed."""
    for scheme in ("dark", "light"):
        ctx = browser.new_context(viewport=dict(width=1440, height=900), color_scheme=scheme)
        ctx.add_init_script("try{localStorage.setItem('fd-look','jet');localStorage.setItem('fd-size','sm');localStorage.setItem('fd-view','\"list\"')}catch(e){}")
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        mode = dict(data=JET, posts=[])
        serve(page, mode)
        page.route(url, lambda route: route.fulfill(response=(got := route.fetch()), body=re.sub(r'(<meta name="fd-build" content=")[^"]*', lambda m: m.group(1) + BUILD, got.text()).replace("</head>", '<meta name="fd-where" content="tailnet"></head>')))
        page.goto(url)
        page.wait_for_selector(".fd-row")
        page.wait_for_timeout(400)
        row(f"locked: the lock bar stands where the writing bar goes ({scheme})", page.locator(".fd-lock").is_visible() and not page.locator(".fd-capture").is_visible() and "Open with fingerprint" in page.locator(".fd-lock").inner_text(), page.locator(".fd-lock").inner_text())
        row(f"locked: what changes the desk is out of reach ({scheme})", page.evaluate("[...document.querySelectorAll('#fd-view .fd-strip-act, #fd-view .fd-quicks, #fd-detail .fd-detail-tools .fd-when')].every(e => e.inert)"))
        row(f"locked: the lock bar and the list keep text readable ({scheme})", *readable(page))
        shot(page, f"locked-{scheme}", full=False, clean=True)
        row(f"no script errors while locked ({scheme})", not errors, errors)
        ctx.close()


def jet_notes(url, browser):
    jet_look(url, browser)
    jet_bar(url, browser)
    jet_locked(url, browser)


PHOTO = """<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#8ec5e8"/><circle cx="240" cy="55" r="26" fill="#ffd27a"/><path d="M0 200 L90 90 L150 150 L210 70 L320 200Z" fill="#39626b"/></svg>"""


def rich_notes(url, browser):
    """The writing box shows markdown as it is written, holds pictures, and still hands over plain text."""
    value = "document.querySelector('#fd-text').value"
    for scheme in ("dark", "light"):
        ctx, page, mode, errors = open_page(browser, url, height=900, scheme=scheme, look="jet", data=JET)
        page.route("**/api/files/*", lambda route: route.fulfill(content_type="image/svg+xml", body=PHOTO))
        box = page.locator("#fd-text")
        box.click()
        page.keyboard.type("## Phone backup")
        page.keyboard.press("Enter")
        page.keyboard.type("Copy **everything** to `raspi`, then *check* it.")
        page.keyboard.press("Enter")
        page.keyboard.type("- pick the folders")
        page.keyboard.press("Enter")
        page.keyboard.type("- check the space")
        page.keyboard.press("Enter")
        listed = page.evaluate(value)
        page.keyboard.press("Enter")
        want = "## Phone backup\nCopy **everything** to `raspi`, then *check* it.\n- pick the folders\n- check the space"
        row(f"what is typed is what the box holds, and Enter carries a list on ({scheme})", listed == want + "\n- ", listed)
        row(f"Enter on an empty list item ends the list ({scheme})", page.evaluate(value) == want + "\n", page.evaluate(value))
        look = page.evaluate("""() => { const q = (s) => getComputedStyle(document.querySelector('#fd-text ' + s)); return { head: parseFloat(q('.is-head').fontSize) > parseFloat(getComputedStyle(document.querySelector('#fd-text')).fontSize), bold: Number(q('.fd-r-bold').fontWeight) >= 600, em: q('.fd-r-em').fontStyle, code: q('.fd-r-code').fontFamily }; }""")
        row(f"a heading, bold, italic and code look like it while they are written ({scheme})", look["head"] and look["bold"] and look["em"] == "italic" and "mono" in look["code"].lower(), look)
        page.locator(".fd-capture input[type=file]").set_input_files(dict(name="shelf.png", mimeType="image/png", buffer=PIXEL))
        page.wait_for_selector("#fd-text .fd-r-file.is-image img")
        page.wait_for_timeout(100)
        row(f"a picture shows in the words as itself, with no long code ({scheme})", "fd-file:" not in box.inner_text() and "fd-file:" in page.evaluate(value) and page.locator("#fd-text .fd-r-file img").bounding_box()["height"] >= 40, box.inner_text())
        page.keyboard.type("after")
        shot(page, f"rich-writing-{scheme}", full=False, clean=True)
        row(f"typing carries on after a picture ({scheme})", page.evaluate(value).endswith(") after"), page.evaluate(value)[-30:])
        if scheme == "light":
            row("no script errors while writing (light)", not errors, errors)
            ctx.close()
            continue
        for _ in range(6):
            page.keyboard.press("Backspace")
        held = page.evaluate(value)
        page.keyboard.press("Backspace")
        row("one press of Delete takes the whole picture", held.endswith(")") and page.evaluate(value) == want + "\n", (held[-30:], page.evaluate(value)[-30:]))
        page.keyboard.press("Meta+z")
        row("Undo brings the picture back", page.evaluate(value) == held, page.evaluate(value)[-30:])
        page.keyboard.press("Meta+Shift+z")
        row("Redo takes it out again", page.evaluate(value) == want + "\n", page.evaluate(value)[-30:])
        box.fill("one two three")
        page.keyboard.press("Home")
        page.keyboard.press("Alt+Shift+ArrowRight")
        page.keyboard.press("Meta+b")
        bold = page.evaluate(value)
        page.keyboard.press("Meta+b")
        row("Cmd B makes the picked words bold, and takes it off again", bold == "**one** two three" and page.evaluate(value) == "one two three", (bold, page.evaluate(value)))
        paste = """([kind, data]) => { const d = new DataTransfer(); if (kind === 'file') d.items.add(new File([data], 'pasted.png', {type: 'image/png'})); else d.setData('text/plain', data); document.querySelector('#fd-text').dispatchEvent(new ClipboardEvent('paste', {clipboardData: d, bubbles: true, cancelable: true})); }"""
        page.evaluate(paste, ["text", "https://example.com/a"])
        row("a link pasted over picked words links them", page.evaluate(value) == "[one](https://example.com/a) two three", page.evaluate(value))
        box.fill("")
        page.evaluate(paste, ["text", "first\r\n  second\n\n<b>third</b> & more\n"])
        row("pasted text keeps its lines and stays text", page.evaluate(value) == "first\n  second\n\n<b>third</b> & more\n" and page.locator("#fd-text b").count() == 0, page.evaluate(value))
        page.keyboard.type("x")
        row("typing after a last empty line lands on that line", page.evaluate(value).endswith("more\nx"), page.evaluate(value)[-12:])
        box.fill("")
        page.evaluate(paste, ["file", "not really a picture"])
        page.wait_for_selector("#fd-text .fd-r-file")
        row("a pasted picture is uploaded and placed", len(posts_to(mode, "files")) == 2 and "fd-file:" in page.evaluate(value), posts_to(mode, "files"))
        box.fill("a **b** c\n- d")
        page.keyboard.press("Meta+ArrowLeft")
        page.keyboard.press("ArrowUp")
        page.keyboard.press("Meta+ArrowRight")
        page.keyboard.type("1")
        row("the arrows move through drawn lines, and typing lands at the caret", page.evaluate(value) == "a **b** c1\n- d", page.evaluate(value))
        page.locator("#fd-search").focus()
        page.locator("#fd-text").focus()
        page.keyboard.type("2")
        row("coming back to the box puts the caret where it was", page.evaluate(value) == "a **b** c12\n- d", page.evaluate(value))
        cdp = ctx.new_cdp_session(page)
        box.fill("say ")
        for part in ("に", "にほ", "にほん"):
            cdp.send("Input.imeSetComposition", dict(text=part, selectionStart=len(part), selectionEnd=len(part)))
        cdp.send("Input.insertText", dict(text="日本"))
        page.keyboard.type("!")
        row("a word written through an input method goes in once", page.evaluate(value) == "say 日本!", page.evaluate(value))
        box.fill("**Ship** it")
        page.locator("#fd-send").click()
        page.wait_for_function(value + " === ''")
        row("the card that is sent is the plain markdown", posts_to(mode, "cards")[-1][1]["text"] == "**Ship** it" and page.evaluate("document.activeElement.id") == "fd-text", posts_to(mode, "cards")[-1:])
        row("the empty box shows its prompt again", page.evaluate("getComputedStyle(document.querySelector('#fd-text'), '::before').content").startswith('"Write a'))
        row("no script errors while writing (dark)", not errors, errors)
        ctx.close()
    ctx, page, mode, errors = open_page(browser, url, height=900, look="jet", data=JET)
    strip = page.locator("#fd-view .fd-strip:has([data-act='send-now'])").first
    strip.click()
    page.wait_for_timeout(300)
    row("a backlog strip shows one send button, and nothing lies over it", strip.locator(".fd-quicks").is_hidden() and page.evaluate("""() => { const b = document.querySelector("#fd-view [data-act='send-now']"); b.scrollIntoView({block: 'center'}); const r = b.getBoundingClientRect(); return [0.1, 0.5, 0.9].every(f => b.contains(document.elementFromPoint(r.left + r.width * f, r.top + r.height / 2))); }"""))
    row("an open backlog card says Backlog once, and its five kinds fit", page.locator("#fd-detail").inner_text().count("Backlog") == 1 and page.evaluate("(() => { const k = document.querySelector('#fd-detail .fd-kinds'), p = k.parentElement.getBoundingClientRect(); return k.scrollWidth <= k.clientWidth + 1 && [...k.children].every(b => b.getBoundingClientRect().right <= p.right); })()"), page.locator("#fd-detail").inner_text()[:200])
    shot(page, "backlog-open-dark", full=False, clean=True)
    ctx.close()
    ctx, page, mode, errors = open_page(browser, url, width=390, height=844, phone=True, look="jet", data=JET)
    page.route("**/api/files/*", lambda route: route.fulfill(content_type="image/svg+xml", body=PHOTO))
    page.locator("#fd-text").tap()
    page.keyboard.type("## Shelf")
    page.keyboard.press("Enter")
    page.locator(".fd-capture input[type=file]").set_input_files(dict(name="a very long photo name from the phone.png", mimeType="image/png", buffer=PIXEL))
    page.wait_for_selector("#fd-text .fd-r-file.is-image")
    page.keyboard.type("is it level?")
    row("on a phone the picture fits the box and nothing scrolls sideways", page.evaluate("document.querySelector('#fd-text').scrollWidth <= document.querySelector('#fd-text').clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth"))
    shot(page, "rich-phone-dark", full=False)
    ctx.close()


if __name__ == "__main__":
    server = subprocess.Popen(["bun", "run", str(ROOT / "tests" / "serve-web.ts")], stdout=subprocess.PIPE, text=True, cwd=ROOT)
    try:
        base = server.stdout.readline().strip()
        REAL["base"] = base
        # The desk puts its build in the page it serves; the stand-in desk's current build is that one.
        tag = re.search(r'<meta name="fd-build" content="([^"]+)"', urllib.request.urlopen(base + "/").read().decode())
        if tag:
            BUILD = tag.group(1)
        with sync_playwright() as p:
            try:
                b = p.chromium.launch()
            except Exception:
                # This Playwright wants a browser build that is not downloaded. Use the newest one that is.
                shells = sorted((Path.home() / "Library/Caches/ms-playwright").glob("chromium_headless_shell-*/*/chrome-headless-shell"))
                if not shells:
                    raise
                b = p.chromium.launch(executable_path=str(shells[-1]))
            try:
                parts = dict(main=main, owner=owner_notes, review=review_notes, read=read_notes, redesign=redesign_notes, edges=edge_notes, drafts=draft_tab_notes, themes=theme_notes, trust=trust_notes, jet=jet_notes, rich=rich_notes)
                for name, part in parts.items():
                    if ONLY in (None, name):
                        part(base + "/", b)
            except Exception as e:
                row("the check ran to the end", False, repr(e)[:600])
            b.close()
        row("no read mark sent in any row lacks the reply id it names", not BAD_MARKS, BAD_MARKS[:5])
        row("no close sent in any row lacks a version key", not BAD_CLOSES, BAD_CLOSES[:5])
    finally:
        server.terminate()
    width = max(len(n) for n, _, _ in results)
    for name, ok, detail in results:
        print(f"{'pass' if ok else 'FAIL'}  {name.ljust(width)}  {'' if ok else detail[:300]}")
    failed = [n for n, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)} of {len(results)} pass")
    sys.exit(1 if failed else 0)
