import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { HTTP_TOO_MANY_REQUESTS } from "../utils/http.ts";
import { MS_PER_MINUTE } from "../utils/timer.ts";
import { jetztDatum, jetztMs } from "../utils/zeitquelle.ts";
import type { Leitungsende, LeitungAuflegen } from "./leitung-auflegen.ts";

const LOG_TAG = "[leitung-nachfrage]";
const LIMIT = 20;
const SCHONFRIST_MS = MS_PER_MINUTE;

export type Leitungsstand = { stand: "lebt" } | { stand: "beendet"; endeUm: string; status?: string } | { stand: "unbekannt"; status?: string };

interface Anruf {
  id: string;
  tenantId: string;
  provider?: string | undefined;
  status?: string;
  direction?: string;
  startedAt?: string | null;
  answeredAt?: string | null;
  callControlId?: string | null;
  twilioSid?: string | null;
}

interface Nachfrage {
  callId: string;
  lebteUm: string | null;
}

interface Abhaengigkeiten {
  store: {
    faelligeNachfragen: (anfrage: { limit: number }) => Promise<Nachfrage[]>;
    vermerkeLeitungLebt: (vermerk: { callId: string; lebteUm: string }) => Promise<void>;
    leseCallUngebunden: (callId: string) => Promise<Anruf | null>;
  };
  voiceControl: (provider: string | undefined) => {
    leitungsstand: (callControlId: string) => Promise<Leitungsstand>;
    texmlStand: (callSid: string) => Promise<Leitungsstand>;
  };
  auflegen: Pick<LeitungAuflegen, "legeAuf" | "meldeLeitungsende">;
}

interface GefragteLeitung extends Pick<Leitungsende, "leitung" | "weg"> {
  call: Anruf;
  seit: string;
  lebteUm: string | null;
}

function endeZwischenBeginnUndJetzt({ seit }: GefragteLeitung, endeUm: string): string {
  return new Date(Math.max(Date.parse(seit), Math.min(Date.parse(endeUm), jetztMs()))).toISOString();
}

const istGedrosselt = (fehler: unknown): boolean => Reflect.get(Object(fehler), "providerStatus") === HTTP_TOO_MANY_REQUESTS;

const kannTelnyxNochUnbekanntSein = ({ seit }: GefragteLeitung): boolean => jetztMs() - Date.parse(seit) < SCHONFRIST_MS;

function laufendeLeitung(call: Anruf | null, lebteUm: string | null): GefragteLeitung | null {
  if (call?.status !== ANRUF_AKTIV) return null;
  const { leitung, weg, seit } =
    call.direction === "outbound"
      ? { leitung: call.callControlId, weg: "callControl" as const, seit: call.answeredAt }
      : { leitung: call.twilioSid, weg: "texml" as const, seit: call.answeredAt ?? call.startedAt };
  return leitung && seit ? { call, leitung, weg, seit, lebteUm } : null;
}

export function makeLeitungNachfrage({ store, voiceControl, auflegen }: Abhaengigkeiten): { takt: () => Promise<void> } {
  let laeuft = false;

  function frageStand({ call, leitung, weg }: GefragteLeitung): Promise<Leitungsstand> {
    const steuerung = voiceControl(call.provider);
    return weg === "texml" ? steuerung.texmlStand(leitung) : steuerung.leitungsstand(leitung);
  }

  async function beende(gefragt: GefragteLeitung, endeUm: string, status: string | undefined): Promise<void> {
    const { call, leitung, weg } = gefragt;
    await auflegen.meldeLeitungsende({ leitung, weg, callId: call.id, endeUm: endeZwischenBeginnUndJetzt(gefragt, endeUm), status });
  }

  async function beendeUndLegeDanachAuf(gefragt: GefragteLeitung, status: string | undefined): Promise<void> {
    const { call, leitung, weg, seit, lebteUm } = gefragt;
    await beende(gefragt, lebteUm ?? seit, status);
    await auflegen.legeAuf({ call, leitung, weg });
  }

  function starteOhneZuWarten(callId: string, abschluss: Promise<void>): void {
    abschluss.catch((fehler: unknown) => {
      console.error(`${LOG_TAG} Abschluss fehlgeschlagen call=${callId}: ${fehlerText(fehler)}`);
    });
  }

  async function frage({ callId, lebteUm }: Nachfrage): Promise<void> {
    const gefragt = laufendeLeitung(await store.leseCallUngebunden(callId), lebteUm);
    if (!gefragt) return;
    const gefragtUm = jetztDatum().toISOString();
    const ergebnis = await frageStand(gefragt);
    if (ergebnis.stand === "lebt") await store.vermerkeLeitungLebt({ callId, lebteUm: gefragtUm });
    else if (ergebnis.stand === "beendet") starteOhneZuWarten(callId, beende(gefragt, ergebnis.endeUm, ergebnis.status));
    else if (!kannTelnyxNochUnbekanntSein(gefragt)) starteOhneZuWarten(callId, beendeUndLegeDanachAuf(gefragt, ergebnis.status));
  }

  async function frageGemeinsam(faellige: Nachfrage[]): Promise<unknown[]> {
    const fehler: unknown[] = [];
    await Promise.all(
      faellige.map((nachfrage) =>
        frage(nachfrage).catch((grund: unknown) => {
          fehler.push(grund);
        }),
      ),
    );
    return fehler;
  }

  async function runde(): Promise<void> {
    const fehler: unknown[] = [];
    let faellige: Nachfrage[];
    do {
      faellige = await store.faelligeNachfragen({ limit: LIMIT });
      fehler.push(...(await frageGemeinsam(faellige)));
    } while (faellige.length > 0 && !fehler.some(istGedrosselt));
    if (fehler.length > 0) console.warn(`${LOG_TAG} ${String(fehler.length)} Nachfragen ohne klare Antwort, naechster Versuch in einer Minute: ${fehlerText(fehler[0])}`);
  }

  return {
    async takt() {
      if (laeuft) return;
      laeuft = true;
      try {
        await runde();
      } finally {
        laeuft = false;
      }
    },
  };
}
