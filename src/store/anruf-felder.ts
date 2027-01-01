import {
  type Detektorzahlen,
  type GemeldeteZeitzone,
  type GespeicherterAnruf,
  type Transkriptzeile,
  BRIDGE_STATE,
  E164,
  WEBHOOK_ANCHOR_HISTORY,
  bestaetigteZeitzoneAus,
  bridgeStateOf,
  isTelnyxSipCallId,
  istBekanntesKostenprofil,
} from "../begriffe/eingang.ts";
import { entferneKlammern } from "../i18n/eingang.ts";
import { jetztDatum } from "../utils/eingang.ts";
import { getCall } from "./zustand/grundzugriffe.ts";

export interface Anrufbestand {
  calls: GespeicherterAnruf[];
  zeitpunkt?: string;
}

export interface Feldaenderung {
  call: GespeicherterAnruf | null;
  changed: boolean;
  verworfen?: boolean;
}

export interface Bindung extends Feldaenderung {
  bound: boolean;
}

export interface GehalteneBindung {
  conversationId: string;
  boundAt: Date | null;
}

interface ErfassteFelder {
  appointmentDate?: string | null;
  appointmentTime?: string | null;
  amount?: string | null;
  currency?: string | null;
}

export type Feldregel<Wert> = (bestand: Anrufbestand, callId: string, wert: Wert) => Feldaenderung;
type Leerbar<Wert> = Wert | null | undefined;

export const zeitpunktDer = ({ zeitpunkt }: Pick<Anrufbestand, "zeitpunkt">): string => zeitpunkt ?? jetztDatum().toISOString();

export const neueTranskriptzeile = ({ role, text, at }: { role: string; text: string | undefined; at: string }): Transkriptzeile => ({
  role,
  text: entferneKlammern(text),
  at,
});

export function setzeEinmal<Feld extends keyof GespeicherterAnruf>(
  call: GespeicherterAnruf | null,
  feld: Feld,
  wert: Leerbar<GespeicherterAnruf[Feld]>,
): Feldaenderung {
  if (!call || !wert || call[feld]) return { call, changed: false };
  Object.assign(call, { [feld]: wert });
  return { call, changed: true };
}

const einmal =
  <Feld extends keyof GespeicherterAnruf>(feld: Feld): Feldregel<Leerbar<GespeicherterAnruf[Feld]>> =>
  (bestand, callId, wert) =>
    setzeEinmal(getCall(bestand, callId), feld, wert);

function ueberschreibe(bestand: Anrufbestand, callId: string, werte: Partial<GespeicherterAnruf>): Feldaenderung {
  const call = getCall(bestand, callId);
  if (!call) return { call, changed: false };
  Object.assign(call, werte);
  return { call, changed: true };
}

export const recordFailureReason = einmal("failureReason");
export const recordElevenlabsConversationId = einmal("elevenlabsConversationId");
export const recordCallControlId = einmal("callControlId");
export const recordElCallControlId = einmal("elCallControlId");
export const recordAnsweredUnclearReason = einmal("answeredUnclearReason");
export const recordElDetectorCounts: Feldregel<Leerbar<Detektorzahlen>> = einmal("elDetectorCounts");
export const recordBridgedAt = einmal("bridgedAt");

export function markAnswered(bestand: Anrufbestand, callId: string, abgehobenUm: string | null = zeitpunktDer(bestand)): Feldaenderung {
  return setzeEinmal(getCall(bestand, callId), "answeredAt", abgehobenUm);
}

export function markBilled(bestand: Anrufbestand, callId: string): Feldaenderung {
  return setzeEinmal(getCall(bestand, callId), "billedAt", zeitpunktDer(bestand));
}

export function markInboxEntry(bestand: Anrufbestand, callId: string, gehoertHinein: boolean): Feldaenderung {
  if (!gehoertHinein) return { call: null, changed: false };
  return setzeEinmal(getCall(bestand, callId), "inboxEntryAt", zeitpunktDer(bestand));
}

export const recordSipCallId: Feldregel<Leerbar<string>> = (bestand, callId, sipCallId) => {
  const call = getCall(bestand, callId);
  if (sipCallId && !isTelnyxSipCallId(sipCallId)) {
    console.error(`[join-schluessel] verworfen grund=keine_telnyx_sip_call_id call=${callId} wert=${sipCallId}`);
    return { call, changed: false, verworfen: true };
  }
  return setzeEinmal(call, "sipCallId", sipCallId);
};

export const recordCostProfile: Feldregel<Leerbar<string>> = (bestand, callId, profil) => {
  const call = getCall(bestand, callId);
  if (!profil) {
    console.warn(`[kostenprofil] fehlt call=${callId} - Anruf entsteht trotzdem, kein Settlement`);
    return { call, changed: false };
  }
  if (!istBekanntesKostenprofil(profil)) {
    throw new Error(`recordCostProfile: unbekanntes Kostenprofil '${profil}'`);
  }
  return setzeEinmal(call, "costProfile", profil);
};

export const recordActualSender: Feldregel<{ e164?: Leerbar<string>; source: string }> = (bestand, callId, { e164, source }) => {
  const call = getCall(bestand, callId);
  if (call?.direction !== "outbound" || call.fromActualE164) return { call, changed: false };
  if (!e164 || !E164.test(e164)) return { call, changed: false };
  call.fromActualE164 = e164;
  call.fromSource = source;
  return { call, changed: true };
};

export const recordWebhookAnchors: Feldregel<string[]> = (bestand, callId, anchors) => {
  const call = getCall(bestand, callId);
  if (!call) return { call, changed: false };
  const bekannt = call.webhookAnchors;
  const neu = anchors.filter((anker) => !bekannt.includes(anker));
  if (neu.length === 0) return { call, changed: false };
  call.webhookAnchors = [...bekannt, ...neu].slice(-WEBHOOK_ANCHOR_HISTORY);
  return { call, changed: true };
};

export const recordProviderCollectedFields: Feldregel<ErfassteFelder> = (bestand, callId, felder) =>
  ueberschreibe(bestand, callId, {
    appointmentDate: felder.appointmentDate ?? null,
    appointmentTime: felder.appointmentTime ?? null,
    amount: felder.amount ?? null,
    currency: felder.currency ?? null,
  });

export const merkeBestaetigteZeitzone: Feldregel<GemeldeteZeitzone> = (bestand, callId, gemeldet) =>
  ueberschreibe(bestand, callId, bestaetigteZeitzoneAus(gemeldet));

function kanonischerIsoZeitpunkt(wert: unknown): string | null {
  if (typeof wert !== "string" || Number.isNaN(Date.parse(wert))) return null;
  return new Date(wert).toISOString() === wert ? wert : null;
}

export const markInboundElFallback: Feldregel<unknown> = (bestand, callId, atIso) =>
  setzeEinmal(getCall(bestand, callId), "elFallbackAt", kanonischerIsoZeitpunkt(atIso));

export function bindInboundElConversation(
  bestand: Anrufbestand,
  callId: string,
  { conversationId, nowIso }: { conversationId: unknown; nowIso: unknown },
): Bindung {
  const call = getCall(bestand, callId);
  const unveraendert = { call, changed: false, bound: false };
  const gebundenUm = kanonischerIsoZeitpunkt(nowIso);
  if (typeof conversationId !== "string" || conversationId === "" || gebundenUm === null) return unveraendert;
  const zustand = bridgeStateOf(call);
  if (zustand === BRIDGE_STATE.GEBUNDEN) return { ...unveraendert, bound: call?.elevenlabsConversationId === conversationId };
  if (!call || zustand !== BRIDGE_STATE.WARTET) return unveraendert;
  call.elevenlabsConversationId = conversationId;
  call.elBoundAt = gebundenUm;
  return { call, changed: true, bound: true };
}

export function uebernehmeGehalteneBindung(call: GespeicherterAnruf, { conversationId, boundAt }: GehalteneBindung): void {
  Object.assign(call, { elevenlabsConversationId: conversationId, elBoundAt: boundAt?.toISOString() ?? null });
}
