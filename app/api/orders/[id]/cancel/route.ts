import { json, route } from "@/lib/http";
import { cancelOrder } from "@/lib/orders";
import { requireUser } from "@/lib/users";

export const POST = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const user = await requireUser(req);
  return json({ order: await cancelOrder(user, (await params).id) });
});
