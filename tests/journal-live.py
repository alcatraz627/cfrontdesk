#!/usr/bin/env python3
"""Checks every place's journal on a running desk: within its line limits, and every line traced to its source.

This reads a live desk over HTTP and changes nothing. It is the proof for the goal's
journal acceptance row, run against the real service rather than test data.

Usage: python3 tests/journal-live.py [base url, default http://127.0.0.1:5127]
Exit 0 when every journal holds, 1 otherwise.
"""
import json
import re
import sys
import urllib.parse
import urllib.request

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5127").rstrip("/")
# Kept in step with BUDGET and LINE_CHARS in src/journal.ts.
BUDGET = {"now": 4, "queued": 4, "waiting": 4, "done": 6}
LINE_CHARS = 96
SOURCE = re.compile(r"^(commit:[0-9a-f]{7,40}|goal:[0-9a-f]{12}#\d+|card:[\w-]+)$")


def get(path):
    with urllib.request.urlopen(BASE + path, timeout=20) as r:
        return json.load(r)


problems, places, lines = [], 0, 0
for p in get("/api/projects")["projects"]:
    places += 1
    j = get("/api/projects/" + urllib.parse.quote(p["slug"]) + "/journal")["journal"]
    for name, limit in BUDGET.items():
        sec = j["sections"].get(name, {"lines": []})
        if len(sec["lines"]) > limit:
            problems.append(f"{p['slug']} {name}: {len(sec['lines'])} lines, limit {limit}")
        for ln in sec["lines"]:
            lines += 1
            if not SOURCE.match(ln.get("src") or ""):
                problems.append(f"{p['slug']} {name}: line with no traceable source: {ln.get('src')!r}")
            if len(ln.get("text") or "") > LINE_CHARS:
                problems.append(f"{p['slug']} {name}: line over {LINE_CHARS} characters")

print(f"{places} places, {lines} journal lines checked")
for x in problems:
    print("FAIL", x)
print("all journals hold" if not problems else f"{len(problems)} problems")
sys.exit(1 if problems else 0)
