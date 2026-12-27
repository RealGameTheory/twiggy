import { addToCart } from "@/lib/cart";
import { body, json, route } from "@/lib/http";
import { requireUser } from "@/lib/users";

export const POST = route(async (req) => {
  const user = await requireUser(req);
  const { dish_id, quantity, replace_cart } = await body(req);
  return json({ cart: await addToCart(user, String(dish_id ?? ""), quantity ?? 1, { replace_cart: !!replace_cart }) }, { status: 201 });
});
