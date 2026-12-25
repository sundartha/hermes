import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { HTTP_TOO_MANY_REQUESTS } from "../utils/http.ts";
import { MS_PER_MINUTE } from "../utils/timer.ts";
import { jetztDatum, jetztMs } from "../utils/zeitquelle.ts";
import type { LeitungAuflegen } from "./leitung-auflegen.ts";

const LOG_TAG = "[leitung-nachfrage]";
const LIMIT = 20;
const SCHONFRIST_MS = MS_PER_MINUTE;

export type Leitungsstand = { stand: "lebt" } | { stand: "beendet"; endeUm: string } | { stand: "unbekannt" };

interface Anruf {
  id: string;
  tenantId: string;
  provider?: string | undefined;
  status?: string;
  direction?: string;
  answeredAt?: string | null;
  callControlId?: string | null;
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
  voiceControl: (provider: string | undefined) => { leitungsstand: (callControlId: string) => Promise<Leitungsstand> };
  auflegen: Pick<LeitungAuflegen, "legeAuf" | "meldeLeitungsende">;
}

type AbgehobenerAnruf = Anruf & { answeredAt: string };

interface GefragteLeitung {
  call: AbgehobenerAnruf;
  leitung: string;
  lebteUm: string | null;
}

function endeZwischenAbhebenUndJetzt({ answeredAt }: AbgehobenerAnruf, endeUm: string): string {
  return new Date(Math.max(Date.parse(answeredAt), Math.min(Date.parse(endeUm), jetztMs()))).toISOString();
}

const istGedrosselt = (fehler: unknown): boolean => Reflect.get(Object(fehler), "providerStatus") === HTTP_TOO_MANY_REQUESTS;

const kannTelnyxNochUnbekanntSein = ({ answeredAt }: AbgehobenerAnruf): boolean => jetztMs() - Date.parse(answeredAt) < SCHONFRIST_MS;

function abgehobeneLeitung(call: Anruf | null, lebteUm: string | null): GefragteLeitung | null {
  if (call?.status !== ANRUF_AKTIV || call.direction !== "outbound") return null;
  const { answeredAt, callControlId: leitung } = call;
  return answeredAt && leitung ? { call: { ...call, answeredAt }, leitung, lebteUm } : null;
}

export function makeLeitungNachfrage({ store, voiceControl, auflegen }: Abhaengigkeiten): { takt: () => Promise<void> } {
  let laeuft = false;

  async function beende({ call, leitung }: GefragteLeitung, endeUm: string): Promise<void> {
    await auflegen.meldeLeitungsende({ leitung, weg: "callControl", callId: call.id, endeUm: endeZwischenAbhebenUndJetzt(call, endeUm) });
  }

  async function beendeUndLegeDanachAuf(gefragt: GefragteLeitung): Promise<void> {
    const { call, leitung, lebteUm } = gefragt;
    await beende(gefragt, lebteUm ?? call.answeredAt);
    await auflegen.legeAuf({ call, leitung, weg: "callControl" });
  }

  function starteOhneZuWarten(callId: string, abschluss: Promise<void>): void {
    abschluss.catch((fehler: unknown) => {
      console.error(`${LOG_TAG} Abschluss fehlgeschlagen call=${callId}: ${fehlerText(fehler)}`);
    });
  }

  async function frage({ callId, lebteUm }: Nachfrage): Promise<void> {
    const gefragt = abgehobeneLeitung(await store.leseCallUngebunden(callId), lebteUm);
    if (!gefragt) return;
    const { call, leitung } = gefragt;
    const gefragtUm = jetztDatum().toISOString();
    const ergebnis = await voiceControl(call.provider).leitungsstand(leitung);
    if (ergebnis.stand === "lebt") await store.vermerkeLeitungLebt({ callId, lebteUm: gefragtUm });
    else if (ergebnis.stand === "beendet") starteOhneZuWarten(callId, beende(gefragt, ergebnis.endeUm));
    else if (!kannTelnyxNochUnbekanntSein(call)) starteOhneZuWarten(callId, beendeUndLegeDanachAuf(gefragt));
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
