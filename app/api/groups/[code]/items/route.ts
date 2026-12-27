import { addGroupItem } from "@/lib/groups";
import { assertSameOrigin, body, json, route } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";

/** Public: a friend adds, changes (quantity) or removes (quantity 0) their own line. */
export const POST = route<{ params: Promise<{ code: string }> }>(async (req, { params }) => {
  assertSameOrigin(req);
  await rateLimit("groupAdd", clientIp(req));
  return json(await addGroupItem((await params).code, await body(req)));
});
