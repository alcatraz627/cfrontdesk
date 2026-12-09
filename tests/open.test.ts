// Opening a Mac file or folder from the phone: what is shown, what is refused, and why.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_RULES, loadRules, OpenError, openPath, pathFrom, type OpenRules } from "../src/open.ts";
import { makeRig, type Rig } from "./rig.ts";

let root: string;
let rules: OpenRules;
const refused = (link: string, r = rules): string => {
  try {
    openPath(link, r, root);
  } catch (e) {
    if (e instanceof OpenError) return e.code;
    throw e;
  }
  return "opened";
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "frontdesk-open-"));
  mkdirSync(join(root, "Code", "proj", "docs"), { recursive: true });
  rules = { ...DEFAULT_RULES, roots: ["~/Code"] };
});

describe("opening a path", () => {
  test("a text file opens as text with its language, in each path form a card may hold", () => {
    writeFileSync(join(root, "Code", "proj", "plan.md"), "# Plan");
    for (const link of [join(root, "Code/proj/plan.md"), `file://${join(root, "Code/proj/plan.md")}`, "~/Code/proj/plan.md"]) {
      expect(openPath(link, rules, root)).toMatchObject({ kind: "text", lang: "markdown", text: "# Plan", name: "plan.md" });
    }
  });

  test("a folder lists its entries, folders first, without hidden or secret-looking ones", () => {
    for (const n of ["b.ts", "a.md", ".hidden", ".env", "api_token.txt"]) writeFileSync(join(root, "Code", "proj", n), n);
    const got = openPath(join(root, "Code/proj"), rules, root);
    expect(got.kind === "folder" && got.entries.map((e) => e.name)).toEqual(["docs", "a.md", "b.ts"]);
  });

  test("outside the allowed folders, through a link, or a secret: refused with a reason", () => {
    writeFileSync(join(root, "elsewhere.md"), "private");
    symlinkSync(join(root, "elsewhere.md"), join(root, "Code", "proj", "innocent.md"));
    writeFileSync(join(root, "Code", "proj", ".env"), "KEY=1");
    expect(refused(join(root, "elsewhere.md"))).toBe("outside");
    expect(refused(join(root, "Code/proj/innocent.md"))).toBe("outside");
    expect(refused(join(root, "Code/proj/.env"))).toBe("secret");
    expect(refused(join(root, "Code/proj/missing.md"))).toBe("not_found");
    expect(refused("not a path")).toBe("bad_path");
  });

  test("a protected folder inside an allowed one is refused and left out of listings", () => {
    mkdirSync(join(root, ".claude", "projects"), { recursive: true });
    mkdirSync(join(root, ".claude", "plans"), { recursive: true });
    writeFileSync(join(root, ".claude", "projects", "session.jsonl"), "everything typed");
    writeFileSync(join(root, ".claude", "plans", "plan.md"), "# Plan");
    const r = { ...rules, roots: ["~/.claude"] };
    expect(refused(join(root, ".claude/projects/session.jsonl"), r)).toBe("secret");
    expect(openPath(join(root, ".claude/plans/plan.md"), r, root).kind).toBe("text");
    const listed = openPath(join(root, ".claude"), r, root);
    expect(listed.kind === "folder" && listed.entries.map((e) => e.name)).toEqual(["plans"]);
  });

  test("the rules file can add to the protected list but never remove from it", () => {
    const file = join(root, "open-rules.json");
    writeFileSync(file, JSON.stringify({ roots: ["~/Code"], deny: ["~/Code/proj/private"] }));
    const got = loadRules(file).rules.deny;
    expect(got).toContain("~/Code/proj/private");
    expect(got).toContain("~/.ssh");
  });

  test("a large file is refused, a large text and a binary named as text become downloads", () => {
    writeFileSync(join(root, "Code", "proj", "big.log"), "x".repeat(2000));
    writeFileSync(join(root, "Code", "proj", "fake.md"), Buffer.from([0x23, 0x00, 0x01]));
    expect(refused(join(root, "Code/proj/big.log"), { ...rules, maxFileBytes: 1000 })).toBe("too_large");
    expect(openPath(join(root, "Code/proj/big.log"), { ...rules, maxTextBytes: 1000 }, root).kind).toBe("bytes");
    expect(openPath(join(root, "Code/proj/fake.md"), rules, root).kind).toBe("bytes");
  });

  test("the path forms a card may hold are read, and anything else is not a path", () => {
    expect(pathFrom("file:///Users/me/a%20b.md", "/Users/me")).toBe("/Users/me/a b.md");
    expect(pathFrom("~/x.md", "/Users/me")).toBe("/Users/me/x.md");
    expect(pathFrom("relative/x.md", "/Users/me")).toBeNull();
  });

  test("the rules file is written with defaults when missing, and a broken one falls back with a reason", () => {
    const file = join(root, "open-rules.json");
    expect(loadRules(file)).toEqual({ rules: DEFAULT_RULES, problem: null });
    writeFileSync(file, "{ broken");
    expect(loadRules(file).problem).toContain("defaults are used");
    writeFileSync(file, JSON.stringify({ roots: ["~/Elsewhere"], maxEntries: -1 }));
    expect(loadRules(file).rules).toMatchObject({ roots: ["~/Elsewhere"], maxEntries: DEFAULT_RULES.maxEntries });
  });
});

describe("the open routes", () => {
  let rig: Rig;
  afterEach(() => rig.stop());

  test("open answers with the file, raw sends only pictures in place, and a refusal carries its reason", async () => {
    rig = makeRig();
    writeFileSync(join(rig.home, "frontdesk", "open-rules.json"), JSON.stringify({ roots: [join(root, "Code")] }));
    writeFileSync(join(root, "Code", "proj", "page.html"), "<script>alert(1)</script>");
    const opened = await rig.get(`/api/open?path=${encodeURIComponent(join(root, "Code/proj/page.html"))}`);
    expect([opened.status, opened.json.kind, opened.json.lang]).toEqual([200, "text", "html"]);
    const raw = await fetch(`${rig.app.url}/api/open/raw?path=${encodeURIComponent(join(root, "Code/proj/page.html"))}`);
    expect([raw.headers.get("content-type"), raw.headers.get("content-disposition")?.startsWith("attachment")]).toEqual(["application/octet-stream", true]);
    const outside = await rig.get(`/api/open?path=${encodeURIComponent("/etc/hosts")}`);
    expect([outside.status, outside.json.error?.code ?? outside.json.code]).toEqual([403, "outside"]);
  });
});
