import { connectInProcess } from "@/lib/mcp/inprocess";
import { createUser, issueToken } from "@/lib/users";
import { freshState, runTurn } from "@/lib/genie/engine";
import type { GenieEvent } from "@/lib/genie/turn";

process.env.PGLITE_DIR = "memory";
process.env.GENIE_ENGINE = "planner";
delete process.env.DATABASE_URL;

export async function newUser(profile: Record<string, unknown> = {}) {
  const user = await createUser({ is_eval: true, diet: "nonveg", allergens: [], city: "Bengaluru", budget: null, ...profile });
  const mcp = await connectInProcess(user);
  const token = await issueToken(user.id, "eval");
  return { user, mcp, token };
}

/** A scripted conversation with Genie on the deterministic planner. */
export function conversation(user: any) {
  const state = freshState();
  return async (message: string) => {
    const events: GenieEvent[] = [];
    const out = await runTurn(user, message, (e) => events.push(e), { state, persist: false, engine: "planner" });
    return { text: out.text, events, state, tools: out.turn.trace.map((t) => t.tool), trace: out.turn.trace };
  };
}
