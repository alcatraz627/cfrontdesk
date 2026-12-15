#!/usr/bin/env python3
"""Drives the real dashboard against the real service and a scratch broker, end to end.

Nothing is stood in here: the page talks to frontdesk, frontdesk talks to a throwaway
claude-ipc broker, and a pretend agent answers. It proves the page and the service
agree on the shapes that `ui-check.py` only imitates.

Usage: uv run --with playwright python3 tests/ui-live.py [screenshot folder]
"""
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else None
results = []


def row(name, ok, detail=""):
    results.append((name, bool(ok), str(detail)))


def run(url, browser):
    ctx = browser.new_context(viewport=dict(width=1440, height=900), color_scheme="dark")
    # These rows were written for the Bento theme; Jet age, the default for a new browser, is checked in ui-check.py.
    ctx.add_init_script("try{if(localStorage.getItem('fd-look')===null)localStorage.setItem('fd-look','bento')}catch(e){}")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.wait_for_selector(".fd-placecard", timeout=9000)
    row("the pretend agent's folder shows as a place", page.locator(".fd-placecard-name", has_text="alpha").count() == 1)

    # Written the fast way: a mark for the kind and a name for the place, then the keyboard.
    page.locator("#fd-text").click()
    page.keyboard.type("? @alp What is two plus two?")
    page.keyboard.press("Meta+Enter")
    page.wait_for_function("document.getElementById('fd-sent').textContent.startsWith('Question sent')")
    row("sending says where the card went", "alpha" in page.locator("#fd-sent").inner_text(), page.locator("#fd-sent").inner_text())

    page.wait_for_selector(".fd-row.is-unread .fd-snippet", timeout=12000)
    row("the agent's answer comes back onto the desk", "Echo: What is two plus two?" in page.locator("#fd-view").inner_text(), page.locator("#fd-view").inner_text())

    page.keyboard.press("Escape")
    page.keyboard.press("j")
    page.keyboard.press("r")
    page.keyboard.type("And three plus three?")
    page.keyboard.press("Meta+Enter")
    page.wait_for_function("document.getElementById('fd-detail').innerText.includes('Echo: And three plus three?')", timeout=12000)
    said = page.locator("#fd-detail").inner_text()
    order = [said.find(s) for s in ["What is two plus two?", "Echo: What is two plus two?", "And three plus three?", "Echo: And three plus three?"]]
    row("a follow-up is answered on the same card, with the whole exchange in order", page.locator("#fd-view .fd-row").count() == 1 and -1 not in order and order == sorted(order), order)
    page.wait_for_timeout(500)
    if OUT:
        OUT.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(OUT / "live-answered-dark-1440.png"), full_page=True)

    # A draft, rewritten and then sent.
    page.keyboard.press("Escape")
    page.keyboard.press("c")
    page.keyboard.type("! @alp frist draft")
    page.keyboard.press("Meta+s")
    page.wait_for_selector(".fd-row[data-sel^='card:'] .fd-pip:has-text('Draft')", timeout=9000)
    page.locator(".fd-row:has(.fd-pip:has-text('Draft'))").click()
    page.locator("#fd-detail textarea.fd-edit").fill("Tidy the docs folder")
    page.keyboard.press("Meta+Enter")
    page.wait_for_function("document.getElementById('fd-view').innerText.includes('Echo: Tidy the docs folder')", timeout=12000)
    row("a draft can be saved, rewritten, sent and answered", True)

    page.keyboard.press("Escape")
    page.keyboard.press("3")
    lane = page.locator(".fd-lane[data-lane='you'] .fd-row").count()
    page.keyboard.press("4")
    events = page.locator(".fd-event").count()
    row("the board and the recent list show the same real cards", lane == 2 and events >= 6, (lane, events))
    page.keyboard.press("1")

    page.locator(".fd-row", has_text="What is two plus two?").click()
    page.keyboard.press("e")
    page.wait_for_function("[...document.querySelectorAll('#fd-view h2')].some(h => h.innerText.startsWith('Done') && h.innerText.includes('1'))", timeout=9000)
    row("e moves the card to Done", page.locator("#fd-view .fd-row", has_text="What is two plus two?").count() == 0)
    row("no script errors", not errors, errors)


if __name__ == "__main__":
    server = subprocess.Popen(["bun", "run", "--preload", str(ROOT / "tests" / "setup.ts"), str(ROOT / "tests" / "serve-rig.ts")], stdout=subprocess.PIPE, text=True, cwd=ROOT)
    try:
        base = server.stdout.readline().strip()
        with sync_playwright() as p:
            try:
                b = p.chromium.launch()
            except Exception:
                shells = sorted((Path.home() / "Library/Caches/ms-playwright").glob("chromium_headless_shell-*/*/chrome-headless-shell"))
                if not shells:
                    raise
                b = p.chromium.launch(executable_path=str(shells[-1]))
            try:
                run(base + "/", b)
            except Exception as e:
                row("the run reached the end", False, repr(e)[:600])
            b.close()
    finally:
        server.terminate()
    for name, ok, detail in results:
        print(f"{'pass' if ok else 'FAIL'}  {name}  {'' if ok else detail[:300]}")
    failed = [n for n, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)} of {len(results)} pass")
    sys.exit(1 if failed else 0)
