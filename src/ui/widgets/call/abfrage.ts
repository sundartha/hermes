import { alsObjekt, feld } from "../gemeinsam/ist-objekt.ts";
import { METHOD_TOOL_RESULT } from "../gemeinsam/nachrichten.ts";
import { Nachfrage } from "../gemeinsam/nachfrage.ts";
import { TOOL_GET_CALL_RESULT, Werkzeuge, type Antwort } from "../gemeinsam/werkzeuge.ts";
import { loescheTakt, loescheWecker, stelleTakt, stelleWecker } from "../gemeinsam/zeitquelle.ts";
import type { Anzeige } from "./anzeige.ts";
import type { KartenFenster } from "./fenster.ts";
import {
  EMDASH,
  FALLBACK_TIMEOUT_MS,
  isTerminalStatus,
  POLL_CONNECTING_MS,
  POLL_INTERVAL_MS,
  TOOL_CANCEL,
  TOOL_GET_STATUS,
} from "./konstanten.ts";

export function pollPeriodFor(status: string): number {
  return status === "in_progress" ? POLL_INTERVAL_MS : POLL_CONNECTING_MS;
}

export interface Ziel {
  status(): string;
  ergebnisSteht(): boolean;
  aktualisierungGestoppt(): void;
  anrufGemeldet(daten: object): void;
  anrufStatus(daten: unknown): void;
  anrufErgebnis(daten: unknown): void;
}

export class Abfrage {
  umlaufMs = 0;
  private readonly werkzeuge: Werkzeuge;
  private readonly anzeige: Anzeige;
  private readonly ziel: Ziel;
  private readonly nachfrage = new Nachfrage(() => {
    this.frage(TOOL_GET_CALL_RESULT);
  });
  private takt: ReturnType<typeof stelleTakt> | null = null;
  private taktMs = 0;
  private notfrist: ReturnType<typeof stelleWecker> | null = null;
  private beantwortet = false;
  private standGefragt = false;
  private ergebnisGeholt = false;
  private gefragt = 0;
  private uebernommen = 0;

  constructor(fenster: KartenFenster, anzeige: Anzeige, ziel: Ziel) {
    this.werkzeuge = new Werkzeuge(fenster);
    this.anzeige = anzeige;
    this.ziel = ziel;
  }

  starte(): void {
    this.tick();
    this.starteTakt();
    this.notfrist = stelleWecker(this.ohneAntwort, FALLBACK_TIMEOUT_MS);
  }

  passeTaktAn(): void {
    if (this.takt === null) return;
    if (pollPeriodFor(this.ziel.status()) !== this.taktMs) this.starteTakt();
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
    this.ergebnisGeholt = this.frage(TOOL_GET_CALL_RESULT);
  }

  planeNachfrage(): void {
    this.nachfrage.plane();
  }

  beendeNachfrage(): void {
    this.nachfrage.beende();
  }

  brichAb(): void {
    const callId = this.callId();
    if (!callId) return;
    const gesendet = this.werkzeuge.rufe(TOOL_CANCEL, { call_id: callId }, (antwort) => {
      this.verbuche(TOOL_CANCEL, antwort);
    });
    if (gesendet) this.anzeige.setCancelDisabled(true);
  }

  empfange(nachricht: unknown): void {
    if (!alsObjekt(nachricht)) return;
    const geschoben = alsObjekt(feld(feld(nachricht, "params"), "structuredContent"));
    if (feld(nachricht, "method") === METHOD_TOOL_RESULT && geschoben) {
      this.umlaufMs = 0;
      this.beantwortet = true;
      if ("result_pending" in geschoben) this.ziel.anrufErgebnis(geschoben);
      else {
        if (!this.veraltet(geschoben)) this.ziel.anrufGemeldet(geschoben);
        this.frageEchtenStand();
      }
      return;
    }
    this.werkzeuge.empfange(nachricht);
  }

  private verbuche(werkzeug: string, { fehler, umlaufMs }: Antwort): boolean {
    this.umlaufMs = umlaufMs;
    if (fehler) {
      this.verbucheFehler(werkzeug);
      return false;
    }
    this.nachfrage.gelungen();
    this.beantwortet = true;
    return true;
  }

  private uebernimm(werkzeug: string, daten: unknown, nummer: number): void {
    if (werkzeug === TOOL_GET_CALL_RESULT) this.ziel.anrufErgebnis(daten);
    else if (nummer > this.uebernommen && !this.veraltet(daten)) {
      this.uebernommen = nummer;
      this.ziel.anrufStatus(daten);
    }
  }

  private veraltet(daten: unknown): boolean {
    const status = feld(daten, "status");
    return Boolean(status) && isTerminalStatus(this.ziel.status()) && !isTerminalStatus(status);
  }

  private verbucheFehler(werkzeug: string): void {
    if (this.nachfrage.endgueltigGescheitert()) {
      this.stoppe();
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

  private frage(werkzeug: string): boolean {
    const callId = this.callId();
    if (!callId) return false;
    this.gefragt += 1;
    const nummer = this.gefragt;
    return this.werkzeuge.rufeZuAnruf(werkzeug, callId, (antwort) => {
      if (this.verbuche(werkzeug, antwort)) this.uebernimm(werkzeug, antwort.daten, nummer);
    });
  }

  private readonly tick = (): void => {
    this.frageStand();
  };

  private frageStand(): boolean {
    const gesendet = this.frage(TOOL_GET_STATUS);
    this.standGefragt ||= gesendet;
    return gesendet;
  }

  private frageEchtenStand(): void {
    if (this.standGefragt || isTerminalStatus(this.ziel.status())) return;
    if (this.frageStand()) this.starteTakt();
  }

  private starteTakt(): void {
    this.beendeTakt();
    this.taktMs = pollPeriodFor(this.ziel.status());
    this.takt = stelleTakt(this.tick, this.taktMs);
  }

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
