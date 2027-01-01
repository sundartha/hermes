import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AnyObjectSchema, SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { ServerResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

type Handler<Anfrage, Antwort> = (anfrage: Anfrage, extra: unknown) => Promise<Antwort>;

export type SdkServer = Pick<McpServer, "server">;

interface Umhuellung<Schema extends AnyObjectSchema, Antwort extends ServerResult> {
  methode: string;
  schema: Schema;
  umhuelle: (original: Handler<SchemaOutput<Schema>, Antwort>) => Handler<SchemaOutput<Schema>, Antwort>;
}

export function umhuelleSdkHandler<Schema extends AnyObjectSchema, Antwort extends ServerResult>(
  { server }: SdkServer,
  { methode, schema, umhuelle }: Umhuellung<Schema, Antwort>,
): void {
  const registriert = z
    .custom<Map<string, Handler<SchemaOutput<Schema>, Antwort>> | undefined>()
    .parse(Reflect.get(server, "_requestHandlers"));
  const original = registriert?.get(methode);
  if (!original) throw new Error(`MCP-SDK-Naht verloren: kein ${methode}-Handler zum Umhüllen`);
  server.setRequestHandler(schema, umhuelle(original));
}
