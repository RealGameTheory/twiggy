import { searchRestaurants } from "@/lib/catalog";
import { json, route, searchFiltersFromUrl } from "@/lib/http";
import { requireUser } from "@/lib/users";

export const GET = route(async (req) => {
  const user = await requireUser(req);
  return json(await searchRestaurants(user, searchFiltersFromUrl(new URL(req.url))));
});
