type Handler<Anfrage, Antwort> = (anfrage: Anfrage, extra: unknown) => Promise<Antwort>;

export interface SdkServer<Anfrage, Antwort> {
  server: {
    _requestHandlers?: Map<string, Handler<Anfrage, Antwort>>;
    setRequestHandler: (schema: unknown, handler: Handler<Anfrage, Antwort>) => void;
  };
}

interface Umhuellung<Anfrage, Antwort> {
  methode: string;
  schema: unknown;
  umhuelle: (original: Handler<Anfrage, Antwort>) => Handler<Anfrage, Antwort>;
}

export function umhuelleSdkHandler<Anfrage, Antwort>(
  { server }: SdkServer<Anfrage, Antwort>,
  { methode, schema, umhuelle }: Umhuellung<Anfrage, Antwort>,
): void {
  const original = server._requestHandlers?.get(methode);
  if (!original) throw new Error(`MCP-SDK-Naht verloren: kein ${methode}-Handler zum Umhüllen`);
  server.setRequestHandler(schema, umhuelle(original));
}
