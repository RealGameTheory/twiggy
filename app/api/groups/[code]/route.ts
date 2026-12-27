import { closeGroup, guestView } from "@/lib/groups";
import { json, route } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { requireUser } from "@/lib/users";

type Ctx = { params: Promise<{ code: string }> };

/** Public: anyone holding the link can see the tab and the menu. ?diet=veg&allergens=peanut,egg marks the menu for them. */
export const GET = route<Ctx>(async (req, { params }) => {
  await rateLimit("api", clientIp(req));
  const url = new URL(req.url);
  const { code } = await params;
  return json(await guestView(code, { diet: url.searchParams.get("diet") ?? undefined, allergens: url.searchParams.get("allergens")?.slice(0, 200).split(",").filter(Boolean) }));
});

export const DELETE = route<Ctx>(async (req, { params }) => json(await closeGroup(await requireUser(req), (await params).code)));
