import { searchDishes } from "@/lib/catalog";
import { json, route, searchFiltersFromUrl } from "@/lib/http";
import { requireUser } from "@/lib/users";

export const GET = route(async (req) => {
  const user = await requireUser(req);
  const f = searchFiltersFromUrl(new URL(req.url));
  return json(await searchDishes(user, { ...f, limit: Math.min(f.limit ?? 20, 50) }));
});
