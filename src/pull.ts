/**
 * Collects the cards the always-on Pi held while this Mac was asleep or unreachable.
 *
 * Each held card goes through the same door as any other card, then the Pi is told it
 * can forget it. A card this desk refuses for good (a bad signature, an expired card)
 * is forgotten too, so one bad card cannot block the queue behind it.
 */

import { CardError } from "./cards.ts";
import { HttpError } from "./http.ts";

export interface PullConfig {
  /** Base address of the Pi's agent, such as http://100.65.188.9:8790. Empty means the puller is off. */
  url: string;
  token: string;
}

interface Held {
  id: string;
  card: unknown;
}

export class Puller {
  /** Why the last pull failed, or null when it worked. Shown on the health endpoint. */
  lastError: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private cfg: PullConfig,
    private take: (raw: unknown) => Promise<unknown>,
  ) {}

  start(everyMs: number): void {
    if (!this.cfg.url || this.timer) return;
    this.timer = setInterval(() => void this.pullOnce(), everyMs);
    void this.pullOnce();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private call(path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(this.cfg.url.replace(/\/+$/, "") + path, { ...init, headers: { "X-Csync-Token": this.cfg.token, "content-type": "application/json" }, signal: AbortSignal.timeout(20000) });
  }

  /** One round: fetch what is held, take each card in order, then tell the Pi which to forget. Never throws. */
  async pullOnce(): Promise<{ taken: number; refused: number }> {
    const tally = { taken: 0, refused: 0 };
    if (!this.cfg.url || this.running) return tally;
    this.running = true;
    try {
      const res = await this.call("/desk/cards");
      if (!res.ok) throw new Error(`the Pi answered ${res.status}`);
      const held = ((await res.json()) as { cards?: Held[] }).cards ?? [];
      const settled: string[] = [];
      const kept: string[] = [];
      for (const h of held) {
        try {
          await this.take(h.card);
          tally.taken += 1;
          settled.push(h.id);
        } catch (e) {
          // Kept on the Pi: a card whose key may be installed later, and one whose id is taken by
          // a different card. Forgetting either would lose the owner's words.
          if (e instanceof HttpError && (e.code === "unknown_key" || e.code === "id_conflict")) {
            kept.push(`${h.id}: ${e.message}`);
            continue;
          }
          // A refusal that will never change is settled; anything else is tried again next round.
          if (e instanceof HttpError || e instanceof CardError) {
            tally.refused += 1;
            settled.push(h.id);
          } else break;
        }
      }
      if (settled.length) {
        const ack = await this.call("/desk/cards/ack", { method: "POST", body: JSON.stringify({ ids: settled }) });
        if (!ack.ok) throw new Error(`the Pi answered ${ack.status} to the acknowledgement`);
      }
      this.lastError = kept.length ? `left on the Pi: ${kept.join("; ")}` : null;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    } finally {
      this.running = false;
    }
    return tally;
  }
}
