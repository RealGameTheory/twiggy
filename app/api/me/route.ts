import { body, json, route } from "@/lib/http";
import { getUsuals } from "@/lib/orders";
import { requireUser, updateProfile, userFromRequest } from "@/lib/users";

export const GET = route(async (req) => {
  const user = await userFromRequest(req);
  if (!user) return json({ user: null });
  return json({ user, usuals: await getUsuals(user) });
});

export const PUT = route(async (req) => {
  const user = await requireUser(req);
  return json({ user: await updateProfile(user, await body(req)) });
});
