#!/usr/bin/env python3
"""Checks that the Frontdesk dashboard keeps its promises, in the states people actually meet.

Every /api/ request is answered by a stand-in here, so running this sends no card to any
agent. It drives the page by keyboard and by pointer through all four views, drafts, a
broken broker, an empty desk, a failed load and a failed send, at desktop and phone
widths, in both themes.

Usage: uv run --with playwright python3 tests/ui-check.py [screenshot folder]
Exit 0 when every row passes, 1 otherwise.
"""
import copy
import json
import re
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else None
NOW = int(time.time())
A = "/Users/someone/Code/alpha"
B = "/Users/someone/Code/billing-service"


REFS = iter(range(1, 1000))


def card(cid, verb, text, state, **kw):
    base = dict(id=cid, verb=verb, text=text, project=A, session=None, state=state, reason=None, routedTo="worker-7c",
                conversationId="conv-1", created=NOW - 900, updated=NOW - 300, expires=None, nonce=None, sig=None, attempts=1, ref=next(REFS))
    return {**base, **kw}


def entry(cid, mid, kind, who, body, ago):
    return {"cardId": cid, "msgId": mid, "kind": kind, "from": who, "body": body, "ts": NOW - ago}


REPLY = card("r1", "ask", "Which port does the service hub listen on, and is it claimed in the ledger?", "answered")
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
ELLIPSIS = re.compile(r"…|\.\.\.")
results = []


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


def serve(page, mode):
    """mode is a dict the test can change while the page runs: data, fail_read, fail_post, posts."""
    def api(route):
        req = route.request
        path = req.url.split("/api/", 1)[1]
        if req.method == "POST" and path == "files":
            name = req.headers.get("x-filename", "file")
            mode["posts"].append((path, dict(name=name, type=req.headers.get("content-type"))))
            return route.fulfill(content_type="application/json", body=json.dumps(dict(file=dict(sha=SHA_A, name=name), markdown=f"![{name}](fd-file:{SHA_A})")))
        if req.method == "GET" and path.startswith("files/"):
            return route.fulfill(content_type="image/png", body=PIXEL)
        if req.method == "GET" and path.startswith("search"):
            hit = [c for c in mode["data"]["cards"]["cards"] if "zephyrine" in req.url and c["id"] == "md1"]
            return route.fulfill(content_type="application/json", body=json.dumps(dict(cards=hit)))
        if req.method == "GET" and path == "proposals/models":
            return route.fulfill(content_type="application/json", body=json.dumps(dict(models=["haiku", "sonnet"])))
        if req.method == "POST":
            mode["posts"].append((path, json.loads(req.post_data or "{}")))
            # A test can hold back the answer to one kind of write, to act on the page while it is out.
            if mode.get("hold") and path.endswith(mode["hold"]):
                mode["held"] = (route, json.loads(req.post_data or "{}"))
                return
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
            if mode.get("fail_post"):
                return route.fulfill(status=500, content_type="application/json", body=json.dumps(dict(error=dict(code="internal", message="The stand-in refused it"))))
            body = dict(card=card("new", "note", "x", "held", reason="no-target", project=None, routedTo=None), created=True, ok=True, thread=[])
            return route.fulfill(content_type="application/json", body=json.dumps(body))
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
            found = next((c for c in d["cards"]["cards"] + d["closed"]["cards"] if c["id"] == one.group(1)), None)
            return route.fulfill(content_type="application/json", body=json.dumps(dict(card=found, thread=THREADS.get(one.group(1), []), **EXTRAS.get(one.group(1), {}))))
        key = next((k for k in ("waiting", "projects", "health", "recent") if path.startswith(k)), "closed" if "state=closed" in path else "cards")
        route.fulfill(content_type="application/json", body=json.dumps(d[key]))
    page.route("**/api/**", api)


def open_page(browser, url, width=1440, height=1000, size="sm", scheme="dark", data=FULL, phone=False, view="list", **mode_kw):
    ctx = browser.new_context(viewport=dict(width=width, height=height), color_scheme=scheme, has_touch=phone, is_mobile=phone)
    ctx.add_init_script(f"try{{localStorage.setItem('fd-size','{size}');localStorage.setItem('fd-view','\"{view}\"')}}catch(e){{}}")
    page = ctx.new_page()
    mode = dict(data=data, posts=[], **mode_kw)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    serve(page, mode)
    page.goto(url)
    page.wait_for_selector(".fd-row, .fd-tr, .fd-event, .fd-jline, #fd-view .fd-empty:not(.fd-loading)")
    page.wait_for_timeout(80)
    return ctx, page, mode, errors


def shot(page, name, full=True):
    if OUT:
        OUT.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(OUT / f"{name}.png"), full_page=full)


ALL_TEXT = "document.body.innerText + ' ' + [...document.querySelectorAll('[aria-label],[data-tip],[title],[placeholder]')].map(e => [e.getAttribute('aria-label'), e.dataset.tip, e.title, e.getAttribute('placeholder')].join(' ')).join(' ')"
OVERFLOW = """() => ({page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    controls: [...document.querySelectorAll('button, summary, h2, th, kbd')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim().slice(0, 40))})"""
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
    return [...document.querySelectorAll('button')].filter(b => b.offsetParent && !b.disabled && getComputedStyle(b).backgroundColor === probe).map(b => b.textContent.trim()); }"""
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
IN_VIEW = "sel => { const e = document.querySelector(sel); if (!e || !e.offsetParent) return false; const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1; }"


def posts_to(mode, path):
    return [p for p in mode["posts"] if p[0] == path]


def owner_notes(url, browser):
    """The owner's notes from the 2026-12-06 UI trial and the misses of the hydrogen mock, as rows."""
    ctx, page, mode, errors = open_page(browser, url)
    ctx.grant_permissions(["clipboard-read", "clipboard-write"])
    # Counts must agree with what they count.
    label = " ".join(page.locator(".fd-placecard").first.locator(".fd-badge").evaluate_all("els => els.map(e => e.getAttribute('aria-label'))"))
    said = re.search(r"(\d+) needs? you", label)
    listed = page.locator("#fd-view .fd-group").first.locator(".fd-row").count()
    row("Everything's need-you count matches the rows under Needs you", said and int(said.group(1)) == listed, (label, listed))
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
    row("picking a suggestion writes its number into the card", re.search(r"same as FD-\d+", page.locator("#fd-text").input_value()), page.locator("#fd-text").input_value())
    page.locator("#fd-text").fill("")
    shot(page, "notes-list-dark-1440", full=False)
    ctx.close()

    # A long thread keeps its actions in reach, and code can be copied.
    ctx, page, mode, errors = open_page(browser, url, data=RICH_FULL, height=760)
    ctx.grant_permissions(["clipboard-read", "clipboard-write"])
    page.locator(".fd-row[data-sel='card:md1']").click()
    page.wait_for_selector("#fd-detail .fd-md table")
    row("on a long thread the follow-up box and Done stay in view", page.evaluate(IN_VIEW, "#fd-detail textarea[data-draft='detail']") and page.evaluate(IN_VIEW, "#fd-detail [data-act='done']"))
    copy = page.locator("#fd-detail .fd-code .fd-copy")
    ok = copy.count() == 1
    if ok:
        copy.click()
        page.wait_for_timeout(150)
        ok = page.evaluate("navigator.clipboard.readText()").strip() == "client_max_body_size 2g;"
    row("a code block in an answer has a Copy button that copies just the code", ok)
    # A half-written follow-up stays with its card when the owner looks at another one.
    page.locator("#fd-detail textarea[data-draft='detail']").fill("half a thought for md1")
    page.locator(".fd-row[data-sel='card:r1']").click()
    other = page.locator("#fd-detail textarea[data-draft='detail']").input_value()
    page.locator(".fd-row[data-sel='card:md1']").click()
    back = page.locator("#fd-detail textarea[data-draft='detail']").input_value()
    row("a half-written follow-up stays with its own card", other == "" and back == "half a thought for md1", (other, back))
    page.locator("#fd-detail textarea[data-draft='detail']").fill("")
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
    page.locator("#fd-detail [data-act='move']").click()
    offered = page.locator(".fd-picker .fd-pick-opt").evaluate_all("els => els.map(e => e.dataset.pick)")
    page.locator(f".fd-picker [data-pick='{B}']").click()
    page.wait_for_timeout(150)
    page.locator("#fd-detail [data-act='copy']").click()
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
    page.locator(".fd-manage").click()
    page.locator("#fd-place").click()
    page.wait_for_timeout(250)
    dots = page.evaluate("""(() => [...document.querySelectorAll('body *')].filter((el) => el.offsetParent && getComputedStyle(el).textOverflow === 'ellipsis').map((el) => el.className))()""")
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
    page.wait_for_selector(".fd-group[data-group='you'] .fd-row[data-sel='card:f2']", timeout=9000)
    held = page.evaluate("document.activeElement.dataset.sel || document.activeElement.tagName")
    page.keyboard.press("Enter")
    page.wait_for_timeout(150)
    row("a poll that moves the focused card to Needs you keeps the keyboard on it", held == "card:f2" and page.locator("#fd-detail .fd-detail-title").inner_text().startswith("Is the migration"), held)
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
    box = "#fd-detail textarea[data-draft='detail']"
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
    kept = page.locator(box).input_value()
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
    sent = [m for p in posts_to(mode, "reads") for m in p[1].get("marks", [])]
    row("opening an answer tells the desk it was read, so every screen agrees", mark in sent, sent)
    ctx.close()
    # The desk refuses the first send; the mark must still reach it on the next load.
    pending = "() => Object.keys(localStorage).filter(k => k.startsWith('fd-read:')).map(k => k.slice(8))"
    ctx, page, mode, errors = open_page(browser, url, fail_post=True)
    # Another tab keeps its own unsent mark in the same browser storage.
    page.evaluate("localStorage.setItem('fd-read:card:other:m9', '1')")
    page.locator(".fd-row[data-sel='card:r1']").click()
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
    row("the list groups cards by what they need: you, drafts, agents, done", [h.split("\n")[0] for h in heads] == ["Needs you", "Drafts", "Out with agents", "Done"], heads)
    row("an answer shows in its row with no interaction", ANSWER[:20] in page.locator(".fd-row[data-sel='card:r1']").inner_text())
    row("an unread answer carries a mark", page.locator(".fd-row[data-sel='card:r1'] .fd-unseen").count() == 1)
    row("only the chosen kind is filled while Send is empty", page.evaluate(BRAND_FILLED) == ["Task"], page.evaluate(BRAND_FILLED))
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
    row("a place says what is going on there, with a name on each count", "1 need you" in badge and any("out with agents" in b for b in badge), badge)
    long_row = page.locator(".fd-row[data-sel='card:f3'] .fd-said")
    row("long text in a row fades out instead of being cut", "is-long" in long_row.get_attribute("class") and "gradient" in long_row.evaluate("e => getComputedStyle(e).maskImage || getComputedStyle(e).webkitMaskImage"))
    shot(page, "list-dark-1440-sm")

    # Keyboard: move, open, switch views, find, show the keys.
    page.keyboard.press("Escape")
    page.keyboard.press("j")
    first = page.evaluate("document.querySelector('.fd-row.is-sel')?.dataset.sel")
    page.keyboard.press("j")
    second = page.evaluate("document.querySelector('.fd-row.is-sel')?.dataset.sel")
    row("j walks the cards and opens each beside the list", first == "ask:m20" and second == "card:r1" and page.locator("#fd-detail").is_visible(), (first, second))
    row("opening an answer clears its mark and shows the whole exchange", page.locator(".fd-row[data-sel='card:r1'] .fd-unseen").count() == 0 and ANSWER in page.locator("#fd-detail").inner_text())
    shot(page, "list-detail-open-dark-1440", full=False)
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
    ed = page.locator("#fd-detail textarea.fd-edit")
    row("a draft opens as something you can rewrite", ed.count() == 1 and ed.input_value() == DRAFT["text"])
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
    board_you = page.locator(".fd-lane[data-lane='you'] .fd-row").count()
    rail_you = page.locator(".fd-placecard[data-place='all'] .fd-badge.is-you").inner_text().strip()
    row("the board's Needs you holds the same cards the rail counts", str(board_you) == rail_you, (board_you, rail_you))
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
    row("? lists the keys in the page", "Next and previous card" in page.locator("#fd-detail").inner_text())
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
    row("typing a mark and a place name sets both and leaves only the words", kind == "Question" and page.locator("#fd-place-name").inner_text() == "billing-service" and page.locator("#fd-text").input_value() == "Is the sandbox key rotated", (kind, page.locator("#fd-place-name").inner_text(), page.locator("#fd-text").input_value()))
    row("the marks are shown where you type, not left to memory", all(w in page.locator("#fd-hint").inner_text() for w in ["?", "Question", "!", "Task", "@", "Place", "---", "Next card"]))
    page.keyboard.press("Meta+Enter")
    page.wait_for_function("document.getElementById('fd-sent').textContent !== ''")
    sent = posts_to(mode, "cards")
    row("Cmd+Enter posts one card with that kind and place", len(sent) == 1 and sent[0][1]["verb"] == "ask" and sent[0][1]["project"] == B and sent[0][1]["draft"] is False, sent)
    row("the box is cleared, keeps focus and says what happened", page.locator("#fd-text").input_value() == "" and page.evaluate("document.activeElement.id") == "fd-text" and "Question saved." in page.locator("#fd-sent").inner_text())
    page.keyboard.type("Half a thought")
    page.keyboard.press("Meta+s")
    page.wait_for_timeout(150)
    row("Cmd+S keeps what you wrote as a draft", posts_to(mode, "cards")[-1][1]["draft"] is True and "saved as a draft" in page.locator("#fd-sent").inner_text())
    mode["fail_post"] = True
    page.locator("#fd-text").fill("This one fails")
    page.locator("#fd-send").click()
    page.wait_for_function("document.getElementById('fd-sent').textContent.startsWith('Not sent')")
    row("a failed send says so and keeps the text", page.locator("#fd-text").input_value() == "This one fails")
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
    row("each piece keeps its own kind and place, and the rest take the box's", [m["verb"] for m in many] == ["task", "task", "ask"] and all(m["project"] == A for m in many) and page.locator("#fd-text").input_value() == "", many)
    page.locator("#fd-place").click()
    page.locator(".fd-picker [data-pick='unsorted']").click()
    row("with no place chosen the button does not claim to send", page.locator("#fd-send-word").inner_text() == "Keep unsorted" and "to sort later" in page.locator("#fd-text").get_attribute("placeholder"))
    page.locator("#fd-text").fill("unsent words")
    page.reload()
    page.wait_for_selector(".fd-row")
    row("words you had not sent are still there after a reload", page.locator("#fd-text").input_value() == "unsent words")
    page.locator("#fd-text").fill("")

    # A refresh must not wipe an answer being written.
    page.locator(".fd-row[data-sel='ask:m20']").click()
    page.locator("#fd-detail textarea").fill("Yes, delete it")
    changed = json.loads(json.dumps(FULL))
    changed["waiting"]["asks"].append(dict(msgId="m21", **{"from": "worker-7c"}, kind="query", body="Second question?", ts=NOW, answered=False))
    mode["data"] = changed
    page.wait_for_selector(".fd-row[data-sel='ask:m21']", timeout=9000)
    row("a refresh keeps a half-written answer", page.locator("#fd-detail textarea").input_value() == "Yes, delete it")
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
    page.wait_for_function("[...document.querySelectorAll('#fd-detail img')].every(i => i.complete && i.naturalWidth > 0)")
    row("an attached picture shows in the card, and the agent's files sit under its answer", det.locator(".fd-said .fd-md-img img").count() == 1 and det.locator(".fd-files .is-image img").count() == 1 and "proxy-trace.log" in det.locator(".fd-files").inner_text() and "47 KB" in det.locator(".fd-files").inner_text(), det.locator(".fd-files").inner_text())
    rel = det.locator(".fd-relcard").all_inner_texts()
    row("linked cards are listed both ways with their numbers", len(rel) == 2 and f"FD-{REPLY['ref']}" in rel[0] and "Mentions" in rel[0] and "Mentioned by" in rel[1], rel)
    over = page.evaluate(OVERFLOW)
    row("the full thread overflows nothing at 1440", over["page"] <= 0 and not over["controls"], over)
    row("text contrast holds in a full thread (dark)", not (bad := page.evaluate(CONTRAST)), bad)
    shot(page, "thread-rich-dark-1440")
    det.locator(".fd-quote").click()
    quoted = det.locator("textarea[data-draft='detail']").input_value()
    row("Quote puts the agent's words in the follow-up box as a quote", quoted.startswith("> ## What I found") and page.evaluate("document.activeElement.dataset.draft") == "detail", quoted[:60])
    det.locator(".fd-tool", has_text="Preview").click()
    row("Preview shows a follow-up as it will read", det.locator(".fd-preview blockquote").count() == 1)
    det.locator(".fd-reply-box input[type=file]").set_input_files(dict(name="notes.txt", mimeType="text/plain", buffer=b"hello"))
    page.wait_for_function("document.querySelector(\"#fd-detail textarea[data-draft='detail']\").value.includes('fd-file:')")
    row("Attach uploads a file and writes it into the follow-up", posts_to(mode, "files")[-1][1]["name"] == "notes.txt" and "![notes.txt](fd-file:" in det.locator("textarea[data-draft='detail']").input_value(), mode["posts"][-1:])
    shot(page, "thread-rich-writing-dark-1440", full=False)
    det.locator(".fd-md-ref").first.click()
    row("a card number inside a thread opens that card", page.locator("#fd-detail .fd-ref").first.inner_text() == f"FD-{REPLY['ref']}" and ANSWER in page.locator("#fd-detail").inner_text())
    det.locator("[data-act='proposal']").click()
    page.wait_for_selector("#fd-detail [data-proposal='pick'] [role=radio]")
    det.locator("[data-proposal] [role=radio]", has_text="sonnet").click()
    shot(page, "proposal-pick-dark-1440", full=False)
    det.locator("[data-act='proposal-draft']").click()
    page.wait_for_selector("#fd-detail [data-proposal='edit']")
    drafted = posts_to(mode, f"cards/{REPLY['id']}/proposal/draft")
    title = det.locator(f"[data-draft='prop-title:{REPLY['id']}']")
    row("a proposal is drafted with the model the owner picked, and nothing is filed yet", drafted and drafted[-1][1] == {"model": "sonnet"} and title.input_value() == PROPOSAL["title"] and not posts_to(mode, f"cards/{REPLY['id']}/proposal/file"), drafted)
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
        row(f"the opened card says what is needed and how to clear it ({scheme})", "ledger-2a needs you: pick the bucket region, eu or us" in det.inner_text() and not NARRATION.search(det.inner_text()) and det.locator("textarea[data-draft='detail']").count() == 1)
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
    row("each empty zone stays and says what belongs there", all(s in t for s in ["Nothing needs you.", "Nothing is out with an agent.", "No places yet."]), t)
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


if __name__ == "__main__":
    server = subprocess.Popen(["bun", "run", str(ROOT / "tests" / "serve-web.ts")], stdout=subprocess.PIPE, text=True, cwd=ROOT)
    try:
        base = server.stdout.readline().strip()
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
                main(base + "/", b)
                owner_notes(base + "/", b)
                review_notes(base + "/", b)
                read_notes(base + "/", b)
            except Exception as e:
                row("the check ran to the end", False, repr(e)[:600])
            b.close()
    finally:
        server.terminate()
    width = max(len(n) for n, _, _ in results)
    for name, ok, detail in results:
        print(f"{'pass' if ok else 'FAIL'}  {name.ljust(width)}  {'' if ok else detail[:300]}")
    failed = [n for n, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)} of {len(results)} pass")
    sys.exit(1 if failed else 0)
