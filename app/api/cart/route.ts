import { clearCart, viewCart } from "@/lib/cart";
import { json, route } from "@/lib/http";
import { requireUser } from "@/lib/users";

export const GET = route(async (req) => json({ cart: await viewCart(await requireUser(req)) }));
export const DELETE = route(async (req) => json({ cart: await clearCart(await requireUser(req)) }));
