import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { AppError } from "../errors";
import type { User } from "../types";
import { SERVER_INSTRUCTIONS, TOOLS } from "./tools";

/** A fresh MCP server bound to one authenticated user. Stateless: built per request. */
export function buildMcpServer(user: User) {
  const server = new McpServer({ name: "twiggy", title: "Twiggy", version: "1.0.0" }, { instructions: SERVER_INSTRUCTIONS });
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.input, outputSchema: tool.output, annotations: tool.annotations },
      async (args: any) => {
        try {
          const result = (await tool.run(user, args ?? {})) as Record<string, unknown>;
          return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
        } catch (e) {
          const error = e instanceof AppError ? e.toJSON() : { code: "INTERNAL", message: "Something went wrong on Twiggy's side." };
          if (!(e instanceof AppError)) console.error(`[mcp] ${tool.name} failed`, e);
          return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error }) }] };
        }
      },
    );
  }
  return server;
}
