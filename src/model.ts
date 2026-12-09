/**
 * One small-model call for the clerk or the proposal drafter, and what it cost.
 *
 * Calls run stripped of Claude Code's own context (tools, settings, MCP, saved session),
 * which is most of the cost of a short prompt: about 80 times cheaper for the clerk.
 */

export interface ModelCall {
  bin: string;
  model: string;
  effort: string;
  system: string;
  prompt: string;
  cwd: string;
  timeoutMs: number;
  /** The most one call may spend, in US dollars. The CLI stops the call past it. */
  budgetUsd: number;
}

/** What came back: the model's words, which model and effort answered, and what it cost when the CLI said. */
export interface ModelRun {
  ok: boolean;
  text: string;
  model: string;
  effort: string;
  costUsd: number | null;
  ms: number;
}

export function modelArgs(c: ModelCall): string[] {
  // -p --model come first: tests and wrappers read the model name from the third argument.
  return [c.bin, "-p", "--model", c.model, "--effort", c.effort, "--output-format", "json", "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--max-budget-usd", String(c.budgetUsd), "--system-prompt", c.system];
}

/**
 * Read the CLI's JSON reply: one result object, or a list of events ending in one.
 * A command that printed plain text is taken as the words, with the model it was asked for.
 */
export function readRun(out: string, asked: { model: string; effort: string }, ms: number, exitOk: boolean): ModelRun {
  let parsed: unknown;
  try {
    parsed = JSON.parse(out);
  } catch {
    return { ok: exitOk, text: out, model: asked.model, effort: asked.effort, costUsd: null, ms };
  }
  const result = (Array.isArray(parsed) ? [...parsed].reverse().find((e) => e && e.type === "result") : parsed) as Record<string, any> | undefined;
  // The CLI's reply is its result event, or any object carrying a result string; other JSON is the model's words printed as they are.
  if (!result || typeof result !== "object" || (result.type !== "result" && typeof result.result !== "string")) return { ok: exitOk, text: out, model: asked.model, effort: asked.effort, costUsd: null, ms };
  const model = Object.keys(result.modelUsage ?? {})[0] ?? asked.model;
  // A call that failed can still have cost money, such as one stopped at its budget, so the cost is kept either way.
  const cost = typeof result.total_cost_usd === "number" ? result.total_cost_usd : null;
  const answered = typeof result.result === "string";
  return { ok: exitOk && answered && !result.is_error, text: answered ? result.result : "", model, effort: asked.effort, costUsd: cost, ms: typeof result.duration_ms === "number" ? result.duration_ms : ms };
}

export async function runModel(c: ModelCall): Promise<ModelRun> {
  const started = Date.now();
  const p = Bun.spawn(modelArgs(c), { stdin: new Blob([c.prompt]), stdout: "pipe", stderr: "ignore", cwd: c.cwd, timeout: c.timeoutMs });
  const out = await new Response(p.stdout).text();
  const code = await p.exited;
  return readRun(out, c, Date.now() - started, code === 0);
}
