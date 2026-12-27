import { assertSameOrigin, body, json, route, sessionCookie } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { issueToken, login } from "@/lib/users";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const ip = clientIp(req);
  await rateLimit("loginIp", ip);
  const { email, password } = await body(req);
  // Per IP + email: slows password guessing against one account without locking the real owner out from elsewhere.
  await rateLimit("login", `${ip}:${String(email ?? "").trim().toLowerCase().slice(0, 254)}`);
  const user = await login(email, password);
  const token = await issueToken(user.id, "session");
  return json({ user }, { headers: { "set-cookie": sessionCookie(token) } });
});
