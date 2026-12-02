/**
 * Runs frontdesk against a scratch broker with one pretend agent that answers
 * every question, so the dashboard can be driven for real without touching a
 * live session. Prints the address on its first line and then waits.
 */

import { makeRig } from "./rig.ts";

const rig = makeRig();
await rig.session("worker", "/work/alpha");
const answered = new Set<string>();

setInterval(async () => {
  const own = (await rig.peer.check("worker", false)).messages ?? [];
  const shared = (await rig.peer.checkProject("/work/alpha", false, "worker")).messages ?? [];
  const mail = [...own, ...shared];
  for (const m of mail) {
    if (answered.has(m.id) || (m.kind !== "query" && m.kind !== "request")) continue;
    answered.add(m.id);
    await rig.peer.reply({ from: "worker", corrId: m.id, body: `Echo: ${m.body.split("\n").pop()}`, terminal: true });
  }
  await rig.app.loop.tick();
}, 300);

console.log(rig.app.url);
