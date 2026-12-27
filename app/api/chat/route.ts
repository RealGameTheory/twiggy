import { viewCart } from "@/lib/cart";
import { runTurn } from "@/lib/genie/engine";
import { loadState, resetState } from "@/lib/genie/state";
import { body, errorResponse, json, route } from "@/lib/http";
import { AppError } from "@/lib/errors";
import { rateLimit } from "@/lib/ratelimit";
import { requireUser } from "@/lib/users";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/** Conversation so far, so a reload restores the chat. */
export const GET = route(async (req) => {
  const user = await requireUser(req);
  const [state, cart] = await Promise.all([loadState(user.id), viewCart(user)]);
  return json({ transcript: state.transcript, awaiting_confirmation: !!state.pending, cart });
});

export const DELETE = route(async (req) => {
  await resetState((await requireUser(req)).id);
  return json({ ok: true });
});

/** One user message in, a Server-Sent Event stream of Genie's work out. */
export async function POST(req: Request) {
  try {
    const user = await requireUser(req);
    await rateLimit("chat", user.id);
    const { message } = await body(req);
    if (typeof message !== "string" || !message.trim()) throw new AppError("VALIDATION", "message is required.");
    if (message.length > 1000) throw new AppError("VALIDATION", "That message is too long. Keep it under 1,000 characters.");
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const emit = (e: unknown) => {
          try {
            controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
          } catch {
            /* client went away; the turn still finishes and is saved */
          }
        };
        try {
          await runTurn(user, message, emit);
        } catch (e) {
          console.error("[chat]", e);
          emit({ type: "error", message: "Genie hit an unexpected error. Nothing was ordered." });
        } finally {
          try {
            controller.close();
          } catch {}
        }
      },
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
