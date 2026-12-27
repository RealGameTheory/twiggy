/**
 * One user message being handled. Every tool call Genie makes, whether the
 * planner or a language model asked for it, goes through Turn.call(), and that
 * is where the agent-side rules are enforced in code:
 *
 *  - place_order only runs for the confirmation id of a preview the user was
 *    shown in an EARLIER turn, and only if THIS message is a clear yes.
 *  - a second yes is needed again for the reconfirmation id.
 *  - cancel_order only runs if the user's message actually asks to cancel.
 */
import type { McpSession, ToolCallResult } from "../mcp/inprocess";
import type { User } from "../types";
import type { Parsed } from "./interpret";
import type { GenieState, TraceItem } from "./state";

export type GenieEvent =
  | { type: "status"; text: string }
  | { type: "tool_start"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_end"; id: string; name: string; ok: boolean; blocked?: boolean; summary: string; ms: number }
  | { type: "text"; delta: string }
  | { type: "cart"; cart: any }
  | { type: "preview"; preview: any }
  | { type: "reconfirm"; reconfirmation: any }
  | { type: "order"; order: any }
  | { type: "done"; metrics: TurnMetrics }
  | { type: "error"; message: string };

export interface TurnMetrics {
  engine: "planner" | "llm" | "gate";
  model: string | null;
  tool_calls: number;
  latency_ms: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  llm_fallback?: string;
}

const CART_TOOLS = new Set(["add_to_cart", "update_cart_item", "clear_cart", "view_cart"]);
const MUTATING = new Set(["add_to_cart", "update_cart_item", "clear_cart"]);

export class Turn {
  trace: TraceItem[] = [];
  text = "";
  card: { kind: "preview" | "order" | "reconfirm"; data: any } | undefined;
  cart: any = null;
  cartMutated = false;
  previewed = false;
  placedOrder: any = null;
  private n = 0;

  constructor(
    readonly user: User,
    readonly mcp: McpSession,
    readonly state: GenieState,
    readonly parsed: Parsed,
    readonly emit: (e: GenieEvent) => void,
  ) {}

  /** Can a place_order call be let through on this turn at all? */
  canPlace(): boolean {
    const p = this.state.pending;
    return !!p && p.turn < this.state.turn && this.parsed.affirm;
  }

  private gate(name: string, args: Record<string, unknown>): string | null {
    if (name === "place_order") {
      const p = this.state.pending;
      if (!p) return "No preview has been shown to the user. Call preview_order, show the cart, and wait for their reply.";
      if (p.turn >= this.state.turn) return "This preview was created in the current turn, so the user has not seen it yet. Show it and wait for their yes.";
      if (args.confirmation_id !== p.confirmation_id) return "That is not the confirmation id of the preview the user was shown.";
      if (!this.parsed.affirm) return "The user's last message is not a clear yes. Ask them to reply yes to place the order.";
    }
    if (name === "cancel_order" && !/\bcancel|\bstop\b|\babort|radd|mat bhej/i.test(this.parsed.raw)) {
      return "The user did not ask to cancel an order in this message.";
    }
    return null;
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    const id = `t${this.state.turn}_${++this.n}`;
    const started = Date.now();
    this.emit({ type: "tool_start", id, name, args });

    const blockedBy = this.gate(name, args);
    const res: ToolCallResult = blockedBy
      ? { ok: false, data: null, error: { code: "USER_CONFIRMATION_MISSING", message: blockedBy } }
      : await this.mcp.call(name, args);
    const ms = Date.now() - started;

    if (res.ok) this.absorb(name, res.data);
    const summary = res.ok ? summarize(name, res.data) : `${res.error!.code}: ${res.error!.message}`;
    const item: TraceItem = { tool: name, args, ok: res.ok, summary, ms, ...(blockedBy ? { blocked: true } : {}) };
    this.trace.push(item);
    this.emit({ type: "tool_end", id, name, ok: res.ok, blocked: !!blockedBy, summary, ms });
    return res;
  }

  /** Keeps conversation state and the UI in step with what the tools actually did. */
  private absorb(name: string, data: any) {
    const s = this.state;
    if (CART_TOOLS.has(name)) {
      this.cart = data.cart;
      this.emit({ type: "cart", cart: data.cart });
    }
    if (MUTATING.has(name)) {
      this.cartMutated = true;
      s.pending = null; // the server has already invalidated the old confirmation id
    }
    if (name === "preview_order") {
      this.previewed = true;
      this.cart = data.cart;
      s.pending = { confirmation_id: data.confirmation_id, stage: "preview", total: data.cart.total, turn: s.turn };
      this.card = { kind: "preview", data };
      this.emit({ type: "cart", cart: data.cart });
      this.emit({ type: "preview", preview: data });
    }
    if (name === "place_order") {
      if (data.placed) {
        s.pending = null;
        s.offer = null;
        this.placedOrder = data.order;
        this.card = { kind: "order", data: data.order };
        this.cart = { items: [], total: 0, item_count: 0, restaurant: null, warnings: [] };
        this.emit({ type: "order", order: data.order });
        this.emit({ type: "cart", cart: this.cart });
      } else if (data.reconfirmation) {
        s.pending = { confirmation_id: data.reconfirmation.confirmation_id, stage: "reconfirm", total: data.reconfirmation.total, turn: s.turn };
        this.card = { kind: "reconfirm", data: data.reconfirmation };
        this.emit({ type: "reconfirm", reconfirmation: data.reconfirmation });
      }
    }
    if (name === "track_order" || name === "cancel_order") {
      this.card = { kind: "order", data: data.order };
      this.emit({ type: "order", order: data.order });
    }
  }

  say(text: string) {
    this.text += text;
    this.emit({ type: "text", delta: text });
  }

  get toolCalls() {
    return this.trace.length;
  }
}

/** One line per tool result for the visible trace. Built from structured data, never from model prose. */
export function summarize(name: string, d: any): string {
  switch (name) {
    case "search_restaurants":
      return d.restaurants.length ? `${d.total} restaurant${d.total === 1 ? "" : "s"} in ${d.city} · top: ${d.restaurants[0].name}` : `nothing matched in ${d.city}`;
    case "search_dishes":
      return `${d.dishes.length} safe dish${d.dishes.length === 1 ? "" : "es"}${d.blocked.length ? `, ${d.blocked.length} held back by your profile` : ""}${d.match === "partial" ? " (closest matches)" : ""}`;
    case "get_menu":
      return `${d.restaurant.name}: ${d.dishes.length} dishes, ${d.safe_dish_count} safe for you`;
    case "add_to_cart":
    case "update_cart_item":
    case "clear_cart":
    case "view_cart":
      return d.cart.items.length ? `cart: ${d.cart.items.map((i: any) => `${i.quantity}× ${i.name}`).join(", ")} · ₹${d.cart.total}` : "cart is empty";
    case "preview_order":
      return `preview ready · ₹${d.cart.total} · needs your yes${d.requires_second_confirmation ? " (twice)" : ""}`;
    case "place_order":
      return d.placed ? `order ${d.order.id} placed · ₹${d.order.total}` : `held: second confirmation needed for ₹${d.reconfirmation?.total}`;
    case "track_order":
      return `${d.order.id}: ${d.order.status.replace(/_/g, " ").toLowerCase()}`;
    case "cancel_order":
      return `${d.order.id} cancelled`;
    case "get_profile":
      return `${d.diet}${d.allergens.length ? `, avoids ${d.allergens.join(", ")}` : ""}${d.usuals.length ? ` · usual: ${d.usuals[0].name}` : ""}`;
    default:
      return "ok";
  }
}
