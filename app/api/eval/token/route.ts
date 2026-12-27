import { body, json, route } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { createUser, issueToken } from "@/lib/users";

/**
 * Contract for automated tests: POST a profile, get back a bearer token for a
 * brand-new user with exactly that profile. Usable on /mcp and on the REST API.
 *   {"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
 */
export const POST = route(async (req) => {
  await rateLimit("evalToken", clientIp(req));
  const p = await body(req);
  const user = await createUser({
    is_eval: true,
    name: typeof p.name === "string" ? p.name : "Eval user",
    diet: p.diet ?? "nonveg",
    allergens: p.allergens ?? [],
    city: p.city ?? "Bengaluru",
    locality: p.locality,
    address_line: p.address,
    budget: p.budget ?? null,
  });
  const token = await issueToken(user.id, "eval");
  return json({
    token,
    user_id: user.id,
    profile: { diet: user.diet, allergens: user.allergens, city: user.city, budget: user.budget, deliver_to: user.address_line },
    mcp_endpoint: new URL("/mcp", req.url).toString(),
  });
});
