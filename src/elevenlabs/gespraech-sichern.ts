import { FROM_SOURCE, type Detektorzahlen, type GemeldeteZeitzone, type GespeicherterAnruf, gemeldeteZeitzoneAus } from "../begriffe/eingang.ts";
import { entferneKlammern } from "../i18n/eingang.ts";
import { jetztDatum } from "../utils/eingang.ts";
import { meldeAgentErsteRede } from "./anrufstart-messung.ts";
import type { ConvaiGespraech } from "./convai.ts";
import {
  type Sprechzeile,
  audioTagMarken,
  collectedFieldsOf,
  reportDoubleAnnouncements,
  roleOf,
  spokenLines,
} from "./gespraech-auswerten.ts";

type Anruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "transcript" | "costProfile" | "sipCallId" | "direction" | "startedAt" | "answeredAt">;

interface Speicher {
  leseCall: (callId: string) => Promise<Anruf | null>;
  addTranscript: (callId: string, role: string, text: string) => Promise<unknown>;
  recordElDetectorCounts: (callId: string, zaehlung: Detektorzahlen) => Promise<Anruf | null>;
  recordProviderCollectedFields: (callId: string, felder: ReturnType<typeof collectedFieldsOf>) => Promise<unknown>;
  merkeBestaetigteZeitzone: (callId: string, gemeldet: GemeldeteZeitzone) => Promise<unknown>;
  recordSipCallId: (callId: string, sipCallId: string | null | undefined) => Promise<unknown>;
  recordActualSender: (callId: string, absender: { e164: string | null | undefined; source: string }) => Promise<unknown>;
}

interface Gesprochenes {
  callId: string;
  conversation: ConvaiGespraech;
}

type Gespeichertes = Gesprochenes & { store: Speicher };

interface Zuspeichern extends Gesprochenes {
  stimmenAnzahlFuer: (callId: string) => Promise<number | null>;
}

type Betragsmeldung = Awaited<ReturnType<typeof import("../billing/eingang.ts").gespraechskostenErfassen>>;

export interface GespraechSichern {
  schreibeNeueAnbieterZeilen: (callId: string, zeilen: readonly Sprechzeile[]) => Promise<void>;
  persistProviderResult: (gespraech: Zuspeichern) => Promise<Betragsmeldung>;
}

type Gescheitert = { fehler: unknown } | null;

function bereitsGespeicherteAnbieterZeilen(gespeichert: Anruf["transcript"], zeilen: readonly Sprechzeile[]): number {
  const hoechstens = Math.min(gespeichert.length, zeilen.length);
  const laengen = Array.from(Array(hoechstens).keys(), (index) => hoechstens - index);
  const treffer = laengen.find((anzahl) =>
    gespeichert.slice(gespeichert.length - anzahl).every((eintrag, index) => {
      const zeile = zeilen[index];
      return eintrag.role === roleOf(zeile?.role) && eintrag.text === entferneKlammern(zeile?.message);
    }),
  );
  return treffer ?? 0;
}

async function persistCollectedFields({ store, callId, conversation }: Gespeichertes): Promise<void> {
  await store.recordProviderCollectedFields(callId, collectedFieldsOf(conversation));
  const gemeldet = gemeldeteZeitzoneAus(conversation.analysis?.data_collection_results, jetztDatum().toISOString());
  if (gemeldet) await store.merkeBestaetigteZeitzone(callId, gemeldet);
}

async function sichereFelder(gespraech: Gespeichertes): Promise<Gescheitert> {
  try {
    await persistCollectedFields(gespraech);
    return null;
  } catch (fehler) {
    return { fehler };
  }
}

async function sichereAnbieterKennungen({
  store,
  callId,
  conversation,
  fuehrtTelnyxSip,
}: Gespeichertes & { fuehrtTelnyxSip: boolean }): Promise<Gescheitert> {
  const telefonat = conversation.metadata?.phone_call;
  try {
    if (fuehrtTelnyxSip) await store.recordSipCallId(callId, telefonat?.call_id);
    await store.recordActualSender(callId, { e164: telefonat?.agent_number, source: FROM_SOURCE.PROVIDER_MEASURED });
    return null;
  } catch (fehler) {
    return { fehler };
  }
}

export function macheGespraechSichern(store: Speicher): GespraechSichern {
  const anbieterZeilenSchreiber = new Map<string, Promise<void>>();

  async function schreibeNeueAnbieterZeilenOnce(callId: string, zeilen: readonly Sprechzeile[]): Promise<void> {
    const call = await store.leseCall(callId);
    if (!call) return;
    for (const zeile of zeilen.slice(bereitsGespeicherteAnbieterZeilen(call.transcript, zeilen)))
      await store.addTranscript(callId, roleOf(zeile.role), zeile.message);
  }

  function schreibeNeueAnbieterZeilen(callId: string, zeilen: readonly Sprechzeile[]): Promise<void> {
    const ergebnis = (anbieterZeilenSchreiber.get(callId) ?? Promise.resolve()).then(() =>
      schreibeNeueAnbieterZeilenOnce(callId, zeilen),
    );
    const ende = ergebnis.catch(() => undefined);
    anbieterZeilenSchreiber.set(callId, ende);
    const raeumeAuf = () => {
      if (anbieterZeilenSchreiber.get(callId) === ende) anbieterZeilenSchreiber.delete(callId);
    };
    ergebnis.then(raeumeAuf, raeumeAuf);
    return ergebnis;
  }

  async function persistProviderResult({ callId, conversation, stimmenAnzahlFuer }: Zuspeichern): Promise<Betragsmeldung> {
    const zeilen = spokenLines(conversation);
    const marken = audioTagMarken(zeilen);
    const b1Treffer = reportDoubleAnnouncements(callId, zeilen);
    const stimmenAnzahl = await stimmenAnzahlFuer(callId);
    const erstmalsGesichert = await store.recordElDetectorCounts(callId, {
      elTags: marken.length,
      elB1: b1Treffer.length,
      ...(stimmenAnzahl === null ? {} : { stimmenAnzahl }),
    });
    if (erstmalsGesichert) meldeAgentErsteRede({ call: erstmalsGesichert, conversation });
    await schreibeNeueAnbieterZeilen(callId, zeilen);
    const speicherFehler = await sichereFelder({ store, callId, conversation });
    const call = await store.leseCall(callId);
    const { anrufFuehrtTelnyxSip, gespraechskostenErfassen } = await import("../billing/eingang.ts");
    const fuehrtTelnyxSip = anrufFuehrtTelnyxSip(call);
    const kennungFehler = await sichereAnbieterKennungen({ store, callId, conversation, fuehrtTelnyxSip });
    const betragFehlt = await gespraechskostenErfassen({ tenantId: call?.tenantId ?? "", callId, gespraech: conversation });
    const gescheitert = speicherFehler ?? kennungFehler;
    if (gescheitert) throw gescheitert.fehler;
    return betragFehlt;
  }

  return { schreibeNeueAnbieterZeilen, persistProviderResult };
}
