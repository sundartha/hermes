import {
  AUSWERTUNG,
  type BeendeterAnruf,
  ELEVENLABS_HOECHSTDAUER_S,
  type GespeicherterAnruf,
  POLL_TIMEOUT_REASON,
  classifyCallTime,
  fertigesAnbieterErgebnis,
} from "../begriffe/eingang.ts";
import { HTTP_NOT_FOUND, HTTP_UNAUTHORIZED, anfrage, fehlerText, imHintergrund, jetztMs } from "../utils/eingang.ts";
import { type ConvaiGespraech, type ConvaiKonto, REQUEST_TIMEOUT_MS, fetchConversation } from "./convai.ts";
import { type ErgebnisWege, ergebnisSchritt, sichereGemeldetesGespraech } from "./ergebnis-schritt.ts";
import { permanentErrorStreakExceeded } from "./fehlerserie.ts";
import { spokenLines } from "./gespraech-auswerten.ts";
import { EL_ABORT_PROVIDER_TIMEOUT_MS, type GespraechBeenden } from "./gespraech-beenden.ts";
import type { GespraechSichern } from "./gespraech-sichern.ts";
import { medienwegZeilen } from "./medienweg.ts";
import { BEENDE_VERSUCH, nachlaufPolitikFuer, pollDarfWirken } from "./nachlauf-politik.ts";
import { nichtErreichtNachFrist } from "./nicht-erreicht-frist.ts";

const PERMANENT_FETCH_STATUS: readonly unknown[] = Object.freeze([HTTP_UNAUTHORIZED, HTTP_NOT_FOUND]);

const ABFRAGE_UEBERNAHME_MS = 30_000;
export const ABFRAGE_FRIST_FEHLER = "[fristen] Abfrage-Frist schreiben fehlgeschlagen:";

const MAX_GEMELDETE_GESPRAECHE = 1000;

type Gespraech = ConvaiGespraech & { conversation_id?: unknown };
type Anrufkennung = Pick<GespeicherterAnruf, "id" | "tenantId">;
type WartenderAnruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "endedAt">;

interface Abrufausgang {
  conversation: Gespraech | null;
  permanent: boolean;
  providerStatus: number | null;
}

type MeldeMedienweg = (abruf: { conversation: Gespraech | null; callId: string; conversationId: string }) => void;

export interface GespraechAbruf {
  meldeMedienweg: MeldeMedienweg;
  fetchConversationSoft: (conversationId: string, callId: string, timeoutMs?: number) => Promise<Abrufausgang>;
  holeGespraech: (call: Pick<GespeicherterAnruf, "id" | "elevenlabsConversationId">) => Promise<Gespraech | null>;
}

interface Speicher {
  leseCall: (callId: string) => Promise<GespeicherterAnruf | null>;
  setzeAbfrageFrist: (frist: { callId: string; tenantId: string; faelligAt: string }) => Promise<unknown>;
}

interface Abhaengigkeiten {
  store: Speicher & ErgebnisWege<Gespraech>["store"] & Parameters<typeof permanentErrorStreakExceeded>[0]["store"];
  abfrageAbstandMs: () => number;
  abruf: GespraechAbruf;
  beenden: GespraechBeenden;
  sichern: GespraechSichern;
  stimmenAnzahlFuer: (callId: string) => Promise<number | null>;
  ergebnisSchreiben: ErgebnisWege<Gespraech>["ergebnisSchreiben"];
  umhuelleAbschluss: <Eingaben extends unknown[], Ergebnis>(
    abschluss: (...eingaben: Eingaben) => Promise<Ergebnis>,
  ) => (...eingaben: Eingaben) => Promise<Ergebnis>;
}

interface GespraechAbfrage {
  planeNaechsteAbfrage: (call: Anrufkennung) => Promise<void>;
  uebernimmGespraech: (call: WartenderAnruf, conversation: Gespraech) => Promise<boolean>;
  abfrageDurchLauf: (callId: string) => Promise<void>;
}

function makeMedienwegWache(erwartetFn: () => string | null | undefined): MeldeMedienweg {
  const gemeldet = new Set<unknown>();
  return function meldeMedienweg({ conversation, callId, conversationId }) {
    try {
      if (gemeldet.has(conversationId)) return;
      const zeilen = medienwegZeilen({ conversation, callId, conversationId, erwartet: erwartetFn() });
      if (zeilen === null) return;
      if (gemeldet.size >= MAX_GEMELDETE_GESPRAECHE) gemeldet.delete(gemeldet.values().next().value);
      gemeldet.add(conversationId);
      console.log(zeilen.info);
      if (zeilen.abweichung) console.warn(zeilen.abweichung);
    } catch (fehler) {
      console.error(`[el-medienweg] Wache gescheitert (call=${callId}):`, fehlerText(fehler));
    }
  };
}

async function fetchConversationOutcome(
  account: ConvaiKonto,
  { conversationId, callId, timeoutMs }: { conversationId: string; callId: string; timeoutMs: number | undefined },
): Promise<Abrufausgang> {
  try {
    const conversation = await fetchConversation({ fetchImpl: anfrage, account, conversationId, timeoutMs });
    return { conversation, permanent: false, providerStatus: null };
  } catch (fehler) {
    console.error(`[el-outbound] Ergebnisabruf fehlgeschlagen (call=${callId}):`, fehlerText(fehler));
    const status: unknown = Reflect.get(Object(fehler), "providerStatus");
    return {
      conversation: null,
      permanent: PERMANENT_FETCH_STATUS.includes(status),
      providerStatus: typeof status === "number" ? status : null,
    };
  }
}

export function macheGespraechAbruf(konto: () => ConvaiKonto & { erwarteterMedienweg?: string | null }): GespraechAbruf {
  const meldeMedienweg = makeMedienwegWache(() => konto().erwarteterMedienweg);

  async function fetchConversationSoft(conversationId: string, callId: string, timeoutMs?: number): Promise<Abrufausgang> {
    const ausgang = await fetchConversationOutcome(konto(), { conversationId, callId, timeoutMs });
    meldeMedienweg({ conversation: ausgang.conversation, callId, conversationId });
    return ausgang;
  }

  return {
    meldeMedienweg,
    fetchConversationSoft,
    holeGespraech: async ({ id, elevenlabsConversationId }) =>
      elevenlabsConversationId ? (await fetchConversationSoft(elevenlabsConversationId, id, EL_ABORT_PROVIDER_TIMEOUT_MS)).conversation : null,
  };
}

const mitOffenerAuswertung = (call: GespeicherterAnruf | null): BeendeterAnruf | null =>
  call?.endedAt && call.auswertung === AUSWERTUNG.OFFEN ? call : null;

function pollFristAbgelaufen(call: GespeicherterAnruf, nowMs: number): boolean {
  return nachlaufPolitikFuer(call).beendeVersuch === BEENDE_VERSUCH.EL && classifyCallTime(call, nowMs, ELEVENLABS_HOECHSTDAUER_S).expired;
}

function meldeErgebnisabrufFehler(callId: string): (fehler: unknown) => void {
  return (fehler) => {
    console.error(`[el-outbound] Ergebnisabruf unerwartet gescheitert (call=${callId}):`, fehlerText(fehler));
  };
}

async function meldeBetragFehlt(call: Anrufkennung, grund: string): Promise<void> {
  const { gespraechskostenFehlen } = await import("../billing/eingang.ts");
  await gespraechskostenFehlen({ tenantId: call.tenantId, callId: call.id, grund });
}

export function macheGespraechAbfrage({
  store,
  abfrageAbstandMs,
  abruf: { meldeMedienweg, fetchConversationSoft, holeGespraech },
  beenden,
  sichern: { persistProviderResult, schreibeNeueAnbieterZeilen },
  stimmenAnzahlFuer,
  ergebnisSchreiben,
  umhuelleAbschluss,
}: Abhaengigkeiten): GespraechAbfrage {
  const laufendeKetten = new Set<string>();
  const wege: Omit<ErgebnisWege<Gespraech>, "holeGespraech"> = {
    store,
    ergebnisSchreiben,
    sichereGespraech: (call, conversation) => persistProviderResult({ callId: call.id, conversation, stimmenAnzahlFuer }),
    meldeBetragFehlt,
    hatGesprocheneZeile: (conversation) => spokenLines(conversation).length > 0,
    schrittMs: EL_ABORT_PROVIDER_TIMEOUT_MS + ABFRAGE_UEBERNAHME_MS,
  };

  async function schreibeAbfrageFrist(call: Anrufkennung, abstandMs: number): Promise<void> {
    const faelligAt = new Date(jetztMs() + abstandMs).toISOString();
    try {
      await store.setzeAbfrageFrist({ callId: call.id, tenantId: call.tenantId, faelligAt });
    } catch (fehler) {
      console.error(ABFRAGE_FRIST_FEHLER, call.id, String(fehler));
    }
  }

  const planeNaechsteAbfrage = (call: Anrufkennung): Promise<void> => schreibeAbfrageFrist(call, abfrageAbstandMs());

  const uebernimmGespraech = umhuelleAbschluss(async (call: WartenderAnruf, conversation: Gespraech): Promise<boolean> => {
    meldeMedienweg({ conversation, callId: call.id, conversationId: String(conversation.conversation_id) });
    const schliesseAb = await sichereGemeldetesGespraech(wege, call, conversation);
    if (!schliesseAb) return false;
    imHintergrund(umhuelleAbschluss(schliesseAb), meldeErgebnisabrufFehler(call.id));
    return true;
  });

  async function beendeMitErgebnis(callId: string, nowMs: number, conversation: Gespraech): Promise<void> {
    await beenden.finishFromConversation({ callId, nowMs, conversation });
    const beendet = mitOffenerAuswertung(await store.leseCall(callId));
    if (beendet) await uebernimmGespraech(beendet, conversation);
  }

  async function laufendesGespraech(call: GespeicherterAnruf, nowMs: number, conversation: Gespraech | null): Promise<void> {
    if (conversation && nichtErreichtNachFrist({ call, conversation, nowMs })) {
      await beenden.finishNichtErreicht({ callId: call.id, nowMs });
      return;
    }
    if (conversation) await schreibeNeueAnbieterZeilen(call.id, spokenLines(conversation));
    await planeNaechsteAbfrage(call);
  }

  async function werteAbrufAus(call: GespeicherterAnruf, nowMs: number, { conversation, permanent, providerStatus }: Abrufausgang): Promise<void> {
    if (nachlaufPolitikFuer(call).frischPruefenNachAbruf && !pollDarfWirken(await store.leseCall(call.id))) return;
    if (call.direction !== "inbound" && (await permanentErrorStreakExceeded({ store, call, permanent }))) {
      await beenden.finishOnPermanentError({ callId: call.id, nowMs, providerStatus });
      return;
    }
    const fertig = fertigesAnbieterErgebnis(conversation);
    if (fertig) await beendeMitErgebnis(call.id, nowMs, fertig);
    else await laufendesGespraech(call, nowMs, conversation);
  }

  async function pollTakt(callId: string, conversationId: string): Promise<void> {
    const call = await store.leseCall(callId);
    if (!call || !pollDarfWirken(call)) return;
    const nowMs = jetztMs();
    if (pollFristAbgelaufen(call, nowMs)) {
      await beenden.finishWithoutProviderResult({ callId, nowMs, failureReason: POLL_TIMEOUT_REASON });
      return;
    }
    await schreibeAbfrageFrist(call, REQUEST_TIMEOUT_MS + ABFRAGE_UEBERNAHME_MS);
    await werteAbrufAus(call, nowMs, await fetchConversationSoft(conversationId, callId));
  }

  async function pollConversationResult(callId: string, conversationId: string): Promise<void> {
    laufendeKetten.add(callId);
    try {
      await pollTakt(callId, conversationId);
    } finally {
      laufendeKetten.delete(callId);
    }
  }

  return {
    planeNaechsteAbfrage,
    uebernimmGespraech,
    async abfrageDurchLauf(callId) {
      const call = await store.leseCall(callId);
      const beendet = mitOffenerAuswertung(call);
      if (beendet) {
        const mitAbruf = { ...wege, holeGespraech: () => holeGespraech(beendet) };
        imHintergrund(umhuelleAbschluss(() => ergebnisSchritt(mitAbruf, beendet)), meldeErgebnisabrufFehler(callId));
        return;
      }
      const conversationId = call?.elevenlabsConversationId;
      if (!conversationId || laufendeKetten.has(callId)) return;
      imHintergrund(() => pollConversationResult(callId, conversationId), meldeErgebnisabrufFehler(callId));
    },
  };
}
