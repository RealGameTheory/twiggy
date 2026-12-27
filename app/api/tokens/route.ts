import { json, route } from "@/lib/http";
import { rateLimit } from "@/lib/ratelimit";
import { issueToken, listMcpTokens, requireUser, revokeMcpTokens } from "@/lib/users";

export const GET = route(async (req) => {
  const user = await requireUser(req);
  const tokens = await listMcpTokens(user.id);
  return json({ tokens: tokens.map((t) => ({ label: t.label, created_at: Number(t.created_at), expires_at: t.expires_at == null ? null : Number(t.expires_at) })) });
});

/** The plaintext token is returned once and never stored. */
export const POST = route(async (req) => {
  const user = await requireUser(req);
  await rateLimit("mcpToken", user.id);
  // One live MCP token per user: issuing a new one retires the old ones.
  await revokeMcpTokens(user.id);
  const token = await issueToken(user.id, "mcp", "MCP client");
  return json({ token, mcp_endpoint: new URL("/mcp", req.url).toString() }, { status: 201 });
});

export const DELETE = route(async (req) => {
  const user = await requireUser(req);
  await revokeMcpTokens(user.id);
  return json({ ok: true });
});
