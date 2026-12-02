/**
 * Files a row on the project's goal when an agent takes a task card, so work that
 * started as a card shows up where the owner tracks work.
 *
 * A project with no live goal gets no row: frontdesk never invents a goal.
 */

import { existsSync } from "node:fs";

export interface GoalLink {
  /** File one row for the card. Returns the goal it went on, or null when there was nowhere to put it. */
  fileRow(project: string, cardId: string, subject: string): string | null;
}

function run(cmd: string[]): { ok: boolean; out: string } {
  try {
    const p = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "ignore", timeout: 8000 });
    return { ok: p.exitCode === 0, out: p.stdout.toString() };
  } catch {
    return { ok: false, out: "" };
  }
}

export function goalLink(gsPath: string): GoalLink {
  return {
    fileRow(project, cardId, subject) {
      if (!existsSync(gsPath)) return null;
      const goal = run([gsPath, "list", "--project", project]).out.split("\n").map((l) => l.trim().split(/\s+/)[0]).find((id) => !!id && /^[0-9a-f]{6,}$/.test(id));
      if (!goal) return null;
      let doc: any;
      try {
        doc = JSON.parse(run([gsPath, "show", goal, "--json"]).out || "null");
      } catch {
        return null;
      }
      const milestone = (doc?.milestones ?? []).find((m: any) => m.status !== "met")?.id ?? doc?.milestones?.[0]?.id;
      if (!milestone) return null;
      const title = subject.replace(/\s+/g, " ").trim().slice(0, 70);
      return run([gsPath, "task", goal, String(milestone), title, "--note", `card:${cardId}`]).ok ? goal : null;
    },
  };
}
