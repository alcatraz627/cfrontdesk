// Opening a Mac file or folder from the phone: what is shown, what is refused, and why.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_RULES, loadRules, OpenError, openPath, pathFrom, type OpenRules } from "../src/open.ts";
import { requestBytes } from "../src/sign.ts";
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

  test("text that is not valid UTF-8 becomes a download, and a big folder is cut off and says so", () => {
    writeFileSync(join(root, "Code", "proj", "photo.md"), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    expect(openPath(join(root, "Code/proj/photo.md"), rules, root).kind).toBe("bytes");
    mkdirSync(join(root, "Code", "proj", "gen"));
    for (let i = 0; i < 5005; i++) writeFileSync(join(root, "Code", "proj", "gen", `f${i}.txt`), "");
    const big = openPath(join(root, "Code/proj/gen"), rules, root);
    expect(big.kind === "folder" && [big.more, big.entries.length]).toEqual([true, DEFAULT_RULES.maxEntries]);
  });

  test("a pipe is refused without blocking, Terraform state is a secret, and a cut listing says there is more", () => {
    Bun.spawnSync(["mkfifo", join(root, "Code", "proj", "pipe.txt")]);
    expect(refused(join(root, "Code/proj/pipe.txt"))).toBe("bad_path");
    writeFileSync(join(root, "Code", "proj", "terraform.tfstate"), "{}");
    expect(refused(join(root, "Code/proj/terraform.tfstate"))).toBe("secret");
    writeFileSync(join(root, "Code", "proj", "terraform.tfvars.json"), "{}");
    expect(refused(join(root, "Code/proj/terraform.tfvars.json"))).toBe("secret");
    const few = openPath(join(root, "Code/proj"), { ...rules, maxEntries: 1 }, root);
    expect(few.kind === "folder" && few.more).toBe(true);
  });

  test("raw bytes are exactly what is on disk, byte-order mark included", () => {
    const bom = Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x2c, 0x62]);
    writeFileSync(join(root, "Code", "proj", "sheet.csv"), bom);
    const got = openPath(join(root, "Code/proj/sheet.csv"), rules, root, { bytes: true });
    expect(got.kind === "bytes" && Buffer.compare(got.data as Buffer, bom)).toBe(0);
  });

  test("the path forms a card may hold are read, and anything else is not a path", () => {
    expect(pathFrom("file://other-mac/Users/me/a.md", "/Users/me")).toBeNull();
    expect(pathFrom("file://localhost/Users/me/a.md", "/Users/me")).toBe("/Users/me/a.md");
    expect(pathFrom("file:///Users/me/a%20b.md", "/Users/me")).toBe("/Users/me/a b.md");
    expect(pathFrom("~/x.md", "/Users/me")).toBe("/Users/me/x.md");
    expect(pathFrom("relative/x.md", "/Users/me")).toBeNull();
  });

  test("the rules file is written with defaults when missing, and a broken one opens nothing and says why", () => {
    const file = join(root, "open-rules.json");
    expect(loadRules(file)).toEqual({ rules: DEFAULT_RULES, problem: null });
    writeFileSync(file, "{ broken");
    expect(loadRules(file)).toMatchObject({ rules: { roots: [] }, problem: expect.stringContaining("until the rules file is fixed") });
    writeFileSync(file, JSON.stringify({ roots: ["~/Code/one"] }));
    expect(loadRules(file).rules.roots).toEqual(["~/Code/one"]);
    writeFileSync(file, "[]");
    expect(loadRules(file).rules.roots).toEqual([]);
    writeFileSync(file, JSON.stringify({ roots: "~/Code/one-project" }));
    expect(loadRules(file).rules.roots).toEqual([]);
    writeFileSync(file, JSON.stringify({ roots: ["~/Elsewhere"], maxEntries: -1 }));
    expect(loadRules(file).rules).toMatchObject({ roots: ["~/Elsewhere"], maxEntries: DEFAULT_RULES.maxEntries });
  });
});

describe("the open routes", () => {
  let rig: Rig;
  afterEach(() => rig.stop());

  test("only a request signed by the owner is answered; pictures and PDFs open in place, pages download", async () => {
    rig = makeRig();
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const keys = join(rig.home, "frontdesk", "owner-keys");
    mkdirSync(keys, { recursive: true });
    writeFileSync(join(keys, "day.pem"), pair.publicKey.export({ type: "spki", format: "pem" }));
    const get = async (route: string, signed = true) => {
      const ts = Math.floor(Date.now() / 1000);
      const header = `day.${ts}.${createSign("SHA256").update(requestBytes("GET", route, ts), "utf8").sign(pair.privateKey).toString("base64url")}`;
      return fetch(rig.app.url + route, { headers: signed ? { "x-fd-auth": header } : {} });
    };
    const q = (p: string, raw = false) => `/api/open${raw ? "/raw" : ""}?path=${encodeURIComponent(join(root, "Code/proj", p))}`;
    writeFileSync(join(rig.home, "frontdesk", "open-rules.json"), JSON.stringify({ roots: [join(root, "Code")] }));
    writeFileSync(join(root, "Code", "proj", "page.html"), "<script>alert(1)</script>");
    writeFileSync(join(root, "Code", "proj", "report.pdf"), "%PDF-1.4");
    writeFileSync(join(root, "Code", "proj", "東京.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    expect((await get(q("page.html"), false)).status).toBe(401);
    const opened = await get(q("page.html"));
    expect([opened.status, ((await opened.json()) as any).lang]).toEqual([200, "html"]);
    const page = await get(q("page.html", true));
    expect([page.headers.get("content-type"), page.headers.get("content-disposition")?.startsWith("attachment")]).toEqual(["application/octet-stream", true]);
    const pdf = await get(q("report.pdf", true));
    expect([pdf.headers.get("content-type"), pdf.headers.get("content-security-policy")]).toEqual(["application/pdf", "sandbox"]);
    const png = await get(q("東京.png", true));
    expect([png.status, png.headers.get("content-disposition")]).toEqual([200, `inline; filename="__.png"; filename*=UTF-8''${encodeURIComponent("東京.png")}`]);
    const outside = await get(`/api/open?path=${encodeURIComponent("/etc/hosts")}`);
    expect(outside.status).toBe(403);
  });
});
