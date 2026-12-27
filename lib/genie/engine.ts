import { connectInProcess } from "../mcp/inprocess";
import type { User } from "../types";
import { finishTurn, runAgent } from "./agent";
import { interpret } from "./interpret";
import { llmConfig } from "./llm";
import { runPlanner } from "./planner";
import { freshState, loadState, saveState, type GenieState } from "./state";
import { Turn, type GenieEvent, type TurnMetrics } from "./turn";

export interface TurnOutcome {
  state: GenieState;
  text: string;
  metrics: TurnMetrics;
  turn: Turn;
}

/**
 * Ask or act? Decided here, in code, before any model is involved:
 *  - a reference with nothing to refer to ("make it two", empty cart, no suggestion)  -> ask
 *  - no usable detail at all and no unknown words a model might understand            -> ask
 * Everything else is acted on.
 */
function mustAsk(turn: Turn, cartEmpty: boolean, hasModel: boolean): boolean {
  const { parsed: p, state: s } = turn;
  if (s.pending || s.offer) return false;
  // With a model in charge, a short reply to Genie's own question is an answer, not a new vague request.
  if (hasModel && s.asked) return false;
  if (p.wantsTrack || p.wantsCancelOrder || p.wantsCart || p.wantsClear || p.wantsUsual || p.wantsCheckout) return false;
  const pointsAtNothing = (p.referential || !!p.swap || !!p.remove) && cartEmpty && !p.dishWords.length;
  const sayNothing = !p.hasSignal && !p.unknownWords.length && !p.referential && !p.swap && !p.remove;
  return pointsAtNothing || sayNothing;
}

export async function runTurn(
  user: User,
  message: string,
  emit: (e: GenieEvent) => void,
  opts: { engine?: "auto" | "planner"; state?: GenieState; persist?: boolean } = {},
): Promise<TurnOutcome> {
  const started = Date.now();
  const state = opts.state ?? (await loadState(user.id));
  state.turn++;
  const text = message.trim().slice(0, 1000);
  const mcp = await connectInProcess(user);
  const turn = new Turn(user, mcp, state, interpret(text), emit);
  const cfg = opts.engine === "planner" ? null : llmConfig();
  const usage = { input: 0, output: 0 };
  let engine: TurnMetrics["engine"] = "planner";
  let fallback: string | undefined;

  try {
    const p = turn.parsed;
    // A yes or no to something Genie itself put on the table never needs a model.
    const deterministic = (state.pending || state.offer) && (p.affirm || p.deny);
    if (deterministic) {
      await runPlanner(turn);
    } else {
      const needsCart = p.referential || !!p.swap || !!p.remove;
      const cartEmpty = needsCart && !state.pending && !state.offer ? !(await mcp.call("view_cart")).data?.cart.items.length : false;
      if (mustAsk(turn, cartEmpty, !!cfg)) {
        engine = "gate";
        await runPlanner(turn);
      } else if (cfg) {
        engine = "llm";
        state.offer = null;
        state.awaiting = null;
        try {
          await runAgent(turn, cfg, usage);
        } catch (e: any) {
          console.error("[genie] model failed, using the planner", e?.message ?? e);
          // Only a coarse reason leaves the server; the provider's own error text stays in the logs.
          const status = /responded (\d{3})/.exec(String(e?.message ?? ""))?.[1];
          fallback = status ? `provider_http_${status}` : "provider_unreachable";
          if (!turn.cartMutated && !turn.placedOrder) {
            // Nothing has changed yet (the model had only looked things up): the planner redoes the whole request.
            engine = "planner";
            emit({ type: "status", text: "The language model is unavailable, so I'm using my built-in planner." });
            if (turn.text.trim()) turn.say("\n\n");
            await runPlanner(turn);
          } else if (!turn.placedOrder) {
            // The model already changed the cart: finish in code with a preview instead of leaving the user hanging.
            emit({ type: "status", text: "The language model dropped out, so I finished this step myself." });
            await finishTurn(turn);
          }
        }
      } else {
        await runPlanner(turn);
      }
    }
  } catch (e: any) {
    console.error("[genie] turn failed", e);
    turn.say(`${turn.text ? "\n\n" : ""}Something went wrong on my side. Nothing was ordered.`);
  } finally {
    await mcp.close().catch(() => {});
  }

  const metrics: TurnMetrics = {
    engine,
    model: engine === "llm" ? cfg!.model : null,
    tool_calls: turn.toolCalls,
    latency_ms: Date.now() - started,
    input_tokens: usage.input,
    output_tokens: usage.output,
    cost_usd: cfg ? (usage.input * cfg.price[0] + usage.output * cfg.price[1]) / 1_000_000 : 0,
    ...(fallback ? { llm_fallback: fallback } : {}),
  };
  state.asked = turn.text.trim().slice(-220).includes("?");
  const now = Date.now();
  state.transcript.push({ role: "user", text, at: now });
  state.transcript.push({ role: "genie", text: turn.text, at: now, trace: turn.trace, card: turn.card, engine });
  state.history.push({ role: "user", content: text });
  state.history.push({ role: "assistant", content: turn.text + (turn.trace.length ? `\n[tools: ${turn.trace.map((t) => `${t.tool} -> ${t.summary}`).join("; ")}]` : "") });
  if (opts.persist !== false) await saveState(user.id, state);
  emit({ type: "done", metrics });
  return { state, text: turn.text, metrics, turn };
}

export { freshState };
