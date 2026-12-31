import { postToHost, UI_READY_FLAG } from "./bruecke-host.ts";
import { alsObjekt, feld } from "./ist-objekt.ts";
import { jetztMs } from "./zeitquelle.ts";

const METHOD_TOOLS_CALL = "tools/call";

export const TOOL_GET_CALL_RESULT = "get_call_result";

export interface WerkzeugFenster {
  parent?: { postMessage?: (nachricht: unknown, ziel: string) => void } | null;
  HermesI18n?: { locale?: string; observe?: (meta: unknown) => void };
  [UI_READY_FLAG]?: boolean;
}

export interface Antwort {
  daten: unknown;
  fehler: boolean;
  umlaufMs: number;
}

interface Offen {
  gesendetMs: number;
  beantwortet: (antwort: Antwort) => void;
}

export class Werkzeuge {
  private readonly fenster: WerkzeugFenster;
  private readonly offen = new Map<unknown, Offen>();
  private readonly kennung: string;
  private laufnummer = 0;

  constructor(fenster: WerkzeugFenster, kennung = "call-widget") {
    this.fenster = fenster;
    this.kennung = kennung;
  }

  rufe(werkzeug: string, argumente: object, beantwortet: (antwort: Antwort) => void): boolean {
    if (!this.fenster[UI_READY_FLAG]) return false;
    const eltern = this.fenster.parent;
    if (!eltern || typeof eltern.postMessage !== "function") return false;
    this.laufnummer += 1;
    const id = `${this.kennung}-${String(this.laufnummer)}`;
    this.offen.set(id, { gesendetMs: jetztMs(), beantwortet });
    postToHost({ parent: eltern }, { jsonrpc: "2.0", id, method: METHOD_TOOLS_CALL, params: { name: werkzeug, arguments: argumente } });
    return true;
  }

  rufeZuAnruf(werkzeug: string, callId: string, beantwortet: (antwort: Antwort) => void): boolean {
    return this.rufe(werkzeug, { call_id: callId, language: this.fenster.HermesI18n?.locale ?? "en" }, beantwortet);
  }

  empfange(nachricht: unknown): void {
    const id = feld(nachricht, "id");
    const anfrage = this.offen.get(id);
    if (!anfrage) return;
    this.offen.delete(id);
    const umlaufMs = Math.max(0, jetztMs() - anfrage.gesendetMs);
    const ergebnis = alsObjekt(feld(nachricht, "result"));
    if (ergebnis) this.fenster.HermesI18n?.observe?.(feld(ergebnis, "_meta"));
    const fehler = Boolean(feld(nachricht, "error")) || feld(ergebnis, "isError") === true;
    anfrage.beantwortet({ daten: feld(ergebnis, "structuredContent"), fehler, umlaufMs });
  }

  vergissOffene(): void {
    this.offen.clear();
  }
}
