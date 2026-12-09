import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { looksSecret } from "../src/files.ts";
import { makeRig, type Rig } from "./rig.ts";

let rig: Rig;
let proj: string;
beforeEach(() => {
  rig = makeRig();
  proj = join(rig.home, "proj");
  mkdirSync(proj, { recursive: true });
});
afterEach(() => rig.stop());

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

async function upload(bytes: Uint8Array | string, name: string, type: string, headers: Record<string, string> = { "x-frontdesk": "1" }) {
  const r = await fetch(`${rig.app.url}/api/files`, { method: "POST", headers: { ...headers, "content-type": type, "x-filename": encodeURIComponent(name) }, body: bytes as BodyInit });
  return { status: r.status, json: (await r.json()) as any };
}

describe("files from the owner", () => {
  test("a picture is stored once by its hash and served to draw in place", async () => {
    const a = await upload(PNG, "shot one.png", "image/png");
    const b = await upload(PNG, "same bytes.png", "image/png");
    expect(a.status).toBe(200);
    expect(a.json.file.sha).toMatch(/^[0-9a-f]{64}$/);
    expect(b.json.file.sha).toBe(a.json.file.sha);
    expect(a.json.markdown).toBe(`![shot one.png](fd-file:${a.json.file.sha})`);
    const got = await fetch(`${rig.app.url}/api/files/${a.json.file.sha}`);
    expect([got.status, got.headers.get("content-type"), got.headers.get("content-disposition")?.startsWith("inline")]).toEqual([200, "image/png", true]);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PNG);
  });

  test("a page or a script is only ever handed over as a download", async () => {
    for (const [name, type] of [["x.html", "text/html"], ["x.svg", "image/svg+xml"], ["x.js", "text/javascript"]] as const) {
      const up = await upload("<script>alert(1)</script>", name, type);
      expect(up.json.markdown.startsWith("[")).toBe(true);
      const got = await fetch(`${rig.app.url}/api/files/${up.json.file.sha}`);
      expect([got.headers.get("content-type"), got.headers.get("content-disposition")?.startsWith("attachment"), got.headers.get("x-content-type-options")]).toEqual(["application/octet-stream", true, "nosniff"]);
    }
  });

  test("an upload needs the write header, has bytes, and an unknown hash is a 404", async () => {
    expect((await upload(PNG, "a.png", "image/png", {})).status).toBe(403);
    expect((await upload(new Uint8Array(), "a.png", "image/png")).status).toBe(400);
    expect((await fetch(`${rig.app.url}/api/files/${"0".repeat(64)}`)).status).toBe(404);
    expect((await fetch(`${rig.app.url}/api/files/..%2F..%2Fetc`)).status).toBe(404);
  });

  test("an oversized JSON body is refused even though files may be large", async () => {
    const r = await rig.post("/api/cards", { verb: "note", text: "x", pad: "y".repeat(300 * 1024) });
    expect(r.status).toBe(413);
  });

  test("the agent is told where an attached file is on disk", async () => {
    await rig.session("worker", proj);
    const up = await upload(PNG, "shot.png", "image/png");
    await rig.post("/api/cards", { id: "f1", verb: "ask", text: `what is wrong here? ${up.json.markdown}`, session: "worker" });
    const m = (await rig.peer.check("worker", false)).messages[0];
    expect(m.body).toContain(`fd-file:${up.json.file.sha}`);
    expect(m.body.endsWith(join(rig.home, "frontdesk", "files", up.json.file.sha))).toBe(true);
  });
});

describe("files from an agent", () => {
  async function replyWith(body: string): Promise<any> {
    await rig.session("worker", proj);
    await rig.post("/api/cards", { id: "a1", verb: "ask", text: "show me the report", session: "worker" });
    const m = (await rig.peer.check("worker", false)).messages[0];
    await rig.peer.reply({ from: "worker", corrId: m.id, body, terminal: true });
    await rig.app.loop.tick();
    return (await rig.get("/api/cards/a1")).json;
  }

  test("a file the agent names inside the project shows on the thread", async () => {
    mkdirSync(join(proj, "out"));
    writeFileSync(join(proj, "out", "report.md"), "# Report\nall good");
    writeFileSync(join(proj, "out", "chart.png"), PNG);
    const got = await replyWith(`Done. See ${join(proj, "out", "report.md")} and the chart at ${join(proj, "out", "chart.png")}.`);
    const reply = got.thread.find((e: any) => e.kind === "reply");
    expect(got.files[reply.msgId].map((f: any) => [f.name, f.type])).toEqual([["report.md", "text/markdown"], ["chart.png", "image/png"]]);
    const served = await fetch(`${rig.app.url}/api/files/${got.files[reply.msgId][1].sha}`);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);
  });

  test("a file outside the project is never taken in, by path or through a link", async () => {
    const secret = join(rig.home, "secret.txt");
    writeFileSync(secret, "do not show");
    symlinkSync(secret, join(proj, "innocent.txt"));
    const got = await replyWith(`Look at ${secret} and ${join(proj, "innocent.txt")} and /etc/hosts and ${join(proj, "..", "secret.txt")} and ${join(proj, "missing.txt")}.`);
    expect(got.files).toEqual({});
  });

  test("a file that looks like it holds a secret is never taken in, even inside the project", async () => {
    mkdirSync(join(proj, ".ssh"));
    mkdirSync(join(proj, "deploy"));
    const names = [".env", ".env.local", "server.pem", "api_token.txt", "db-credentials.json", "deploy/prod.key", ".ssh/config.txt"];
    // Each file has its own bytes: the store keeps one copy per hash, so equal bytes would hide all but one.
    for (const n of names) writeFileSync(join(proj, n), `SECRET=${n}`);
    writeFileSync(join(proj, "notes.md"), "fine to show");
    const got = await replyWith(names.map((n) => join(proj, n)).join(" and ") + ` and ${join(proj, "notes.md")}.`);
    const reply = got.thread.find((e: any) => e.kind === "reply");
    expect(got.files[reply.msgId].map((f: any) => f.name)).toEqual(["notes.md"]);
  });

  test("a link named like a secret, or a folder named like one above the project, is refused; a word that only contains one is not", async () => {
    writeFileSync(join(proj, "settings.conf"), "PASSWORD=hunter2");
    symlinkSync(join(proj, "settings.conf"), join(proj, ".env"));
    writeFileSync(join(proj, "tokenization.md"), "how words are split");
    const got = await replyWith(`See ${join(proj, ".env")} and ${join(proj, "tokenization.md")}.`);
    const reply = got.thread.find((e: any) => e.kind === "reply");
    expect(got.files[reply.msgId].map((f: any) => f.name)).toEqual(["tokenization.md"]);
    expect(looksSecret("/Users/me/.aws/project/config.json")).toBe(true);
    expect(looksSecret("/Users/me/proj/credentials/config.json")).toBe(true);
    expect(looksSecret("/Users/me/proj/app-secrets/db.json")).toBe(true);
    expect(looksSecret("/Users/me/proj/design-tokens/colors.json")).toBe(false);
    expect(looksSecret("/Users/me/.claude/.mcp.json")).toBe(true);
    expect(looksSecret("/Users/me/proj/.claude/settings.local.json")).toBe(true);
  });
});
