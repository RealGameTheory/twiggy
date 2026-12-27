import { errorResponse } from "@/lib/http";
import { trackOrder } from "@/lib/orders";
import { requireUser } from "@/lib/users";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * Server-Sent Events: one `status` event per lifecycle change. The stream
 * sleeps exactly until the next scheduled transition instead of polling.
 * EventSource reconnects by itself if the function's time limit is reached.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser(req);
    const { id } = await params;
    let order = await trackOrder(user, id);
    const enc = new TextEncoder();
    const started = Date.now();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event: string, data: unknown) => controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        let last = "";
        try {
          while (!req.signal.aborted && Date.now() - started < 50_000) {
            if (order.status !== last) {
              send("status", order);
              last = order.status;
            }
            if (order.next_change_in_ms == null) break;
            await new Promise((r) => setTimeout(r, Math.min(Math.max(order.next_change_in_ms! + 40, 250), 5000)));
            order = await trackOrder(user, id);
          }
          if (order.next_change_in_ms == null) send("end", { id: order.id, status: order.status });
        } catch {
          /* client went away */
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
