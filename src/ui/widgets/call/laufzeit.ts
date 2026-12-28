import { jetztMs, MS_PER_SECOND } from "../gemeinsam/zeitquelle.ts";
import { feld } from "../gemeinsam/ist-objekt.ts";
import { primaryLanguage } from "../gemeinsam/uebersetzung.ts";
import type { Anzeige } from "./anzeige.ts";
import type { KartenFenster } from "./fenster.ts";
import { isTerminalStatus } from "./konstanten.ts";

const SEKUNDEN_JE_MINUTE = 60;
const ZWEISTELLIG_AB = 10;
const UMLAUF_HAELFTE = 2;
const TIMER_TOLERANCE_S = 1;
const TIMER_MAX_CATCHUP_S = 2;
const DAUER_ANZEIGE = "[data-duration-display]";
const START_ANZEIGE = "[data-start-display]";
const UHRZEIT: Intl.DateTimeFormatOptions = { timeStyle: "short" };

export function formatDuration(sekunden: number): string {
  const ganze = Math.max(0, Math.floor(sekunden));
  const rest = ganze % SEKUNDEN_JE_MINUTE;
  const zweistellig = rest < ZWEISTELLIG_AB ? `0${String(rest)}` : String(rest);
  return `${String(Math.floor(ganze / SEKUNDEN_JE_MINUTE))}:${zweistellig}`;
}

export function parseTimestampMs(wert: unknown): number | null {
  if (typeof wert !== "string") return null;
  const ms = Date.parse(wert);
  return Number.isNaN(ms) ? null : ms;
}

export function timerStepS(gezeigt: number, ziel: number): number {
  const abweichung = gezeigt + 1 - ziel;
  if (abweichung > TIMER_TOLERANCE_S) return 0;
  return abweichung < -TIMER_TOLERANCE_S ? TIMER_MAX_CATCHUP_S : 1;
}

function zeigtDauer(daten: object): boolean {
  const status = feld(daten, "status");
  if (!isTerminalStatus(status)) return status === "in_progress";
  return parseTimestampMs(feld(daten, "answered_at")) !== null || Number(feld(daten, "duration_s") ?? 0) > 0;
}

function startzeit(daten: object, sprache: string): string {
  const gestartetMs = isTerminalStatus(feld(daten, "status")) && !zeigtDauer(daten) ? parseTimestampMs(feld(daten, "started_at")) : null;
  return gestartetMs === null ? "" : new Date(gestartetMs).toLocaleTimeString(primaryLanguage(sprache) || undefined, UHRZEIT);
}

interface Anker {
  answeredMs: number;
  serverMs: number;
  perfMs: number;
}

export class Laufzeit {
  private readonly fenster: KartenFenster;
  private readonly anzeige: Anzeige;
  private anker: Anker | null = null;
  private sichtbar = true;
  private bildId: number | null = null;
  private gezeigtS: number | null = null;
  private letztesZielS: number | null = null;

  constructor(fenster: KartenFenster, anzeige: Anzeige) {
    this.fenster = fenster;
    this.anzeige = anzeige;
  }

  apply(daten: object, umlaufMs: number): void {
    if (!feld(daten, "status")) return;
    this.anzeige.setDisplayText(START_ANZEIGE, startzeit(daten, this.anzeige.sprache()));
    if (!zeigtDauer(daten)) {
      this.stoppe();
      this.anzeige.setDisplayText(DAUER_ANZEIGE, "");
      return;
    }
    const answeredMs = parseTimestampMs(feld(daten, "answered_at"));
    const serverMs = parseTimestampMs(feld(daten, "server_time"));
    const live = !isTerminalStatus(feld(daten, "status"));
    if (live && answeredMs !== null && serverMs !== null) {
      this.verankere({ answeredMs, serverMs: serverMs + umlaufMs / UMLAUF_HAELFTE, perfMs: jetztMs() });
      return;
    }
    if (live && this.anker) return;
    this.stoppe();
    const dauer = feld(daten, "duration_s");
    if (typeof dauer === "number") this.anzeige.setDisplayText(DAUER_ANZEIGE, formatDuration(dauer));
  }

  setzeSichtbar(sichtbar: boolean): void {
    if (sichtbar === this.sichtbar) return;
    this.sichtbar = sichtbar;
    this.gezeigtS = null;
    this.letztesZielS = null;
    this.zaehle();
  }

  private verankere(anker: Anker): void {
    this.anker = anker;
    this.zaehle();
  }

  private zaehle(): void {
    if (this.bildId !== null) this.fenster.cancelAnimationFrame(this.bildId);
    this.bild();
  }

  private stoppe(): void {
    this.anker = null;
    if (this.bildId !== null) this.fenster.cancelAnimationFrame(this.bildId);
    this.bildId = null;
    this.gezeigtS = null;
    this.letztesZielS = null;
  }

  private zielS({ answeredMs, serverMs, perfMs }: Anker): number {
    const serverJetztMs = serverMs + (jetztMs() - perfMs);
    return Math.max(0, Math.floor((serverJetztMs - answeredMs) / MS_PER_SECOND));
  }

  private readonly bild = (): void => {
    this.bildId = null;
    if (!this.anker) return;
    const ziel = this.zielS(this.anker);
    if (this.gezeigtS === null) this.gezeigtS = ziel;
    else if (ziel !== this.letztesZielS) this.gezeigtS += timerStepS(this.gezeigtS, ziel);
    if (ziel !== this.letztesZielS) {
      this.letztesZielS = ziel;
      this.anzeige.setDisplayText(DAUER_ANZEIGE, formatDuration(this.gezeigtS));
    }
    if (this.sichtbar) this.bildId = this.fenster.requestAnimationFrame(this.bild);
  };
}
