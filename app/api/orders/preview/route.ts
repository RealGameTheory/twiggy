import { json, route } from "@/lib/http";
import { previewOrder } from "@/lib/orders";
import { requireUser } from "@/lib/users";

export const POST = route(async (req) => json(await previewOrder(await requireUser(req))));
