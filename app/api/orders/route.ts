import { body, json, route } from "@/lib/http";
import { listOrders, placeOrder } from "@/lib/orders";
import { requireUser } from "@/lib/users";

export const GET = route(async (req) => json({ orders: await listOrders(await requireUser(req), 20) }));

/** Same rule as the MCP tool: no confirmation_id from /api/orders/preview, no order. */
export const POST = route(async (req) => {
  const user = await requireUser(req);
  const { confirmation_id } = await body(req);
  const result = await placeOrder(user, confirmation_id);
  return json(result, { status: result.placed ? 201 : 202 });
});
