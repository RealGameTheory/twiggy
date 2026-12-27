import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { buildMcpServer } from "@/lib/mcp/server";
import { AppError } from "@/lib/errors";
import { readLimited } from "@/lib/http";
import { normalizeRpc } from "@/lib/mcp/normalize";
import { rateLimit } from "@/lib/ratelimit";
import { userFromToken } from "@/lib/users";

const MAX_MCP_BODY = 256 * 1024;

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "mcp-session-id, www-authenticate",
};

function rpcError(status: number, message: string, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }), {
    status,
    headers: { "content-type": "application/json", ...CORS, ...extra },
  });
}

/**
 * Remote MCP over Streamable HTTP, stateless: each request authenticates its
 * bearer token, gets a server bound to that one user, and is answered as JSON.
 * Cookies are deliberately ignored here, so a browser page cannot ride a session.
 */
export async function POST(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const user = auth.toLowerCase().startsWith("bearer ") ? await userFromToken(auth.slice(7).trim()) : null;
  if (!user) {
    return rpcError(401, "Missing or invalid bearer token. Get one from POST /api/eval/token or the Connect page.", {
      "www-authenticate": 'Bearer realm="twiggy", error="invalid_token"',
    });
  }
  if (Number(req.headers.get("content-length") ?? 0) > MAX_MCP_BODY) return rpcError(413, "Request body is too large.");
  try {
    await rateLimit("mcp", user.id);
  } catch (e) {
    if (e instanceof AppError) return rpcError(429, e.message, { "retry-after": String(e.details?.retry_after_seconds ?? 60) });
    throw e;
  }
  let parsedBody: unknown;
  try {
    parsedBody = normalizeRpc(JSON.parse(await readLimited(req, MAX_MCP_BODY)));
  } catch (e) {
    if (e instanceof AppError) return rpcError(413, e.message);
    return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error: body is not valid JSON." }, id: null }), {
      status: 400,
      headers: { "content-type": "application/json", ...CORS },
    });
  }
  const server = buildMcpServer(user);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(req, { parsedBody });
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

// Stateless server: there is no long-lived stream to open and no session to delete.
export const GET = () => rpcError(405, "Method not allowed. This MCP endpoint is stateless: use POST.", { allow: "POST" });
export const DELETE = GET;
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
