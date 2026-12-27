import { json, route } from "@/lib/http";
import { trackOrder } from "@/lib/orders";
import { requireUser } from "@/lib/users";

export const GET = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const user = await requireUser(req);
  return json({ order: await trackOrder(user, (await params).id) });
});
