import { assertSameOrigin, json, route, sessionCookie } from "@/lib/http";
import { revokeToken, sessionTokenFromCookie } from "@/lib/users";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const token = sessionTokenFromCookie(req);
  if (token) await revokeToken(token);
  return json({ ok: true }, { headers: { "set-cookie": sessionCookie(null) } });
});
