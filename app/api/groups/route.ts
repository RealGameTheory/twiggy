import { createGroup, hostGroup } from "@/lib/groups";
import { body, json, route } from "@/lib/http";
import { rateLimit } from "@/lib/ratelimit";
import { requireUser } from "@/lib/users";

/** The signed-in host's open group order, or null. */
export const GET = route(async (req) => json({ group: await hostGroup(await requireUser(req)) }));

/** Start a group order for a restaurant (defaults to the one in the host's cart). */
export const POST = route(async (req) => {
  const user = await requireUser(req);
  await rateLimit("groupCreate", user.id);
  const b = await body(req).catch(() => ({}) as Record<string, any>);
  return json({ group: await createGroup(user, b.restaurant_id) }, { status: 201 });
});
