import { updateCartItem } from "@/lib/cart";
import { body, json, route } from "@/lib/http";
import { requireUser } from "@/lib/users";

type Ctx = { params: Promise<{ dishId: string }> };

export const PATCH = route<Ctx>(async (req, { params }) => {
  const user = await requireUser(req);
  const { quantity } = await body(req);
  return json({ cart: await updateCartItem(user, (await params).dishId, quantity) });
});

export const DELETE = route<Ctx>(async (req, { params }) => {
  const user = await requireUser(req);
  return json({ cart: await updateCartItem(user, (await params).dishId, 0) });
});
