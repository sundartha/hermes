import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { zaehleWerkzeugaufruf, type Werkzeugaufruf } from "../utils/eingang.ts";
import { TOOL_ANNOTATIONS, type ToolErgebnis } from "./metadaten.ts";
import { umhuelleSdkHandler, type SdkServer } from "./sdk-handler.ts";

const UNBEKANNTES_WERKZEUG = "unbekannt";
const GESCHEITERT: ToolErgebnis = Object.freeze({ isError: true });

interface Werkzeuganfrage {
  params: { name: string };
}

interface Beobachtung {
  name: string;
  antwort: ToolErgebnis;
  chatgpt: boolean;
}

const istGescheitert = ({ isError, structuredContent }: ToolErgebnis): boolean =>
  isError === true || Reflect.get(Object(structuredContent), "accepted") === false;

export function werkzeugMerkmale({ name, antwort, chatgpt }: Beobachtung): Werkzeugaufruf {
  return {
    werkzeug: Object.hasOwn(TOOL_ANNOTATIONS, name) ? name : UNBEKANNTES_WERKZEUG,
    ergebnis: istGescheitert(antwort) ? "fehler" : "ok",
    assistent: chatgpt ? "chatgpt" : "andere",
  };
}

export function zaehleWerkzeugaufrufe(server: SdkServer<Werkzeuganfrage, ToolErgebnis>, { chatgpt }: { chatgpt: boolean }): void {
  umhuelleSdkHandler(server, {
    methode: "tools/call",
    schema: CallToolRequestSchema,
    umhuelle: (original) => async (anfrage, extra) => {
      let antwort = GESCHEITERT;
      try {
        antwort = await original(anfrage, extra);
        return antwort;
      } finally {
        zaehleWerkzeugaufruf(werkzeugMerkmale({ name: anfrage.params.name, antwort, chatgpt }));
      }
    },
  });
}
