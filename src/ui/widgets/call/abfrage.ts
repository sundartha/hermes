import { postToHost, UI_READY_FLAG } from "../gemeinsam/bruecke-host.ts";
import { alsObjekt, feld } from "../gemeinsam/ist-objekt.ts";
import { METHOD_TOOL_RESULT } from "../gemeinsam/nachrichten.ts";
import { jetztMs, loescheTakt, loescheWecker, stelleTakt, stelleWecker } from "../gemeinsam/zeitquelle.ts";
import type { Anzeige } from "./anzeige.ts";
import type { KartenFenster } from "./fenster.ts";
import {
  EMDASH,
  FALLBACK_TIMEOUT_MS,
  isTerminalStatus,
  MAX_CONSECUTIVE_RPC_ERRORS,
  METHOD_TOOLS_CALL,
  POLL_CONNECTING_MS,
  POLL_INTERVAL_MS,
  RESULT_RETRY_MS,
  TOOL_CANCEL,
  TOOL_GET_CALL_RESULT,
  TOOL_GET_STATUS,
} from "./konstanten.ts";

export function pollPeriodFor(status: string): number {
  return status === "in_progress" ? POLL_INTERVAL_MS : POLL_CONNECTING_MS;
}

export interface Ziel {
  status(): string;
  ergebnisSteht(): boolean;
  aktualisierungGestoppt(): void;
  anrufStatus(daten: unknown): void;
  anrufErgebnis(daten: unknown): void;
}

interface Offen {
  werkzeug: string;
  gesendetMs: number;
}

export class Abfrage {
  umlaufMs = 0;
  private readonly fenster: KartenFenster;
  private readonly anzeige: Anzeige;
  private readonly ziel: Ziel;
  private readonly offen = new Map<unknown, Offen>();
  private takt: ReturnType<typeof stelleTakt> | null = null;
  private taktMs = 0;
  private notfrist: ReturnType<typeof stelleWecker> | null = null;
  private beantwortet = false;
  private ergebnisGeholt = false;
  private nachfrage: ReturnType<typeof stelleWecker> | null = null;
  private fehlerInFolge = 0;
  private laufnummer = 0;

  constructor(fenster: KartenFenster, anzeige: Anzeige, ziel: Ziel) {
    this.fenster = fenster;
    this.anzeige = anzeige;
    this.ziel = ziel;
  }

  starte(): void {
    this.tick();
    this.taktMs = pollPeriodFor(this.ziel.status());
    this.takt = stelleTakt(this.tick, this.taktMs);
    this.notfrist = stelleWecker(this.ohneAntwort, FALLBACK_TIMEOUT_MS);
  }

  passeTaktAn(): void {
    if (this.takt === null) return;
    const abstand = pollPeriodFor(this.ziel.status());
    if (abstand === this.taktMs) return;
    loescheTakt(this.takt);
    this.takt = stelleTakt(this.tick, abstand);
    this.taktMs = abstand;
  }

  stoppe(): void {
    this.beendeTakt();
    if (this.notfrist !== null) {
      loescheWecker(this.notfrist);
      this.notfrist = null;
    }
  }

  holeErgebnisEinmal(): void {
    if (this.ergebnisGeholt) return;
    const callId = this.callId();
    if (callId && this.sende(TOOL_GET_CALL_RESULT, this.anzeigeAbfrage(callId))) this.ergebnisGeholt = true;
  }

  planeNachfrage(): void {
    if (this.nachfrage !== null) return;
    this.nachfrage = stelleWecker(() => {
      this.nachfrage = null;
      const callId = this.callId();
      if (callId) this.sende(TOOL_GET_CALL_RESULT, this.anzeigeAbfrage(callId));
    }, RESULT_RETRY_MS);
  }

  beendeNachfrage(): void {
    if (this.nachfrage === null) return;
    loescheWecker(this.nachfrage);
    this.nachfrage = null;
  }

  brichAb(): void {
    const callId = this.callId();
    if (!callId) return;
    if (this.sende(TOOL_CANCEL, { call_id: callId })) this.anzeige.setCancelDisabled(true);
  }

  empfange(nachricht: unknown): void {
    if (!alsObjekt(nachricht)) return;
    const geschoben = alsObjekt(feld(feld(nachricht, "params"), "structuredContent"));
    if (feld(nachricht, "method") === METHOD_TOOL_RESULT && geschoben) {
      this.umlaufMs = 0;
      this.beantwortet = true;
      if ("result_pending" in geschoben) this.ziel.anrufErgebnis(geschoben);
      else this.meldeStatus(geschoben);
      return;
    }
    this.empfangeAntwort(nachricht);
  }

  private empfangeAntwort(nachricht: unknown): void {
    const id = feld(nachricht, "id");
    const anfrage = this.offen.get(id);
    if (!anfrage) return;
    this.offen.delete(id);
    this.umlaufMs = Math.max(0, jetztMs() - anfrage.gesendetMs);
    const ergebnis = alsObjekt(feld(nachricht, "result"));
    if (ergebnis) this.fenster.HermesI18n?.observe?.(feld(ergebnis, "_meta"));
    if (feld(nachricht, "error") || feld(ergebnis, "isError") === true) {
      this.verbucheFehler(anfrage.werkzeug);
      return;
    }
    this.fehlerInFolge = 0;
    const istErgebnis = anfrage.werkzeug === TOOL_GET_CALL_RESULT;
    this.beantwortet = true;
    const daten = feld(ergebnis, "structuredContent");
    if (istErgebnis) this.ziel.anrufErgebnis(daten);
    else this.meldeStatus(daten);
  }

  private meldeStatus(daten: unknown): void {
    const status = feld(daten, "status");
    if (status && isTerminalStatus(this.ziel.status()) && !isTerminalStatus(status)) return;
    this.ziel.anrufStatus(daten);
  }

  private verbucheFehler(werkzeug: string): void {
    this.fehlerInFolge += 1;
    if (this.fehlerInFolge >= MAX_CONSECUTIVE_RPC_ERRORS) {
      this.stoppe();
      this.beendeNachfrage();
      this.ziel.aktualisierungGestoppt();
      return;
    }
    if (werkzeug === TOOL_GET_CALL_RESULT && !this.ziel.ergebnisSteht()) this.planeNachfrage();
  }

  private callId(): string {
    const knoten = this.anzeige.slot("call_id");
    const wert = knoten ? (knoten.textContent ?? "").trim() : "";
    return wert && wert !== EMDASH ? wert : "";
  }

  private anzeigeAbfrage(callId: string): { call_id: string; language: string } {
    return { call_id: callId, language: this.fenster.HermesI18n?.locale ?? "en" };
  }

  private sende(werkzeug: string, argumente: object): boolean {
    if (!this.fenster[UI_READY_FLAG]) return false;
    const eltern = this.fenster.parent;
    if (!eltern || typeof eltern.postMessage !== "function") return false;
    this.laufnummer += 1;
    const id = `call-widget-${String(this.laufnummer)}`;
    this.offen.set(id, { werkzeug, gesendetMs: jetztMs() });
    postToHost({ parent: eltern }, { jsonrpc: "2.0", id, method: METHOD_TOOLS_CALL, params: { name: werkzeug, arguments: argumente } });
    return true;
  }

  private readonly tick = (): void => {
    const callId = this.callId();
    if (callId) this.sende(TOOL_GET_STATUS, this.anzeigeAbfrage(callId));
  };

  private beendeTakt(): void {
    if (this.takt === null) return;
    loescheTakt(this.takt);
    this.takt = null;
  }

  private readonly ohneAntwort = (): void => {
    this.notfrist = null;
    if (!this.beantwortet) this.beendeTakt();
  };
}
