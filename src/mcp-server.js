#!/usr/bin/env node
import "./process-guards.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { erzeugeTexte, makeSpeicherTexteErzeugt } from "./anrufe/eingang.ts";
import { HERMES_SERVER_INFO, alsWerkzeugServer, mcpServerOptions, registerTools } from "./mcp/eingang.ts";
import { config, resolveGatewayUrl } from "./config.ts";

const STDIO_CONSULT_LOOP = false;
const serverOptions = mcpServerOptions({
  uiEnabled: config.tenancy.mcpUiEnabled,
  consultLoop: STDIO_CONSULT_LOOP,
});
const server = new McpServer(HERMES_SERVER_INFO, serverOptions);
registerTools(alsWerkzeugServer(server), {
  texte: erzeugeTexte(makeSpeicherTexteErzeugt()),
  uiHost: { enabled: config.tenancy.mcpUiEnabled },
});
const transport = new StdioServerTransport();
await server.connect(transport);
console.error("[hermes] MCP-Server bereit (stdio). Gateway: " + resolveGatewayUrl());
