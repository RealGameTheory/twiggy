import { q } from "../db/client";

export interface TraceItem {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  summary: string;
  ms: number;
  blocked?: boolean;
}

export interface TranscriptItem {
  role: "user" | "genie";
  text: string;
  at: number;
  trace?: TraceItem[];
  card?: { kind: "preview" | "order" | "reconfirm"; data: any };
  engine?: string;
}

export interface GenieState {
  turn: number;
  /** A preview the user has been shown and not yet answered. The only thing a "yes" can place. */
  pending: { confirmation_id: string; stage: "preview" | "reconfirm"; total: number; turn: number } | null;
  /** A suggestion made instead of what was asked (allergy, not available). A "yes" puts it in the cart, it never orders. */
  offer: { dish_id: string; name: string; restaurant_name: string; quantity: number; unit_price: number } | null;
  awaiting: "clarify" | null;
  /** Genie's last message ended in a question, so the next message is probably its answer. */
  asked: boolean;
  clarifyCount: number;
  lastDishId: string | null;
  /** Limits the user stated earlier in this order ("under 150", "no peanuts"). They stick until the order is placed. */
  limits: { maxTotal: number | null; avoid: string[] };
  transcript: TranscriptItem[];
  /** Compact text history handed to the language model. */
  history: { role: "user" | "assistant"; content: string }[];
}

export const freshState = (): GenieState => ({
  turn: 0, pending: null, offer: null, awaiting: null, asked: false, clarifyCount: 0, lastDishId: null, limits: { maxTotal: null, avoid: [] }, transcript: [], history: [],
});

export async function loadState(userId: string): Promise<GenieState> {
  const [row] = await q<any>("SELECT state FROM conversations WHERE user_id = $1", [userId]);
  if (!row) return freshState();
  const state = typeof row.state === "string" ? JSON.parse(row.state) : row.state;
  return { ...freshState(), ...state };
}

export async function saveState(userId: string, state: GenieState) {
  state.transcript = state.transcript.slice(-60);
  state.history = state.history.slice(-16);
  await q(
    `INSERT INTO conversations (user_id, state, updated_at) VALUES ($1, $2::jsonb, $3)
     ON CONFLICT (user_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
    [userId, JSON.stringify(state), Date.now()],
  );
}

export async function resetState(userId: string) {
  await q("DELETE FROM conversations WHERE user_id = $1", [userId]);
}
