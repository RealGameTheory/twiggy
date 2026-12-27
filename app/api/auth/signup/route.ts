import { assertSameOrigin, body, json, route, sessionCookie } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { createUser, issueToken } from "@/lib/users";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  await rateLimit("signup", clientIp(req));
  const b = await body(req);
  // Fields are picked one by one: the client can never set is_eval or anything else internal.
  const user = await createUser({
    email: b.email, password: b.password, name: b.name, diet: b.diet, allergens: b.allergens,
    budget: b.budget, city: b.city, locality: b.locality, address_line: b.address_line,
  });
  const token = await issueToken(user.id, "session");
  return json({ user }, { status: 201, headers: { "set-cookie": sessionCookie(token) } });
});
