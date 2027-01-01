import type { Request, Response } from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { fehlerText } from "../utils/eingang.ts";

export async function beantworteZustandslos(server: McpServer, req: Request, res: Response): Promise<void> {
  const transport = new StreamableHTTPServerTransport();
  res.on("close", () => {
    Promise.all([transport.close(), server.close()]).catch((err: unknown) => {
      console.error("[mcp] Schliessen fehlgeschlagen:", fehlerText(err));
    });
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
