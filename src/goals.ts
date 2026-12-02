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

/**
 * The live goals that name exactly this project folder. The goal tool's own filter also
 * matches folders that merely share a name, so membership is checked again here.
 */
export function goalsOf(gsPath: string, project: string): { id: string; doc: any }[] {
  if (!existsSync(gsPath)) return [];
  const ids = run([gsPath, "list", "--project", project]).out.split("\n").map((l) => l.trim().split(/\s+/)[0]).filter((id): id is string => !!id && /^[0-9a-f]{6,}$/.test(id));
  const out: { id: string; doc: any }[] = [];
  for (const id of ids) {
    try {
      const doc = JSON.parse(run([gsPath, "show", id, "--json"]).out || "null");
      if (doc && Array.isArray(doc.projects) && doc.projects.includes(project)) out.push({ id, doc });
    } catch {
      // A goal that cannot be read is left out.
    }
  }
  return out;
}

export function goalLink(gsPath: string): GoalLink {
  return {
    fileRow(project, cardId, subject) {
      for (const goal of goalsOf(gsPath, project)) {
        const milestone = (goal.doc.milestones ?? []).find((m: any) => m.status !== "met")?.id ?? goal.doc.milestones?.[0]?.id;
        if (!milestone) continue;
        // One row per card, even if the record of an earlier filing was lost.
        const note = `card:${cardId}`;
        if ((goal.doc.tasks ?? []).some((t: any) => t.note === note)) return goal.id;
        const title = subject.replace(/\s+/g, " ").trim().slice(0, 70);
        // The words go after "--" so a card that starts with a dash is never read as an option.
        return run([gsPath, "task", "--note", note, "--", goal.id, String(milestone), title]).ok ? goal.id : null;
      }
      return null;
    },
  };
}
