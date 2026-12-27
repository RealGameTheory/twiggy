import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { User } from "../types";
import { buildMcpServer } from "./server";

export interface ToolCallResult {
  ok: boolean;
  data: any;
  error?: { code: string; message: string; details?: any };
}

/**
 * Genie is an MCP client like any other: it talks to the same server object
 * that /mcp serves, over an in-memory transport instead of HTTP.
 */
export async function connectInProcess(user: User) {
  const server = buildMcpServer(user);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "genie", version: "1.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    listTools: async () => (await client.listTools()).tools,
    call: async (name: string, args: Record<string, unknown> = {}): Promise<ToolCallResult> => {
      try {
        const res: any = await client.callTool({ name, arguments: args });
        if (res.isError) {
          const text = res.content?.[0]?.text ?? "";
          try {
            return { ok: false, data: null, error: JSON.parse(text).error };
          } catch {
            return { ok: false, data: null, error: { code: "VALIDATION", message: text } };
          }
        }
        return { ok: true, data: res.structuredContent ?? JSON.parse(res.content?.[0]?.text ?? "{}") };
      } catch (e: any) {
        return { ok: false, data: null, error: { code: "VALIDATION", message: String(e?.message ?? e) } };
      }
    },
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

export type McpSession = Awaited<ReturnType<typeof connectInProcess>>;
