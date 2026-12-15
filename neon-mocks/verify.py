import re
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

MOCK = Path(__file__).resolve().parent
SHOTS = MOCK / "shots"
URL = (MOCK / "index.html").as_uri()

ELLIPSIS = re.compile(r"…|\.\.\.")
MACHINE = re.compile(r"no-live-session|session-gone|broker-down|no-target|proj:|\bundefined\b|\bnull\b|\[object |\bNaN\b")

ALL_TEXT = "document.body.innerText + ' ' + [...document.querySelectorAll('[aria-label],[data-tip],[title],[placeholder]')].map(e => [e.getAttribute('aria-label'), e.dataset.tip, e.title, e.getAttribute('placeholder')].join(' ')).join(' ')"
OVERFLOW = """() => ({page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    controls: [...document.querySelectorAll('button, summary, h2, th, kbd')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim().slice(0, 40))})"""
OPAQUE = """sel => { const el = document.querySelector(sel); const r = el.getBoundingClientRect(); const hits = [];
    for (let y = r.top + 8; y < Math.min(r.bottom, innerHeight) - 8; y += 14) for (const x of [r.left + 16, r.left + r.width / 2, r.right - 16]) { const e = document.elementFromPoint(x, y); if (e && !e.closest(sel)) hits.push(e.className || e.tagName); }
    const cs = getComputedStyle(el); return {hits: hits.slice(0, 5), bg: cs.backgroundColor, clear: /, 0\\)$|transparent/.test(cs.backgroundColor)}; }"""
CONTRAST = """() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d', {willReadFrequently: true});
  const rgba = c => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const behind = el => { let base = rgba(getComputedStyle(document.body).backgroundColor); const chain = []; for (let e = el; e && e !== document.documentElement; e = e.parentElement) chain.unshift(e);
    for (const e of chain) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) base = [0, 1, 2].map(i => c[i] * c[3] + base[i] * (1 - c[3])).concat(1); } return base; };
  const bad = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!el.offsetParent || el.closest('[disabled], svg')) continue;
    const cs = getComputedStyle(el);
    if (cs.position === 'absolute' && parseFloat(cs.width) <= 2) continue;
    if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    const fg = rgba(cs.color); const bg = behind(el);
    const mixed = [0, 1, 2].map(i => fg[i] * fg[3] + bg[i] * (1 - fg[3]));
    const a = lum(mixed), b = lum(bg); const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const px = parseFloat(cs.fontSize); const large = px >= 24 || (px >= 18.66 && parseInt(cs.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) bad.push(el.textContent.trim().slice(0, 30) + ' ' + ratio.toFixed(2));
  }
  return [...new Set(bad)]; }"""

results = []
def row(name, ok, detail=""):
    results.append((name, bool(ok), str(detail)))

with sync_playwright() as p:
    try:
        b = p.chromium.launch()
    except Exception:
        shells = sorted((Path.home() / "Library/Caches/ms-playwright").glob("chromium_headless_shell-*/*/chrome-headless-shell"))
        b = p.chromium.launch(executable_path=str(shells[-1]))

    # 1440 dark: list, detail, pinned footer, place popover, batch triage, cmdk, table, board, journal, broker-down
    ctx = b.new_context(viewport=dict(width=1440, height=960), color_scheme="dark")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector(".fd-row")
    text = page.evaluate(ALL_TEXT)
    row("no script errors", not errors, errors)
    row("C9/C8: no ellipsis or machine words", not ELLIPSIS.search(text) and not MACHINE.search(text), (ELLIPSIS.search(text), MACHINE.search(text)))
    row("C7: dark contrast (list)", not (bad := page.evaluate(CONTRAST)), bad)
    over = page.evaluate(OVERFLOW)
    row("C15: no overflow 1440 (list)", over["page"] <= 0 and not over["controls"], over)

    # C2: Sibling controls in top bar share height
    heights = page.evaluate("[...document.querySelectorAll('.fd-bar .fd-viewtab, .fd-bar .fd-search-group, .fd-bar .kit-icon-only, .fd-bar .kit-theme')].map(e => Math.round(e.getBoundingClientRect().height))")
    row("C2: bar siblings consistent height", max(heights) - min(heights) <= 4, heights)

    # C1: Floating place popover opaque over dense rows & doesn't shift list down
    list_top_before = page.evaluate("document.querySelector('#fd-view').getBoundingClientRect().top")
    page.locator("#fd-place").click()
    page.wait_for_selector("#fd-place-panel:not([hidden])")
    list_top_after = page.evaluate("document.querySelector('#fd-view').getBoundingClientRect().top")
    pop_opaque = page.evaluate(OPAQUE, "#fd-place-panel")
    row("C1: place popover opaque and floats without shifting list", abs(list_top_before - list_top_after) <= 1 and not pop_opaque["clear"] and not pop_opaque["hits"], (list_top_before, list_top_after, pop_opaque))
    page.screenshot(path=str(SHOTS / "place-popover-dark-1440.png"))
    page.keyboard.press("Escape")

    # Open rich card FD-11 -> C3: reply box & Done stay pinned inside viewport!
    page.locator(".fd-row[data-sel='card:md1']").click()
    page.wait_for_selector("#fd-detail .fd-md table")
    foot_box = page.evaluate("(() => { const f = document.querySelector('.fd-detail-foot').getBoundingClientRect(); const d = document.querySelector('#fd-detail [data-act=\"proposal\"]').getBoundingClientRect(); return {footBottom: f.bottom, doneBottom: d.bottom, ih: innerHeight}; })()")
    row("C3: detail reply & actions stay pinned in viewport on tall thread", foot_box["footBottom"] <= foot_box["ih"] + 1 and foot_box["doneBottom"] <= foot_box["ih"] + 1, foot_box)
    row("C7: dark contrast (detail)", not (bad := page.evaluate(CONTRAST)), bad)
    page.screenshot(path=str(SHOTS / "list-detail-dark-1440.png"))

    # Batch triage check
    page.locator(".fd-row[data-sel='card:r1'] .fd-check-box").click(force=True)
    page.locator(".fd-row[data-sel='card:md1'] .fd-check-box").click(force=True)
    batch_txt = page.locator("#fd-batch-bar").inner_text()
    row("batch bar appears on selection with clean buttons", page.locator("#fd-batch-bar").is_visible() and "2 cards selected" in batch_txt and not MACHINE.search(batch_txt) and "Move to alpha" in batch_txt, batch_txt)
    page.screenshot(path=str(SHOTS / "batch-triage-dark-1440.png"))
    page.keyboard.press("Escape")

    # Motion paths: Enter send (multi-card ---), copy pop, hover dock, Done exit
    page.locator(".fd-row[data-sel='card:r1'] .fd-ref").click()
    copied_ok = page.locator(".fd-row[data-sel='card:r1'] .fd-ref.is-copied").count() == 1
    row("motion: click-to-copy badge enters .is-copied.m-pop", copied_ok)
    page.locator("#fd-text").fill("! @alpha Check animation kit\n---\n? Verify stagger timing")
    page.keyboard.press("Meta+Enter")
    page.wait_for_timeout(450)
    settled_op = page.evaluate("[...document.querySelectorAll('.fd-row')].filter(r => getComputedStyle(r).opacity !== '1').length")
    row("motion: multi-card Cmd+Enter settles all rows to opacity 1", settled_op == 0 and page.locator("#fd-sent").inner_text().startswith("2 cards sent"), settled_op)

    # Done payoff moves card out cleanly and advances cursor to next Needs you item
    done_before = int(page.locator("[data-group='done'] .fd-count").inner_text())
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.keyboard.press("e")
    page.wait_for_timeout(340)
    done_after = int(page.locator("[data-group='done'] .fd-count").inner_text())
    next_sel = page.evaluate("document.querySelector('.fd-row.is-sel')?.dataset.sel || null")
    row("motion: Done exit payoff + inbox-zero cursor advance", done_after == done_before + 1 and next_sel is not None and next_sel != "card:r1", (done_before, done_after, next_sel))

    # Reopen closed card
    page.locator("[data-group='done'] .fd-group-toggle").click()
    page.wait_for_timeout(120)
    page.locator("[data-group='done'] .fd-row").first.click()
    page.locator("#fd-detail button", has_text="Reopen").click()
    page.wait_for_timeout(120)
    done_reopened = int(page.locator("[data-group='done'] .fd-count").inner_text())
    row("reopen restores closed card back to active list", done_reopened == done_before, (done_before, done_reopened))

    # Autocomplete @place in capture box
    page.locator("#fd-text").fill("@alp")
    page.wait_for_selector("#fd-ac:not([hidden])")
    ac_opaque = page.evaluate(OPAQUE, "#fd-ac")
    page.keyboard.press("Enter")
    row("C1/power: @place autocomplete opaque and inserts on Enter", not ac_opaque["clear"] and page.locator("#fd-place-name").inner_text() == "alpha", ac_opaque)
    page.locator("#fd-text").fill("")

    # Inline quick-reply in list row
    page.locator(".fd-row[data-sel='card:r1']").hover()
    page.locator(".fd-row[data-sel='card:r1'] .fd-quick[aria-label='Quick reply']").click()
    page.wait_for_selector(".fd-inline-reply input")
    page.locator(".fd-inline-reply input").fill("Got it, thanks")
    page.locator(".fd-inline-reply input").press("Enter")
    page.wait_for_timeout(100)
    row("inline quick-reply submits and closes inline form", page.locator(".fd-inline-reply").count() == 0)

    # Restore fresh state before subsequent checks
    page.keyboard.press("Meta+k")
    page.locator(".fd-cmd-item", has_text="Restore normal mock desk").click()
    page.wait_for_timeout(80)
    page.locator(".fd-row[data-sel='card:md1']").click()
    page.wait_for_selector("#fd-detail .fd-md table")
    # Code block copy button
    page.locator("#fd-detail .fd-pre-wrap").first.hover()
    page.locator("#fd-detail .fd-code-copy").first.click()
    row("code block Copy button enters .is-copied state", page.locator("#fd-detail .fd-code-copy.is-copied").count() == 1)

    # C6: Table with detail open fits without clipping columns
    page.keyboard.press("2")
    page.wait_for_selector("table.fd-table")
    tbl_clip = page.evaluate("(() => { const w = document.querySelector('.fd-table-wrap'); return {sw: w.scrollWidth, cw: w.clientWidth}; })()")
    row("C6: table columns fit beside open detail at 1440", tbl_clip["sw"] <= tbl_clip["cw"] + 2, tbl_clip)
    page.screenshot(path=str(SHOTS / "table-dark-1440.png"))

    # Board & Journal
    page.keyboard.press("3")
    page.wait_for_selector(".fd-board")
    page.wait_for_timeout(240)
    first_lane = page.locator(".fd-lane h2").first.inner_text().split("\n")[0].strip()
    row("C3/C6: board leads with Needs you, has lane-jump nav, no page overflow", first_lane == "Needs you" and page.locator(".fd-board-nav .fd-board-pill").count() == 6 and page.evaluate(OVERFLOW)["page"] <= 0, first_lane)
    page.screenshot(path=str(SHOTS / "board-dark-1440.png"))
    page.keyboard.press("5")
    page.wait_for_selector(".fd-journal")
    page.wait_for_timeout(240)
    page.screenshot(path=str(SHOTS / "journal-dark-1440.png"))
    page.keyboard.press("1")
    page.wait_for_timeout(240)

    # C11 + Motion off-state: broker down removes beacon ping
    page.keyboard.press("Meta+k")
    page.wait_for_selector("#fd-cmd-backdrop:not([hidden])")
    page.wait_for_timeout(240)
    row("C7: cmdk contrast", not (bad := page.evaluate(CONTRAST)), bad)
    page.screenshot(path=str(SHOTS / "cmdk-dark-1440.png"))
    page.locator(".fd-cmd-item", has_text="Broker unreachable").click()
    page.wait_for_selector("#fd-notice:not([hidden])")
    flatline = page.locator("#fd-health .fd-dot.m-beacon").count() == 0
    row("C11: broker-down banner, pill, and flatline dot", flatline and "Message broker unreachable" in page.locator("#fd-health").inner_text())
    page.screenshot(path=str(SHOTS / "broker-down-dark-1440.png"))

    # C12: theme toggle flips body & capture colors cleanly
    dark_bg = page.evaluate("getComputedStyle(document.body).backgroundColor")
    page.locator("[data-kit-theme]").click()
    light_bg = page.evaluate("getComputedStyle(document.body).backgroundColor")
    row("C12: theme toggle switches surfaces", dark_bg != light_bg, (dark_bg, light_bg))
    ctx.close()

    # Motion off-state (prefers-reduced-motion: reduce)
    ctx = b.new_context(viewport=dict(width=1440, height=960), color_scheme="dark", reduced_motion="reduce")
    page = ctx.new_page()
    page.goto(URL)
    page.wait_for_selector(".fd-row")
    page.locator(".fd-row[data-sel='card:r1']").click()
    page.wait_for_timeout(100)
    running = page.evaluate("document.getAnimations().filter(a => a.playState === 'running').length")
    invisible = page.evaluate("[...document.querySelectorAll('.fd-row, #fd-detail')].filter(e => getComputedStyle(e).opacity !== '1').length")
    row("motion-off: zero running animations and full opacity", running == 0 and invisible == 0, (running, invisible))
    ctx.close()

    # Light theme + detail + place popover
    ctx = b.new_context(viewport=dict(width=1440, height=960), color_scheme="light")
    page = ctx.new_page()
    page.goto(URL)
    page.wait_for_selector(".fd-row")
    page.locator(".fd-row[data-sel='card:md1']").click()
    page.wait_for_selector("#fd-detail .fd-md table")
    row("C7: light contrast (list+detail)", not (bad := page.evaluate(CONTRAST)), bad)
    page.screenshot(path=str(SHOTS / "list-detail-light-1440.png"))
    ctx.close()

    # C14: md & lg at 1440
    for sz in ("md", "lg"):
        ctx = b.new_context(viewport=dict(width=1440, height=960), color_scheme="dark")
        ctx.add_init_script(f"localStorage.setItem('fd-size', '{sz}')")
        page = ctx.new_page()
        page.goto(URL)
        page.wait_for_selector(".fd-row")
        page.locator(".fd-row[data-sel='card:r1']").click()
        over = page.evaluate(OVERFLOW)
        beside = page.evaluate("document.querySelector('.fd-rail').getBoundingClientRect().right <= document.querySelector('.fd-capture').getBoundingClientRect().left && document.querySelector('.fd-detail').getBoundingClientRect().left >= document.querySelector('.fd-capture').getBoundingClientRect().right")
        row(f"C14: size {sz} keeps 3 cols and no overflow", beside and over["page"] <= 0 and not over["controls"], over)
        ctx.close()

    # Widths 1024 and 820
    for w in (1024, 820):
        ctx = b.new_context(viewport=dict(width=w, height=900), color_scheme="dark")
        page = ctx.new_page()
        page.goto(URL)
        page.wait_for_selector(".fd-row")
        over = page.evaluate(OVERFLOW)
        row(f"C15: no overflow at {w}", over["page"] <= 0 and not over["controls"], over)
        ctx.close()

    # Phone 390 dark and light
    for scheme in ("dark", "light"):
        ctx = b.new_context(viewport=dict(width=390, height=844), color_scheme=scheme, has_touch=True, is_mobile=True)
        page = ctx.new_page()
        page.goto(URL)
        page.wait_for_selector(".fd-row")
        over = page.evaluate(OVERFLOW)
        small = page.evaluate("[...document.querySelectorAll('button')].filter(b => b.offsetParent && b.getBoundingClientRect().height < 47.5).map(b => (b.textContent.trim() || b.getAttribute('aria-label')) + ' ' + b.getBoundingClientRect().height)")
        row(f"phone {scheme} no overflow", over["page"] <= 0 and not over["controls"], over)
        row(f"phone {scheme} >=48px controls", not small, small)
        row(f"phone {scheme} contrast", not (bad := page.evaluate(CONTRAST)), bad)
        page.screenshot(path=str(SHOTS / f"phone-{scheme}-390.png"))
        page.locator(".fd-row[data-sel='card:r1']").tap()
        page.wait_for_timeout(120)
        page.screenshot(path=str(SHOTS / f"phone-sheet-{scheme}-390.png"))
        ctx.close()

    b.close()

for name, ok, detail in results:
    print(f"{'pass' if ok else 'FAIL'}  {name.ljust(62)}  {'' if ok else detail}")
failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)} of {len(results)} pass")
sys.exit(1 if failed else 0)
