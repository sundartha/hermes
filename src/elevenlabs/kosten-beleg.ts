import { REIFE } from "../begriffe/abrechnung.ts";
import { isBelegRef } from "../store/cost-evidence.ts";
import { KOSTENART, KOSTENARTEN, kostenprofilFuerAnruf, pflichtTraegerFuerProfil } from "../billing/kostenarten.ts";
import { parseDecimalToMicroCents } from "../telephony/adapters/telnyx/cost-parse.ts";

interface BelegSpeicher {
  recordCallCostEvidence(eintrag: Record<string, unknown>): unknown;
}

interface BelegBezug {
  store: BelegSpeicher;
  callId: string;
}

export const EL_BELEG_QUELLE = "elevenlabs_conversation";

export const EL_BELEG_ABLEHNUNG = Object.freeze({
  FEHLT: "cost_fiat_fehlt",
  KEIN_FLOAT: "cost_fiat_kein_float",
  NEGATIV: "cost_fiat_negativ",
  NULL_BEI_DAUER: "cost_fiat_null_bei_dauer_groesser_null",
  NULL_DAUER_UNKLAR: "cost_fiat_null_bei_unbrauchbarer_dauer",
  UNKONVERTIERBAR: "cost_fiat_nicht_in_mikro_cents_ueberfuehrbar",
});

export function anrufFuehrtTelnyxSip(call: Parameters<typeof kostenprofilFuerAnruf>[0]): boolean {
  const profilFehlt = call?.costProfile == null;
  if (profilFehlt) return true;
  return pflichtTraegerFuerProfil(kostenprofilFuerAnruf(call)).includes(KOSTENART.TELNYX_SIP);
}

function istNichtNegativeGanzzahl(wert: unknown): boolean {
  return Number.isSafeInteger(wert) && Number(wert) >= 0;
}

function elBelegBeiNullkosten(dauerSekunden: unknown): { ablehnung: string } | { mikroCents: number } {
  if (!istNichtNegativeGanzzahl(dauerSekunden)) {
    return { ablehnung: EL_BELEG_ABLEHNUNG.NULL_DAUER_UNKLAR };
  }
  if (Number(dauerSekunden) > 0) return { ablehnung: EL_BELEG_ABLEHNUNG.NULL_BEI_DAUER };
  return { mikroCents: 0 };
}

export function elBelegBetrag(metadata: unknown): { ablehnung: string } | { mikroCents: number } {
  const costFiat: unknown = Reflect.get(Object(metadata), "cost_fiat");
  if (costFiat === undefined || costFiat === null) return { ablehnung: EL_BELEG_ABLEHNUNG.FEHLT };
  if (typeof costFiat !== "number" || !Number.isFinite(costFiat))
    return { ablehnung: EL_BELEG_ABLEHNUNG.KEIN_FLOAT };
  if (costFiat < 0) return { ablehnung: EL_BELEG_ABLEHNUNG.NEGATIV };
  if (costFiat === 0) return elBelegBeiNullkosten(Reflect.get(Object(metadata), "call_duration_secs"));
  const mikroCents = parseDecimalToMicroCents(String(costFiat));
  return mikroCents === null ? { ablehnung: EL_BELEG_ABLEHNUNG.UNKONVERTIERBAR } : { mikroCents };
}

function recordTelnyxSipErwartet(store: BelegSpeicher, callId: string): unknown {
  return store.recordCallCostEvidence({ callId, traeger: KOSTENART.TELNYX_SIP, reife: REIFE.ERWARTET });
}

function recordElBeleg({ store, callId, conversation, mikroCents, belegNachreifbar, jetzt }: BelegBezug & {
  conversation: unknown;
  mikroCents: number;
  belegNachreifbar: boolean;
  jetzt: () => Date;
}): unknown {
  const conversationId: unknown = Reflect.get(Object(conversation), "conversation_id");
  return store.recordCallCostEvidence({
    callId,
    traeger: KOSTENART.ELEVENLABS_CONVAI,
    reife: REIFE.VORLAEUFIG,
    betragMikroCents: mikroCents,
    waehrung: KOSTENARTEN[KOSTENART.ELEVENLABS_CONVAI].waehrung,
    quelle: EL_BELEG_QUELLE,
    belegRef: isBelegRef(conversationId) ? conversationId : null,
    gemessenAt: jetzt().toISOString(),
    detail: conversation,
    nachreifbar: belegNachreifbar,
  });
}

export async function recordElevenLabsKostenBelege({
  store,
  callId,
  conversation,
  belegNachreifbar,
  erwarteTelnyxSip,
  jetzt,
}: BelegBezug & {
  conversation: unknown;
  belegNachreifbar: boolean;
  erwarteTelnyxSip: boolean;
  jetzt: () => Date;
}): Promise<void> {
  const geschrieben: unknown[] = [];
  try {
    if (erwarteTelnyxSip) geschrieben.push(recordTelnyxSipErwartet(store, callId));
    const ergebnis = elBelegBetrag(Reflect.get(Object(conversation), "metadata"));
    if ("ablehnung" in ergebnis) {
      console.warn(`[el-kosten-beleg] kein EL-Beleg (call=${callId}): grund=${ergebnis.ablehnung}`);
    } else {
      geschrieben.push(recordElBeleg({ store, callId, conversation, mikroCents: ergebnis.mikroCents, belegNachreifbar, jetzt }));
    }
    await Promise.all(geschrieben);
  } catch (fehler) {
    const art = fehler instanceof Error ? fehler.name : typeof fehler;
    console.error(`[el-kosten-beleg] Belegschreibung fehlgeschlagen (call=${callId}): art=${art}`);
  }
}
